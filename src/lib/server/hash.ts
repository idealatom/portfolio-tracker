import { createHash, randomBytes } from 'node:crypto';

export const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

/** A random secret of `bytes` bytes, as hexadecimal. */
export const randomHex = (bytes: number) => randomBytes(bytes).toString('hex');

/** A UUID derived from `value`: the same value always names the same record. */
export function stableUuid(value: string) {
  const hash = sha256Hex(value);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
