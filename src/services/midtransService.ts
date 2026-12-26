import crypto from 'node:crypto';
import axios from 'axios';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type MappedInvoicePaymentStatus =
  | 'pending'
  | 'paid'
  | 'expired'
  | 'failed'
  | 'refunded';

export const PAYMENT_CHANNELS = [
  'qris',
  'va_bca',
  'va_bni',
  'va_bri',
  'va_mandiri',
  'va_permata',
  'snap',
] as const;
export type PaymentChannel = (typeof PAYMENT_CHANNELS)[number];

export interface MidtransVaNumber {
  bank: string;
  va_number: string;
}

export interface MidtransAction {
  name: string;
  method?: string;
  url: string;
}

export interface ExtractedPaymentDetails {
  va_bank: string | null;
  va_number: string | null;
  biller_code: string | null;
  qr_string: string | null;
  qr_url: string | null;
  expiry_time: string | null;
}

export interface MidtransDiscountItem {
  code: string;
  amount: number;
}

export interface MidtransCoreChargeInput {
  channel: Exclude<PaymentChannel, 'snap'>;
  orderId: string;
  grossAmount: number;
  item: {
    id: string;
    name: string;
    price: number;
    quantity: number;
  };
  discount?: MidtransDiscountItem | null;
  customer: {
    name: string;
    email?: string | null;
    phone?: string | null;
  };
  expiryMinutes?: number;
}

export interface MidtransSnapCreateInput {
  orderId: string;
  grossAmount: number;
  item: {
    id: string;
    name: string;
    price: number;
    quantity: number;
  };
  discount?: MidtransDiscountItem | null;
  customer: {
    name: string;
    email?: string | null;
    phone?: string | null;
  };
  expiryHours?: number;
  finishUrl?: string;
}

export interface MidtransSnapCreateResult {
  token: string;
  redirect_url: string;
}

export interface MidtransNotificationPayload {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key?: string;
  transaction_id?: string;
  transaction_status: string;
  fraud_status?: string;
  payment_type?: string;
  settlement_time?: string;
  transaction_time?: string;
  expiry_time?: string;
  status_message?: string;
  va_numbers?: MidtransVaNumber[];
  permata_va_number?: string;
  bill_key?: string;
  biller_code?: string;
  qr_string?: string;
  actions?: MidtransAction[];
}

export interface MidtransStatusResult {
  found: boolean;
  payload?: MidtransNotificationPayload;
}

export class MidtransServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = 'MidtransServiceError';
  }
}

export function isMidtransConfigured(): boolean {
  return Boolean(config.midtrans.serverKey && config.midtrans.clientKey);
}

export function getMidtransOrigins(): {
  snapOrigin: string;
  apiOrigin: string;
  snapJsUrl: string;
} {
  if (config.midtrans.isProduction) {
    return {
      snapOrigin: 'https://app.midtrans.com',
      apiOrigin: 'https://api.midtrans.com',
      snapJsUrl: 'https://app.midtrans.com/snap/snap.js',
    };
  }
  return {
    snapOrigin: 'https://app.sandbox.midtrans.com',
    apiOrigin: 'https://api.sandbox.midtrans.com',
    snapJsUrl: 'https://app.sandbox.midtrans.com/snap/snap.js',
  };
}

export function getMidtransPublicConfig(): {
  configured: boolean;
  is_production: boolean;
  client_key: string | null;
  snap_js_url: string;
} {
  const { snapJsUrl } = getMidtransOrigins();
  return {
    configured: isMidtransConfigured(),
    is_production: config.midtrans.isProduction,
    client_key: config.midtrans.clientKey || null,
    snap_js_url: snapJsUrl,
  };
}

function getAuthHeader(): string {
  if (!config.midtrans.serverKey) {
    throw new MidtransServiceError(
      'Payment gateway Midtrans belum dikonfigurasi di server (MIDTRANS_SERVER_KEY kosong).',
      503
    );
  }
  const encoded = Buffer.from(`${config.midtrans.serverKey}:`).toString('base64');
  return `Basic ${encoded}`;
}

function getTransactionHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: getAuthHeader(),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (config.midtrans.notificationUrl) {
    headers['X-Override-Notification'] = config.midtrans.notificationUrl;
  }
  return headers;
}

