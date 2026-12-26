import { Router } from 'express';
import sessionRoutes from './sessionRoutes.js';
import messageRoutes from './messageRoutes.js';
import apiKeyRoutes from './apiKeyRoutes.js';
import userRoutes from './userRoutes.js';
import contactRoutes from './contactRoutes.js';
import contactGroupRoutes from './contactGroupRoutes.js';
import monitoringRoutes from './monitoringRoutes.js';
import reportRoutes from './reportRoutes.js';
import chatRoutes from './chatRoutes.js';
import tarifRoutes from './tarifRoutes.js';
import subscriptionRoutes from './subscriptionRoutes.js';
import invoiceRoutes from './invoiceRoutes.js';
import voucherRoutes from './voucherRoutes.js';
import { whatsAppCore } from '../core/baileys.js';

const router = Router();

router.get('/health', (req, res) => {
  const summary = whatsAppCore.getSummary();
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    whatsapp: {
      connected: summary.connectedCount > 0,
      status: summary.status,
      connectedSessions: summary.connectedCount,
      totalLoadedSessions: summary.totalLoaded,
    },
  });
});

router.use('/session', sessionRoutes);
router.use('/messages', messageRoutes);
router.use('/api-keys', apiKeyRoutes);
router.use('/users', userRoutes);
router.use('/contacts', contactRoutes);
router.use('/contact-groups', contactGroupRoutes);
router.use('/monitoring', monitoringRoutes);
router.use('/reports', reportRoutes);
router.use('/chat', chatRoutes);
router.use('/tarif', tarifRoutes);
router.use('/subscriptions', subscriptionRoutes);
router.use('/invoices', invoiceRoutes);
router.use('/vouchers', voucherRoutes);

export default router;
