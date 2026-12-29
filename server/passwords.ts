import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { Gate } from './limits.ts';

const cost = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

// Each check uses 32 MB and a worker thread. Two at a time leaves room for everyone already signed in.
const gate = new Gate(2, 40, 'The server is busy. Try again in a minute.');

const derive = (password: string, salt: Buffer) => gate.run(() =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, cost, (error, key) => (error ? reject(error) : resolve(key)))));

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}

export async function checkPassword(password: string, stored: string) {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await derive(password, salt), key);
}

/** Compared against when an email is unknown, so timing does not reveal which emails exist. */
export const decoyHash = await hashPassword(randomBytes(16).toString('hex'));

const commonWords = new Set(['password', 'passwort', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'pass', 'qwerty', 'qwertyuiop', 'qwertyuiopasdfghjkl', 'asdfghjkl', 'asdfghjkl;',
  'zxcvbnm', 'letmein', 'welcome', 'welcometo', 'admin', 'administrator', 'iloveyou', 'loveyou', 'changeme', 'change-me', 'change me', 'threadwell', 'commonbook', 'football', 'baseball',
  'basketball', 'superman', 'batman', 'princess', 'sunshine', 'dragon', 'monkey', 'master', 'shadow', 'michael', 'jennifer', 'computer', 'internet', 'trustno',
  'secret', 'secretpassword', 'mypassword', 'passwordpassword', 'test', 'testing', 'testtest', 'default', 'company', 'summer', 'winter', 'spring', 'autumn']);

/** Catches passwords such as Password123! that attackers try first: a common word with numbers or marks around it. */
export function isCommonPassword(password: string) {
  const text = password.toLowerCase();
  const word = text.replace(/^\P{L}+/u, '').replace(/\P{L}+$/u, '');
  return new Set(text).size < 5 || word === '' || commonWords.has(word) || commonWords.has(text.replace(/[\d!]+$/, '')) || /1q2w3e|1qaz2wsx/.test(text);
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
