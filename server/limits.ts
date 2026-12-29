import { isIPv6 } from 'node:net';
import { HttpError } from './errors.ts';

const windowMs = 15 * 60_000;
const maxKeys = 20_000;

/** Counts attempts per key over 15 minutes. In memory, so it resets on restart and is per server. */
export class Limiter {
  private entries = new Map<string, { count: number; until: number }>();
  private max: number;
  constructor(max: number) { this.max = max; }

  /**
   * Counts an attempt before it is checked, so attempts sent at the same moment cannot all slip through.
   * Returns true when this attempt is the first one refused.
   */
  take(key: string): { allowed: boolean; justBlocked: boolean } {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || entry.until <= now) {
      this.entries.delete(key);
      if (this.entries.size >= maxKeys) this.makeRoom(now);
      entry = { count: 0, until: now + windowMs };
      this.entries.set(key, entry);
    }
    entry.count++;
    return { allowed: entry.count <= this.max, justBlocked: entry.count === this.max + 1 };
  }
  /** Gives back an attempt that turned out to be right. */
  refund(key: string) {
    const entry = this.entries.get(key);
    if (entry) entry.count--;
  }
  clear(key: string) { this.entries.delete(key); }

  private makeRoom(now: number) {
    for (const [key, entry] of this.entries) if (entry.until <= now) this.entries.delete(key);
    // Maps keep insertion order, so this drops the oldest.
    for (const key of this.entries.keys()) {
      if (this.entries.size < maxKeys) break;
      this.entries.delete(key);
    }
  }
}

export const tooMany = () => new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.');

/** One home or server usually holds a whole /64 of IPv6 addresses, so those count as one visitor. */
export function visitorKey(ip: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '').toLowerCase()).join(':');
}

/** Runs a few jobs at a time and refuses new ones when the line is too long. */
export class Gate {
  private running = 0;
  private waiting: (() => void)[] = [];
  private size: number;
  private maxWaiting: number;
  private message: string;
  constructor(size: number, maxWaiting: number, message: string) { this.size = size; this.maxWaiting = maxWaiting; this.message = message; }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.size) {
      if (this.waiting.length >= this.maxWaiting) throw new HttpError(503, this.message);
      // Whoever finishes hands over their place, so running stays the same.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else this.running++;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.running--;
    }
  }
}
