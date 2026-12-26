import { Router } from 'express';
import { z } from 'zod';
import { handleMidtransWebhook } from '../services/subscriptionService.js';
import { logger } from '../utils/logger.js';

const router = Router();

const midtransWebhookSchema = z.object({
  order_id: z.string().min(1),
  status_code: z.union([z.string(), z.number()]).transform((val) => String(val)),
  gross_amount: z.union([z.string(), z.number()]).transform((val) => String(val)),
  signature_key: z.string().min(1),
  transaction_id: z.string().optional(),
  transaction_status: z.string().min(1),
  fraud_status: z.string().optional(),
  payment_type: z.string().optional(),
  settlement_time: z.string().optional(),
  transaction_time: z.string().optional(),
  status_message: z.string().optional(),
});

router.post('/', async (req, res) => {
  const payload = midtransWebhookSchema.parse(req.body);
  logger.info(
    {
      orderId: payload.order_id,
      transactionStatus: payload.transaction_status,
      paymentType: payload.payment_type ?? null,
      statusCode: payload.status_code,
    },
    'Received Midtrans payment webhook'
  );
  const result = await handleMidtransWebhook(payload);

  res.status(200).json({
    success: true,
    message: result.activated
      ? 'Webhook diproses dan langganan diaktifkan.'
      : 'Webhook diproses.',
    data: {
      invoice_id: result.invoice.id,
      invoice_status: result.invoice.status,
      subscription_id: result.subscription?.id ?? null,
      subscription_status: result.subscription?.status ?? null,
      activated: result.activated,
    },
  });
});

export default router;
