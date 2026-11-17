import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import { base58check, bech32 } from '@scure/base';
import { HDKey } from '@scure/bip32';

export const BITCOIN_SYNC_INTERVAL_MS = 86_400_000;
export const BITCOIN_FORMATS = ['legacy', 'nested-segwit', 'native-segwit'] as const;
export type BitcoinFormat = typeof BITCOIN_FORMATS[number];
export type BitcoinScanMode = 'auto' | BitcoinFormat;
export const bitcoinFormatLabels: Record<BitcoinFormat, string> = {
  legacy: 'Legacy', 'nested-segwit': 'Nested SegWit', 'native-segwit': 'Native SegWit'
};
const base58 = base58check(sha256);
const xpubVersion = 0x0488b21e;

/** Decode only mainnet, single-signature account public keys. Normalize their identity across SLIP-132 encodings. */
export function bitcoinAccountKey(value: unknown) {
  const error = 'Enter a Bitcoin mainnet account public key (xpub, ypub or zpub).';
  if (typeof value !== 'string' || !/^[xyz]pub[1-9A-HJ-NP-Za-km-z]{107}$/.test(value.trim())) throw new Error(error);
  try {
    const bytes = base58.decode(value.trim());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length !== 78 || bytes[4] !== 3 || view.getUint32(9) < 0x80000000 || (bytes[45] !== 2 && bytes[45] !== 3)) throw new Error();
    const version = view.getUint32(0);
    const format: BitcoinFormat | null | undefined = version === xpubVersion ? null
      : version === 0x049d7cb2 ? 'nested-segwit'
      : version === 0x04b24746 ? 'native-segwit' : undefined;
    if (format === undefined) throw new Error();
    view.setUint32(0, xpubVersion);
    const xpub = base58.encode(bytes);
    const key = HDKey.fromExtendedKey(xpub);
    return { key, xpub, format };
  } catch { throw new Error(error); }
}

const hash160 = (bytes: Uint8Array) => ripemd160(sha256(bytes));

/** Encode a compressed child public key as one of the supported mainnet address types. */
export function bitcoinAddress(publicKey: Uint8Array, format: BitcoinFormat): string {
  const keyHash = hash160(publicKey);
  switch (format) {
    case 'native-segwit':
      return bech32.encode('bc', [0, ...bech32.toWords(keyHash)]);
    case 'nested-segwit':
      return base58.encode(Uint8Array.of(5, ...hash160(Uint8Array.of(0, 20, ...keyHash))));
    case 'legacy':
      return base58.encode(Uint8Array.of(0, ...keyHash));
  }
}
