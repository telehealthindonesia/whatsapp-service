import {
  makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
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
import { cleanPhoneNumber } from '../utils/phone.js';
import { sendWebhook } from '../services/webhook.js';
import {
  saveDeviceOutboundMessage,
  saveInboundMessage,
  updateMessageAckStatus,
  type StoredMessageChatType,
} from '../services/firebaseDb.js';

export type ConnectionState = 'disconnected' | 'connecting' | 'qr_ready' | 'connected';

export class WhatsAppDuplicatePhoneError extends Error {
  public readonly statusCode = 409;
  public readonly details: Record<string, unknown>;

  constructor(phoneNumber: string, customMessage?: string) {
    super(
      customMessage ||
        `Nomor WhatsApp ${phoneNumber} sudah terhubung/dipairing pada sesi lain. Logout sesi tersebut terlebih dahulu jika ingin memindahkan nomor ini.`
    );
    this.name = 'WhatsAppDuplicatePhoneError';
    this.details = {
      code: 'PHONE_ALREADY_PAIRED',
      phoneNumber,
    };
  }
}

export function extractPhoneFromJid(jid?: string | null): string | null {
  if (!jid || typeof jid !== 'string') return null;
  const localPart = jid.split('@')[0]?.split(':')[0] || '';
  const digits = localPart.replace(/\D/g, '');
  if (digits.length < 8) return null;
  return cleanPhoneNumber(digits);
}

function readRegisteredPhoneFromCredsFile(credsPath: string): string | null {
  try {
    if (!fs.existsSync(credsPath)) return null;
    const raw = fs.readFileSync(credsPath, 'utf-8');
    const parsed = JSON.parse(raw) as {
      registered?: boolean;
      me?: { id?: string };
    };
    if (parsed.registered === false) return null;
    return extractPhoneFromJid(parsed.me?.id);
  } catch {
    return null;
  }
}

export interface WhatsAppSessionState {
  userId: string;
  status: ConnectionState;
  qrCode: string | null;
  qrCodeDataUrl: string | null;
  pairingCode: string | null;
  user: { id: string; name?: string } | null;
  lastConnectedAt: string | null;
  lastDisconnect: { statusCode: number | null; message: string; at: string } | null;
}

type ConnectionListener = (userId: string, status: ConnectionState) => void;
type PairedPhoneListener = (
  sessionKey: string,
  phoneNumber: string | null,
  waName: string | null
) => void;

const PENDING_PAIRING_TTL_MS = 2 * 60 * 1000;

function sanitizeSessionDirName(userId: string): string {
  return userId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

interface CachedWaVersion {
  version: [number, number, number] | undefined;
  source: string;
  fetchedAt: number;
}

let cachedWaVersion: CachedWaVersion | null = null;
let inFlightWaVersionFetch: Promise<CachedWaVersion> | null = null;

async function getCachedWaVersion(): Promise<CachedWaVersion> {
  const now = Date.now();
  if (
    cachedWaVersion &&
    cachedWaVersion.version &&
    now - cachedWaVersion.fetchedAt < config.baileys.versionCacheTtlMs
  ) {
    return cachedWaVersion;
  }

  if (inFlightWaVersionFetch) {
    return inFlightWaVersionFetch;
  }

  inFlightWaVersionFetch = (async (): Promise<CachedWaVersion> => {
    try {
      const waWeb = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(5000) });
      if (waWeb.isLatest && waWeb.version) {
        const entry: CachedWaVersion = {
          version: waWeb.version,
          source: 'wa-web',
          fetchedAt: Date.now(),
        };
        cachedWaVersion = entry;
        logger.info({ version: entry.version, source: entry.source }, 'Cached latest WA Web version');
        return entry;
      }

      const latest = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(5000) });
      const entry: CachedWaVersion = {
        version: latest.version,
        source: 'baileys-github',
        fetchedAt: Date.now(),
      };
      cachedWaVersion = entry;
      logger.info(
        { version: entry.version, source: entry.source, isLatest: latest.isLatest },
        'Cached latest Baileys WA version'
      );
      return entry;
    } catch (verErr: any) {
      logger.warn(
        { error: verErr?.message },
        'Failed to fetch latest WA version, falling back to cached or Baileys default'
      );
      if (cachedWaVersion?.version) {
        return cachedWaVersion;
      }
      return { version: undefined, source: 'baileys-default', fetchedAt: Date.now() };
    } finally {
      inFlightWaVersionFetch = null;
    }
  })();

  return inFlightWaVersionFetch;
}

const IGNORED_MESSAGE_KEYS = new Set([
  'messageContextInfo',
  'senderKeyDistributionMessage',
  'protocolMessage',
]);

function unwrapMessageContent(rawMessage: WAMessage['message']): WAMessage['message'] | null {
  let current = rawMessage ?? null;
  for (let depth = 0; depth < 5 && current; depth++) {
    const next =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.viewOnceMessageV2Extension?.message ??
      current.documentWithCaptionMessage?.message ??
      current.editedMessage?.message ??
      null;
    if (!next) break;
    current = next;
  }
  return current;
}

function normalizeMessageType(rawType: string): string {
  switch (rawType) {
    case 'conversation':
    case 'extendedTextMessage':
      return 'text';
    case 'imageMessage':
      return 'image';
    case 'videoMessage':
      return 'video';
    case 'audioMessage':
      return 'audio';
    case 'documentMessage':
      return 'document';
    case 'stickerMessage':
      return 'sticker';
    case 'locationMessage':
    case 'liveLocationMessage':
      return 'location';
    case 'contactMessage':
    case 'contactsArrayMessage':
      return 'contact';
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3':
      return 'poll';
    case 'reactionMessage':
      return 'reaction';
    default:
      return rawType;
  }
}

