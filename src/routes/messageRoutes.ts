import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { MessageController } from '../controllers/messageController.js';
import { requireWriteRole } from '../services/dashboardAuth.js';

const uploadDir = path.resolve('./uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 30 * 1024 * 1024 }, // Limit 30 MB
});

const router = Router();

router.post('/send-text', requireWriteRole, MessageController.sendText);
router.post('/send-media', requireWriteRole, upload.single('file'), MessageController.sendMedia);
router.post('/send-location', requireWriteRole, MessageController.sendLocation);
router.post('/broadcast', requireWriteRole, MessageController.broadcast);
router.get('/queue-status', MessageController.getQueueStatus);
router.get('/history', MessageController.getHistory);

export default router;