function truncateItemName(name: string): string {
  const cleaned = name.trim();
  if (cleaned.length <= 50) return cleaned;
  return `${cleaned.slice(0, 47)}...`;
}

export async function createSnapTransaction(
  input: MidtransSnapCreateInput
): Promise<MidtransSnapCreateResult> {
  if (!isMidtransConfigured()) {
    throw new MidtransServiceError(
      'Payment gateway Midtrans belum dikonfigurasi (MIDTRANS_SERVER_KEY / MIDTRANS_CLIENT_KEY kosong).',
      503
    );
  }

  const { snapOrigin } = getMidtransOrigins();
  const grossAmount = Math.round(input.grossAmount);
  const unitPrice = Math.round(input.item.price);

  const itemDetails: Array<{ id: string; price: number; quantity: number; name: string }> = [
    {
      id: input.item.id.slice(0, 50),
      price: unitPrice,
      quantity: input.item.quantity,
      name: truncateItemName(input.item.name),
    },
  ];
  const discountAmt = input.discount ? Math.round(input.discount.amount) : 0;
  if (input.discount && discountAmt > 0) {
    itemDetails.push({
      id: `VOUCHER-${input.discount.code}`.slice(0, 50),
      price: -discountAmt,
      quantity: 1,
      name: truncateItemName(`Diskon Voucher ${input.discount.code}`),
    });
  }

  const body: Record<string, unknown> = {
    transaction_details: {
      order_id: input.orderId,
      gross_amount: grossAmount,
    },
    item_details: itemDetails,
    customer_details: {
      first_name: input.customer.name.trim().slice(0, 100) || 'Customer',
      ...(input.customer.email ? { email: input.customer.email.trim() } : {}),
      ...(input.customer.phone ? { phone: input.customer.phone.trim() } : {}),
    },
    expiry: {
      unit: 'hours',
      duration: input.expiryHours ?? config.subscription.invoiceExpiryHours,
    },
  };

  if (input.finishUrl) {
    body.callbacks = {
      finish: input.finishUrl,
    };
  }

  try {
    const response = await axios.post(`${snapOrigin}/snap/v1/transactions`, body, {
      headers: getTransactionHeaders(),
      timeout: 15000,
    });

    const data = response.data as { token?: string; redirect_url?: string };
    if (!data?.token || !data?.redirect_url) {
      throw new MidtransServiceError(
        'Respons Midtrans Snap tidak lengkap (token atau redirect_url kosong).',
        502
      );
    }

    return {
      token: data.token,
      redirect_url: data.redirect_url,
    };
  } catch (error) {
    if (error instanceof MidtransServiceError) {
      throw error;
    }
    if (axios.isAxiosError(error)) {
      const apiMsg =
        (error.response?.data as { error_messages?: string[]; status_message?: string } | undefined)
          ?.error_messages?.join('; ') ||
        (error.response?.data as { status_message?: string } | undefined)?.status_message ||
        error.message;
      logger.error(
        {
          orderId: input.orderId,
          status: error.response?.status,
          apiMsg,
        },
        'Midtrans Snap create transaction failed'
      );
      throw new MidtransServiceError(
        `Gagal membuat transaksi Midtrans: ${apiMsg}`,
        error.response?.status && error.response.status >= 400 && error.response.status < 500
          ? 400
          : 502
      );
    }
    throw new MidtransServiceError('Gagal terhubung ke payment gateway Midtrans.', 502);
  }
}