function extractMessageDetails(
  rawMessage: WAMessage['message']
): { type: string; rawType: string; text: string; filename: string | null } | null {
  const unwrapped = unwrapMessageContent(rawMessage);
  if (!unwrapped) return null;

  const contentKeys = Object.keys(unwrapped).filter((k) => !IGNORED_MESSAGE_KEYS.has(k));
  if (contentKeys.length === 0) {
    return null;
  }

  const rawType = contentKeys[0];
  const type = normalizeMessageType(rawType);
  const filename = unwrapped.documentMessage?.fileName ?? null;

  let text =
    unwrapped.conversation ||
    unwrapped.extendedTextMessage?.text ||
    unwrapped.imageMessage?.caption ||
    unwrapped.videoMessage?.caption ||
    unwrapped.documentMessage?.caption ||
    '';

  if (!text) {
    if (unwrapped.locationMessage) {
      const loc = unwrapped.locationMessage;
      const coords =
        loc.degreesLatitude != null && loc.degreesLongitude != null
          ? `${loc.degreesLatitude}, ${loc.degreesLongitude}`
          : '';
      text = [loc.name, loc.address, coords].filter(Boolean).join(' · ') || '[Lokasi]';
    } else if (unwrapped.liveLocationMessage) {
      const loc = unwrapped.liveLocationMessage;
      const coords =
        loc.degreesLatitude != null && loc.degreesLongitude != null
          ? `${loc.degreesLatitude}, ${loc.degreesLongitude}`
          : '';
      text = loc.caption || (coords ? `[Live Location: ${coords}]` : '[Live Location]');
    } else if (unwrapped.contactMessage) {
      text = `[Kontak: ${unwrapped.contactMessage.displayName || 'Tanpa Nama'}]`;
    } else if (unwrapped.contactsArrayMessage) {
      const count = unwrapped.contactsArrayMessage.contacts?.length || 0;
      text = `[${count || ''} Kontak]`.trim();
    } else if (
      unwrapped.pollCreationMessage ||
      unwrapped.pollCreationMessageV2 ||
      unwrapped.pollCreationMessageV3
    ) {
      const poll =
        unwrapped.pollCreationMessage ||
        unwrapped.pollCreationMessageV2 ||
        unwrapped.pollCreationMessageV3;
      text = `[Poll: ${poll?.name || 'Tanpa Judul'}]`;
    } else if (unwrapped.reactionMessage) {
      const emoji = unwrapped.reactionMessage.text;
      text = emoji ? `[Reaksi: ${emoji}]` : '[Reaksi dihapus]';
    } else if (unwrapped.stickerMessage) {
      text = '[Stiker]';
    } else if (unwrapped.audioMessage) {
      text = unwrapped.audioMessage.ptt ? '[Voice Note]' : '[Audio]';
    } else if (unwrapped.documentMessage) {
      text = filename ? `[Dokumen: ${filename}]` : '[Dokumen]';
    } else if (unwrapped.imageMessage) {
      text = '[Gambar]';
    } else if (unwrapped.videoMessage) {
      text = '[Video]';
    }
  }

  return { type, rawType, text, filename };
}

function extractMessageTimestampMs(rawTimestamp: WAMessage['messageTimestamp']): number | null {
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
    return rawTimestamp > 1e12 ? rawTimestamp : rawTimestamp * 1000;
  }
  if (rawTimestamp && typeof rawTimestamp === 'object' && 'toNumber' in rawTimestamp) {
    const num = (rawTimestamp as { toNumber: () => number }).toNumber();
    if (Number.isFinite(num)) {
      return num > 1e12 ? num : num * 1000;
    }
  }
  return null;
}

class WhatsAppSessionInstance {
  public readonly userId: string;
  private readonly sessionDir: string;
  private readonly onStatusChange: (status: ConnectionState) => void;
  private readonly onPairedPhoneChange: (phoneNumber: string | null, waName: string | null) => void;
  private readonly resolveOwnerUserId: () => string;
  private readonly findConflictingSession: (phoneNumber: string, currentSessionKey: string) => string | null;

  private sock: WASocket | null = null;
  private state: WhatsAppSessionState;
  private isInitializing = false;
  private isLoggingOut = false;
  private isSuppressingReconnect = false;
  private isPairingInProgress = false;
  private pendingPairingPhone: { phone: string; expiresAt: number } | null = null;
  private pairingReadyResolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  private reconnectAttempts = 0;
  private badSessionAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private maxReconnectDelay = 30000;
  private pendingSaveCreds: Promise<void> = Promise.resolve();
  private readonly recentApiSentIds = new Map<string, number>();
  private readonly chatNameCache = new Map<string, { name: string | null; expiresAt: number }>();

  constructor(
    userId: string,
    sessionDir: string,
    onStatusChange: (status: ConnectionState) => void,
    resolveOwnerUserId?: () => string,
    findConflictingSession?: (phoneNumber: string, currentSessionKey: string) => string | null,
    onPairedPhoneChange?: (phoneNumber: string | null, waName: string | null) => void
  ) {
    this.userId = userId;
    this.sessionDir = sessionDir;
    this.onStatusChange = onStatusChange;
    this.resolveOwnerUserId = resolveOwnerUserId ?? (() => userId);
    this.findConflictingSession = findConflictingSession ?? (() => null);
    this.onPairedPhoneChange = onPairedPhoneChange ?? (() => {});
    this.state = {
      userId,
      status: 'disconnected',
      qrCode: null,
      qrCodeDataUrl: null,
      pairingCode: null,
      user: null,
      lastConnectedAt: null,
      lastDisconnect: null,
    };
  }

  private resolvePairingReady(): void {
    const waiters = this.pairingReadyResolvers.splice(0);
    for (const w of waiters) {
      w.resolve();
    }
  }

  private rejectPairingReady(err: Error): void {
    const waiters = this.pairingReadyResolvers.splice(0);
    for (const w of waiters) {
      w.reject(err);
    }
  }

