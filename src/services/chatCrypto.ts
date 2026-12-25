import crypto from 'node:crypto';
import { config } from '../config/env.js';

const SERVER_KEY_INFO = Buffer.from('tsi-whatsapp-internal-chat-aes-256-gcm-v1', 'utf8');
const SERVER_KEY_SALT = Buffer.from('tsi-internal-chat-salt-2026', 'utf8');

let cachedServerKey: Buffer | null = null;

function getServerMasterKey(): Buffer {
  if (cachedServerKey) return cachedServerKey;

  const secretSource =
    config.chat.encryptionKey || `${config.apiKey}:${config.dashboard.username}:internal-chat`;

  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(secretSource, 'utf8'),
    SERVER_KEY_SALT,
    SERVER_KEY_INFO,
    32
  );
  cachedServerKey = Buffer.from(derived);
  return cachedServerKey;
}

export interface ServerEncryptedPayload {
  ciphertext: string; // base64 (encrypted bytes + 16-byte GCM auth tag)
  iv: string; // base64 (12-byte random IV)
}

/**
 * Encrypt plaintext using AES-256-GCM with AAD bound to the conversationId
 * so ciphertexts cannot be transplanted across conversations.
 */
export function encryptServerMessage(
  plaintext: string,
  conversationId: string
): ServerEncryptedPayload {
  const key = getServerMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(conversationId, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const combined = Buffer.concat([encrypted, authTag]);

  return {
    ciphertext: combined.toString('base64'),
    iv: iv.toString('base64'),
  };
}

/**
 * Decrypt AES-256-GCM ciphertext stored in DB for server-encrypted (cloud) chat messages.
 */
export function decryptServerMessage(
  ciphertextBase64: string,
  ivBase64: string,
  conversationId: string
): string {
  const key = getServerMasterKey();
  const iv = Buffer.from(ivBase64, 'base64');
  const combined = Buffer.from(ciphertextBase64, 'base64');

  if (combined.length < 16) {
    throw new Error('Invalid encrypted payload length.');
  }

  const authTag = combined.subarray(combined.length - 16);
  const encrypted = combined.subarray(0, combined.length - 16);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(conversationId, 'utf8'));
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export interface EcdhPublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

/**
 * Compute a deterministic human-readable SHA-256 fingerprint for an ECDH P-256 JWK public key.
 */
export function computePublicKeyFingerprint(jwk: EcdhPublicJwk): string {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  const hashHex = crypto.createHash('sha256').update(canonical).digest('hex').toUpperCase();
  // Format as 8 groups of 4 hex chars (32 chars / 128-bit visual fingerprint)
  return hashHex.slice(0, 32).match(/.{1,4}/g)?.join(' ') || hashHex.slice(0, 32);
}