export async function getMidtransTransactionStatus(
  orderId: string
): Promise<MidtransStatusResult> {
  if (!isMidtransConfigured()) {
    throw new MidtransServiceError(
      'Payment gateway Midtrans belum dikonfigurasi di server.',
      503
    );
  }

  const { apiOrigin } = getMidtransOrigins();
  try {
    const response = await axios.get(
      `${apiOrigin}/v2/${encodeURIComponent(orderId)}/status`,
      {
        headers: {
          Authorization: getAuthHeader(),
          Accept: 'application/json',
        },
        timeout: 15000,
      }
    );

    const data = response.data as MidtransNotificationPayload & { status_code?: string };
    if (data?.status_code === '404') {
      return { found: false };
    }

    return {
      found: true,
      payload: data,
    };
  } catch (error) {
    if (axios.isAxiosError(error)) {
      if (error.response?.status === 404) {
        return { found: false };
      }
      const apiMsg =
        (error.response?.data as { status_message?: string } | undefined)?.status_message ||
        error.message;
      logger.warn(
        { orderId, status: error.response?.status, apiMsg },
        'Failed to fetch Midtrans transaction status'
      );
      throw new MidtransServiceError(
        `Gagal memeriksa status pembayaran Midtrans: ${apiMsg}`,
        502
      );
    }
    throw new MidtransServiceError('Gagal memeriksa status pembayaran Midtrans.', 502);
  }
}

export async function cancelMidtransTransaction(orderId: string): Promise<void> {
  if (!isMidtransConfigured()) return;

  const { apiOrigin } = getMidtransOrigins();
  try {
    await axios.post(
      `${apiOrigin}/v2/${encodeURIComponent(orderId)}/cancel`,
      {},
      {
        headers: {
          Authorization: getAuthHeader(),
          Accept: 'application/json',
        },
        timeout: 10000,
      }
    );
    logger.info({ orderId }, 'Midtrans transaction cancelled');
  } catch (error) {
    // Abaikan jika transaksi belum pernah diinisiasi user di Snap (404) atau sudah final (412)
    if (axios.isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 412)) {
      return;
    }
    logger.warn(
      { orderId, error: error instanceof Error ? error.message : error },
      'Best-effort Midtrans transaction cancel failed'
    );
  }
}

export function verifyMidtransSignature(payload: {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key?: string;
}): boolean {
  if (!config.midtrans.serverKey || !payload.signature_key) {
    return false;
  }

  const raw = `${payload.order_id}${payload.status_code}${payload.gross_amount}${config.midtrans.serverKey}`;
  const expected = crypto.createHash('sha512').update(raw).digest('hex');

  const bufExpected = Buffer.from(expected, 'utf8');
  const bufActual = Buffer.from(String(payload.signature_key).trim().toLowerCase(), 'utf8');
  if (bufExpected.length !== bufActual.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufExpected, bufActual);
}

export function mapMidtransStatusToInvoiceStatus(
  transactionStatus: string,
  fraudStatus?: string
): MappedInvoicePaymentStatus | null {
  const status = String(transactionStatus || '').toLowerCase();
  const fraud = String(fraudStatus || '').toLowerCase();

  switch (status) {
    case 'settlement':
      return 'paid';
    case 'capture':
      if (fraud === 'challenge') return 'pending';
      if (fraud === 'deny') return 'failed';
      return 'paid';
    case 'pending':
      return 'pending';
    case 'expire':
      return 'expired';
    case 'cancel':
    case 'deny':
      return 'failed';
    case 'refund':
    case 'partial_refund':
      return 'refunded';
    default:
      return null;
  }
}

export function extractMidtransPaymentDetails(
  payload: Partial<MidtransNotificationPayload> | null | undefined
): ExtractedPaymentDetails {
  if (!payload) {
    return {
      va_bank: null,
      va_number: null,
      biller_code: null,
      qr_string: null,
      qr_url: null,
      expiry_time: null,
    };
  }

  let vaBank: string | null = null;
  let vaNumber: string | null = null;
  let billerCode: string | null = null;

  if (Array.isArray(payload.va_numbers) && payload.va_numbers.length > 0) {
    vaBank = String(payload.va_numbers[0].bank || '').toUpperCase() || null;
    vaNumber = payload.va_numbers[0].va_number || null;
  } else if (payload.permata_va_number) {
    vaBank = 'PERMATA';
    vaNumber = payload.permata_va_number;
  } else if (payload.bill_key) {
    vaBank = 'MANDIRI';
    vaNumber = payload.bill_key;
    billerCode = payload.biller_code || null;
  }

  let qrUrl: string | null = null;
  if (Array.isArray(payload.actions)) {
    const qrAction = payload.actions.find(
      (a) => a.name === 'generate-qr-code-v2' || a.name === 'generate-qr-code'
    );
    if (qrAction?.url) {
      qrUrl = qrAction.url;
    }
  }

  return {
    va_bank: vaBank,
    va_number: vaNumber,
    biller_code: billerCode,
    qr_string: payload.qr_string || null,
    qr_url: qrUrl,
    expiry_time: payload.expiry_time || null,
  };
}

