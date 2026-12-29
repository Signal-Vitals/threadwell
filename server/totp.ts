// Six-digit codes from an authenticator app (RFC 6238: SHA-1, 30 seconds, as every such app expects).
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 160 random bits as 32 letters. */
export const newSecret = () => Array.from(randomBytes(32), (byte) => alphabet[byte & 31]).join('');
export const isSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Z2-7]{32}$/.test(value);

export function codeAt(secret: string, step: number) {
  let bits = '';
  for (const letter of secret) bits += alphabet.indexOf(letter).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const currentStep = () => Math.floor(Date.now() / 30_000);

/** Returns the 30-second step a code belongs to, allowing for clocks half a minute out, or null if it is wrong. */
export function findStep(secret: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const now = currentStep();
  let found: number | null = null;
  for (const step of [now - 1, now, now + 1]) if (timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) found = step;
  return found;
}

/** Ten single-use codes for a lost phone, such as K7QX-M2RA-9TBC-H4WN. */
export const newRecoveryCodes = () => Array.from({ length: 10 }, () =>
  Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => alphabet[randomInt(32)]).join('')).join('-'));
export const cleanCode = (value: unknown) => String(value ?? '').slice(0, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
