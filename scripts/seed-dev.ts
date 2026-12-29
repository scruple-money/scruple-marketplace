#!/usr/bin/env tsx
/**
 * Deterministic development & demo catalog seeder for Scruple Marketplace.
 *
 * Generates cryptographically valid signed Nostr events (using deterministic test keys)
 * plus crisp archival-parchment PNG product plates, merchant avatars, and storefront
 * banners stored directly in Blossom (`/media/<sha256>.png`) and SQLite (`events`,
 * `event_tags`, `events_fts`, `blossom_blobs`).
 *
 * Usage:
 *   npx tsx scripts/seed-dev.ts
 *   npx tsx scripts/seed-dev.ts --db ./data/scruple-marketplace.sqlite --blossom-dir ./data/blossom --network mainnet
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  DEFAULT_MAINNET_ECASH_MINTS,
  NOSTR_KINDS,
  buildListingTemplate,
  buildOrderReceiptTemplate,
  buildReviewReplyTemplate,
  buildReviewTemplate,
  buildStallTemplate,
  isAddressableKind,
  isReplaceableKind,
  listingAddressTag,
  normalizeNetwork,
  type MarketplaceListingInput,
  type ModerationStatus,
  type NostrEvent,
  type ScrupleNetwork,
  type UnsignedEventTemplate,
} from '@scruple-marketplace/shared';
import {
  deleteEventFromSearch,
  indexEventForSearch,
  openDatabase,
  type DatabaseSync,
} from '@scruple-marketplace/shared/db';

// ---------------------------------------------------------------------------
// Minimal Pure-Node Archival Editorial PNG Renderer (0 External Dependencies)
// ---------------------------------------------------------------------------

type RGB = readonly [number, number, number];

const PALETTE = {
  paper: [243, 239, 228] as RGB,
  cream: [250, 247, 239] as RGB,
  grid: [223, 216, 197] as RGB,
  borderMuted: [194, 185, 162] as RGB,
  inkMuted: [92, 85, 69] as RGB,
  ink: [23, 20, 13] as RGB,
  rust: [168, 58, 30] as RGB,
  rustSoft: [236, 215, 204] as RGB,
  olive: [74, 84, 52] as RGB,
  oliveSoft: [220, 226, 209] as RGB,
  gold: [168, 134, 58] as RGB,
  goldSoft: [238, 229, 204] as RGB,
  sage: [120, 164, 123] as RGB,
  sageDark: [72, 114, 76] as RGB,
  white: [252, 250, 244] as RGB,
};

// Compact 5x7 uppercase bitmap font for clean archival stamps & headings
const FONT_5X7: Record<string, readonly string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00100', '00100', '01000', '10000', '00000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
  "'": ['00100', '00100', '01000', '00000', '00000', '00000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb8_8320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffff_ffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffff_ffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, bg: RGB) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 3);
    this.fillRect(0, 0, width, height, bg);
  }

  setPixel(x: number, y: number, color: RGB): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) return;
    const idx = (iy * this.width + ix) * 3;
    this.data[idx] = color[0];
    this.data[idx + 1] = color[1];
    this.data[idx + 2] = color[2];
  }

  fillRect(x: number, y: number, w: number, h: number, color: RGB): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py += 1) {
      let idx = (py * this.width + x0) * 3;
      for (let px = x0; px < x1; px += 1) {
        this.data[idx] = color[0];
        this.data[idx + 1] = color[1];
        this.data[idx + 2] = color[2];
        idx += 3;
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, color: RGB, thickness = 1): void {
    this.fillRect(x, y, w, thickness, color);
    this.fillRect(x, y + h - thickness, w, thickness, color);
    this.fillRect(x, y, thickness, h, color);
    this.fillRect(x + w - thickness, y, thickness, h, color);
  }

  drawLine(x0: number, y0: number, x1: number, y1: number, color: RGB, thickness = 1): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
    const half = Math.floor(thickness / 2);
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const px = Math.round(x0 + dx * t);
      const py = Math.round(y0 + dy * t);
      if (thickness <= 1) {
        this.setPixel(px, py, color);
      } else {
        this.fillRect(px - half, py - half, thickness, thickness, color);
      }
    }
  }

  fillCircle(cx: number, cy: number, r: number, color: RGB): void {
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) {
          this.setPixel(x, y, color);
        }
      }
    }
  }

  strokeCircle(cx: number, cy: number, r: number, color: RGB, thickness = 2): void {
    const outer2 = r * r;
    const inner = Math.max(0, r - thickness);
    const inner2 = inner * inner;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= outer2 && d2 >= inner2) {
          this.setPixel(x, y, color);
        }
      }
    }
  }

  /** Draw a stylized architectural apothecary Scruple `℈` glyph (curved right spine opening left). */
  drawScrupleGlyph(cx: number, cy: number, size: number, color: RGB): void {
    const stroke = Math.max(3, Math.round(size * 0.13));
    const rx = size * 0.4;
    const ry = size * 0.48;
    // Right-curving spine sweeping from upper-left (-145°) around right (0°) to lower-left (+145°)
    for (let deg = -142; deg <= 142; deg += 2) {
      const rad = (deg * Math.PI) / 180;
      const px = cx + Math.cos(rad) * rx;
      const py = cy + Math.sin(rad) * ry;
      this.fillCircle(px, py, stroke / 2, color);
    }
    // Central crossbar extending cleanly leftward from the right-hand spine
    this.fillRect(cx - rx * 0.65, cy - stroke / 2, rx * 1.55, stroke, color);
    // Upper-left & lower-left serif terminals matching the authentic `℈` apothecary glyph
    this.fillCircle(cx - rx * 0.78, cy - ry * 0.56, stroke * 0.62, color);
    this.fillCircle(cx - rx * 0.78, cy + ry * 0.56, stroke * 0.62, color);
  }

  drawText(
    text: string,
    x: number,
    y: number,
    scale: number,
    color: RGB,
    tracking = 1,
  ): void {
    const upper = text.toUpperCase();
    let cursorX = x;
    for (const ch of upper) {
      const glyph = FONT_5X7[ch] ?? FONT_5X7[' '];
      for (let row = 0; row < glyph.length; row += 1) {
        const line = glyph[row];
        for (let col = 0; col < line.length; col += 1) {
          if (line[col] === '1') {
            this.fillRect(cursorX + col * scale, y + row * scale, scale, scale, color);
          }
        }
      }
      cursorX += (5 + tracking) * scale;
    }
  }

  measureText(text: string, scale: number, tracking = 1): number {
    if (text.length === 0) return 0;
    return (text.length * (5 + tracking) - tracking) * scale;
  }

  drawTextCentered(text: string, cx: number, y: number, scale: number, color: RGB, tracking = 1): void {
    const w = this.measureText(text, scale, tracking);
    this.drawText(text, Math.round(cx - w / 2), y, scale, color, tracking);
  }

  addSubtlePaperGrain(seed: number): void {
    let s = seed >>> 0;
    for (let py = 0; py < this.height; py += 2) {
      for (let px = 0; px < this.width; px += 2) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        const delta = ((s >>> 28) % 5) - 2; // -2..+2 subtle paper fiber
        const idx = (py * this.width + px) * 3;
        this.data[idx] = Math.max(0, Math.min(255, this.data[idx] + delta));
        this.data[idx + 1] = Math.max(0, Math.min(255, this.data[idx + 1] + delta));
        this.data[idx + 2] = Math.max(0, Math.min(255, this.data[idx + 2] + delta));
      }
    }
  }

  toPngBuffer(): Buffer {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // 8-bit depth
    ihdr[9] = 2; // Truecolor RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = this.width * 3;
    const raw = Buffer.alloc(this.height * (stride + 1));
    for (let y = 0; y < this.height; y += 1) {
      const rowOffset = y * (stride + 1);
      raw[rowOffset] = 0; // Filter type 0 (None)
      const srcOffset = y * stride;
      raw.set(this.data.subarray(srcOffset, srcOffset + stride), rowOffset + 1);
    }

    const compressed = deflateSync(raw, { level: 6 });
    return Buffer.concat([
      signature,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', compressed),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

type ArtworkMotif =
  | 'code-review'
  | 'website-build'
  | 'design-kit'
  | 'software-kit'
  | 'mining-frame'
  | 'cold-signer'
  | 'coin-medallion'
  | 'linen-cap'
  | 'whitepaper-book'
  | 'brass-weights'
  | 'coffee-bag'
  | 'federation-ops'
  | 'relay-package';

function renderEditorialPlatePng(opts: {
  plateLabel: string;
  categoryLabel: string;
  titleLabel: string;
  merchantLabel: string;
  accent: RGB;
  softTint: RGB;
  motif: ArtworkMotif;
  seed: number;
}): Buffer {
  const W = 800;
  const H = 500;
  const c = new PixelCanvas(W, H, PALETTE.paper);

  // Subtle architectural drafting grid
  for (let gx = 40; gx < W - 40; gx += 32) {
    c.drawLine(gx, 40, gx, H - 40, PALETTE.grid, 1);
  }
  for (let gy = 40; gy < H - 40; gy += 32) {
    c.drawLine(40, gy, W - 40, gy, PALETTE.grid, 1);
  }

  // Double-rule archival frame
  c.strokeRect(20, 20, W - 40, H - 40, PALETTE.ink, 2);
  c.strokeRect(26, 26, W - 52, H - 52, PALETTE.borderMuted, 1);

  // Top header band
  c.fillRect(28, 28, W - 56, 44, PALETTE.cream);
  c.drawLine(28, 72, W - 28, 72, PALETTE.ink, 1);
  c.fillRect(42, 42, 10, 16, opts.accent);
  c.drawText(opts.plateLabel, 62, 43, 2, PALETTE.ink, 2);
  const catW = c.measureText(opts.categoryLabel, 2, 1);
  c.fillRect(W - 56 - catW - 16, 38, catW + 20, 24, opts.softTint);
  c.strokeRect(W - 56 - catW - 16, 38, catW + 20, 24, opts.accent, 1);
  c.drawText(opts.categoryLabel, W - 56 - catW - 6, 43, 2, opts.accent, 1);

  // Center illustration specimen card
  const boxX = 110;
  const boxY = 92;
  const boxW = 580;
  const boxH = 296;
  c.fillRect(boxX + 6, boxY + 6, boxW, boxH, PALETTE.grid);
  c.fillRect(boxX, boxY, boxW, boxH, PALETTE.cream);
  c.strokeRect(boxX, boxY, boxW, boxH, PALETTE.ink, 2);

  // Corner registration marks
  for (const [rx, ry] of [
    [boxX + 12, boxY + 12],
    [boxX + boxW - 22, boxY + 12],
    [boxX + 12, boxY + boxH - 22],
    [boxX + boxW - 22, boxY + boxH - 22],
  ]) {
    c.strokeRect(rx, ry, 10, 10, PALETTE.borderMuted, 1);
  }

  const cx = boxX + boxW / 2;
  const cy = boxY + boxH / 2;

  switch (opts.motif) {
    case 'code-review': {
      c.fillRect(boxX + 54, boxY + 38, 472, 220, PALETTE.paper);
      c.strokeRect(boxX + 54, boxY + 38, 472, 220, PALETTE.ink, 2);
      c.fillRect(boxX + 54, boxY + 38, 472, 28, PALETTE.ink);
      c.drawText('AUDIT DIFF // RUST + TS', boxX + 68, boxY + 46, 2, PALETTE.paper, 1);
      // Code lines with diff highlights
      const widths = [210, 310, 180, 290, 240, 330, 170];
      widths.forEach((w, idx) => {
        const ly = boxY + 82 + idx * 24;
        if (idx === 2) c.fillRect(boxX + 64, ly - 4, 452, 18, PALETTE.rustSoft);
        if (idx === 4 || idx === 5) c.fillRect(boxX + 64, ly - 4, 452, 18, PALETTE.oliveSoft);
        c.fillRect(boxX + 74, ly + 2, 20, 6, PALETTE.borderMuted);
        c.fillRect(
          boxX + 108,
          ly + 2,
          w,
          6,
          idx === 2 ? PALETTE.rust : idx >= 4 && idx <= 5 ? PALETTE.olive : PALETTE.inkMuted,
        );
      });
      c.fillRect(boxX + 414, boxY + 188, 96, 52, opts.softTint);
      c.strokeRect(boxX + 414, boxY + 188, 96, 52, opts.accent, 2);
      c.drawTextCentered('PASS', boxX + 462, boxY + 204, 3, opts.accent, 1);
      break;
    }

    case 'website-build': {
      c.fillRect(boxX + 60, boxY + 34, 460, 228, PALETTE.paper);
      c.strokeRect(boxX + 60, boxY + 34, 460, 228, PALETTE.ink, 2);
      c.drawLine(boxX + 60, boxY + 64, boxX + 520, boxY + 64, PALETTE.ink, 2);
      c.fillRect(boxX + 74, boxY + 44, 14, 10, opts.accent);
      c.fillRect(boxX + 98, boxY + 46, 90, 6, PALETTE.ink);
      c.fillRect(boxX + 380, boxY + 46, 40, 6, PALETTE.inkMuted);
      c.fillRect(boxX + 432, boxY + 46, 40, 6, PALETTE.inkMuted);
      // Editorial hero + 3 columns
      c.fillRect(boxX + 78, boxY + 80, 424, 62, opts.softTint);
      c.strokeRect(boxX + 78, boxY + 80, 424, 62, opts.accent, 1);
      c.fillRect(boxX + 96, boxY + 96, 220, 12, PALETTE.ink);
      c.fillRect(boxX + 96, boxY + 116, 150, 8, opts.accent);
      for (let col = 0; col < 3; col += 1) {
        const kx = boxX + 78 + col * 146;
        c.fillRect(kx, boxY + 158, 132, 88, PALETTE.cream);
        c.strokeRect(kx, boxY + 158, 132, 88, PALETTE.ink, 1);
        c.fillRect(kx + 12, boxY + 170, 108, 36, col === 1 ? PALETTE.goldSoft : PALETTE.grid);
        c.fillRect(kx + 12, boxY + 216, 86, 7, PALETTE.ink);
        c.fillRect(kx + 12, boxY + 230, 60, 5, PALETTE.inkMuted);
      }
      break;
    }

    case 'design-kit': {
      // Archival brand identity board: color swatches, grid marks, and editorial type specimen
      c.fillRect(boxX + 54, boxY + 34, 472, 228, PALETTE.paper);
      c.strokeRect(boxX + 54, boxY + 34, 472, 228, PALETTE.ink, 2);
      // Left emblem badge
      c.fillRect(boxX + 74, boxY + 54, 168, 188, PALETTE.cream);
      c.strokeRect(boxX + 74, boxY + 54, 168, 188, PALETTE.ink, 2);
      c.fillCircle(boxX + 158, boxY + 132, 54, opts.accent);
      c.strokeCircle(boxX + 158, boxY + 132, 54, PALETTE.ink, 2);
      c.drawScrupleGlyph(boxX + 158, boxY + 132, 56, PALETTE.white);
      c.drawTextCentered('BRAND SPEC', boxX + 158, boxY + 206, 2, PALETTE.ink, 1);
      // Right swatch strip + typography scale bars
      const swatches: RGB[] = [PALETTE.rust, PALETTE.olive, PALETTE.gold, PALETTE.sage, PALETTE.ink];
      swatches.forEach((sw, idx) => {
        const sx = boxX + 264 + idx * 48;
        c.fillRect(sx, boxY + 54, 38, 64, sw);
        c.strokeRect(sx, boxY + 54, 38, 64, PALETTE.ink, 1);
      });
      c.fillRect(boxX + 264, boxY + 134, 240, 108, PALETTE.cream);
      c.strokeRect(boxX + 264, boxY + 134, 240, 108, PALETTE.borderMuted, 1);
      c.drawText('AA BB CC', boxX + 282, boxY + 152, 3, PALETTE.ink, 2);
      c.fillRect(boxX + 282, boxY + 188, 186, 8, opts.accent);
      c.fillRect(boxX + 282, boxY + 206, 146, 6, PALETTE.inkMuted);
      c.fillRect(boxX + 282, boxY + 220, 168, 6, PALETTE.borderMuted);
      break;
    }

    case 'software-kit': {
      // Modular storefront & CLI starter kit schematic
      c.fillRect(boxX + 56, boxY + 34, 468, 228, PALETTE.ink);
      c.strokeRect(boxX + 56, boxY + 34, 468, 228, PALETTE.gold, 2);
      c.fillRect(boxX + 68, boxY + 46, 444, 28, PALETTE.paper);
      c.drawText('STARTER KIT // TS + ECASH', boxX + 82, boxY + 54, 2, PALETTE.ink, 1);
      const modules = [
        { x: boxX + 74, y: boxY + 92, label: 'CATALOG' },
        { x: boxX + 226, y: boxY + 92, label: 'CHECKOUT' },
        { x: boxX + 378, y: boxY + 92, label: 'CLI SDK' },
      ];
      for (const mod of modules) {
        c.fillRect(mod.x, mod.y, 130, 74, PALETTE.cream);
        c.strokeRect(mod.x, mod.y, 130, 74, opts.accent, 2);
        c.drawTextCentered(mod.label, mod.x + 65, mod.y + 30, 2, PALETTE.ink, 1);
      }
      c.fillRect(boxX + 74, boxY + 184, 434, 62, PALETTE.sageDark);
      c.strokeRect(boxX + 74, boxY + 184, 434, 62, PALETTE.paper, 2);
      c.drawTextCentered('INSTANT ECASH READY', cx, boxY + 206, 3, PALETTE.white, 1);
      break;
    }

    case 'mining-frame': {
      // Anodized aluminum open-air RandomX rig chassis elevation
      const fx = cx - 180;
      const fy = cy - 92;
      c.strokeRect(fx, fy, 360, 184, PALETTE.ink, 4);
      c.strokeRect(fx + 14, fy + 14, 332, 156, PALETTE.inkMuted, 2);
      // Horizontal rail crossbar
      c.fillRect(fx, fy + 116, 360, 8, PALETTE.ink);
      // 3 RandomX high-airflow fan circles
      for (let i = 0; i < 3; i += 1) {
        const fcx = fx + 72 + i * 108;
        const fcy = fy + 64;
        c.fillCircle(fcx, fcy, 42, PALETTE.paper);
        c.strokeCircle(fcx, fcy, 42, PALETTE.ink, 3);
        c.strokeCircle(fcx, fcy, 28, opts.accent, 2);
        c.fillCircle(fcx, fcy, 11, PALETTE.ink);
        for (let a = 0; a < 6; a += 1) {
          const rad = (a * Math.PI) / 3;
          c.drawLine(
            fcx + Math.cos(rad) * 11,
            fcy + Math.sin(rad) * 11,
            fcx + Math.cos(rad) * 38,
            fcy + Math.sin(rad) * 38,
            PALETTE.inkMuted,
            2,
          );
        }
      }
      // Lower motherboard + PSU sled
      c.fillRect(fx + 26, fy + 132, 196, 34, opts.softTint);
      c.strokeRect(fx + 26, fy + 132, 196, 34, opts.accent, 2);
      c.drawText('RANDOMX CHASSIS', fx + 38, fy + 143, 2, opts.accent, 1);
      c.fillRect(fx + 238, fy + 132, 96, 34, PALETTE.ink);
      c.drawText('PSU', fx + 266, fy + 143, 2, PALETTE.paper, 1);
      break;
    }

    case 'cold-signer': {
      // Air-gapped SQIsign hardware signer device
      const sx = cx - 92;
      const sy = cy - 116;
      c.fillRect(sx + 8, sy + 8, 184, 232, PALETTE.grid);
      c.fillRect(sx, sy, 184, 232, PALETTE.ink);
      c.strokeRect(sx + 6, sy + 6, 172, 220, PALETTE.gold, 1);
      // E-ink screen showing deterministic QR pattern
      c.fillRect(sx + 20, sy + 20, 144, 102, PALETTE.paper);
      c.strokeRect(sx + 20, sy + 20, 144, 102, PALETTE.gold, 2);
      // Crisp 7x7 mini QR grid inside e-ink screen
      const qrPattern = [
        '1110111',
        '1010101',
        '1110111',
        '0001000',
        '1011101',
        '1100110',
        '1010101',
      ];
      for (let r = 0; r < 7; r += 1) {
        for (let col = 0; col < 7; col += 1) {
          if (qrPattern[r][col] === '1') {
            c.fillRect(sx + 34 + col * 10, sy + 34 + r * 10, 8, 8, PALETTE.ink);
          }
        }
      }
      c.drawText('XSL', sx + 114, sy + 44, 2, opts.accent, 1);
      c.drawText('AIR', sx + 114, sy + 68, 2, PALETTE.ink, 1);
      c.drawText('GAP', sx + 114, sy + 92, 2, PALETTE.ink, 1);
      // 3x3 tactile metal keypad
      for (let r = 0; r < 3; r += 1) {
        for (let col = 0; col < 3; col += 1) {
          const bx = sx + 28 + col * 46;
          const by = sy + 138 + r * 26;
          c.fillRect(bx, by, 36, 18, r === 2 && col === 2 ? opts.accent : PALETTE.inkMuted);
          c.strokeRect(bx, by, 36, 18, PALETTE.paper, 1);
        }
      }
      break;
    }

    case 'coin-medallion': {
      // Embossed Scruple Enamel & Brass Coin Medallion
      c.fillCircle(cx + 6, cy + 6, 112, PALETTE.grid);
      c.fillCircle(cx, cy, 112, PALETTE.gold);
      c.strokeCircle(cx, cy, 112, PALETTE.ink, 3);
      c.strokeCircle(cx, cy, 98, PALETTE.cream, 2);
      c.fillCircle(cx, cy, 88, PALETTE.sage);
      c.strokeCircle(cx, cy, 88, PALETTE.ink, 2);
      c.strokeCircle(cx, cy, 74, PALETTE.goldSoft, 2);
      // Coin rim tick marks
      for (let a = 0; a < 24; a += 1) {
        const rad = (a * Math.PI * 2) / 24;
        c.drawLine(
          cx + Math.cos(rad) * 101,
          cy + Math.sin(rad) * 101,
          cx + Math.cos(rad) * 108,
          cy + Math.sin(rad) * 108,
          PALETTE.ink,
          2,
        );
      }
      c.drawScrupleGlyph(cx, cy, 92, PALETTE.white);
      break;
    }

    case 'linen-cap': {
      // Structured 6-panel washed linen cap silhouette
      c.fillCircle(cx - 10, cy + 16, 98, PALETTE.olive);
      // Clip bottom half cleanly with parchment band
      c.fillRect(cx - 140, cy + 28, 300, 120, PALETTE.cream);
      // Curved brim extending right
      c.fillRect(cx - 106, cy + 14, 240, 20, PALETTE.ink);
      c.fillRect(cx + 50, cy + 6, 108, 22, PALETTE.olive);
      c.strokeRect(cx - 108, cy + 14, 266, 20, PALETTE.ink, 2);
      // Panel seam arcs
      c.drawLine(cx - 10, cy - 82, cx - 10, cy + 14, PALETTE.cream, 2);
      c.drawLine(cx - 10, cy - 82, cx - 72, cy + 14, PALETTE.cream, 1);
      c.drawLine(cx - 10, cy - 82, cx + 52, cy + 14, PALETTE.cream, 1);
      // Crown button
      c.fillCircle(cx - 10, cy - 84, 8, PALETTE.gold);
      // Embroidered Scruple sage emblem on front panel
      c.fillCircle(cx + 26, cy - 28, 24, PALETTE.sage);
      c.strokeCircle(cx + 26, cy - 28, 24, PALETTE.cream, 2);
      c.drawScrupleGlyph(cx + 26, cy - 28, 26, PALETTE.white);
      break;
    }

    case 'whitepaper-book': {
      // Standing Linen Hardcover Monograph
      const bx = cx - 96;
      const by = cy - 114;
      c.fillRect(bx + 14, by + 10, 188, 224, PALETTE.grid);
      // Spine + cover
      c.fillRect(bx, by, 30, 224, PALETTE.ink);
      c.fillRect(bx + 30, by, 162, 224, PALETTE.rust);
      c.strokeRect(bx, by, 192, 224, PALETTE.ink, 3);
      // Gold foil spine bands
      for (const bandY of [by + 28, by + 40, by + 184, by + 196]) {
        c.fillRect(bx + 2, bandY, 26, 4, PALETTE.gold);
      }
      // Gold cover border & frontispiece plaque
      c.strokeRect(bx + 44, by + 16, 134, 192, PALETTE.gold, 2);
      c.fillRect(bx + 58, by + 36, 106, 86, PALETTE.paper);
      c.strokeRect(bx + 58, by + 36, 106, 86, PALETTE.gold, 2);
      c.drawScrupleGlyph(bx + 111, by + 79, 54, PALETTE.ink);
      c.drawTextCentered('SCRUPLE', bx + 111, by + 144, 2, PALETTE.goldSoft, 1);
      c.drawTextCentered('SPEC ED', bx + 111, by + 168, 2, PALETTE.paper, 1);
      // Visible cream page block edge
      c.fillRect(bx + 192, by + 8, 12, 208, PALETTE.paper);
      c.strokeRect(bx + 192, by + 8, 12, 208, PALETTE.ink, 1);
      break;
    }

    case 'brass-weights': {
      // Apothecary Brass Balance & Graduated Scruple Weights
      // Base plinth
      c.fillRect(cx - 190, cy + 78, 380, 22, PALETTE.ink);
      // Balance beam & fulcrum
      c.fillRect(cx - 6, cy - 78, 12, 156, PALETTE.gold);
      c.strokeRect(cx - 6, cy - 78, 12, 156, PALETTE.ink, 2);
      c.fillRect(cx - 140, cy - 72, 280, 10, PALETTE.gold);
      c.strokeRect(cx - 140, cy - 72, 280, 10, PALETTE.ink, 2);
      // Hanging pans
      for (const panX of [cx - 120, cx + 120]) {
        c.drawLine(panX, cy - 62, panX - 30, cy - 4, PALETTE.inkMuted, 2);
        c.drawLine(panX, cy - 62, panX + 30, cy - 4, PALETTE.inkMuted, 2);
        c.fillRect(panX - 38, cy - 4, 76, 12, PALETTE.gold);
        c.strokeRect(panX - 38, cy - 4, 76, 12, PALETTE.ink, 2);
      }
      // 4 graduated brass apothecary cylinder weights along plinth
      const weights = [
        { x: cx - 144, w: 30, h: 36, lbl: '1' },
        { x: cx - 96, w: 38, h: 48, lbl: '4' },
        { x: cx + 56, w: 46, h: 60, lbl: '12' },
        { x: cx + 116, w: 54, h: 72, lbl: '24' },
      ];
      for (const wt of weights) {
        c.fillRect(wt.x, cy + 78 - wt.h, wt.w, wt.h, PALETTE.gold);
        c.strokeRect(wt.x, cy + 78 - wt.h, wt.w, wt.h, PALETTE.ink, 2);
        c.fillCircle(wt.x + wt.w / 2, cy + 78 - wt.h - 6, 7, PALETTE.gold);
        c.strokeCircle(wt.x + wt.w / 2, cy + 78 - wt.h - 6, 7, PALETTE.ink, 2);
        c.drawTextCentered(wt.lbl, wt.x + wt.w / 2, cy + 78 - wt.h / 2 - 5, 2, PALETTE.ink, 1);
      }
      break;
    }

    case 'coffee-bag': {
      // Kraft roaster coffee bag with archival stamp label
      const bx = cx - 96;
      const by = cy - 114;
      c.fillRect(bx + 10, by + 10, 192, 228, PALETTE.grid);
      c.fillRect(bx, by, 192, 228, PALETTE.goldSoft);
      c.strokeRect(bx, by, 192, 228, PALETTE.ink, 3);
      // Folded tin-tie top band
      c.fillRect(bx, by, 192, 34, PALETTE.ink);
      c.fillRect(bx + 24, by + 14, 144, 6, PALETTE.gold);
      // Roastery emblem label
      c.fillRect(bx + 20, by + 50, 152, 152, PALETTE.cream);
      c.strokeRect(bx + 20, by + 50, 152, 152, PALETTE.ink, 2);
      c.fillCircle(cx, by + 106, 36, opts.accent);
      c.strokeCircle(cx, by + 106, 36, PALETTE.ink, 2);
      c.drawScrupleGlyph(cx, by + 106, 38, PALETTE.white);
      c.drawTextCentered('SINGLE ORIGIN', cx, by + 158, 2, PALETTE.ink, 1);
      c.drawTextCentered('1 LB ROAST', cx, by + 180, 2, PALETTE.inkMuted, 1);
      break;
    }

    case 'federation-ops': {
      // 5-Guardian Federated eCash Mesh
      const radius = 92;
      const nodes: Array<[number, number]> = [];
      for (let i = 0; i < 5; i += 1) {
        const angle = -Math.PI / 2 + (i * Math.PI * 2) / 5;
        nodes.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
      }
      // Complete mesh edges
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          c.drawLine(nodes[i][0], nodes[i][1], nodes[j][0], nodes[j][1], PALETTE.borderMuted, 2);
        }
      }
      // Central eCash vault
      c.fillCircle(cx, cy, 42, PALETTE.sage);
      c.strokeCircle(cx, cy, 42, PALETTE.ink, 3);
      c.drawScrupleGlyph(cx, cy, 44, PALETTE.white);
      // 5 Guardian nodes
      nodes.forEach(([nx, ny], idx) => {
        c.fillCircle(nx, ny, 22, PALETTE.cream);
        c.strokeCircle(nx, ny, 22, opts.accent, 3);
        c.drawTextCentered(`G${idx + 1}`, nx, ny - 6, 2, PALETTE.ink, 1);
      });
      break;
    }

    case 'relay-package': {
      // Concentric Nostr Relay Signal Arcs + SQLite FTS5 Stack
      for (const rad of [112, 84, 56]) {
        c.strokeCircle(cx, cy - 12, rad, rad === 84 ? opts.accent : PALETTE.borderMuted, 2);
      }
      c.fillCircle(cx, cy - 12, 26, PALETTE.ink);
      c.fillCircle(cx, cy - 12, 12, PALETTE.sage);
      // Bottom storage stack bars (SQLite WAL + FTS5 + Blossom)
      for (let b = 0; b < 3; b += 1) {
        const by = cy + 44 + b * 24;
        c.fillRect(cx - 120, by, 240, 18, b === 0 ? opts.softTint : PALETTE.paper);
        c.strokeRect(cx - 120, by, 240, 18, PALETTE.ink, 2);
        const label = b === 0 ? 'NOSTR RELAY STACK' : b === 1 ? 'FAST SEARCH INDEX' : 'MEDIA HOSTING';
        c.drawTextCentered(label, cx, by + 3, 2, PALETTE.ink, 1);
      }
      break;
    }
  }

  // Bottom typographic ledger band
  c.fillRect(28, H - 90, W - 56, 62, PALETTE.cream);
  c.drawLine(28, H - 90, W - 28, H - 90, PALETTE.ink, 2);
  c.drawText(opts.titleLabel.slice(0, 38), 44, H - 76, 3, PALETTE.ink, 1);
  c.drawText(opts.merchantLabel.slice(0, 52), 44, H - 48, 2, PALETTE.inkMuted, 1);

  c.addSubtlePaperGrain(opts.seed);
  return c.toPngBuffer();
}

function renderMerchantAvatarPng(initials: string, accent: RGB, seed: number): Buffer {
  const S = 256;
  const c = new PixelCanvas(S, S, PALETTE.paper);
  c.strokeRect(10, 10, S - 20, S - 20, PALETTE.ink, 4);
  c.strokeRect(18, 18, S - 36, S - 36, accent, 2);
  c.fillCircle(S / 2, S / 2, 78, accent);
  c.strokeCircle(S / 2, S / 2, 78, PALETTE.ink, 3);
  c.strokeCircle(S / 2, S / 2, 68, PALETTE.cream, 2);
  c.drawTextCentered(initials.slice(0, 2), S / 2, S / 2 - 22, 7, PALETTE.white, 2);
  c.addSubtlePaperGrain(seed);
  return c.toPngBuffer();
}

function truncateWordBoundary(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const base = lastSpace > Math.floor(maxChars * 0.5) ? sliced.slice(0, lastSpace) : sliced;
  return `${base.replace(/[,;&\s.-]+$/, '')}...`;
}

function renderMerchantBannerPng(
  name: string,
  tagline: string,
  accent: RGB,
  softTint: RGB,
  seed: number,
): Buffer {
  const W = 1200;
  const H = 240;
  const c = new PixelCanvas(W, H, PALETTE.paper);
  for (let gx = 40; gx < W - 40; gx += 40) {
    c.drawLine(gx, 16, gx, H - 16, PALETTE.grid, 1);
  }
  for (let gy = 20; gy < H - 20; gy += 40) {
    c.drawLine(16, gy, W - 16, gy, PALETTE.grid, 1);
  }
  c.strokeRect(16, 16, W - 32, H - 32, PALETTE.ink, 2);
  c.fillRect(28, 28, W - 56, H - 56, softTint);
  c.strokeRect(28, 28, W - 56, H - 56, accent, 2);

  // Left emblem medallion
  c.fillCircle(128, H / 2, 62, PALETTE.cream);
  c.strokeCircle(128, H / 2, 62, PALETTE.ink, 3);
  c.fillCircle(128, H / 2, 48, accent);
  c.drawScrupleGlyph(128, H / 2, 52, PALETTE.white);

  // Storefront title & tagline (auto-fitted cleanly inside inner panel bounds)
  const textX = 246;
  const maxTextW = W - 56 - textX;
  c.fillRect(218, 56, 10, 128, accent);

  let titleScale = 5;
  let titleTracking = 2;
  if (c.measureText(name, titleScale, titleTracking) > maxTextW) {
    titleScale = 4;
    titleTracking = 1;
  }
  if (c.measureText(name, titleScale, titleTracking) > maxTextW) {
    titleScale = 3;
    titleTracking = 1;
  }
  c.drawText(name, textX, 66, titleScale, PALETTE.ink, titleTracking);

  const maxTagChars = Math.floor(maxTextW / ((5 + 1) * 2));
  const safeTagline = truncateWordBoundary(tagline, maxTagChars);
  c.drawText(safeTagline, textX, 122, 2, PALETTE.inkMuted, 1);
  c.drawText('INSTANT PRIVATE SCRUPLE ECASH', textX, 158, 2, accent, 1);

  c.addSubtlePaperGrain(seed);
  return c.toPngBuffer();
}

// ---------------------------------------------------------------------------
// Deterministic Key Derivation (TEST KEYS ONLY — NEVER FOR MAINNET FUNDS)
// ---------------------------------------------------------------------------

interface SeedIdentity {
  label: string;
  secretKey: Uint8Array;
  pubkey: string;
}

function deriveSeedIdentity(label: string): SeedIdentity {
  const secretKey = new Uint8Array(
    createHash('sha256').update(`scruple-marketplace-seed-v1:key:${label}`).digest(),
  );
  const pubkey = getPublicKey(secretKey);
  return { label, secretKey, pubkey };
}

function signTemplate(secretKey: Uint8Array, template: UnsignedEventTemplate): NostrEvent {
  const signed = finalizeEvent(
    {
      kind: template.kind,
      created_at: template.created_at,
      tags: template.tags,
      content: template.content,
    },
    secretKey,
  ) as unknown as NostrEvent;

  if (!verifyEvent(signed as unknown as Parameters<typeof verifyEvent>[0])) {
    throw new Error(`Signed seed event failed Schnorr verification (kind=${signed.kind})`);
  }
  return signed;
}

// ---------------------------------------------------------------------------
// SQLite & Blossom Direct Persistence Helpers
// ---------------------------------------------------------------------------

function extractDTag(event: Pick<NostrEvent, 'kind' | 'tags'>): string | null {
  if (!isAddressableKind(event.kind)) return null;
  const found = event.tags.find((t) => Array.isArray(t) && t[0] === 'd');
  return found && typeof found[1] === 'string' ? found[1] : '';
}

function upsertEventToDb(
  db: DatabaseSync,
  event: NostrEvent,
  moderationStatus: ModerationStatus = 'approved',
): void {
  const dTag = extractDTag(event);

  db.exec('BEGIN IMMEDIATE');
  try {
    if (isReplaceableKind(event.kind)) {
      const oldRows = db
        .prepare('SELECT id FROM events WHERE pubkey = ? AND kind = ?')
        .all(event.pubkey, event.kind) as Array<{ id: string }>;
      for (const row of oldRows) {
        deleteEventFromSearch(db, row.id);
      }
      db.prepare('DELETE FROM events WHERE pubkey = ? AND kind = ?').run(event.pubkey, event.kind);
    } else if (isAddressableKind(event.kind) && dTag !== null) {
      const oldRows = db
        .prepare('SELECT id FROM events WHERE pubkey = ? AND kind = ? AND d_tag = ?')
        .all(event.pubkey, event.kind, dTag) as Array<{ id: string }>;
      for (const row of oldRows) {
        deleteEventFromSearch(db, row.id);
      }
      db.prepare('DELETE FROM events WHERE pubkey = ? AND kind = ? AND d_tag = ?').run(
        event.pubkey,
        event.kind,
        dTag,
      );
    } else {
      deleteEventFromSearch(db, event.id);
      db.prepare('DELETE FROM events WHERE id = ?').run(event.id);
    }

    db.prepare(
      `INSERT INTO events
         (id, pubkey, created_at, kind, d_tag, tags_json, content, sig, raw_json, moderation_status, moderated_by, moderated_at, moderation_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '')`,
    ).run(
      event.id,
      event.pubkey,
      event.created_at,
      event.kind,
      dTag,
      JSON.stringify(event.tags),
      event.content,
      event.sig,
      JSON.stringify(event),
      moderationStatus,
    );

    const insertTag = db.prepare(
      'INSERT INTO event_tags (event_id, tag_name, tag_value) VALUES (?, ?, ?)',
    );
    const seen = new Set<string>();
    for (const tag of event.tags) {
      if (
        Array.isArray(tag) &&
        tag.length >= 2 &&
        typeof tag[0] === 'string' &&
        /^[a-zA-Z0-9_-]{1,32}$/.test(tag[0]) &&
        typeof tag[1] === 'string' &&
        tag[1].length <= 256
      ) {
        const key = `${tag[0]}\u0000${tag[1]}`;
        if (!seen.has(key)) {
          seen.add(key);
          insertTag.run(event.id, tag[0], tag[1]);
        }
      }
    }

    // Strictly index ONLY approved public events in NIP-50 FTS5 (NEVER pending/rejected/removed!)
    if (moderationStatus === 'approved') {
      indexEventForSearch(db, event);
    } else {
      deleteEventFromSearch(db, event.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function storeBlossomPng(
  db: DatabaseSync,
  blossomDir: string,
  pubkey: string,
  pngBytes: Buffer,
  timestampSec: number,
): string {
  const sha256 = createHash('sha256').update(pngBytes).digest('hex');
  const blobPath = join(blossomDir, sha256.slice(0, 2), sha256);
  mkdirSync(dirname(blobPath), { recursive: true });
  if (!existsSync(blobPath)) {
    writeFileSync(blobPath, pngBytes);
  }

  db.prepare(
    `INSERT INTO blossom_blobs
       (sha256, pubkey, mime_type, size, extension, created_at, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sha256) DO UPDATE SET
       mime_type = excluded.mime_type,
       size = excluded.size,
       extension = excluded.extension,
       uploaded_at = excluded.uploaded_at`,
  ).run(sha256, pubkey, 'image/png', pngBytes.byteLength, 'png', timestampSec, timestampSec);

  return `/media/${sha256}.png`;
}

// ---------------------------------------------------------------------------
// Main Seed Orchestration
// ---------------------------------------------------------------------------

export interface SeedDevOptions {
  dbPath?: string;
  blossomDir?: string;
  network?: ScrupleNetwork;
  /** Deterministic anchor unix timestamp in seconds (defaults to today 00:00 UTC). */
  baseTimestamp?: number;
}

export interface SeedDevSummary {
  dbPath: string;
  blossomDir: string;
  network: ScrupleNetwork;
  merchants: number;
  buyers: number;
  listings: number;
  pendingListings: number;
  receipts: number;
  reviews: number;
  replies: number;
  blossomBlobs: number;
  totalEvents: number;
}

export function seedDevDatabase(options: SeedDevOptions = {}): SeedDevSummary {
  const dbPath = resolve(
    options.dbPath ?? process.env.DATABASE_PATH?.trim() ?? './data/scruple-marketplace.sqlite',
  );
  const blossomDir = resolve(
    options.blossomDir ?? process.env.BLOSSOM_STORAGE_DIR?.trim() ?? './data/blossom',
  );
  const network: ScrupleNetwork =
    options.network ?? normalizeNetwork(process.env.SCRUPLE_NETWORK) ?? 'mainnet';
  const anchor = options.baseTimestamp ?? Math.floor(Date.now() / 1000 / 3600) * 3600;
  const HOUR = 3600;
  const DAY = 86_400;
  const mints = [...DEFAULT_MAINNET_ECASH_MINTS];

  mkdirSync(blossomDir, { recursive: true });
  const db = openDatabase(dbPath);

  let blobCount = 0;
  let totalEvents = 0;
  const save = (ev: NostrEvent, moderationStatus: ModerationStatus = 'approved'): void => {
    upsertEventToDb(db, ev, moderationStatus);
    totalEvents += 1;
  };
  const savePng = (pubkey: string, buf: Buffer, ts: number): string => {
    blobCount += 1;
    return storeBlossomPng(db, blossomDir, pubkey, buf, ts);
  };

  try {
    // 1. Derive deterministic identities (4 merchants + 3 buyers)
    const barry = deriveSeedIdentity('merchant-barry-studio');
    const foundry = deriveSeedIdentity('merchant-foundry-hardware');
    const ink = deriveSeedIdentity('merchant-ink-ledger-press');
    const mintops = deriveSeedIdentity('merchant-mintops-collective');

    const elena = deriveSeedIdentity('buyer-elena-vance');
    const marcus = deriveSeedIdentity('buyer-marcus-chen');
    const sora = deriveSeedIdentity('buyer-sora-takahashi');

    // 2. Seed Merchant Profiles (kind: 0) & Stalls (kind: 30017) with Blossom Avatars & Banners
    const merchantDefs = [
      {
        id: barry,
        initials: 'BS',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        handle: 'barrystudio',
        displayName: "Barry's Engineering Studio",
        nip05: 'barry@marketplace.scruple.money',
        tagline: 'Fixed-scope software engineering, brand design & starter kits paid in Scruple.',
        about:
          'Independent full-stack TypeScript, Rust, and brand design practice. Fixed milestones, written deliverables, and direct Scruple eCash or on-chain checkout.',
        location: 'Austin, TX (Remote Worldwide)',
        shippingOrigin: null,
        shippingPolicy: 'All engineering and design deliverables are shipped digitally via signed Git bundles, PR reviews, or encrypted archives.',
        returnPolicy: 'Every fixed-scope engagement includes one structured revision pass at no extra charge.',
        responseTime: 'Within 6 hours',
        website: 'https://scruple.money',
        rails: ['xsl-ecash', 'xsl-l1'] as const,
        createdAt: anchor - 20 * DAY,
      },
      {
        id: foundry,
        initials: 'FH',
        accent: PALETTE.olive,
        tint: PALETTE.oliveSoft,
        handle: 'foundryhw',
        displayName: 'Foundry Hardware Co.',
        nip05: 'foundry@marketplace.scruple.money',
        tagline: 'Precision-milled RandomX frames, numbered medallions & wearable goods.',
        about:
          'Small-batch open hardware and workshop shop machining anodized mining frames, numbered brass medallions, and washed linen apparel from Austin, Texas.',
        location: 'Austin, TX, USA',
        shippingOrigin: 'Austin, TX, USA',
        shippingPolicy: 'In-stock orders dispatch within 2 business days in discreet, unbranded archival packaging with tracking sent via encrypted order chat.',
        returnPolicy: '30-day hardware replacement warranty for manufacturing defects. Open-source schematics included.',
        responseTime: 'Within 12 hours',
        website: 'https://scruple.money',
        rails: ['xsl-ecash', 'xsl-l1'] as const,
        createdAt: anchor - 18 * DAY,
      },
      {
        id: ink,
        initials: 'IL',
        accent: PALETTE.gold,
        tint: PALETTE.goldSoft,
        handle: 'inkandledger',
        displayName: 'Ink & Ledger Press',
        nip05: 'press@marketplace.scruple.money',
        tagline: 'Archival clothbound monographs, brass desk instruments & small-batch Portland coffee.',
        about:
          'Independent letterpress studio, bookbinder, and specialty goods workshop producing durable books, heirloom desk objects, and fresh small-batch coffee in Portland.',
        location: 'Portland, OR, USA',
        shippingOrigin: 'Portland, OR, USA',
        shippingPolicy: 'Books and parcels ship in rigid corner-protected archival mailers via USPS Priority or DHL Express.',
        returnPolicy: 'Damaged-in-transit items are replaced immediately upon photo verification.',
        responseTime: 'Within 24 hours',
        website: 'https://scruple.money',
        rails: ['xsl-ecash', 'xsl-l1'] as const,
        createdAt: anchor - 16 * DAY,
      },
      {
        id: mintops,
        initials: 'MO',
        accent: PALETTE.sageDark,
        tint: PALETTE.oliveSoft,
        handle: 'mintops',
        displayName: 'MintOps Collective',
        nip05: 'ops@marketplace.scruple.money',
        tagline: 'Scruple eCash mints, hardened Nostr relays & private server infrastructure.',
        about:
          'Systems operators specializing in Scruple eCash mints, self-hosted Nostr relays, deployment blueprints, and private Linux server infrastructure.',
        location: 'Zurich / Global Remote',
        shippingOrigin: null,
        shippingPolicy: 'Delivered via encrypted handoff call, reproducible Ansible/systemd playbooks, and signed checksums.',
        returnPolicy: '14-day post-deployment stabilization support included with every ops package.',
        responseTime: 'Within 8 hours',
        website: 'https://scruple.money',
        rails: ['xsl-ecash', 'xsl-l1'] as const,
        createdAt: anchor - 14 * DAY,
      },
    ];

    for (let i = 0; i < merchantDefs.length; i += 1) {
      const m = merchantDefs[i];
      const avatarUrl = savePng(
        m.id.pubkey,
        renderMerchantAvatarPng(m.initials, m.accent, 1001 + i),
        m.createdAt,
      );
      const bannerUrl = savePng(
        m.id.pubkey,
        renderMerchantBannerPng(m.displayName, m.tagline, m.accent, m.tint, 2001 + i),
        m.createdAt,
      );

      save(
        signTemplate(m.id.secretKey, {
          kind: NOSTR_KINDS.METADATA,
          created_at: m.createdAt,
          tags: [],
          content: JSON.stringify({
            name: m.handle,
            display_name: m.displayName,
            about: m.about,
            picture: avatarUrl,
            banner: bannerUrl,
            nip05: m.nip05,
            website: m.website,
          }),
        }),
      );

      save(
        signTemplate(
          m.id.secretKey,
          buildStallTemplate(
            {
              stallId: 'default',
              name: m.displayName,
              tagline: m.tagline,
              description: m.about,
              avatarUrl,
              bannerUrl,
              location: m.location,
              shippingOrigin: m.shippingOrigin,
              shippingPolicy: m.shippingPolicy,
              returnPolicy: m.returnPolicy,
              responseTime: m.responseTime,
              acceptedRails: m.rails,
              ecashMints: mints,
              website: m.website,
              createdAt: m.createdAt + 60,
            },
            network,
          ),
        ),
      );
    }

    // 3. Seed Buyer Profiles (kind: 0)
    const buyerDefs = [
      {
        id: elena,
        initials: 'EV',
        accent: PALETTE.rust,
        name: 'elenavance',
        displayName: 'Elena Vance',
        about: 'Cryptography researcher & hardware collector paying with Scruple.',
      },
      {
        id: marcus,
        initials: 'MC',
        accent: PALETTE.olive,
        name: 'marcuschen',
        displayName: 'Marcus Chen',
        about: 'Relay operator, RandomX solo miner, and open-source contributor.',
      },
      {
        id: sora,
        initials: 'ST',
        accent: PALETTE.gold,
        name: 'soratakahashi',
        displayName: 'Sora Takahashi',
        about: 'Product engineer & archival book collector.',
      },
    ];

    buyerDefs.forEach((b, idx) => {
      const ts = anchor - (12 - idx) * DAY;
      const avatarUrl = savePng(
        b.id.pubkey,
        renderMerchantAvatarPng(b.initials, b.accent, 3001 + idx),
        ts,
      );
      save(
        signTemplate(b.id.secretKey, {
          kind: NOSTR_KINDS.METADATA,
          created_at: ts,
          tags: [],
          content: JSON.stringify({
            name: b.name,
            display_name: b.displayName,
            about: b.about,
            picture: avatarUrl,
          }),
        }),
      );
    });

    // 4. Seed 12 Diverse Approved Listings (kind: 30402) across 12 distinct categories
    const listingSpecs: Array<{
      merchant: SeedIdentity;
      merchantName: string;
      plate: string;
      plateTitle: string;
      motif: ArtworkMotif;
      accent: RGB;
      tint: RGB;
      input: Omit<MarketplaceListingInput, 'images' | 'xslAddress' | 'ecashMints'>;
    }> = [
      // --- Barry's Engineering Studio (4 digital/service listings across 4 categories) ---
      {
        merchant: barry,
        merchantName: "BARRY'S ENGINEERING STUDIO",
        plate: 'PLATE I',
        plateTitle: 'TYPESCRIPT & RUST CODE REVIEW',
        motif: 'code-review',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'typescript-rust-code-review',
          title: 'Full-Stack TypeScript & Rust Code Review',
          summary:
            'Line-by-line architecture, concurrency, type-safety, and security review for up to 15,000 LOC with actionable patch suggestions.',
          description: `### Scope & Methodology

Send a private Git repository URL or signed diff bundle inside the encrypted order chat. I perform a deep manual audit covering:

- **Correctness & Edge Cases:** Integer overflow, async race conditions, error propagation, and input boundary handling.
- **Security & Data Hygiene:** XSS/SSRF vectors, SQLite parameterization, signature verification, and secret handling.
- **Performance & Maintainability:** Hot-path allocations, bundle bloat, and idiomatic TypeScript / Rust refactoring.

### Handoff
You receive a structured Markdown report categorized by severity (**Critical / High / Medium / Suggestion**), concrete diff patches for top findings, and a 30-minute async Q&A follow-up. Instant private settlement via **Scruple eCash**.`,
          listingType: 'service',
          category: 'code-review-audit',
          priceGrains: 1_500_000_000, // 15 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          turnaround: '3 business days',
          deliverables: [
            'Severity-ranked Markdown code review report',
            'Concrete patch diffs for high-priority issues',
            'Async follow-up pass on your remediation PR',
          ],
          requirements:
            'Share repository access (or git bundle) and key threat-model priorities in the encrypted order brief.',
          specs: [
            { label: 'Scope Cap', value: 'Up to 15,000 LOC' },
            { label: 'Languages', value: 'TypeScript, Rust, SQLite, Node.js' },
            { label: 'Follow-Up', value: '1 Remediation PR Pass Included' },
          ],
          tags: ['code-review', 'typescript', 'rust', 'audit', 'ecash'],
          stallId: 'default',
          createdAt: anchor - 9 * DAY,
        },
      },
      {
        merchant: barry,
        merchantName: "BARRY'S ENGINEERING STUDIO",
        plate: 'PLATE II',
        plateTitle: 'COMPLETE EDITORIAL WEBSITE BUILD',
        motif: 'website-build',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'complete-editorial-website-build',
          title: 'Complete Editorial Website Build (Design + Code)',
          summary:
            'Bespoke, fast, zero-bloat web application or flagship marketing site built in React, Vite & TypeScript with custom typography.',
          description: `### Built to Last, Not to Bloat

A complete fixed-price web build from visual system through production deployment. No cookie-cutter templates, no tracking scripts, and sub-second page loads.

- Custom responsive design system (Light + Dark editorial themes)
- Clean semantic HTML, accessible keyboard navigation, and Open Graph metadata
- Optional Nostr, Scruple eCash payments & media hosting integration
- Full source ownership handed over via Git repository with CI checks`,
          listingType: 'service',
          category: 'web-app-builds',
          priceGrains: 12_000_000_000, // 120 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          turnaround: '10 business days',
          deliverables: [
            'Custom design system & responsive React/TypeScript codebase',
            'Lighthouse 95+ performance & accessibility baseline',
            'Production Docker / systemd deployment guide',
          ],
          requirements:
            'Include brand goals, page count (up to 6 views), and target launch window in the encrypted order brief.',
          specs: [
            { label: 'Stack', value: 'React 19, Vite, TypeScript' },
            { label: 'Pages Included', value: 'Up to 6 custom views' },
            { label: 'Revisions', value: '2 structured review rounds' },
          ],
          tags: ['web-build', 'frontend', 'react', 'typescript', 'ecash'],
          stallId: 'default',
          createdAt: anchor - 8 * DAY,
        },
      },
      {
        merchant: barry,
        merchantName: "BARRY'S ENGINEERING STUDIO",
        plate: 'PLATE III',
        plateTitle: 'EDITORIAL BRAND IDENTITY PACK',
        motif: 'design-kit',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'editorial-brand-identity-kit',
          title: 'Editorial Brand Identity & Visual System Pack',
          summary:
            'Custom wordmark, emblem SVG suite, archival color tokens, typography pairing, and social preview templates delivered in 5 days.',
          description: `### Cohesive Visual Identity Without Agency Bloat

Everything a new storefront, software product, or independent studio needs to look unmistakably intentional across web, print, and social previews:

- Primary logo mark, monochrome stamp, and favicon/app-icon suite in clean hand-optimized SVG
- Light & Dark color token palette with WCAG AA contrast ratios pre-verified
- Typography pairing guide plus reusable Open Graph & storefront banner templates`,
          listingType: 'service',
          category: 'design-media',
          priceGrains: 4_800_000_000, // 48 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          turnaround: '5 business days',
          deliverables: [
            'Master SVG wordmark, emblem, and icon pack',
            'CSS design tokens & typography specimen sheet',
            'Editable storefront banner & social card templates',
          ],
          requirements:
            'Share your project name, audience, and 2–3 visual references inside the encrypted order brief.',
          specs: [
            { label: 'Formats', value: 'SVG, PNG, Figma & CSS Tokens' },
            { label: 'Concepts', value: '2 Initial Directions + 2 Revisions' },
            { label: 'License', value: '100% Commercial Ownership' },
          ],
          tags: ['branding', 'design', 'logo', 'svg', 'ui-ux'],
          stallId: 'default',
          createdAt: anchor - 7 * DAY,
        },
      },
      {
        merchant: barry,
        merchantName: "BARRY'S ENGINEERING STUDIO",
        plate: 'PLATE IV',
        plateTitle: 'ECASH STOREFRONT STARTER KIT',
        motif: 'software-kit',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'ecash-storefront-starter-kit',
          title: 'TypeScript eCash Storefront & CLI Starter Kit',
          summary:
            'Production-ready TypeScript template for indie merchants accepting instant Scruple eCash payments with digital delivery hooks.',
          description: `### Ship Your Own eCash Storefront in an Afternoon

Clean, modular MIT-licensed TypeScript codebase with zero third-party payment processor lock-in:

- Responsive product catalog, cart, and instant **Scruple eCash** checkout drawer
- Built-in token verification helpers and webhook/email digital fulfillment pipeline
- Full Vitest suite, SQLite storage layer, and single-command Dockerfile`,
          listingType: 'digital',
          category: 'software-templates',
          priceGrains: 3_500_000_000, // 35 XSL
          acceptedRails: ['xsl-ecash'],
          status: 'active',
          turnaround: 'Instant download',
          deliverables: [
            'Complete TypeScript + Vite + Node starter repository (.tar.gz)',
            'CLI checkout & receipt generator scripts',
            'Deployment playbook & 14-day setup Q&A',
          ],
          requirements:
            'Indicate whether you prefer SQLite or PostgreSQL storage so we include the matching starter config.',
          specs: [
            { label: 'Stack', value: 'TypeScript, React 19, Node 22+' },
            { label: 'License', value: 'MIT (Unlimited Commercial Projects)' },
          ],
          tags: ['template', 'typescript', 'starter-kit', 'ecash', 'cli'],
          stallId: 'default',
          createdAt: anchor - 6 * DAY,
        },
      },

      // --- Foundry Hardware Co. (3 physical goods across 3 categories) ---
      {
        merchant: foundry,
        merchantName: 'FOUNDRY HARDWARE CO.',
        plate: 'PLATE V',
        plateTitle: 'RANDOMX ANODIZED MINING FRAME',
        motif: 'mining-frame',
        accent: PALETTE.olive,
        tint: PALETTE.oliveSoft,
        input: {
          slug: 'randomx-mining-rig-frame',
          title: 'RandomX Open-Air Mining Rig Frame (Anodized Aluminum)',
          summary:
            'CNC-milled 6061 aluminum open-air frame engineered for quiet high-airflow CPU RandomX rigs with ATX/mATX & triple 140mm fan rails.',
          description: `### Engineered for Silent 24/7 RandomX Hashing

Precision-cut from 3mm matte-anodized 6061 aluminum extrusion with stainless steel socket-head hardware. Built to keep multi-core Ryzen and EPYC RandomX rigs cool without server-rack jet noise.

- Fits ATX, micro-ATX, and mini-ITX boards on brass standoffs
- Integrated mounting bar for three 120mm or 140mm low-RPM fans
- Dual ATX PSU bay with vibration-damping silicone pads
- Ships flat-packed with hex driver and printed assembly sheet`,
          listingType: 'physical',
          category: 'hardware-electronics',
          priceGrains: 4_200_000_000, // 42 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          stock: 14,
          condition: 'new',
          location: 'Austin, TX, USA',
          shippingZones: [
            {
              id: 'us-ground',
              name: 'US Ground (Insured)',
              priceGrains: 250_000_000, // 2.5 XSL
              regions: ['US'],
              eta: '3–5 business days',
            },
            {
              id: 'intl-dhl',
              name: 'International Express (DHL)',
              priceGrains: 750_000_000, // 7.5 XSL
              regions: ['CA', 'EU', 'UK', 'JP', 'AU'],
              eta: '5–9 business days',
            },
          ],
          specs: [
            { label: 'Material', value: '6061-T6 Matte Anodized Aluminum' },
            { label: 'Dimensions', value: '440 × 310 × 260 mm' },
            { label: 'Weight', value: '2.4 kg' },
            { label: 'Hardware', value: 'M3 / M4 Stainless Hex Kit Included' },
          ],
          tags: ['randomx', 'mining', 'hardware', 'aluminum', 'chassis'],
          stallId: 'default',
          createdAt: anchor - 5 * DAY,
        },
      },
      {
        merchant: foundry,
        merchantName: 'FOUNDRY HARDWARE CO.',
        plate: 'PLATE VI',
        plateTitle: 'SCRUPLE ENAMEL & BRASS MEDALLION',
        motif: 'coin-medallion',
        accent: PALETTE.gold,
        tint: PALETTE.goldSoft,
        input: {
          slug: 'scruple-enamel-coin-medallion',
          title: 'Scruple Enamel & Brass Coin Medallion (Numbered)',
          summary:
            'Heavyweight 45mm solid antique brass commemorative medallion inlaid with sage hard enamel and an embossed apothecary ℈ emblem.',
          description: `### First-Series Numbered Desk Artifact

Struck from 4mm solid brass, hand-filled with Scruple sage cloisonné enamel (` + '`#78A47B`' + `), and edge-stamped with an individual serial number out of 250.

- **Obverse:** Raised apothecary scruple glyph (` + '`℈`' + `) within a milled double-rule border
- **Reverse:** Engraved atomic conversion table (` + '`1 XSL = 100,000,000 GRAINS`' + `)
- Presented in a stitched cotton archival pouch with wax-sealed certificate card`,
          listingType: 'physical',
          category: 'art-collectibles',
          priceGrains: 450_000_000, // 4.5 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          stock: 37,
          condition: 'handmade',
          location: 'Austin, TX, USA',
          shippingZones: [
            {
              id: 'us-firstclass',
              name: 'US Tracked Mailer',
              priceGrains: 60_000_000, // 0.6 XSL
              regions: ['US'],
              eta: '3–5 business days',
            },
            {
              id: 'intl-air',
              name: 'International Tracked Packet',
              priceGrains: 180_000_000, // 1.8 XSL
              regions: ['Worldwide'],
              eta: '7–14 business days',
            },
          ],
          specs: [
            { label: 'Diameter', value: '45 mm (4 mm thick)' },
            { label: 'Mass', value: '52 grams solid brass' },
            { label: 'Edition', value: 'Series I, Individually Numbered /250' },
          ],
          tags: ['medallion', 'brass', 'collectible', 'enamel', 'scruple'],
          stallId: 'default',
          createdAt: anchor - 4 * DAY,
        },
      },
      {
        merchant: foundry,
        merchantName: 'FOUNDRY HARDWARE CO.',
        plate: 'PLATE VII',
        plateTitle: 'WASHED LINEN SCRUPLE CAP',
        motif: 'linen-cap',
        accent: PALETTE.olive,
        tint: PALETTE.oliveSoft,
        input: {
          slug: 'washed-linen-scruple-cap',
          title: 'Heavyweight Washed Linen Scruple Cap (℈ Embroidered)',
          summary:
            'Unstructured 6-panel olive washed linen cap featuring a subtle sage & cream embroidered ℈ mark and solid brass buckle strap.',
          description: `### Subtle Everyday Wear

Cut from breathable 310gsm garment-washed Belgian linen in archival olive drab. Finished with low-profile embroidery of the Scruple ` + '`℈`' + ` mark—zero loud billboards, built to patina gracefully over years.

- Instant private checkout with **Scruple eCash**
- Solid antiqued brass slide buckle
- Cotton twill sweatband with woven Foundry Hardware label`,
          listingType: 'physical',
          category: 'apparel-merch',
          priceGrains: 225_000_000, // 2.25 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          stock: 24,
          condition: 'new',
          location: 'Austin, TX, USA',
          shippingZones: [
            {
              id: 'us-standard',
              name: 'US Tracked Box',
              priceGrains: 70_000_000, // 0.7 XSL
              regions: ['US'],
              eta: '3–5 business days',
            },
            {
              id: 'intl-packet',
              name: 'International Tracked',
              priceGrains: 200_000_000, // 2 XSL
              regions: ['Worldwide'],
              eta: '7–12 business days',
            },
          ],
          specs: [
            { label: 'Fabric', value: '310 gsm Garment-Washed Linen' },
            { label: 'Colorway', value: 'Archival Olive / Sage Stitch' },
            { label: 'Closure', value: 'Solid Brass Clasp (One Size)' },
          ],
          tags: ['cap', 'apparel', 'linen', 'clothing', 'ecash'],
          stallId: 'default',
          createdAt: anchor - 3 * DAY,
        },
      },

      // --- Ink & Ledger Press (3 physical goods across 3 categories) ---
      {
        merchant: ink,
        merchantName: 'INK & LEDGER PRESS',
        plate: 'PLATE VIII',
        plateTitle: 'SCRUPLE WHITEPAPER HARDCOVER',
        motif: 'whitepaper-book',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'scruple-whitepaper-hardcover-edition',
          title: 'Scruple Technical Whitepaper — Linen Hardcover Edition',
          summary:
            'Smyth-sewn rust bookcloth hardcover printing of the complete Scruple & eCash specifications on 120gsm warm archival cotton paper.',
          description: `### Built for the Reference Shelf

Typeset in Newsreader and JetBrains Mono with wide marginalia, complete protocol test vectors, cryptographic parameter tables, and eCash architecture diagrams.

- **Binding:** Smyth-sewn signatures that lay completely flat on a workbench
- **Cover:** Rust Japanese bookcloth stamped in matte gold foil
- **Paper:** Acid-free 120gsm warm natural cotton-rag text stock (168 pages)
- Includes a woven terracotta ribbon bookmark and letterpress colophon card`,
          listingType: 'physical',
          category: 'books-print',
          priceGrains: 650_000_000, // 6.5 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          stock: 42,
          condition: 'new',
          location: 'Portland, OR, USA',
          shippingZones: [
            {
              id: 'us-media',
              name: 'US Rigid Book Mailer',
              priceGrains: 80_000_000, // 0.8 XSL
              regions: ['US'],
              eta: '3–6 business days',
            },
            {
              id: 'intl-book',
              name: 'International Priority Mailer',
              priceGrains: 260_000_000, // 2.6 XSL
              regions: ['CA', 'EU', 'UK', 'JP', 'AU'],
              eta: '6–10 business days',
            },
          ],
          specs: [
            { label: 'Extent', value: '168 Pages, Smyth-Sewn Hardcover' },
            { label: 'Paper', value: '120 gsm Acid-Free Warm Cotton Stock' },
            { label: 'Trim Size', value: '170 × 240 mm' },
          ],
          tags: ['book', 'whitepaper', 'hardcover', 'print', 'ecash'],
          stallId: 'default',
          createdAt: anchor - 48 * HOUR,
        },
      },
      {
        merchant: ink,
        merchantName: 'INK & LEDGER PRESS',
        plate: 'PLATE IX',
        plateTitle: 'APOTHECARY BRASS WEIGHT SET',
        motif: 'brass-weights',
        accent: PALETTE.gold,
        tint: PALETTE.goldSoft,
        input: {
          slug: 'apothecary-brass-scruple-weight-set',
          title: 'Apothecary Brass Scruple Weight Set (1℈–24℈)',
          summary:
            'Machined C360 solid brass historical apothecary weights calibrated in authentic Roman/Troy scruples (20 grains each) in a walnut block.',
          description: `### The Historical Unit Behind the Currency

Before Scruple became a post-quantum digital cash currency, a *scruple* (` + '`℈`' + `) was the apothecary standard of exactly **20 grains** (` + '`~1.296 g`' + `).

This heirloom desk set includes six precision-turned solid C360 brass calibration weights—**1℈, 2℈, 4℈, 8℈, 12℈, and 24℈**—nested inside an oiled American black walnut presentation block with brass tweezers.`,
          listingType: 'physical',
          category: 'home-goods',
          priceGrains: 1_800_000_000, // 18 XSL
          acceptedRails: ['xsl-l1'],
          status: 'active',
          stock: 6,
          condition: 'handmade',
          location: 'Portland, OR, USA',
          shippingZones: [
            {
              id: 'us-insured',
              name: 'US Insured Priority',
              priceGrains: 140_000_000, // 1.4 XSL
              regions: ['US'],
              eta: '2–4 business days',
            },
            {
              id: 'intl-express',
              name: 'International Insured Express',
              priceGrains: 420_000_000, // 4.2 XSL
              regions: ['Worldwide'],
              eta: '5–9 business days',
            },
          ],
          specs: [
            { label: 'Weights', value: '1℈, 2℈, 4℈, 8℈, 12℈, 24℈ (Solid Brass)' },
            { label: 'Case', value: 'Oiled American Black Walnut Block' },
            { label: 'Tolerance', value: '±0.02 g Calibration Machined' },
          ],
          tags: ['brass', 'weights', 'desk', 'home', 'handmade'],
          stallId: 'default',
          createdAt: anchor - 36 * HOUR,
        },
      },
      {
        merchant: ink,
        merchantName: 'INK & LEDGER PRESS',
        plate: 'PLATE X',
        plateTitle: 'PORTLAND SINGLE-ORIGIN COFFEE',
        motif: 'coffee-bag',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'portland-single-origin-coffee-roast',
          title: 'Small-Batch Single-Origin Pour-Over Coffee (1 lb Whole Bean)',
          summary:
            'Fresh-roasted washed Ethiopian Yirgacheffe whole beans with notes of bergamot, dark cocoa, and toasted almond. Roasted weekly in Portland.',
          description: `### Roasted to Order in Small 10 lb Batches

Sourced from high-elevation smallholder farms in Gedeb, Ethiopia and light-medium roasted in Portland specifically for pour-over, AeroPress, and crisp espresso extraction.

- **Tasting Notes:** Bergamot citrus, raw honey, cocoa nib, and clean stone-fruit finish
- **Roast Schedule:** Roasted every Monday and Thursday; bagged warm in one-way valve kraft pouches
- **Instant Checkout:** Pay in seconds with private **Scruple eCash**`,
          listingType: 'physical',
          category: 'food-coffee-tea',
          priceGrains: 180_000_000, // 1.8 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          stock: 30,
          condition: 'new',
          location: 'Portland, OR, USA',
          shippingZones: [
            {
              id: 'us-fresh',
              name: 'US Priority Fresh Mailer',
              priceGrains: 50_000_000, // 0.5 XSL
              regions: ['US'],
              eta: '2–4 business days',
            },
            {
              id: 'intl-air',
              name: 'International Priority Air',
              priceGrains: 190_000_000, // 1.9 XSL
              regions: ['CA', 'EU', 'UK', 'JP'],
              eta: '5–9 business days',
            },
          ],
          specs: [
            { label: 'Origin', value: 'Gedeb, Yirgacheffe, Ethiopia' },
            { label: 'Process', value: 'Washed, Sun-Dried Raised Beds' },
            { label: 'Net Weight', value: '454 g (1 lb Whole Bean)' },
          ],
          tags: ['coffee', 'single-origin', 'pour-over', 'specialty-food', 'roast'],
          stallId: 'default',
          createdAt: anchor - 24 * HOUR,
        },
      },

      // --- MintOps Collective (2 digital/consulting listings across 2 categories) ---
      {
        merchant: mintops,
        merchantName: 'MINTOPS COLLECTIVE',
        plate: 'PLATE XI',
        plateTitle: 'SCRUPLE NODE & ECASH MINT SETUP',
        motif: 'federation-ops',
        accent: PALETTE.sageDark,
        tint: PALETTE.oliveSoft,
        input: {
          slug: 'ecash-mint-node-setup',
          title: 'Scruple Full Node & eCash Mint Hardening Setup',
          summary:
            'End-to-end deployment of a hardened Scruple full node and federated eCash mint with automated backups, monitoring, and failover.',
          description: `### Production-Grade Scruple eCash Infrastructure

We configure and harden your dedicated Linux / Proxmox LXC or bare-metal servers for running a reliable Scruple full node and federated eCash mint:

- Isolated systemd sandboxing, firewalling, and authenticated local RPC access
- Automated Prometheus / journald alerts for chain height lag, mint availability, and peer drops
- Encrypted offsite backup strategy & disaster recovery runbook tested live with your team`,
          listingType: 'service',
          category: 'consulting-ops',
          priceGrains: 6_000_000_000, // 60 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          turnaround: '4 business days',
          deliverables: [
            'Reproducible Ansible / shell provisioning scripts',
            'Hardened systemd units + Cloudflare Tunnel or WireGuard ingress',
            'Tested backup/restore & mint key ceremony checklist',
          ],
          requirements:
            'Share target OS (Debian 12 / Ubuntu 24.04), hosting environment, and quorum size in the private order brief.',
          specs: [
            { label: 'Target OS', value: 'Debian 12 / Proxmox LXC / Bare Metal' },
            { label: 'Support Window', value: '14 Days Post-Launch Included' },
          ],
          tags: ['ecash', 'mint', 'node', 'devops', 'consulting'],
          stallId: 'default',
          createdAt: anchor - 14 * HOUR,
        },
      },
      {
        merchant: mintops,
        merchantName: 'MINTOPS COLLECTIVE',
        plate: 'PLATE XII',
        plateTitle: 'NOSTR RELAY & MEDIA DEPLOY PACK',
        motif: 'relay-package',
        accent: PALETTE.sageDark,
        tint: PALETTE.oliveSoft,
        input: {
          slug: 'nostr-relay-blossom-deployment-pack',
          title: 'Production Nostr Relay & Media Host Deployment Package',
          summary:
            'Turnkey production blueprint: hardened systemd units, SQLite tuning scripts, Cloudflare Tunnel templates, and backup timers.',
          description: `### Launch a Self-Hosted Nostr Relay + Media Server in 20 Minutes

A curated, battle-tested digital deployment bundle engineered for Node SQLite relays and self-hosted media servers:

- Hardened ` + '`systemd`' + ` service units with strict filesystem sandboxing
- Automated online SQLite ` + '`.backup`' + ` + rsync media replication timers
- Rate-limit, authentication, and full-text search health probe scripts
- Instant digital delivery link sent inside your encrypted order chat + 24h onboarding Q&A`,
          listingType: 'digital',
          category: 'digital-downloads',
          priceGrains: 950_000_000, // 9.5 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          turnaround: 'Instant / 24h Q&A',
          deliverables: [
            'Signed tarball with systemd, backup & monitoring playbooks',
            '40-page Markdown operations manual',
            '24-hour async onboarding Q&A via encrypted direct message',
          ],
          requirements:
            'No prerequisites—simply indicate whether you run Debian/Proxmox or Docker so we highlight the matching profile.',
          specs: [
            { label: 'Format', value: 'Signed .tar.gz + SHA-256 Manifest' },
            { label: 'License', value: 'MIT (Unlimited Personal/Org Hosts)' },
          ],
          tags: ['nostr', 'relay', 'media', 'digital-download', 'systemd'],
          stallId: 'default',
          createdAt: anchor - 4 * HOUR,
        },
      },
    ];

    for (let i = 0; i < listingSpecs.length; i += 1) {
      const spec = listingSpecs[i];
      const platePng = renderEditorialPlatePng({
        plateLabel: spec.plate,
        categoryLabel: spec.input.category.replace(/-/g, ' '),
        titleLabel: spec.plateTitle,
        merchantLabel: spec.merchantName,
        accent: spec.accent,
        softTint: spec.tint,
        motif: spec.motif,
        seed: 5001 + i,
      });
      const imageUrl = savePng(spec.merchant.pubkey, platePng, spec.input.createdAt ?? anchor);

      const template = buildListingTemplate(
        {
          ...spec.input,
          images: [imageUrl],
          ecashMints: mints,
        },
        network,
      );
      save(signTemplate(spec.merchant.secretKey, template), 'approved');
    }

    // 4b. Seed 2 realistic PENDING listings awaiting admin / MCP agent moderation
    //     (strictly NOT indexed in events_fts and NOT visible to public REQ or OG meta!)
    const pendingListingSpecs: typeof listingSpecs = [
      {
        merchant: foundry,
        merchantName: 'FOUNDRY HARDWARE CO.',
        plate: 'QUEUE I',
        plateTitle: 'GRADE-5 TITANIUM SEED BACKUP PLATES',
        motif: 'cold-signer',
        accent: PALETTE.olive,
        tint: PALETTE.oliveSoft,
        input: {
          slug: 'titanium-seed-backup-plates',
          title: 'Hand-Finished Grade-5 Titanium Seed Backup Plates',
          summary:
            'Fireproof 2 mm Grade-5 titanium recovery plates with hand-beveled edges, brass bolts, and center-punch stamping jig.',
          description: `### Fireproof Offline Seed Preservation

Hand-finished from aerospace-grade **2 mm Grade-5 Titanium (Ti-6Al-4V)** with a melting point above 1,660°C, built for long-term storage of 24-word recovery phrases and private key backups:

- Precision laser-etched 24-word grid on both inner faces
- Includes hardened tungsten center punch and solid brass tamper-evident fasteners
- Ships worldwide in plain unbranded kraft packaging`,
          listingType: 'physical',
          category: 'crafts-handmade',
          priceGrains: 650_000_000, // 6.5 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          stock: 14,
          condition: 'handmade',
          location: 'Austin, TX, USA',
          shippingZones: [
            {
              id: 'us-priority',
              name: 'US Tracked Priority',
              priceGrains: 80_000_000, // 0.8 XSL
              regions: ['US'],
              eta: '2–4 business days',
            },
            {
              id: 'worldwide',
              name: 'Worldwide Tracked Air',
              priceGrains: 220_000_000, // 2.2 XSL
              regions: ['Worldwide'],
              eta: '6–10 business days',
            },
          ],
          specs: [
            { label: 'Alloy', value: 'Ti-6Al-4V Grade 5 (2 mm Thick)' },
            { label: 'Fire Rating', value: '1,660°C / Corrosion-Proof' },
          ],
          tags: ['titanium', 'seed-backup', 'handmade', 'metalwork', 'pending-demo'],
          stallId: 'default',
          createdAt: anchor - 2 * HOUR,
        },
      },
      {
        merchant: barry,
        merchantName: "BARRY'S ENGINEERING STUDIO",
        plate: 'QUEUE II',
        plateTitle: 'AI AGENT & AUTOMATION SPRINT',
        motif: 'code-review',
        accent: PALETTE.rust,
        tint: PALETTE.rustSoft,
        input: {
          slug: 'mcp-agent-integration-sprint',
          title: 'Custom AI Agent & MCP Automation Integration Sprint',
          summary:
            'Fixed-scope 5-day build of a Streamable HTTP MCP server, scoped agent API key auth, and automated workflow bots.',
          description: `### Sovereign AI Agent Tooling Over Streamable HTTP MCP

Need your personal AI agents to interact cleanly with a Nostr relay, eCash storefront, or internal ops dashboard?

- Standards-compliant **Streamable HTTP MCP** JSON-RPC 2.0 endpoint
- Scoped bearer API keys with SHA-256 hashing, constant-time checks, and immutable audit logs
- Automated integration test suite + ready-to-paste client configs for Claude Code, Cursor, and custom scripts`,
          listingType: 'service',
          category: 'ai-automation',
          priceGrains: 4_200_000_000, // 42 XSL
          acceptedRails: ['xsl-ecash', 'xsl-l1'],
          status: 'active',
          turnaround: '5 business days',
          deliverables: [
            'Typed Streamable HTTP MCP endpoint + JSON Schema tool definitions',
            'Scoped API key & signed request authentication middleware',
            'Full Vitest / Rust integration test suite + operator docs',
          ],
          requirements:
            'Provide a brief summary of your target APIs, required tool scopes, and deployment stack inside the encrypted order thread.',
          specs: [
            { label: 'Protocol', value: 'MCP Streamable HTTP' },
            { label: 'Stack', value: 'TypeScript / Node or Rust / Axum' },
          ],
          tags: ['mcp', 'ai-agents', 'automation', 'bots', 'pending-demo'],
          stallId: 'default',
          createdAt: anchor - 1 * HOUR,
        },
      },
    ];

    for (let i = 0; i < pendingListingSpecs.length; i += 1) {
      const spec = pendingListingSpecs[i];
      const platePng = renderEditorialPlatePng({
        plateLabel: spec.plate,
        categoryLabel: spec.input.category.replace(/-/g, ' '),
        titleLabel: spec.plateTitle,
        merchantLabel: spec.merchantName,
        accent: spec.accent,
        softTint: spec.tint,
        motif: spec.motif,
        seed: 7001 + i,
      });
      const imageUrl = savePng(spec.merchant.pubkey, platePng, spec.input.createdAt ?? anchor);

      const template = buildListingTemplate(
        {
          ...spec.input,
          images: [imageUrl],
          ecashMints: mints,
        },
        network,
      );
      save(signTemplate(spec.merchant.secretKey, template), 'pending');
    }

    // 5. Seed Mutually Verified Order Receipts (kind: 30403 — strictly privacy-preserving!)
    //    plus Realistic 4–5 Star Reviews (kind: 30404) and Merchant Replies (kind: 30405)
    const completedOrders: Array<{
      orderId: string;
      buyer: SeedIdentity;
      merchant: SeedIdentity;
      slug: string;
      completedAt: number;
      rating: 4 | 5;
      tags: string[];
      reviewText: string;
      replyText?: string;
    }> = [
      {
        orderId: 'ord-seed-001',
        buyer: elena,
        merchant: barry,
        slug: 'typescript-rust-code-review',
        completedAt: anchor - 6 * DAY,
        rating: 5,
        tags: ['clean-code', 'fast-delivery', 'great-communication', 'smooth-ecash'],
        reviewText:
          'Barry caught a subtle integer rounding bug in our fee calculator and two race conditions in our WebSocket reconnect loop. Report arrived in 48 hours with clean patch diffs ready to merge. Paid smoothly with instant eCash.',
        replyText:
          'Appreciate the clear threat model upfront, Elena! Glad the patch diffs dropped right into CI without friction.',
      },
      {
        orderId: 'ord-seed-002',
        buyer: marcus,
        merchant: barry,
        slug: 'ecash-storefront-starter-kit',
        completedAt: anchor - 3 * DAY,
        rating: 5,
        tags: ['above-and-beyond', 'clean-code', 'responsive', 'smooth-ecash'],
        reviewText:
          'Cleanest TypeScript storefront template I have bought—eCash verification and SQLite migrations worked out of the box and saved us weeks of setup.',
      },
      {
        orderId: 'ord-seed-003',
        buyer: marcus,
        merchant: foundry,
        slug: 'randomx-mining-rig-frame',
        completedAt: anchor - 4 * DAY,
        rating: 5,
        tags: ['fast-shipping', 'well-packaged', 'great-quality', 'smooth-ecash'],
        reviewText:
          'Zero sharp edges, dead-flat anodized rails, and every M3 standoff threaded cleanly on the first try. Dropped CPU temps by 9C over my old rack case.',
        replyText:
          'Thanks Marcus! Enjoy the cooler RandomX runs—reach out anytime if you add a second fan bar.',
      },
      {
        orderId: 'ord-seed-004',
        buyer: elena,
        merchant: foundry,
        slug: 'washed-linen-scruple-cap',
        completedAt: anchor - 2 * DAY,
        rating: 5,
        tags: ['as-described', 'well-packaged', 'great-quality', 'smooth-ecash'],
        reviewText:
          'Heavyweight Belgian linen feels awesome and the sage embroidery is super clean. Instant eCash checkout and shipped the next morning.',
      },
      {
        orderId: 'ord-seed-005',
        buyer: sora,
        merchant: ink,
        slug: 'scruple-whitepaper-hardcover-edition',
        completedAt: anchor - 30 * HOUR,
        rating: 5,
        tags: ['well-packaged', 'great-quality', 'as-described', 'smooth-ecash'],
        reviewText:
          'Genuinely archival bookmaking. The cotton rag stock feels incredible and the Smyth-sewn binding lays flat beside my keyboard while referencing the specification tables.',
        replyText:
          'Thank you Sora—so glad the flat-lay sewing is earning its place on your desk!',
      },
      {
        orderId: 'ord-seed-006',
        buyer: sora,
        merchant: mintops,
        slug: 'nostr-relay-blossom-deployment-pack',
        completedAt: anchor - 10 * HOUR,
        rating: 4,
        tags: ['fast-delivery', 'great-communication', 'smooth-ecash'],
        reviewText:
          'Saved at least a weekend of systemd hardening and backup scripting. Had one minor Proxmox mount question and MintOps answered inside two hours over private messages.',
        replyText:
          'Thanks for the feedback, Sora! We folded your Proxmox bind-mount note into v1.1 of the manual.',
      },
    ];

    let receiptCount = 0;
    let reviewCount = 0;
    let replyCount = 0;

    for (const ord of completedOrders) {
      const coord = listingAddressTag(ord.merchant.pubkey, ord.slug);

      // Buyer privacy-preserving receipt (kind: 30403)
      save(
        signTemplate(
          ord.buyer.secretKey,
          buildOrderReceiptTemplate({
            orderId: ord.orderId,
            counterpartyPubkey: ord.merchant.pubkey,
            listingAddress: coord,
            role: 'buyer',
            outcome: 'completed',
            createdAt: ord.completedAt,
          }),
        ),
      );
      receiptCount += 1;

      // Merchant matching receipt (kind: 30403) -> unlocks mutual Verified Purchase badge!
      save(
        signTemplate(
          ord.merchant.secretKey,
          buildOrderReceiptTemplate({
            orderId: ord.orderId,
            counterpartyPubkey: ord.buyer.pubkey,
            listingAddress: coord,
            role: 'seller',
            outcome: 'completed',
            createdAt: ord.completedAt + 120,
          }),
        ),
      );
      receiptCount += 1;

      // Buyer review (kind: 30404)
      const reviewEv = signTemplate(
        ord.buyer.secretKey,
        buildReviewTemplate({
          reviewId: ord.orderId,
          merchantPubkey: ord.merchant.pubkey,
          listingAddress: coord,
          orderId: ord.orderId,
          rating: ord.rating,
          kindType: 'review',
          tags: ord.tags,
          content: ord.reviewText,
          createdAt: ord.completedAt + 300,
        }),
      );
      save(reviewEv);
      reviewCount += 1;

      // Optional merchant reply (kind: 30405)
      if (ord.replyText) {
        save(
          signTemplate(
            ord.merchant.secretKey,
            buildReviewReplyTemplate({
              reviewEventId: reviewEv.id,
              reviewerPubkey: ord.buyer.pubkey,
              listingAddress: coord,
              content: ord.replyText,
              createdAt: ord.completedAt + 900,
            }),
          ),
        );
        replyCount += 1;
      }
    }

    // Add 1 general (unverified) community review on Foundry's Medallion so UI shows verified vs unverified contrast cleanly
    save(
      signTemplate(
        sora.secretKey,
        buildReviewTemplate({
          reviewId: 'rev-community-medallion-01',
          merchantPubkey: foundry.pubkey,
          listingAddress: listingAddressTag(foundry.pubkey, 'scruple-enamel-coin-medallion'),
          rating: 5,
          kindType: 'review',
          tags: ['great-quality', 'as-described'],
          content:
            'Picked one of these brass medallions up directly at a local meetup—the cloisonne sage enamel finish is crisp in person.',
          createdAt: anchor - 18 * HOUR,
        }),
      ),
    );
    reviewCount += 1;

    return {
      dbPath,
      blossomDir,
      network,
      merchants: merchantDefs.length,
      buyers: buyerDefs.length,
      listings: listingSpecs.length,
      pendingListings: pendingListingSpecs.length,
      receipts: receiptCount,
      reviews: reviewCount,
      replies: replyCount,
      blossomBlobs: blobCount,
      totalEvents,
    };
  } finally {
    db.close();
  }
}