  public isBusyOrScheduled(): boolean {
    return (
      this.isInitializing ||
      this.isLoggingOut ||
      this.isPairingInProgress ||
      this.reconnectTimer !== undefined
    );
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

  public getPairedPhoneNumber(): string | null {
    const activePhone = extractPhoneFromJid(this.state.user?.id);
    if (activePhone) return activePhone;
    return readRegisteredPhoneFromCredsFile(path.join(this.sessionDir, 'creds.json'));
  }

  public getPendingPairingPhone(): string | null {
    if (!this.pendingPairingPhone) return null;
    if (Date.now() >= this.pendingPairingPhone.expiresAt) {
      this.pendingPairingPhone = null;
      return null;
    }
    return this.pendingPairingPhone.phone;
  }

  public setPendingPairingPhone(phoneNumber: string | null): void {
    if (!phoneNumber) {
      this.pendingPairingPhone = null;
      return;
    }
    const cleaned = cleanPhoneNumber(phoneNumber);
    this.pendingPairingPhone = cleaned
      ? { phone: cleaned, expiresAt: Date.now() + PENDING_PAIRING_TTL_MS }
      : null;
  }

  public isDuplicateRejected(): boolean {
    return this.state.status === 'disconnected' && this.state.lastDisconnect?.statusCode === 409;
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
      const { version, source } = await getCachedWaVersion();
      logger.info({ userId: this.userId, version, source }, 'Initializing user WhatsApp session');

      const socket = makeWASocket({
        ...(version ? { version } : {}),
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        printQRInTerminal: false,
        logger,
        browser: Browsers.macOS('Chrome'),
        generateHighQualityLinkPreview: true,
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
      });

      this.sock = socket;
      socket.ev.on('creds.update', () => {
        this.pendingSaveCreds = this.pendingSaveCreds
          .then(() => saveCreds())
          .catch((err) => {
            logger.error({ err, userId: this.userId }, 'Failed to save WhatsApp creds');
          });
      });

      socket.ev.on('connection.update', async (update) => {
        // Abaikan event dari socket lama yang sudah diganti
        if (this.sock !== socket) return;

        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.setStatus('qr_ready');
          this.state.qrCode = qr;
          try {
            this.state.qrCodeDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
          } catch (err) {
            logger.error({ err, userId: this.userId }, 'Failed to generate QR data URL');
          }
          // Handshake WebSocket + server WA sudah terbuka dan siap menerima requestPairingCode
          this.resolvePairingReady();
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
          const boomErr = lastDisconnect?.error as Boom | undefined;
          const statusCode = boomErr?.output?.statusCode;
          const errorMessage = boomErr?.message || 'Unknown disconnect reason';
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isBadSession = statusCode === DisconnectReason.badSession;

          const shouldReconnect =
            !isLoggedOut && !this.isLoggingOut && !this.isSuppressingReconnect;

          // Pastikan creds.json selesai ditulis ke disk sebelum reconnect (wajib pada kode 515 setelah pairing)
          await this.pendingSaveCreds;
          if (isRestartRequired && shouldReconnect) {
            try {
              await saveCreds();
            } catch (err) {
              logger.error({ err, userId: this.userId }, 'Failed to flush creds on restartRequired (515)');
            }
          }

          this.state.user = null;
          this.state.qrCode = null;
          this.state.qrCodeDataUrl = null;
          this.state.lastDisconnect = {
            statusCode: typeof statusCode === 'number' ? statusCode : null,
            message: errorMessage,
            at: new Date().toISOString(),
          };
          if (!isRestartRequired) {
            this.state.pairingCode = null;
            this.setPendingPairingPhone(null);
          }
          this.sock = null;

          // Pada 515 (restartRequired) saat pairing, status tetap 'connecting' karena ini langkah normal WhatsApp
          this.setStatus(isRestartRequired && shouldReconnect ? 'connecting' : 'disconnected');

          this.rejectPairingReady(
            new Error(`Koneksi WhatsApp terputus saat pairing (kode ${statusCode ?? 'unknown'}: ${errorMessage}).`)
          );

          logger.warn(
            { userId: this.userId, statusCode, errorMessage, shouldReconnect, hasCreds: this.hasCredentials() },
            'User WhatsApp connection closed'
          );

          void sendWebhook(
            {
              event: 'connection.status',
              timestamp: Date.now(),
              data: { userId: this.userId, status: isRestartRequired && shouldReconnect ? 'connecting' : 'disconnected', reason: statusCode },
            },
            this.userId
          );

          if (isLoggedOut) {
            logger.warn({ userId: this.userId, statusCode }, 'Clearing logged-out user session credentials...');
            try {
              this.clearSession();
              this.onPairedPhoneChange(null, null);
            } catch (err) {
              logger.error({ err, userId: this.userId }, 'Failed to clear user session credentials');
            }
          } else if (isBadSession) {
            this.badSessionAttempts++;
            if (this.badSessionAttempts >= 3) {
              logger.warn(
                { userId: this.userId, statusCode, attempts: this.badSessionAttempts },
                'Repeated badSession detected; clearing corrupted user session credentials...'
              );
              this.badSessionAttempts = 0;
              try {
                this.clearSession();
                this.onPairedPhoneChange(null, null);
              } catch (err) {
                logger.error({ err, userId: this.userId }, 'Failed to clear user session credentials');
              }
            } else if (shouldReconnect && this.hasCredentials()) {
              logger.warn(
                { userId: this.userId, statusCode, attempt: this.badSessionAttempts },
                'Transient badSession detected; retrying reconnect before clearing credentials...'
              );
              this.scheduleReconnect();
            }
          } else if (shouldReconnect && (isRestartRequired || this.hasCredentials())) {
            // Pada restartRequired (515) setelah pairing/scan QR, reconnect segera dalam 500ms
            this.scheduleReconnect(isRestartRequired ? 500 : undefined);
          }
        } else if (connection === 'open') {
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
          }

          const user = socket.user;
          const connectedPhone = extractPhoneFromJid(user?.id);
          this.setPendingPairingPhone(null);

          // Validasi global: 1 nomor HP hanya boleh dipairing/aktif di 1 sesi
          if (connectedPhone) {
            const conflictSessionKey = this.findConflictingSession(connectedPhone, this.userId);
            if (conflictSessionKey) {
              logger.warn(
                {
                  userId: this.userId,
                  conflictSessionKey,
                  phoneNumber: connectedPhone,
                },
                'Duplicate WhatsApp phone number detected on connection open; rejecting pairing'
              );

              this.isSuppressingReconnect = true;
              this.isLoggingOut = true;
              this.sock = null;
              this.state.user = null;
              this.state.qrCode = null;
              this.state.qrCodeDataUrl = null;
              this.state.pairingCode = null;
              this.state.lastDisconnect = {
                statusCode: 409,
                message: `Nomor WhatsApp ${connectedPhone} sudah terhubung/dipairing pada sesi lain. Logout sesi tersebut terlebih dahulu jika ingin memindahkan nomor ini.`,
                at: new Date().toISOString(),
              };
              this.setStatus('disconnected');

              void sendWebhook(
                {
                  event: 'connection.status',
                  timestamp: Date.now(),
                  data: {
                    userId: this.userId,
                    status: 'disconnected',
                    reason: 409,
                    code: 'PHONE_ALREADY_PAIRED',
                  },
                },
                this.userId
              );

              try {
                await Promise.race([
                  socket.logout(),
                  new Promise((resolve) => setTimeout(resolve, 4000)),
                ]);
              } catch (logoutErr) {
                logger.warn(
                  { err: logoutErr, userId: this.userId },
                  'Error logging out duplicate WhatsApp pairing'
                );
              }
              try {
                socket.end(undefined);
              } catch {
                // ignore
              }
              try {
                this.clearSession();
              } catch (clearErr) {
                logger.error(
                  { err: clearErr, userId: this.userId },
                  'Failed to clear duplicate session credentials'
                );
              } finally {
                this.isLoggingOut = false;
                this.isSuppressingReconnect = false;
              }
              return;
            }
          }

          this.reconnectAttempts = 0;
          this.badSessionAttempts = 0;
          this.state.qrCode = null;
          this.state.qrCodeDataUrl = null;
          this.state.pairingCode = null;
          this.state.lastDisconnect = null;
          this.state.lastConnectedAt = new Date().toISOString();

          this.state.user = user ? { id: user.id, name: user.name } : null;
          this.setStatus('connected');
          this.onPairedPhoneChange(connectedPhone, user?.name || null);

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

      if (pairingNumber && !socket.authState.creds.registered) {
        setTimeout(async () => {
          try {
            const code = await socket.requestPairingCode(pairingNumber);
            this.state.pairingCode = code;
            logger.info({ userId: this.userId, pairingNumber, code }, 'Pairing code generated');
          } catch (err: any) {
            logger.error({ userId: this.userId, error: err.message }, 'Failed to request pairing code');
          }
        }, 3000);
      }

      socket.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
          if (msg.key.fromMe) {
            await this.handleDeviceOutboundMessage(msg);
          } else {
            await this.handleIncomingMessage(msg);
          }
        }
      });

