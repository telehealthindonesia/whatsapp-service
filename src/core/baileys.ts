import {
  makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
  type WASocket,
  type WAMessage,
  type AnyMessageContent,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import fs from 'fs';
import path from 'path';
import { Boom } from '@hapi/boom';
import { config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { sendWebhook } from '../services/webhook.js';
import { saveInboundMessage, updateMessageAckStatus } from '../services/firebaseDb.js';

export type ConnectionState = 'disconnected' | 'connecting' | 'qr_ready' | 'connected';

export interface WhatsAppSessionState {
  userId: string;
  status: ConnectionState;
  qrCode: string | null;
  qrCodeDataUrl: string | null;
  user: { id: string; name?: string } | null;
  lastConnectedAt: string | null;
}

type ConnectionListener = (userId: string, status: ConnectionState) => void;

function sanitizeSessionDirName(userId: string): string {
  return userId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

class WhatsAppSessionInstance {
  public readonly userId: string;
  private readonly sessionDir: string;
  private readonly onStatusChange: (status: ConnectionState) => void;

  private sock: WASocket | null = null;
  private state: WhatsAppSessionState;
  private isInitializing = false;
  private isLoggingOut = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private maxReconnectDelay = 30000;

  constructor(userId: string, sessionDir: string, onStatusChange: (status: ConnectionState) => void) {
    this.userId = userId;
    this.sessionDir = sessionDir;
    this.onStatusChange = onStatusChange;
    this.state = {
      userId,
      status: 'disconnected',
      qrCode: null,
      qrCodeDataUrl: null,
      user: null,
      lastConnectedAt: null,
    };
  }

  private setStatus(status: ConnectionState): void {
    if (this.state.status === status) return;
    this.state.status = status;
    this.onStatusChange(status);
  }

  public getState(): WhatsAppSessionState {
    return { ...this.state };
  }

  public getSocket(): WASocket | null {
    return this.sock;
  }

  public isReady(): boolean {
    return this.state.status === 'connected' && this.sock !== null;
  }

  public hasCredentials(): boolean {
    return fs.existsSync(path.join(this.sessionDir, 'creds.json'));
  }

  public async init(pairingNumber?: string): Promise<void> {
    if (this.isInitializing) {
      logger.debug({ userId: this.userId }, 'WhatsApp session is already initializing...');
      return;
    }

    if (this.sock && (this.state.status === 'connected' || this.state.status === 'qr_ready')) {
      return;
    }

    this.isInitializing = true;
    this.setStatus('connecting');

    try {
      if (!fs.existsSync(this.sessionDir)) {
        fs.mkdirSync(this.sessionDir, { recursive: true });
      }

      const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
      const { version, isLatest } = await fetchLatestBaileysVersion();
      logger.info({ userId: this.userId, version, isLatest }, 'Initializing user WhatsApp session');

      this.sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        printQRInTerminal: false,
        logger,
        browser: Browsers.macOS('Desktop'),
        generateHighQualityLinkPreview: true,
        syncFullHistory: false,
      });

      this.sock.ev.on('creds.update', saveCreds);

      this.sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.setStatus('qr_ready');
          this.state.qrCode = qr;
          try {
            this.state.qrCodeDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
          } catch (err) {
            logger.error({ err, userId: this.userId }, 'Failed to generate QR data URL');
          }
          logger.info({ userId: this.userId }, 'QR Code generated for user session.');

          void sendWebhook(
            {
              event: 'connection.status',
              timestamp: Date.now(),
              data: { userId: this.userId, status: 'qr_ready' },
            },
            this.userId
          );
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
          const shouldReconnect =
            statusCode !== DisconnectReason.loggedOut && !this.isLoggingOut;

          this.setStatus('disconnected');
          this.state.user = null;
          this.state.qrCode = null;
          this.state.qrCodeDataUrl = null;
          this.sock = null;

          logger.warn({ userId: this.userId, statusCode, shouldReconnect }, 'User WhatsApp connection closed');

          void sendWebhook(
            {
              event: 'connection.status',
              timestamp: Date.now(),
              data: { userId: this.userId, status: 'disconnected', reason: statusCode },
            },
            this.userId
          );

          if (shouldReconnect && this.hasCredentials()) {
            this.scheduleReconnect();
          } else if (statusCode === DisconnectReason.loggedOut) {
            logger.warn({ userId: this.userId }, 'User session logged out. Clearing credentials directory...');
            try {
              this.clearSession();
            } catch (err) {
              logger.error({ err, userId: this.userId }, 'Failed to clear user session credentials');
            }
          }
        } else if (connection === 'open') {
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
          }
          this.reconnectAttempts = 0;
          this.state.qrCode = null;
          this.state.qrCodeDataUrl = null;
          this.state.lastConnectedAt = new Date().toISOString();

          const user = this.sock?.user;
          this.state.user = user ? { id: user.id, name: user.name } : null;
          this.setStatus('connected');

          logger.info({ userId: this.userId, waUser: this.state.user }, 'User WhatsApp connection established!');

          void sendWebhook(
            {
              event: 'connection.status',
              timestamp: Date.now(),
              data: { userId: this.userId, status: 'connected', user: this.state.user },
            },
            this.userId
          );
        }
      });

      if (pairingNumber && !this.sock.authState.creds.registered) {
        setTimeout(async () => {
          try {
            const code = await this.sock?.requestPairingCode(pairingNumber);
            logger.info({ userId: this.userId, pairingNumber, code }, 'Pairing code generated');
          } catch (err: any) {
            logger.error({ userId: this.userId, error: err.message }, 'Failed to request pairing code');
          }
        }, 3000);
      }

      this.sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
          if (!msg.key.fromMe) {
            this.handleIncomingMessage(msg);
          }
        }
      });

      this.sock.ev.on('messages.update', async (messageUpdates) => {
        for (const update of messageUpdates) {
          void updateMessageAckStatus(update.key?.id, update.update?.status);
          void sendWebhook(
            {
              event: 'message.status',
              timestamp: Date.now(),
              data: { userId: this.userId, ...update },
            },
            this.userId
          );
        }
      });
    } catch (error: any) {
      this.setStatus('disconnected');
      logger.error({ userId: this.userId, error: error.message }, 'Error during user WhatsApp initialization');
      if (this.hasCredentials()) {
        this.scheduleReconnect();
      }
    } finally {
      this.isInitializing = false;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.isLoggingOut) {
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectAttempts * 2000, this.maxReconnectDelay);
    logger.info({ userId: this.userId, attempt: this.reconnectAttempts, delay }, 'Scheduling user WhatsApp reconnect...');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.init();
    }, delay);
  }

  public async requestPairingCode(phoneNumber: string): Promise<string> {
    if (this.state.status === 'connected') {
      throw new Error('WhatsApp Anda sudah terhubung.');
    }

    if (!this.sock) {
      await this.init();
      // Tunggu singkat agar socket siap menerima requestPairingCode
      const deadline = Date.now() + 5000;
      while (!this.sock && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    if (!this.sock) {
      throw new Error('Socket WhatsApp belum siap. Silakan coba beberapa detik lagi.');
    }

    return await this.sock.requestPairingCode(phoneNumber);
  }

  public async restart(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch (err) {
        logger.warn({ err, userId: this.userId }, 'Error ending socket during restart');
      }
    }

    this.sock = null;
    this.setStatus('disconnected');
    await this.init();
  }

  public async logout(): Promise<void> {
    this.isLoggingOut = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    const wasConnected = this.state.status === 'connected';
    const socket = this.sock;
    this.sock = null;

    if (socket) {
      if (wasConnected) {
        try {
          await Promise.race([
            socket.logout(),
            new Promise((resolve) => setTimeout(resolve, 4000)),
          ]);
        } catch (err) {
          logger.warn({ err, userId: this.userId }, 'Error during user WhatsApp logout');
        }
      }
      try {
        socket.end(undefined);
      } catch {
        // ignore socket close errors
      }
    }

    this.isInitializing = false;
    this.setStatus('disconnected');
    this.state.qrCode = null;
    this.state.qrCodeDataUrl = null;
    this.state.user = null;
    try {
      this.clearSession();
    } finally {
      this.isLoggingOut = false;
    }
    void this.init();
  }

  public clearSession(): void {
    if (fs.existsSync(this.sessionDir)) {
      fs.rmSync(this.sessionDir, { recursive: true, force: true });
      logger.info({ userId: this.userId }, 'User WhatsApp session credentials cleared.');
    }
  }

  private handleIncomingMessage(msg: WAMessage): void {
    const sender = msg.key.remoteJid;
    const pushName = msg.pushName || '';
    const messageContent = msg.message;

    if (!messageContent) return;

    const text =
      messageContent.conversation ||
      messageContent.extendedTextMessage?.text ||
      messageContent.imageMessage?.caption ||
      messageContent.videoMessage?.caption ||
      messageContent.documentMessage?.caption ||
      '';

    const messageType = Object.keys(messageContent)[0];

    logger.info({ userId: this.userId, sender, pushName, messageType }, 'Incoming message received');

    if (sender) {
      void saveInboundMessage({
        userId: this.userId,
        waMessageId: msg.key.id ?? null,
        remoteJid: sender,
        pushName,
        isGroup: sender.endsWith('@g.us'),
        type: messageType || 'unknown',
        content: text || null,
      });
    }

    void sendWebhook(
      {
        event: 'message.received',
        timestamp: Date.now(),
        data: {
          userId: this.userId,
          id: msg.key.id,
          from: sender,
          pushName,
          isGroup: sender?.endsWith('@g.us') || false,
          type: messageType,
          text,
          raw: msg,
        },
      },
      this.userId
    );
  }

  public async sendRawMessage(jid: string, content: AnyMessageContent, options?: { delayMs?: number }) {
    if (!this.sock || !this.isReady()) {
      throw new Error('WhatsApp milik akun Anda belum terhubung. Silakan pairing nomor WhatsApp terlebih dahulu.');
    }

    if (config.antiBan.enableTypingSimulation) {
      try {
        await this.sock.presenceSubscribe(jid);
        await this.sock.sendPresenceUpdate('composing', jid);
      } catch (err) {
        logger.debug({ err, userId: this.userId }, 'Failed to send typing presence update');
      }
    }

    const waitTime =
      options?.delayMs ??
      Math.floor(
        Math.random() * (config.antiBan.maxDelayMs - config.antiBan.minDelayMs + 1) +
          config.antiBan.minDelayMs
      );

    await new Promise((resolve) => setTimeout(resolve, waitTime));

    if (config.antiBan.enableTypingSimulation) {
      try {
        await this.sock.sendPresenceUpdate('paused', jid);
      } catch {
        // ignore
      }
    }

    return await this.sock.sendMessage(jid, content);
  }
}

