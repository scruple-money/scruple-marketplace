import type { ScrupleNetwork } from '@scruple-marketplace/shared';

export function formatRelativeTime(unixSeconds: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - unixSeconds);
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const d = new Date(unixSeconds * 1000);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatExactTimestamp(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function truncateMiddle(value: string, head = 12, tail = 8): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function explorerTxUrl(
  txid: string,
  explorerBaseUrl?: string,
  network: ScrupleNetwork = 'mainnet',
): string {
  const base = (
    explorerBaseUrl?.trim() ||
    (network === 'testnet'
      ? 'https://explorer.scruple.money/testnet'
      : 'https://explorer.scruple.money')
  ).replace(/\/+$/, '');
  return `${base}/tx/${encodeURIComponent(txid)}`;
}

export function explorerAddressUrl(
  address: string,
  explorerBaseUrl?: string,
  network: ScrupleNetwork = 'mainnet',
): string {
  const base = (
    explorerBaseUrl?.trim() ||
    (network === 'testnet'
      ? 'https://explorer.scruple.money/testnet'
      : 'https://explorer.scruple.money')
  ).replace(/\/+$/, '');
  return `${base}/address/${encodeURIComponent(address)}`;
}

/** Generate a URL-safe listing/stall slug from free-form text. */
export function slugify(input: string, maxLen = 64): string {
  const cleaned = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
  return cleaned || `item-${Date.now().toString(36)}`;
}

/** Generate a unique URL-safe order ID suitable for `kind: 1420` and `kind: 30403` `d` tags. */
export function generateOrderId(): string {
  const ts = Date.now().toString(36);
  let rand = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    rand = Math.random().toString(16).slice(2, 14);
  }
  return `ord-${ts}-${rand}`;
}