      socket.ev.on('messages.update', async (messageUpdates) => {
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
      this.state.lastDisconnect = {
        statusCode: null,
        message: error?.message || 'Error during WhatsApp initialization',
        at: new Date().toISOString(),
      };
      logger.error({ userId: this.userId, error: error.message }, 'Error during user WhatsApp initialization');
      if (this.hasCredentials()) {
        this.scheduleReconnect();
      }
    } finally {
      this.isInitializing = false;
    }
  }

  private scheduleReconnect(overrideDelayMs?: number): void {
    if (this.reconnectTimer || this.isLoggingOut || this.isSuppressingReconnect) {
      return;
    }

    this.reconnectAttempts++;
    const baseDelay = Math.min(this.reconnectAttempts * 2000, this.maxReconnectDelay);
    // Tambahkan random jitter agar tidak terjadi thundering herd saat banyak sesi putus bersamaan
    const jitter = Math.floor(Math.random() * 2000);
    const delay = overrideDelayMs ?? baseDelay + jitter;
    logger.info({ userId: this.userId, attempt: this.reconnectAttempts, delay }, 'Scheduling user WhatsApp reconnect...');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.init();
    }, delay);
  }

  private waitForPairingReady(timeoutMs = 20000): Promise<void> {
    if (this.sock && this.state.status === 'qr_ready') {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pairingReadyResolvers.indexOf(entry);
        if (idx >= 0) this.pairingReadyResolvers.splice(idx, 1);
        reject(new Error('Timeout menunggu koneksi server WhatsApp siap untuk pairing. Silakan coba lagi.'));
      }, timeoutMs);

      const entry = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.pairingReadyResolvers.push(entry);
    });
  }

  public async requestPairingCode(phoneNumber: string): Promise<string> {
    if (this.state.status === 'connected') {
      throw new Error('WhatsApp Anda sudah terhubung.');
    }

    if (this.isPairingInProgress) {
      throw new Error('Permintaan kode pairing sedang diproses. Mohon tunggu sebentar.');
    }

    this.isPairingInProgress = true;
    this.setPendingPairingPhone(phoneNumber);
    try {
      // Hentikan timer reconnect & socket lama, lalu bersihkan creds belum-terdaftar yang mungkin basi/korup
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
      }

      this.isSuppressingReconnect = true;
      if (this.sock) {
        try {
          this.sock.end(undefined);
        } catch {
          // ignore
        }
        this.sock = null;
      }
      this.isInitializing = false;
      this.setStatus('disconnected');
      this.state.qrCode = null;
      this.state.qrCodeDataUrl = null;
      this.state.pairingCode = null;
      this.state.lastDisconnect = null;
      this.clearSession();
      this.isSuppressingReconnect = false;

      // Buat socket baru dengan sesi 100% bersih dan tunggu sampai handshake (qr_ready) benar-benar siap
      const readyPromise = this.waitForPairingReady(20000);
      await this.init();
      await readyPromise;

      const activeSocket = this.getSocket();
      if (!activeSocket) {
        throw new Error('Socket WhatsApp belum siap. Silakan coba lagi.');
      }

      const rawCode = await activeSocket.requestPairingCode(phoneNumber);
      const formatted =
        rawCode && rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
      this.state.pairingCode = formatted;
      // Perpanjang TTL lock sejak kode berhasil dibuat
      this.setPendingPairingPhone(phoneNumber);
      logger.info({ userId: this.userId, phoneNumber }, 'WhatsApp pairing code generated successfully');
      return formatted;
    } catch (err) {
      this.setPendingPairingPhone(null);
      throw err;
    } finally {
      this.isSuppressingReconnect = false;
      this.isPairingInProgress = false;
    }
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
    this.state.lastDisconnect = null;
    this.setPendingPairingPhone(null);
    this.setStatus('disconnected');
    await this.init();
  }

  public async shutdown(): Promise<void> {
    this.isSuppressingReconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    // Tunggu penulisan creds.json yang sedang berjalan selesai sebelum menutup socket
    try {
      await Promise.race([
        this.pendingSaveCreds,
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    } catch {
      // ignore
    }

    const socket = this.sock;
    this.sock = null;
    if (socket) {
      try {
        socket.end(undefined);
      } catch (err) {
        logger.debug({ err, userId: this.userId }, 'Error closing WhatsApp socket during shutdown');
      }
    }
    this.setStatus('disconnected');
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
    this.setPendingPairingPhone(null);
    this.setStatus('disconnected');
    this.state.qrCode = null;
    this.state.qrCodeDataUrl = null;
    this.state.pairingCode = null;
    this.state.user = null;
    try {
      this.clearSession();
      this.onPairedPhoneChange(null, null);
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

  private trackApiSentMessageId(waMessageId?: string | null): void {
    if (!waMessageId) return;
    const now = Date.now();
    this.recentApiSentIds.set(waMessageId, now);

    // Bersihkan entri lama (> 5 menit) agar Map tetap kecil
    if (this.recentApiSentIds.size > 200) {
      const cutoff = now - 5 * 60 * 1000;
      for (const [id, ts] of this.recentApiSentIds) {
        if (ts < cutoff) {
          this.recentApiSentIds.delete(id);
        }
      }
    }
  }

  private isRecentlySentViaApi(waMessageId?: string | null): boolean {
    if (!waMessageId) return false;
    const ts = this.recentApiSentIds.get(waMessageId);
    if (!ts) return false;
    if (Date.now() - ts > 5 * 60 * 1000) {
      this.recentApiSentIds.delete(waMessageId);
      return false;
    }
    return true;
  }

  private normalizePnJid(jid: string): string {
    const trimmed = jid.trim();
    if (!trimmed) return trimmed;
    if (trimmed.endsWith('@s.whatsapp.net')) {
      const base = trimmed.split('@')[0]?.split(':')[0];
      if (base) return `${base}@s.whatsapp.net`;
    }
    return trimmed;
  }

  private async resolveJidToPhoneNumber(rawJid: string | null | undefined, altJid?: string | null): Promise<string | null> {
    const trimmedAlt = altJid?.trim();
    if (trimmedAlt && trimmedAlt.endsWith('@s.whatsapp.net')) {
      return this.normalizePnJid(trimmedAlt);
    }

    const trimmed = rawJid?.trim();
    if (!trimmed) return null;

    if (trimmed.endsWith('@s.whatsapp.net')) {
      return this.normalizePnJid(trimmed);
    }

    if (trimmed.endsWith('@lid') || trimmed.endsWith('@hosted.lid')) {
      try {
        const mappedPn = await this.sock?.signalRepository?.lidMapping?.getPNForLID(trimmed);
        if (mappedPn && mappedPn.trim()) {
          const normalized = mappedPn.includes('@')
            ? this.normalizePnJid(mappedPn)
            : `${mappedPn.replace(/\D/g, '')}@s.whatsapp.net`;
          if (normalized && !normalized.startsWith('@')) {
            return normalized;
          }
        }
      } catch (err) {
        logger.debug(
          { userId: this.userId, rawJid: trimmed, error: err instanceof Error ? err.message : err },
          'Failed to resolve PN for LID'
        );
      }
    }

    return trimmed;
  }

  private classifyChatType(jid: string | null | undefined): StoredMessageChatType {
    if (!jid) return 'personal';
    if (jid === 'status@broadcast') return 'status';
    if (jid.endsWith('@broadcast')) return 'broadcast';
    if (jid.endsWith('@newsletter')) return 'channel';
    if (jid.endsWith('@bot')) return 'bot';
    if (jid.endsWith('@g.us')) return 'group';
    return 'personal';
  }

  private async resolveChatName(jid: string, chatType: StoredMessageChatType): Promise<string | null> {
    if (chatType !== 'group' && chatType !== 'channel') return null;

    const now = Date.now();
    const cached = this.chatNameCache.get(jid);
    if (cached && cached.expiresAt > now) {
      return cached.name;
    }

    let resolvedName: string | null = null;
    try {
      if (chatType === 'group' && this.sock) {
        const meta = await this.sock.groupMetadata(jid);
        resolvedName = meta?.subject?.trim() || null;
      } else if (chatType === 'channel' && this.sock) {
        const sockAny = this.sock as unknown as {
          newsletterMetadata?: (type: 'jid' | 'invite', key: string) => Promise<any>;
        };
        if (typeof sockAny.newsletterMetadata === 'function') {
          const meta = await sockAny.newsletterMetadata('jid', jid);
          resolvedName =
            meta?.name?.trim?.() ||
            meta?.thread_metadata?.name?.text?.trim?.() ||
            null;
        }
      }
    } catch (err) {
      logger.debug(
        { userId: this.userId, jid, chatType, error: err instanceof Error ? err.message : err },
        'Failed to resolve chat name metadata'
      );
    }

    if (this.chatNameCache.size >= 500) {
      const oldestKey = this.chatNameCache.keys().next().value;
      if (oldestKey) this.chatNameCache.delete(oldestKey);
    }
    this.chatNameCache.set(jid, {
      name: resolvedName,
      expiresAt: now + (resolvedName ? 15 * 60 * 1000 : 2 * 60 * 1000),
    });

    return resolvedName;
  }

  private async resolvePreferredRemoteJid(key: WAMessage['key']): Promise<string | null> {
    const rawJid = key.remoteJid?.trim() || null;
    if (!rawJid) return null;

    if (
      rawJid.endsWith('@g.us') ||
      rawJid.endsWith('@newsletter') ||
      rawJid.endsWith('@broadcast') ||
      rawJid.endsWith('@bot')
    ) {
      return rawJid;
    }

    return this.resolveJidToPhoneNumber(rawJid, key.remoteJidAlt);
  }

  private extractPhoneFromJid(jid: string | null | undefined): string | null {
    if (!jid) return null;
    const local = jid.split('@')[0]?.split(':')[0]?.trim();
    return local || null;
  }

  private async handleDeviceOutboundMessage(msg: WAMessage): Promise<void> {
    const rawRecipient = msg.key.remoteJid;
    if (!rawRecipient) return;

    const waMessageId = msg.key.id ?? null;
    if (this.isRecentlySentViaApi(waMessageId)) {
      return;
    }

    const details = extractMessageDetails(msg.message);
    if (!details) return;

    const recipient = (await this.resolvePreferredRemoteJid(msg.key)) || rawRecipient;
    const chatType = this.classifyChatType(recipient);
    const isStatus = chatType === 'status';

    const statusPhone = isStatus
      ? this.extractPhoneFromJid(this.state.user?.id) || 'status'
      : undefined;
    const chatName = await this.resolveChatName(recipient, chatType);

    const ownerUserId = this.resolveOwnerUserId();
    logger.info(
      {
        userId: ownerUserId,
        sessionKey: this.userId,
        recipient,
        chatType,
        ...(chatName ? { chatName } : {}),
        ...(recipient !== rawRecipient ? { rawRecipient } : {}),
        messageType: details.type,
        waMessageId,
      },
      'Outbound message from phone/WA Web captured'
    );

    void saveDeviceOutboundMessage({
      userId: ownerUserId,
      waMessageId,
      remoteJid: recipient,
      phone: statusPhone,
      chatName,
      pushName: msg.pushName || (isStatus ? this.state.user?.name || null : null),
      isGroup: chatType === 'group',
      chatType,
      type: details.type,
      content: details.text || null,
      filename: details.filename,
      timestampMs: extractMessageTimestampMs(msg.messageTimestamp),
    });
  }

  private async handleIncomingMessage(msg: WAMessage): Promise<void> {
    const rawSender = msg.key.remoteJid;
    const pushName = msg.pushName || '';
    const details = extractMessageDetails(msg.message);

    if (!details) return;

    const sender = (await this.resolvePreferredRemoteJid(msg.key)) || rawSender;
    const chatType = this.classifyChatType(sender);
    const isStatus = chatType === 'status';
    const isGroup = chatType === 'group';

    let statusAuthorPhone: string | undefined;
    let groupSenderPhone: string | null = null;
    if (isStatus || isGroup) {
      const participantAlt = (msg.key as { participantAlt?: string }).participantAlt;
      const resolvedParticipant = await this.resolveJidToPhoneNumber(msg.key.participant, participantAlt);
      const participantPhone = this.extractPhoneFromJid(resolvedParticipant);
      if (isStatus) {
        statusAuthorPhone = participantPhone || 'status';
      } else if (isGroup) {
        groupSenderPhone = participantPhone;
      }
    }

    const chatName = sender ? await this.resolveChatName(sender, chatType) : null;
    const ownerUserId = this.resolveOwnerUserId();

    logger.info(
      {
        userId: ownerUserId,
        sessionKey: this.userId,
        sender,
        chatType,
        ...(chatName ? { chatName } : {}),
        ...(groupSenderPhone ? { senderPhone: groupSenderPhone } : {}),
        ...(statusAuthorPhone ? { statusAuthorPhone } : {}),
        ...(sender && rawSender && sender !== rawSender ? { rawSender } : {}),
        pushName,
        messageType: details.type,
      },
      'Incoming message received'
    );

    if (sender) {
      void saveInboundMessage({
        userId: ownerUserId,
        waMessageId: msg.key.id ?? null,
        remoteJid: sender,
        phone: statusAuthorPhone,
        chatName,
        senderPhone: groupSenderPhone,
        pushName,
        isGroup,
        chatType,
        type: details.type,
        content: details.text || null,
        filename: details.filename,
      });
    }

    void sendWebhook(
      {
        event: 'message.received',
        timestamp: Date.now(),
        data: {
          userId: ownerUserId,
          sessionId: this.userId,
          id: msg.key.id,
          from: sender,
          chatType,
          ...(chatName ? { chatName } : {}),
          ...(groupSenderPhone ? { senderPhone: groupSenderPhone } : {}),
          ...(statusAuthorPhone ? { statusAuthor: statusAuthorPhone } : {}),
          ...(sender && rawSender && sender !== rawSender ? { rawFrom: rawSender } : {}),
          pushName,
          isGroup,
          type: details.type,
          rawType: details.rawType,
          text: details.text,
          filename: details.filename,
          raw: msg,
        },
      },
      ownerUserId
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

    const sentResult = await this.sock.sendMessage(jid, content);
    this.trackApiSentMessageId(sentResult?.key?.id);
    return sentResult;
  }
}

class WhatsAppSessionManager {
  private readonly sessions = new Map<string, WhatsAppSessionInstance>();
  private readonly sessionOwners = new Map<string, string>();
  private readonly registeredSessionPhones = new Map<string, string>();
  private readonly connectionListeners = new Set<ConnectionListener>();
  private readonly pairedPhoneListeners = new Set<PairedPhoneListener>();
  private readonly usersSessionsRoot = path.join(config.sessionDir, 'users');

  public registerSessionOwner(sessionKey: string, ownerUserId: string): void {
    if (sessionKey && ownerUserId) {
      this.sessionOwners.set(sessionKey, ownerUserId);
    }
  }

  public registerSessionPhone(sessionKey: string, phoneNumber: string | null): void {
    if (!sessionKey) return;
    if (!phoneNumber) {
      this.registeredSessionPhones.delete(sessionKey);
      return;
    }
    const cleaned = cleanPhoneNumber(phoneNumber);
    if (cleaned.length >= 8) {
      this.registeredSessionPhones.set(sessionKey, cleaned);
    } else {
      this.registeredSessionPhones.delete(sessionKey);
    }
  }

  public getSessionOwner(sessionKey: string): string {
    return this.sessionOwners.get(sessionKey) || sessionKey;
  }

  public onConnectionChange(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  public onPairedPhoneChange(listener: PairedPhoneListener): () => void {
    this.pairedPhoneListeners.add(listener);
    return () => this.pairedPhoneListeners.delete(listener);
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

  private notifyPairedPhoneListeners(
    sessionKey: string,
    phoneNumber: string | null,
    waName: string | null
  ): void {
    this.registerSessionPhone(sessionKey, phoneNumber);
    for (const listener of this.pairedPhoneListeners) {
      try {
        listener(sessionKey, phoneNumber, waName);
      } catch (err) {
        logger.error({ err, sessionKey }, 'Paired phone listener error');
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
      instance = new WhatsAppSessionInstance(
        userId,
        sessionDir,
        (status) => {
          this.notifyListeners(userId, status);
        },
        () => this.getSessionOwner(userId),
        (phoneNumber, currentSessionKey) =>
          this.findSessionByPhoneNumber(phoneNumber, currentSessionKey),
        (phoneNumber, waName) => {
          this.notifyPairedPhoneListeners(userId, phoneNumber, waName);
        }
      );
      this.sessions.set(userId, instance);
    }
    return instance;
  }

  /**
   * Cari sesi lain (global lintas user & slot sesi) yang sudah terhubung/dipairing
   * atau sedang dalam proses pairing dengan nomor WhatsApp yang sama.
   * Mengembalikan sessionKey yang konflik, atau null jika aman.
   */
  public findSessionByPhoneNumber(
    phoneNumber: string,
    excludeSessionKey?: string
  ): string | null {
    const target = cleanPhoneNumber(phoneNumber);
    if (!target || target.length < 8) return null;

    const excludeSanitized = excludeSessionKey ? sanitizeSessionDirName(excludeSessionKey) : null;
    const checkedDirs = new Set<string>();

    // 1. Cek seluruh sesi yang sudah dimuat di memori (aktif, creds.json, maupun in-flight pairing)
    for (const [sessionKey, session] of this.sessions.entries()) {
      const dirName = sanitizeSessionDirName(sessionKey);
      checkedDirs.add(dirName);
      if (excludeSessionKey && (sessionKey === excludeSessionKey || dirName === excludeSanitized)) {
        continue;
      }

      const pairedPhone = session.getPairedPhoneNumber();
      if (pairedPhone && pairedPhone === target) {
        return sessionKey;
      }

      const pendingPhone = session.getPendingPairingPhone();
      if (pendingPhone && pendingPhone === target) {
        return sessionKey;
      }
    }

    // 2. Cek nomor yang tercatat di DB sesi (hasil hidrasi dari Firebase RTDB)
    for (const [sessionKey, registeredPhone] of this.registeredSessionPhones.entries()) {
      const dirName = sanitizeSessionDirName(sessionKey);
      if (excludeSessionKey && (sessionKey === excludeSessionKey || dirName === excludeSanitized)) {
        continue;
      }
      if (registeredPhone === target) {
        return sessionKey;
      }
    }

    // 3. Cek folder kredensial sesi lain di disk yang mungkin belum dimuat ke memori
    if (fs.existsSync(this.usersSessionsRoot)) {
      try {
        const dirs = fs.readdirSync(this.usersSessionsRoot, { withFileTypes: true });
        for (const dirent of dirs) {
          if (!dirent.isDirectory()) continue;
          const dirName = dirent.name;
          if (checkedDirs.has(dirName)) continue;
          if (excludeSanitized && dirName === excludeSanitized) continue;

          const credsPath = path.join(this.usersSessionsRoot, dirName, 'creds.json');
          const pairedPhone = readRegisteredPhoneFromCredsFile(credsPath);
          if (pairedPhone && pairedPhone === target) {
            return dirName;
          }
        }
      } catch (err) {
        logger.warn({ err }, 'Failed to scan session directories for duplicate phone check');
      }
    }

    return null;
  }

  public async initAll(): Promise<void> {
    if (!fs.existsSync(this.usersSessionsRoot)) {
      fs.mkdirSync(this.usersSessionsRoot, { recursive: true });
    }

    this.migrateLegacyRootSession();

    const dirs = fs.readdirSync(this.usersSessionsRoot, { withFileTypes: true });
    const sessionsToInit: WhatsAppSessionInstance[] = [];

    for (const dirent of dirs) {
      if (!dirent.isDirectory()) continue;
      const userId = dirent.name;
      const credsPath = path.join(this.usersSessionsRoot, userId, 'creds.json');
      if (!fs.existsSync(credsPath)) continue;

      sessionsToInit.push(this.getOrCreateSession(userId));
    }

    if (sessionsToInit.length === 0) {
      logger.info('No paired user WhatsApp sessions found yet. Sessions will initialize on demand.');
      return;
    }

    // Ambil dan cache versi WA sekali saja sebelum memulai batch inisialisasi
    await getCachedWaVersion();

    const batchSize = config.baileys.initBatchSize;
    const batchDelayMs = config.baileys.initBatchDelayMs;
    const totalBatches = Math.ceil(sessionsToInit.length / batchSize);

    logger.info(
      { totalSessions: sessionsToInit.length, batchSize, batchDelayMs, totalBatches },
      'Restoring paired user WhatsApp sessions in staggered batches...'
    );

    for (let i = 0; i < sessionsToInit.length; i += batchSize) {
      const batch = sessionsToInit.slice(i, i + batchSize);
      const batchNumber = Math.floor(i / batchSize) + 1;

      logger.info(
        { batchNumber, totalBatches, count: batch.length },
        'Initializing WhatsApp session batch'
      );

      await Promise.allSettled(batch.map((session) => session.init()));

      if (i + batchSize < sessionsToInit.length && batchDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
      }
    }

    logger.info(
      { totalSessions: sessionsToInit.length },
      'Finished staggered initialization of paired WhatsApp sessions.'
    );
  }

  public async ensureInitialized(userId: string): Promise<WhatsAppSessionInstance> {
    const session = this.getOrCreateSession(userId);
    if (
      session.getState().status === 'disconnected' &&
      !session.isBusyOrScheduled() &&
      !session.isDuplicateRejected()
    ) {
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
    const cleaned = cleanPhoneNumber(phoneNumber);
    const conflictSessionKey = this.findSessionByPhoneNumber(cleaned, userId);
    if (conflictSessionKey) {
      logger.warn(
        { userId, conflictSessionKey, phoneNumber: cleaned },
        'Rejected pairing code request: phone number already paired on another session'
      );
      throw new WhatsAppDuplicatePhoneError(cleaned);
    }

    const session = this.getOrCreateSession(userId);
    return await session.requestPairingCode(cleaned);
  }

  public async restart(userId: string): Promise<void> {
    const session = this.getOrCreateSession(userId);
    await session.restart();
  }

  public async logout(userId: string): Promise<void> {
    const session = this.getOrCreateSession(userId);
    await session.logout();
  }

  public async removeSession(sessionKey: string): Promise<void> {
    const existing = this.sessions.get(sessionKey);
    if (existing) {
      try {
        await existing.logout();
      } catch (err) {
        logger.warn({ err, sessionKey }, 'Error logging out session during removal');
      }
      this.sessions.delete(sessionKey);
    }
    this.registerSessionPhone(sessionKey, null);

    const dir = this.getSessionDir(sessionKey);
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch (err) {
      logger.warn({ err, sessionKey, dir }, 'Failed to remove session directory');
    }
  }

  public async shutdownAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      tasks.push(session.shutdown());
    }
    if (tasks.length > 0) {
      logger.info({ count: tasks.length }, 'Gracefully closing active WhatsApp sessions...');
      await Promise.allSettled(tasks);
    }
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

  public async fetchWhatsAppGroups(userId: string): Promise<
    Array<{
      jid: string;
      subject: string;
      size: number;
      participants: Array<{ jid: string; phone: string | null; admin: string | null }>;
    }>
  > {
    const session = this.sessions.get(userId);
    const sock = session?.getSocket();
    if (!session || !session.isReady() || !sock) {
      throw new Error(
        'WhatsApp milik akun Anda belum terhubung/dipairing. Silakan pairing nomor WhatsApp Anda terlebih dahulu.'
      );
    }

    const groupsMap = await sock.groupFetchAllParticipating();
    const groups = Object.values(groupsMap || {}).map((meta) => {
      const participants = (meta.participants || []).map((p) => {
        // Baileys v7 may have phoneNumber or id (@s.whatsapp.net / @lid)
        const rawCandidate =
          (p as { phoneNumber?: string; id?: string }).phoneNumber || p.id || '';
        const localPart = rawCandidate.split('@')[0]?.split(':')[0] || '';
        const digits = localPart.replace(/\D/g, '');
        const isValidPhone =
          rawCandidate.endsWith('@s.whatsapp.net') ||
          Boolean((p as { phoneNumber?: string }).phoneNumber)
            ? digits.length >= 8 && digits.length <= 16
            : false;

        return {
          jid: p.id,
          phone: isValidPhone ? digits : null,
          admin: p.admin ?? null,
        };
      });

      return {
        jid: meta.id,
        subject: meta.subject || 'Grup Tanpa Nama',
        size: meta.size ?? participants.length,
        participants,
      };
    });

    groups.sort((a, b) => a.subject.localeCompare(b.subject));
    return groups;
  }

  public async checkWhatsAppNumbers(
    userId: string,
    phones: string[]
  ): Promise<Array<{ phone: string; exists: boolean; jid: string | null }>> {
    const session = this.sessions.get(userId);
    const sock = session?.getSocket();
    if (!session || !session.isReady() || !sock) {
      throw new Error(
        'WhatsApp milik akun Anda belum terhubung/dipairing. Silakan pairing nomor WhatsApp Anda terlebih dahulu.'
      );
    }

    const uniquePhones = Array.from(
      new Set(phones.map((p) => p.replace(/\D/g, '')).filter((p) => p.length >= 8 && p.length <= 16))
    );
    if (uniquePhones.length === 0) return [];

    const results: Array<{ phone: string; exists: boolean; jid: string | null }> = [];
    const CHUNK_SIZE = 50;

    for (let i = 0; i < uniquePhones.length; i += CHUNK_SIZE) {
      const chunk = uniquePhones.slice(i, i + CHUNK_SIZE);
      const jids = chunk.map((p) => `${p}@s.whatsapp.net`);
      const checked = (await sock.onWhatsApp(...jids)) || [];

      const byPhone = new Map<string, { exists: boolean; jid: string | null }>();
      for (const item of checked) {
        const rawPhone = String(item.jid || '').split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || '';
        if (rawPhone) {
          byPhone.set(rawPhone, { exists: Boolean(item.exists), jid: item.jid || null });
        }
      }

      for (const phone of chunk) {
        const found = byPhone.get(phone);
        results.push({
          phone,
          exists: found ? found.exists : false,
          jid: found ? found.jid : null,
        });
      }
    }

    return results;
  }
}

export const whatsAppCore = new WhatsAppSessionManager();