class WhatsAppSessionManager {
  private readonly sessions = new Map<string, WhatsAppSessionInstance>();
  private readonly connectionListeners = new Set<ConnectionListener>();
  private readonly usersSessionsRoot = path.join(config.sessionDir, 'users');

  public onConnectionChange(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  private notifyListeners(userId: string, status: ConnectionState): void {
    for (const listener of this.connectionListeners) {
      try {
        listener(userId, status);
      } catch (err) {
        logger.error({ err, userId }, 'Connection state listener error');
      }
    }
  }

  private getSessionDir(userId: string): string {
    return path.join(this.usersSessionsRoot, sanitizeSessionDirName(userId));
  }

  private migrateLegacyRootSession(): void {
    const legacyCreds = path.join(config.sessionDir, 'creds.json');
    if (!fs.existsSync(legacyCreds)) {
      return;
    }

    const targetDir = this.getSessionDir('super_admin');
    if (fs.existsSync(path.join(targetDir, 'creds.json'))) {
      return;
    }

    fs.mkdirSync(targetDir, { recursive: true });
    for (const entry of fs.readdirSync(config.sessionDir)) {
      if (entry === 'users' || entry === 'dashboard-auth.json' || entry.startsWith('firebase-')) {
        continue;
      }
      const src = path.join(config.sessionDir, entry);
      const dest = path.join(targetDir, entry);
      try {
        fs.renameSync(src, dest);
      } catch (err) {
        logger.warn({ err, entry }, 'Failed to migrate legacy session file');
      }
    }
    logger.info({ targetDir }, 'Migrated legacy root WhatsApp session to super_admin user session');
  }

  public getOrCreateSession(userId: string): WhatsAppSessionInstance {
    let instance = this.sessions.get(userId);
    if (!instance) {
      const sessionDir = this.getSessionDir(userId);
      instance = new WhatsAppSessionInstance(userId, sessionDir, (status) => {
        this.notifyListeners(userId, status);
      });
      this.sessions.set(userId, instance);
    }
    return instance;
  }

  public async initAll(): Promise<void> {
    if (!fs.existsSync(this.usersSessionsRoot)) {
      fs.mkdirSync(this.usersSessionsRoot, { recursive: true });
    }

    this.migrateLegacyRootSession();

    const dirs = fs.readdirSync(this.usersSessionsRoot, { withFileTypes: true });
    const initTasks: Promise<void>[] = [];

    for (const dirent of dirs) {
      if (!dirent.isDirectory()) continue;
      const userId = dirent.name;
      const credsPath = path.join(this.usersSessionsRoot, userId, 'creds.json');
      if (!fs.existsSync(credsPath)) continue;

      const session = this.getOrCreateSession(userId);
      initTasks.push(session.init());
    }

    if (initTasks.length > 0) {
      logger.info({ count: initTasks.length }, 'Restoring paired user WhatsApp sessions...');
      await Promise.allSettled(initTasks);
    } else {
      logger.info('No paired user WhatsApp sessions found yet. Sessions will initialize on demand.');
    }
  }

  public async ensureInitialized(userId: string): Promise<WhatsAppSessionInstance> {
    const session = this.getOrCreateSession(userId);
    if (session.getState().status === 'disconnected') {
      void session.init();
    }
    return session;
  }

  public getState(userId: string): WhatsAppSessionState {
    return this.getOrCreateSession(userId).getState();
  }

  public isReady(userId: string): boolean {
    const session = this.sessions.get(userId);
    return session ? session.isReady() : false;
  }

  public hasAnyReadySession(): boolean {
    for (const session of this.sessions.values()) {
      if (session.isReady()) return true;
    }
    return false;
  }

  public getSummary(): { connectedCount: number; totalLoaded: number; status: ConnectionState } {
    let connectedCount = 0;
    for (const session of this.sessions.values()) {
      if (session.isReady()) connectedCount++;
    }
    return {
      connectedCount,
      totalLoaded: this.sessions.size,
      status: connectedCount > 0 ? 'connected' : 'disconnected',
    };
  }

  public listAllSessions(): Array<{
    userId: string;
    status: ConnectionState;
    isReady: boolean;
    waUser: { id: string; name?: string } | null;
    lastConnectedAt: string | null;
    hasCredentials: boolean;
  }> {
    const items: Array<{
      userId: string;
      status: ConnectionState;
      isReady: boolean;
      waUser: { id: string; name?: string } | null;
      lastConnectedAt: string | null;
      hasCredentials: boolean;
    }> = [];

    for (const [userId, session] of this.sessions.entries()) {
      const state = session.getState();
      items.push({
        userId,
        status: state.status,
        isReady: session.isReady(),
        waUser: state.user,
        lastConnectedAt: state.lastConnectedAt,
        hasCredentials: session.hasCredentials(),
      });
    }

    return items;
  }

  public async requestPairingCode(userId: string, phoneNumber: string): Promise<string> {
    const session = this.getOrCreateSession(userId);
    return await session.requestPairingCode(phoneNumber);
  }

  public async restart(userId: string): Promise<void> {
    const session = this.getOrCreateSession(userId);
    await session.restart();
  }

  public async logout(userId: string): Promise<void> {
    const session = this.getOrCreateSession(userId);
    await session.logout();
  }

  public async sendRawMessage(
    userId: string,
    jid: string,
    content: AnyMessageContent,
    options?: { delayMs?: number }
  ) {
    const session = this.sessions.get(userId);
    if (!session || !session.isReady()) {
      throw new Error(
        'WhatsApp milik akun Anda belum terhubung/dipairing. Silakan pairing nomor WhatsApp Anda terlebih dahulu.'
      );
    }
    return await session.sendRawMessage(jid, content, options);
  }
}

export const whatsAppCore = new WhatsAppSessionManager();