export async function chargeMidtransCoreTransaction(
  input: MidtransCoreChargeInput
): Promise<MidtransNotificationPayload> {
  if (!isMidtransConfigured()) {
    throw new MidtransServiceError(
      'Payment gateway Midtrans belum dikonfigurasi (MIDTRANS_SERVER_KEY / MIDTRANS_CLIENT_KEY kosong).',
      503
    );
  }

  const { apiOrigin } = getMidtransOrigins();
  const grossAmount = Math.round(input.grossAmount);
  const unitPrice = Math.round(input.item.price);
  const expiryMinutes = Math.max(15, Math.min(10080, Math.floor(input.expiryMinutes ?? 1440)));

  const coreItemDetails: Array<{ id: string; price: number; quantity: number; name: string }> = [
    {
      id: input.item.id.slice(0, 50),
      price: unitPrice,
      quantity: input.item.quantity,
      name: truncateItemName(input.item.name),
    },
  ];
  const coreDiscountAmt = input.discount ? Math.round(input.discount.amount) : 0;
  if (input.discount && coreDiscountAmt > 0) {
    coreItemDetails.push({
      id: `VOUCHER-${input.discount.code}`.slice(0, 50),
      price: -coreDiscountAmt,
      quantity: 1,
      name: truncateItemName(`Diskon Voucher ${input.discount.code}`),
    });
  }

  const body: Record<string, unknown> = {
    transaction_details: {
      order_id: input.orderId,
      gross_amount: grossAmount,
    },
    item_details: coreItemDetails,
    customer_details: {
      first_name: input.customer.name.trim().slice(0, 100) || 'Customer',
      ...(input.customer.email ? { email: input.customer.email.trim() } : {}),
      ...(input.customer.phone ? { phone: input.customer.phone.trim() } : {}),
    },
    custom_expiry: {
      expiry_duration: expiryMinutes,
      unit: 'minute',
    },
  };

  switch (input.channel) {
    case 'qris':
      body.payment_type = 'qris';
      body.qris = { acquirer: 'gopay' };
      break;
    case 'va_bca':
      body.payment_type = 'bank_transfer';
      body.bank_transfer = { bank: 'bca' };
      break;
    case 'va_bni':
      body.payment_type = 'bank_transfer';
      body.bank_transfer = { bank: 'bni' };
      break;
    case 'va_bri':
      body.payment_type = 'bank_transfer';
      body.bank_transfer = { bank: 'bri' };
      break;
    case 'va_permata':
      body.payment_type = 'permata';
      break;
    case 'va_mandiri':
      body.payment_type = 'echannel';
      body.echannel = {
        bill_info1: 'Payment:',
        bill_info2: truncateItemName(input.item.name),
      };
      break;
  }

  try {
    const response = await axios.post(`${apiOrigin}/v2/charge`, body, {
      headers: getTransactionHeaders(),
      timeout: 15000,
    });

    const data = response.data as MidtransNotificationPayload & { status_code?: string };
    const code = Number(data?.status_code || 0);
    if (code >= 400) {
      throw new MidtransServiceError(
        `Midtrans menolak permintaan metode pembayaran (${data.status_code}): ${data.status_message || 'Metode tidak aktif di akun Midtrans Anda.'}`,
        400
      );
    }

    return data;
  } catch (error) {
    if (error instanceof MidtransServiceError) {
      throw error;
    }
    if (axios.isAxiosError(error)) {
      const apiMsg =
        (error.response?.data as { status_message?: string } | undefined)?.status_message ||
        error.message;
      logger.error(
        { channel: input.channel, orderId: input.orderId, status: error.response?.status, apiMsg },
        'Midtrans Core API charge failed'
      );
      throw new MidtransServiceError(`Gagal membuat pembayaran ${input.channel}: ${apiMsg}`, 502);
    }
    throw new MidtransServiceError('Gagal terhubung ke Midtrans Core API.', 502);
  }
}
