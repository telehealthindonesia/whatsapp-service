import { Router } from 'express';
import { SessionController } from '../controllers/sessionController.js';
import { requireWriteRole } from '../services/dashboardAuth.js';

const router = Router();

router.get('/status', SessionController.getStatus);
router.get('/qr', SessionController.getQrCode);
router.post('/pairing-code', requireWriteRole, SessionController.requestPairingCode);
router.post('/restart', requireWriteRole, SessionController.restart);
router.delete('/logout', requireWriteRole, SessionController.logout);

export default router;
