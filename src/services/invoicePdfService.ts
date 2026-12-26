import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { config } from '../config/env.js';
import type { InvoiceRecord, SubscriptionRecord } from './subscriptionService.js';

export interface InvoicePdfInput {
  invoice: InvoiceRecord;
  subscription: SubscriptionRecord | null;
  customer: {
    name: string;
    email?: string | null;
    userId: string;
  };
}

function formatRp(amount: number): string {
  return `Rp${Math.round(Number(amount || 0)).toLocaleString('id-ID')}`;
}

function formatDateId(iso: string | null | undefined, withTime = true): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      dateStyle: 'medium',
      ...(withTime ? { timeStyle: 'short' } : {}),
      timeZone: config.reports.timezone || 'Asia/Jakarta',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatLimit(val: number | null | undefined): string {
  if (val === null || val === undefined) return 'Unlimited';
  return Number(val).toLocaleString('id-ID');
}

function getStatusStyle(status: InvoiceRecord['status']): {
  label: string;
  bg: string;
  text: string;
  border: string;
} {
  switch (status) {
    case 'paid':
      return { label: 'LUNAS', bg: '#DCFCE7', text: '#166534', border: '#86EFAC' };
    case 'unpaid':
      return { label: 'BELUM BAYAR', bg: '#FEF3C7', text: '#92400E', border: '#FCD34D' };
    case 'pending':
      return { label: 'MENUNGGU TRANSFER', bg: '#DBEAFE', text: '#1E40AF', border: '#93C5FD' };
    case 'expired':
      return { label: 'KADALUARSA', bg: '#FEE2E2', text: '#991B1B', border: '#FCA5A5' };
    case 'failed':
      return { label: 'GAGAL', bg: '#FEE2E2', text: '#991B1B', border: '#FCA5A5' };
    case 'cancelled':
      return { label: 'DIBATALKAN', bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
    case 'refunded':
      return { label: 'REFUND', bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
    default:
      return { label: String(status).toUpperCase(), bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
  }
}

function formatPaymentMethod(invoice: InvoiceRecord): string {
  if (invoice.total_amount === 0) return 'Gratis (Rp0)';
  const pt = invoice.midtrans?.payment_type;
  if (!pt) return 'Midtrans Snap';
  const map: Record<string, string> = {
    bank_transfer: 'Transfer Bank (VA)',
    echannel: 'Mandiri Bill (VA)',
    permata: 'Permata VA',
    qris: 'QRIS',
    gopay: 'GoPay',
    shopeepay: 'ShopeePay',
    credit_card: 'Kartu Kredit / Debit',
    cstore: 'Minimarket (Alfamart / Indomaret)',
    akulaku: 'Akulaku',
  };
  return map[pt.toLowerCase()] || pt.replace(/_/g, ' ').toUpperCase();
}

export async function generateInvoicePdfBuffer(input: InvoicePdfInput): Promise<Buffer> {
  const { invoice, subscription, customer } = input;
  const isPayable =
    (invoice.status === 'unpaid' || invoice.status === 'pending') &&
    Date.parse(invoice.due_at) > Date.now() &&
    Boolean(invoice.midtrans?.snap_redirect_url);

  const verifyUrl = `${config.subscription.appBaseUrl}/subscriptions/${encodeURIComponent(
    invoice.subscription_id
  )}?invoice=${encodeURIComponent(invoice.id)}`;

  const qrTarget = isPayable && invoice.midtrans?.snap_redirect_url
    ? invoice.midtrans.snap_redirect_url
    : verifyUrl;

  const qrPngBuffer = await QRCode.toBuffer(qrTarget, {
    type: 'png',
    width: 320,
    margin: 1,
    color: {
      dark: '#0F172A',
      light: '#FFFFFF',
    },
    errorCorrectionLevel: 'M',
  });

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      autoFirstPage: true,
      info: {
        Title: `Invoice ${invoice.invoice_number}`,
        Author: 'TSI WhatsApp Gateway',
        Subject: `Invoice Langganan ${subscription?.nama_langganan || invoice.subscription_id}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width; // 595.28
    const margin = 44;
    const contentW = pageW - margin * 2; // 507.28

    // 1. HEADER BAND (Full-bleed dark slate + emerald accent)
    doc.rect(0, 0, pageW, 108).fill('#0F172A');
    doc.rect(0, 108, pageW, 3.5).fill('#10B981');

    // Brand Logo Badge
    doc.roundedRect(margin, 28, 40, 40, 9).fill('#10B981');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(15)
      .text('WA', margin, 41, { width: 40, align: 'center' });

    // Brand Title
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(16)
      .text('TSI WhatsApp Gateway', margin + 52, 29);
    doc
      .fillColor('#94A3B8')
      .font('Helvetica')
      .fontSize(9.5)
      .text('Official Subscription Invoice & Billing Receipt', margin + 52, 50);
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text(config.subscription.appBaseUrl, margin + 52, 64);

    // Right Header: INVOICE & Number
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(24)
      .text('INVOICE', margin, 26, { width: contentW, align: 'right' });
    doc
      .fillColor('#6EE7B7')
      .font('Courier-Bold')
      .fontSize(10.5)
      .text(invoice.invoice_number, margin, 56, { width: contentW, align: 'right' });
    doc
      .fillColor('#94A3B8')
      .font('Helvetica')
      .fontSize(8.5)
      .text(
        invoice.type === 'renewal' ? 'Tagihan Perpanjangan Langganan' : 'Tagihan Aktivasi Langganan',
        margin,
        72,
        { width: contentW, align: 'right' }
      );

    // 2. METADATA TWO-COLUMN CARDS
    const cardY = 128;
    const cardH = 122;
    const gap = 14;
    const leftW = 242;
    const rightW = contentW - leftW - gap;
    const rightX = margin + leftW + gap;

    // Left card: Ditagihkan Kepada
    doc
      .roundedRect(margin, cardY, leftW, cardH, 8)
      .fillAndStroke('#F8FAFC', '#E2E8F0');

    doc
      .fillColor('#64748B')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text('DITAGIHKAN KEPADA', margin + 14, cardY + 13);

    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(12)
      .text(customer.name || 'Pelanggan', margin + 14, cardY + 29, {
        width: leftW - 28,
        ellipsis: true,
      });

    let leftCurY = cardY + 47;
    if (customer.email) {
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(8.5)
        .text(customer.email, margin + 14, leftCurY, { width: leftW - 28, ellipsis: true });
      leftCurY += 14;
    }

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text('Langganan:', margin + 14, leftCurY + 4);
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(subscription?.nama_langganan || invoice.subscription_id, margin + 14, leftCurY + 16, {
        width: leftW - 28,
        ellipsis: true,
      });

    if (subscription?.notify_phone) {
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(8)
        .text(`WA Notifikasi: ${subscription.notify_phone}`, margin + 14, leftCurY + 32, {
          width: leftW - 28,
        });
    }

    // Right card: Detail Tagihan + Status Pill
    doc
      .roundedRect(rightX, cardY, rightW, cardH, 8)
      .fillAndStroke('#F8FAFC', '#E2E8F0');

    doc
      .fillColor('#64748B')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text('DETAIL TAGIHAN', rightX + 14, cardY + 13);

    // Status Pill
    const st = getStatusStyle(invoice.status);
    doc.font('Helvetica-Bold').fontSize(7.5);
    const pillTextW = doc.widthOfString(st.label);
    const pillW = pillTextW + 16;
    const pillX = rightX + rightW - 14 - pillW;
    doc.roundedRect(pillX, cardY + 9, pillW, 18, 9).fillAndStroke(st.bg, st.border);
    doc
      .fillColor(st.text)
      .font('Helvetica-Bold')
      .fontSize(7.5)
      .text(st.label, pillX, cardY + 14.5, { width: pillW, align: 'center' });

    const detailRows: Array<[string, string]> = [
      ['Tanggal Terbit', formatDateId(invoice.issued_at, true)],
      invoice.paid_at
        ? ['Tanggal Lunas', formatDateId(invoice.paid_at, true)]
        : ['Batas Pembayaran', formatDateId(invoice.due_at, true)],
      ['Metode Bayar', formatPaymentMethod(invoice)],
      ['Referensi', invoice.midtrans?.transaction_id || invoice.midtrans?.order_id || invoice.id],
    ];

    let rowY = cardY + 36;
    for (const [label, val] of detailRows) {
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(8.5)
        .text(label, rightX + 14, rowY, { width: 88 });
      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(val, rightX + 104, rowY, {
          width: rightW - 118,
          align: 'right',
          ellipsis: true,
        });
      rowY += 19;
    }

    // 3. ITEMIZED TABLE
    const tableY = 270;
    const headerH = 28;
    doc.roundedRect(margin, tableY, contentW, headerH, 6).fill('#0F172A');

    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5);
    doc.text('DESKRIPSI LAYANAN', margin + 12, tableY + 10, { width: 230 });
    doc.text('QTY', margin + 250, tableY + 10, { width: 70, align: 'right' });
    doc.text('HARGA SATUAN', margin + 325, tableY + 10, { width: 85, align: 'right' });
    doc.text('SUBTOTAL', margin + 415, tableY + 10, { width: 80, align: 'right' });

    const itemY = tableY + headerH;
    const itemH = 74;
    doc.rect(margin, itemY, contentW, itemH).fill('#FFFFFF');
    doc
      .moveTo(margin, itemY + itemH)
      .lineTo(margin + contentW, itemY + itemH)
      .strokeColor('#E2E8F0')
      .lineWidth(1)
      .stroke();

    const snap = invoice.tarif_snapshot;
    const isYearly = snap.billed === 'yearly';
    const unitLabel = isYearly ? 'tahun' : 'bulan';
    const typeLabel =
      invoice.type === 'trial'
        ? 'Free Trial'
        : invoice.type === 'renewal'
          ? 'Perpanjangan'
          : 'Langganan Baru';

    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .text(`${typeLabel} — Paket ${snap.name}`, margin + 12, itemY + 12, { width: 235 });

    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(8.5)
      .text(
        `Langganan: ${subscription?.nama_langganan || '-'} (${isYearly ? 'Tahunan' : 'Bulanan'})`,
        margin + 12,
        itemY + 29,
        { width: 235 }
      );

    if (invoice.applied_start_periode && invoice.applied_end_periode) {
      doc
        .fillColor('#059669')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(
          `Periode: ${formatDateId(invoice.applied_start_periode, false)} s/d ${formatDateId(
            invoice.applied_end_periode,
            false
          )}`,
          margin + 12,
          itemY + 45,
          { width: 235 }
        );
    } else {
      const lim = snap.limits || {
        max_sessions: null,
        max_messages_per_month: null,
        max_api_keys: null,
        allow_broadcast: true,
      };
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(8)
        .text(
          `Kuota: ${formatLimit(lim.max_sessions)} Sesi · ${formatLimit(
            lim.max_messages_per_month
          )} Pesan/bln · Broadcast: ${lim.allow_broadcast === false ? 'Tidak' : 'Ya'}`,
          margin + 12,
          itemY + 45,
          { width: 235 }
        );
    }

    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text(`${invoice.qty} ${unitLabel}`, margin + 250, itemY + 24, {
        width: 70,
        align: 'right',
      });
    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(9.5)
      .text(formatRp(invoice.unit_price), margin + 325, itemY + 24, {
        width: 85,
        align: 'right',
      });
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(formatRp(invoice.subtotal), margin + 415, itemY + 24, {
        width: 80,
        align: 'right',
      });

    // 4. TOTALS SUMMARY (Right-aligned)
    const sumY = itemY + itemH + 16;
    const sumX = margin + contentW - 236;
    const sumW = 236;
    let curSumY = sumY;

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(9)
      .text('Subtotal', sumX + 10, curSumY);
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(formatRp(invoice.subtotal), sumX, curSumY, { width: sumW - 10, align: 'right' });
    curSumY += 18;

    if (invoice.discount_amount && invoice.discount_amount > 0) {
      const vLabel = invoice.voucher_code ? `Diskon (${invoice.voucher_code})` : 'Diskon Voucher';
      doc
        .fillColor('#059669')
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(vLabel, sumX + 10, curSumY, { width: 135, ellipsis: true });
      doc
        .fillColor('#059669')
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(`-${formatRp(invoice.discount_amount)}`, sumX, curSumY, {
          width: sumW - 10,
          align: 'right',
        });
      curSumY += 18;
    }

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(9)
      .text('Pajak (PPN)', sumX + 10, curSumY);
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(formatRp(invoice.tax_amount), sumX, curSumY, { width: sumW - 10, align: 'right' });

    const totalBoxY = curSumY + 20;
    doc
      .roundedRect(sumX, totalBoxY, sumW, 36, 7)
      .fillAndStroke('#ECFDF5', '#A7F3D0');
    doc
      .fillColor('#065F46')
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .text('TOTAL TAGIHAN', sumX + 12, totalBoxY + 13);
    doc
      .fillColor('#047857')
      .font('Helvetica-Bold')
      .fontSize(13.5)
      .text(formatRp(invoice.total_amount), sumX, totalBoxY + 10.5, {
        width: sumW - 12,
        align: 'right',
      });

    // 5. QR CODE VERIFICATION / PAYMENT PANEL
    const qrPanelY = totalBoxY + 58;
    const qrPanelH = 136;
    doc
      .roundedRect(margin, qrPanelY, contentW, qrPanelH, 10)
      .fillAndStroke('#F8FAFC', '#E2E8F0');

    // White QR Frame
    const qrFrameX = margin + 14;
    const qrFrameY = qrPanelY + 13;
    const qrFrameSize = 110;
    doc
      .roundedRect(qrFrameX, qrFrameY, qrFrameSize, qrFrameSize, 6)
      .fillAndStroke('#FFFFFF', '#CBD5E1');
    doc.image(qrPngBuffer, qrFrameX + 5, qrFrameY + 5, {
      width: qrFrameSize - 10,
      height: qrFrameSize - 10,
    });

    const qrTextX = qrFrameX + qrFrameSize + 18;
    const qrTextW = contentW - (qrFrameSize + 46);

    const qrHeading = isPayable
      ? 'Scan QR Code untuk Pembayaran'
      : invoice.status === 'paid'
        ? 'QR Code Verifikasi Pembayaran Lunas'
        : 'QR Code Referensi & Detail Langganan';

    const qrDesc = isPayable
      ? 'Pindai QR Code di samping menggunakan kamera ponsel untuk langsung membuka halaman pembayaran Midtrans (Virtual Account, QRIS, E-Wallet, atau Kartu). Langganan akan aktif otomatis segera setelah pembayaran terkonfirmasi.'
      : invoice.status === 'paid'
        ? 'Invoice ini telah terkonfirmasi LUNAS melalui sistem pembayaran resmi. Pindai QR Code di samping untuk melihat halaman detail langganan dan memverifikasi riwayat transaksi secara langsung.'
        : 'Pindai QR Code di samping untuk membuka halaman detail langganan Anda di dashboard atau menerbitkan invoice baru bila diperlukan.';

    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(qrHeading, qrTextX, qrPanelY + 18, { width: qrTextW });

    doc
      .fillColor('#475569')
      .font('Helvetica')
      .fontSize(8.5)
      .text(qrDesc, qrTextX, qrPanelY + 36, { width: qrTextW, lineGap: 2.5 });

    // Ref box inside QR panel
    const refBoxY = qrPanelY + 90;
    doc
      .roundedRect(qrTextX, refBoxY, qrTextW, 30, 5)
      .fill('#EEF2F7');
    doc
      .fillColor('#334155')
      .font('Courier')
      .fontSize(7.5)
      .text(`INV: ${invoice.invoice_number}  |  STATUS: ${st.label}`, qrTextX + 8, refBoxY + 6, {
        width: qrTextW - 16,
        ellipsis: true,
      });
    doc
      .fillColor('#64748B')
      .font('Courier')
      .fontSize(7)
      .text(qrTarget, qrTextX + 8, refBoxY + 17, {
        width: qrTextW - 16,
        ellipsis: true,
      });

    // 6. NOTES & FOOTER
    const notesY = qrPanelY + qrPanelH + 22;
    doc
      .fillColor('#64748B')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text('CATATAN PENTING', margin, notesY);
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text(
        '• Invoice ini diterbitkan secara elektronik oleh TSI WhatsApp Gateway dan sah tanpa memerlukan tanda tangan basah.\n' +
          '• Simpan dokumen PDF ini sebagai bukti transaksi resmi Anda.',
        margin,
        notesY + 13,
        { width: contentW, lineGap: 2.5 }
      );

    const footerY = doc.page.height - 54;
    doc
      .moveTo(margin, footerY)
      .lineTo(margin + contentW, footerY)
      .strokeColor('#E2E8F0')
      .lineWidth(1)
      .stroke();

    doc
      .fillColor('#94A3B8')
      .font('Helvetica')
      .fontSize(7.5)
      .text('TSI WhatsApp Gateway · Automated Billing System', margin, footerY + 12, {
        lineBreak: false,
      });

    doc
      .fillColor('#94A3B8')
      .font('Helvetica')
      .fontSize(7.5)
      .text(`Dicetak pada ${formatDateId(new Date().toISOString(), true)}`, margin, footerY + 12, {
        width: contentW,
        align: 'right',
        lineBreak: false,
      });

    doc.end();
  });
}
