import { Router, type Request } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { isAdminRole, requireWriteRole } from '../services/dashboardAuth.js';
import {
  PAYMENT_CHANNELS,
  getMidtransPublicConfig,
  type PaymentChannel,
} from '../services/midtransService.js';
import {
  INVOICE_STATUSES,
  changeInvoicePaymentMethod,
  getInvoiceById,
  getInvoicePaymentInfo,
  getSubscriptionDetail,
  listInvoices,
  syncInvoiceWithMidtrans,
  type InvoiceStatus,
  type SubscriptionActor,
} from '../services/subscriptionService.js';
import { getUserById } from '../services/userService.js';
import { generateInvoicePdfBuffer } from '../services/invoicePdfService.js';

const router = Router();

const invIdSchema = z
  .string()
  .regex(/^inv_[a-f0-9]{16}$/, 'Format ID invoice tidak valid.');

const subIdSchema = z
  .string()
  .regex(/^sub_[a-f0-9]{16}$/, 'Format ID langganan tidak valid.');

function buildActor(req: Request): SubscriptionActor {
  const userId = resolveRequestUserId(req);
  const role = req.dashboardUser?.role;
  return {
    id: userId,
    name: req.dashboardUser?.name || req.dashboardUser?.username || 'User',
    username: req.dashboardUser?.username || userId,
    email: req.dashboardUser?.email ?? null,
    isAdmin: isAdminRole(role),
    isSuperAdmin: role === 'super_admin',
  };
}

router.get('/', async (req, res) => {
  const actor = buildActor(req);
  const scope = req.query.scope === 'all' && actor.isAdmin ? 'all' : 'mine';
  const subscriptionId =
    typeof req.query.subscription_id === 'string' && req.query.subscription_id.trim()
      ? subIdSchema.parse(req.query.subscription_id.trim())
      : undefined;
  const statusRaw = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const status = statusRaw
    ? (z.enum(INVOICE_STATUSES).parse(statusRaw) as InvoiceStatus)
    : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;

  const items = await listInvoices({
    userId: actor.id,
    isAdmin: actor.isAdmin,
    scope,
    subscriptionId,
    status,
    search,
  });

  res.json({
    success: true,
    data: items,
    meta: {
      total: items.length,
      scope,
      can_write: req.dashboardUser?.role !== 'viewer',
      can_view_all: actor.isAdmin,
    },
  });
});

const paymentMethodSchema = z.object({
  channel: z.enum(PAYMENT_CHANNELS, {
    message: 'Metode pembayaran tidak didukung.',
  }),
});

router.get('/:id', async (req, res) => {
  const actor = buildActor(req);
  const id = invIdSchema.parse(String(req.params.id));
  const invoice = await getInvoiceById(id, {
    userId: actor.id,
    isAdmin: actor.isAdmin,
  });

  let subscription = null;
  try {
    const subDetail = await getSubscriptionDetail(invoice.subscription_id, {
      userId: actor.id,
      isAdmin: actor.isAdmin,
    });
    subscription = {
      id: subDetail.id,
      nama_langganan: subDetail.nama_langganan,
      status: subDetail.status,
      start_periode: subDetail.start_periode,
      end_periode: subDetail.end_periode,
      notify_phone: subDetail.notify_phone,
    };
  } catch {
    subscription = null;
  }

  let customerName = actor.name;
  let customerEmail: string | null = actor.email;
  if (invoice.user_id !== actor.id && invoice.user_id !== 'super_admin') {
    try {
      const owner = await getUserById(invoice.user_id);
      customerName = owner.name || owner.username || owner.email;
      customerEmail = owner.email;
    } catch {
      customerName = invoice.user_id;
      customerEmail = null;
    }
  }

  let qrDataUrl: string | null = null;
  if (invoice.midtrans?.qr_string) {
    try {
      qrDataUrl = await QRCode.toDataURL(invoice.midtrans.qr_string, {
        width: 320,
        margin: 1,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      });
    } catch {
      qrDataUrl = null;
    }
  }

  res.json({
    success: true,
    data: {
      invoice,
      subscription,
      customer: {
        name: customerName,
        email: customerEmail,
        user_id: invoice.user_id,
      },
      qr_data_url: qrDataUrl,
      midtrans: getMidtransPublicConfig(),
      can_write:
        req.dashboardUser?.role !== 'viewer' &&
        (actor.isSuperAdmin || invoice.user_id === actor.id),
    },
  });
});

router.post('/:id/payment-method', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const id = invIdSchema.parse(String(req.params.id));
  const payload = paymentMethodSchema.parse(req.body);
  const result = await changeInvoicePaymentMethod(id, payload.channel as PaymentChannel, actor);

  let qrDataUrl: string | null = null;
  if (result.invoice.midtrans?.qr_string) {
    try {
      qrDataUrl = await QRCode.toDataURL(result.invoice.midtrans.qr_string, {
        width: 320,
        margin: 1,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      });
    } catch {
      qrDataUrl = null;
    }
  }

  res.json({
    success: true,
    message: 'Metode pembayaran berhasil diperbarui.',
    data: {
      ...result,
      qr_data_url: qrDataUrl,
    },
  });
});

router.get('/:id/pdf', async (req, res) => {
  const actor = buildActor(req);
  const id = invIdSchema.parse(String(req.params.id));
  const invoice = await getInvoiceById(id, {
    userId: actor.id,
    isAdmin: actor.isAdmin,
  });

  let subscription = null;
  try {
    subscription = await getSubscriptionDetail(invoice.subscription_id, {
      userId: actor.id,
      isAdmin: actor.isAdmin,
    });
  } catch {
    subscription = null;
  }

  let customerName = actor.name;
  let customerEmail: string | null = actor.email;
  if (invoice.user_id !== actor.id && invoice.user_id !== 'super_admin') {
    try {
      const owner = await getUserById(invoice.user_id);
      customerName = owner.name || owner.username || owner.email;
      customerEmail = owner.email;
    } catch {
      customerName = invoice.user_id;
      customerEmail = null;
    }
  }

  const pdfBuffer = await generateInvoicePdfBuffer({
    invoice,
    subscription,
    customer: {
      name: customerName,
      email: customerEmail,
      userId: invoice.user_id,
    },
  });

  const safeFilename = `${invoice.invoice_number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf`;
  const isDownload = req.query.download === '1' || req.query.download === 'true';

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${isDownload ? 'attachment' : 'inline'}; filename="${safeFilename}"`
  );
  res.setHeader('Cache-Control', 'no-store');
  res.send(pdfBuffer);
});

router.post('/:id/pay', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const id = invIdSchema.parse(String(req.params.id));
  const result = await getInvoicePaymentInfo(id, actor);

  res.json({
    success: true,
    data: result,
  });
});

router.post('/:id/sync', requireWriteRole, async (req, res) => {
  const actor = buildActor(req);
  const id = invIdSchema.parse(String(req.params.id));
  const result = await syncInvoiceWithMidtrans(id, actor);

  res.json({
    success: true,
    message: result.activated
      ? 'Pembayaran terkonfirmasi lunas! Langganan otomatis aktif.'
      : result.midtrans_found
        ? `Status invoice saat ini: ${result.invoice.status}.`
        : 'Transaksi belum dipilih/dimulai di Midtrans. Silakan klik Bayar Sekarang.',
    data: result,
  });
});

export default router;
