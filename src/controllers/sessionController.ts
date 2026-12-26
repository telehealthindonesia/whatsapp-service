import { Request, Response, NextFunction } from 'express';
import { whatsAppCore } from '../core/baileys.js';
import { resolveRequestUserId } from '../middlewares/auth.js';
import { cleanPhoneNumber } from '../utils/phone.js';
import { assertActiveSubscriptionForSession } from '../services/quotaService.js';
import { z } from 'zod';

export class SessionController {
  public static async getStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      const session = await whatsAppCore.ensureInitialized(ownerUserId);
      const state = session.getState();

      res.json({
        success: true,
        data: {
          userId: ownerUserId,
          status: state.status,
          isReady: session.isReady(),
          user: state.user,
          lastConnectedAt: state.lastConnectedAt,
          hasQrCode: state.qrCode !== null,
          pairingCode: state.pairingCode,
          lastDisconnect: state.lastDisconnect,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async getQrCode(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      await assertActiveSubscriptionForSession(ownerUserId);
      const session = await whatsAppCore.ensureInitialized(ownerUserId);
      const state = session.getState();

      if (state.status === 'connected') {
        res.json({
          success: false,
          message: 'WhatsApp Anda sudah terhubung. QR Code tidak diperlukan.',
        });
        return;
      }

      if (!state.qrCode) {
        res.json({
          success: false,
          message: 'QR Code belum siap. Tunggu beberapa detik atau klik Restart Socket.',
        });
        return;
      }

      if (req.query.format === 'image' && state.qrCodeDataUrl) {
        const base64Data = state.qrCodeDataUrl.replace(/^data:image\/png;base64,/, '');
        const imgBuffer = Buffer.from(base64Data, 'base64');
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': imgBuffer.length,
        });
        res.end(imgBuffer);
        return;
      }

      res.json({
        success: true,
        data: {
          userId: ownerUserId,
          qrCode: state.qrCode,
          qrCodeDataUrl: state.qrCodeDataUrl,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async requestPairingCode(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      await assertActiveSubscriptionForSession(ownerUserId);
      const schema = z.object({
        phoneNumber: z.string().min(8, 'Phone number must be at least 8 digits'),
      });

      const { phoneNumber } = schema.parse(req.body);
      const cleaned = cleanPhoneNumber(phoneNumber);

      const code = await whatsAppCore.requestPairingCode(ownerUserId, cleaned);

      res.json({
        success: true,
        message: 'Pairing code generated successfully',
        data: {
          userId: ownerUserId,
          phoneNumber: cleaned,
          pairingCode: code,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  public static async restart(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      await assertActiveSubscriptionForSession(ownerUserId);
      await whatsAppCore.restart(ownerUserId);
      res.json({
        success: true,
        message: 'Sesi WhatsApp Anda sedang dimulai ulang. Silakan cek QR Code atau status sebentar lagi.',
      });
    } catch (error) {
      next(error);
    }
  }

  public static async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const ownerUserId = resolveRequestUserId(req);
      await whatsAppCore.logout(ownerUserId);
      res.json({
        success: true,
        message: 'Sesi WhatsApp Anda berhasil logout dan kredensial dihapus.',
      });
    } catch (error) {
      next(error);
    }
  }
}