function parseCliArgs(argv: string[]): SeedDevOptions {
  const opts: SeedDevOptions = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--db' || arg === '-d') && argv[i + 1]) {
      opts.dbPath = argv[++i];
    } else if (arg.startsWith('--db=')) {
      opts.dbPath = arg.slice('--db='.length);
    } else if (arg === '--blossom-dir' && argv[i + 1]) {
      opts.blossomDir = argv[++i];
    } else if (arg.startsWith('--blossom-dir=')) {
      opts.blossomDir = arg.slice('--blossom-dir='.length);
    } else if (arg === '--network' && argv[i + 1]) {
      const parsed = normalizeNetwork(argv[++i]);
      if (!parsed) throw new Error('Invalid --network (expected mainnet | testnet | devnet)');
      opts.network = parsed;
    } else if (arg.startsWith('--network=')) {
      const parsed = normalizeNetwork(arg.slice('--network='.length));
      if (!parsed) throw new Error('Invalid --network (expected mainnet | testnet | devnet)');
      opts.network = parsed;
    }
  }
  return opts;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const summary = seedDevDatabase(opts);
  console.log(
    `[seed-dev] Seeded Scruple Marketplace (${summary.network}):\n` +
      `  SQLite DB:     ${summary.dbPath}\n` +
      `  Blossom Dir:   ${summary.blossomDir} (${summary.blossomBlobs} PNG blobs)\n` +
      `  Merchants:     ${summary.merchants} (profiles + stalls)\n` +
      `  Buyers:        ${summary.buyers} profiles\n` +
      `  Listings:      ${summary.listings} approved active listings + ${summary.pendingListings} pending moderation queue items\n` +
      `  Receipts:      ${summary.receipts} privacy-preserving kind:30403 receipts (${summary.receipts / 2} mutually verified orders)\n` +
      `  Reviews:       ${summary.reviews} reviews + ${summary.replies} merchant replies\n` +
      `  Total Events:  ${summary.totalEvents}`,
  );
}
