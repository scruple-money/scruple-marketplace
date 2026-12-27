import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAINNET_ECASH_MINTS,
  DUST_FLOOR_GRAINS,
  GRAINS_PER_XSL,
  SCASH_TOKEN_PREFIX,
  buildScrupleCashReceiveCommand,
  buildScrupleCashSendCommand,
  buildScrupleUri,
  encodeScashToken,
  extractScashToken,
  formatAddressBech32m,
  formatAddressLegacy,
  formatGrains,
  formatGrainsAsXsl,
  formatGrainsWithXsl,
  formatPriceXsl,
  isBelowL1DustFloor,
  isValidScrupleAddress,
  normalizeScrupleAddress,
  parseScashToken,
  parseScrupleAddress,
  parseXslToGrains,
  parseXslToSafeGrains,
  summarizeScashToken,
  validateBearerScashToken,
  validateScrupleAddress,
} from '../src/index.js';

describe('Scruple BIP-350 Bech32m & Legacy Address Codec', () => {
  const sampleHash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const liveMainnetAddr = 'xsl1pyx7mql8nw5ahq597v8qd2mglpuej6flkh36arulcfdtpa7ras9qqtyw5hs';

  it('round-trips mainnet, testnet, and devnet v1 and v2 addresses', () => {
    for (const [network, prefix1, prefix2] of [
      ['mainnet', 'xsl1p', 'xsl1z'],
      ['testnet', 'txsl1p', 'txsl1z'],
      ['devnet', 'dxsl1p', 'dxsl1z'],
    ] as const) {
      const v1 = formatAddressBech32m(network, 1, sampleHash);
      expect(v1).not.toBeNull();
      expect(v1!.startsWith(prefix1)).toBe(true);

      const parsed1 = parseScrupleAddress(v1!);
      expect(parsed1.ok).toBe(true);
      if (parsed1.ok) {
        expect(parsed1.format).toBe('bech32m');
        expect(parsed1.network).toBe(network);
        expect(parsed1.version).toBe(1);
        expect(parsed1.addrHash).toBe(sampleHash);
        expect(parsed1.legacy).toBe(`xsl1:${sampleHash}`);
      }

      const v2 = formatAddressBech32m(network, 2, sampleHash);
      expect(v2).not.toBeNull();
      expect(v2!.startsWith(prefix2)).toBe(true);

      const val2 = validateScrupleAddress(v2!, network);
      expect(val2.ok).toBe(true);
      if (val2.ok) {
        expect(val2.parsed.version).toBe(2);
        expect(val2.parsed.addrHash).toBe(sampleHash);
      }
    }
  });

  it('validates real mainnet Bech32m address and rejects mixed case, typos, and wrong networks', () => {
    const res = validateScrupleAddress(liveMainnetAddr, 'mainnet');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(formatAddressBech32m('mainnet', res.parsed.version, res.parsed.addrHash)).toBe(
        liveMainnetAddr,
      );
    }

    expect(validateScrupleAddress(liveMainnetAddr.toUpperCase(), 'mainnet').ok).toBe(true);

    const mixed = liveMainnetAddr.slice(0, 8).toUpperCase() + liveMainnetAddr.slice(8);
    expect(validateScrupleAddress(mixed).ok).toBe(false);

    const typo = liveMainnetAddr.slice(0, -1) + (liveMainnetAddr.endsWith('s') ? 'q' : 's');
    expect(isValidScrupleAddress(typo)).toBe(false);

    expect(validateScrupleAddress(liveMainnetAddr, 'testnet').ok).toBe(false);
    expect(normalizeScrupleAddress(liveMainnetAddr, 'devnet')).toBeNull();
  });

  it('parses legacy xsl1:/xsl2: and normalizes to Bech32m', () => {
    const legacy = formatAddressLegacy(1, sampleHash.toUpperCase())!;
    expect(legacy).toBe(`xsl1:${sampleHash}`);

    const norm = normalizeScrupleAddress(legacy, 'mainnet');
    expect(norm).not.toBeNull();
    expect(norm!.address.startsWith('xsl1p')).toBe(true);
    expect(norm!.addrHash).toBe(sampleHash);
  });

  it('formats and parses grains/XSL with exact integer arithmetic and builds scruple: URIs', () => {
    expect(GRAINS_PER_XSL).toBe(100_000_000n);
    expect(DUST_FLOOR_GRAINS).toBe(5_000n);
    expect(isBelowL1DustFloor(4_999n)).toBe(true);
    expect(isBelowL1DustFloor(5_000n)).toBe(false);

    expect(formatGrains(1)).toBe('1 grain');
    expect(formatGrains(5_000)).toBe('5,000 grains');
    expect(formatGrainsAsXsl(5_000n)).toBe('0.00005');
    expect(formatGrainsAsXsl(100_000_000n)).toBe('1');
    expect(formatGrainsAsXsl(100_000_000n, false)).toBe('1.00000000');
    expect(formatGrainsAsXsl(150_250_000n, { includeUnit: true })).toBe('1.5025 ℈');
    expect(formatPriceXsl(250_000_000, true)).toBe('2.5 XSL');
    expect(formatGrainsWithXsl(5_000)).toBe('5,000 grains (0.00005 ℈)');

    expect(parseXslToGrains('0.00005')).toBe(5_000n);
    expect(parseXslToGrains('1')).toBe(100_000_000n);
    expect(parseXslToGrains('1,234.56789012 XSL')).toBe(123_456_789_012n);
    expect(parseXslToGrains('.25 ℈')).toBe(25_000_000n);
    expect(parseXslToGrains(0.5)).toBe(50_000_000n);
    expect(parseXslToSafeGrains('2.5')).toBe(250_000_000);
    // Reject negative, > 8 decimals, garbage
    expect(parseXslToGrains('-1')).toBeNull();
    expect(parseXslToGrains('0.000000001')).toBeNull();
    expect(parseXslToGrains('abc')).toBeNull();
    expect(parseXslToGrains('')).toBeNull();

    expect(buildScrupleUri(liveMainnetAddr)).toBe(`scruple:${liveMainnetAddr}`);
    expect(buildScrupleUri(liveMainnetAddr, 150_000_000n, 'Order #42')).toBe(
      `scruple:${liveMainnetAddr}?amount=1.5&label=Order%20%2342`,
    );
  });
});

describe('SIP-0002 Scruple eCash Codec & CLI Builders', () => {
  const fedId = 'ab'.repeat(32);
  const secret1 = new Uint8Array(32).fill(0x11);
  const secret2 = new Uint8Array(32).fill(0x22);

  it('encodes, decodes, validates bearer tokens, and summarizes without leaking secrets', () => {
    expect(DEFAULT_MAINNET_ECASH_MINTS).toEqual(['https://scruple.grownostr.org']);

    const token = encodeScashToken({
      fedId,
      gatewayUrl: DEFAULT_MAINNET_ECASH_MINTS[0],
      memo: 'order-hardware-kit',
      notes: [
        { treeId: 0, leafIndex: 12, amount: 50_000_000n, secret: secret1 },
        { treeId: 0, leafIndex: 15, amount: 25_000_000n, secret: secret2 },
      ],
    });
    expect(token.startsWith(SCASH_TOKEN_PREFIX)).toBe(true);
    expect(extractScashToken(`  here is my token: ${token} thanks! `)).toBe(token);

    const parsed = parseScashToken(token);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.token.fedId).toBe(fedId);
      expect(parsed.token.gatewayUrl).toBe('https://scruple.grownostr.org');
      expect(parsed.token.memo).toBe('order-hardware-kit');
      expect(parsed.token.notes).toHaveLength(2);
      expect(parsed.token.totalAmountGrains).toBe(75_000_000n);
    }

    const bearer = validateBearerScashToken(token);
    expect(bearer.ok).toBe(true);
    if (bearer.ok) {
      expect(bearer.token.nullifiers).toHaveLength(2);
      expect(bearer.token.nullifiers[0]).not.toBe(bearer.token.nullifiers[1]);
    }

    const summary = summarizeScashToken(token);
    expect(summary).toEqual({
      fedId,
      gatewayUrl: 'https://scruple.grownostr.org',
      memo: 'order-hardware-kit',
      noteCount: 2,
      totalAmountGrains: 75_000_000,
      hasLockedNotes: false,
      isBearer: true,
    });
  });

  it('rejects corrupted checksums, locked bearer tokens, and duplicate leaf indices', () => {
    const validToken = encodeScashToken({
      fedId,
      gatewayUrl: 'https://scruple.grownostr.org',
      notes: [{ treeId: 0, leafIndex: 1, amount: 10_000n, secret: secret1 }],
    });

    const lastChar = validToken.slice(-1);
    const corrupted = validToken.slice(0, -1) + (lastChar === 'A' ? 'B' : 'A');
    const badCheck = parseScashToken(corrupted);
    expect(badCheck.ok).toBe(false);
    if (!badCheck.ok) {
      expect(['invalid_ecash_checksum', 'invalid_ecash_token']).toContain(badCheck.code);
    }

    const lockedToken = encodeScashToken({
      fedId,
      gatewayUrl: 'https://scruple.grownostr.org',
      notes: [
        {
          treeId: 0,
          leafIndex: 2,
          amount: 10_000n,
          secret: secret1,
          lockDesc: new Uint8Array([1, 2, 3, 4]),
        },
      ],
    });
    expect(parseScashToken(lockedToken).ok).toBe(true);
    const lockedBearer = validateBearerScashToken(lockedToken);
    expect(lockedBearer.ok).toBe(false);
    if (!lockedBearer.ok) {
      expect(lockedBearer.code).toBe('ecash_locked_token_unsupported');
    }

    const dupLeafToken = encodeScashToken({
      fedId,
      gatewayUrl: 'https://scruple.grownostr.org',
      notes: [
        { treeId: 0, leafIndex: 7, amount: 5_000n, secret: secret1 },
        { treeId: 0, leafIndex: 7, amount: 5_000n, secret: secret2 },
      ],
    });
    expect(validateBearerScashToken(dupLeafToken).ok).toBe(false);
  });

  it('builds safe scruple-cash CLI send & receive commands', () => {
    const sendCmd = buildScrupleCashSendCommand({
      amountGrains: 25_000_000,
      fedId,
      network: 'mainnet',
      memo: 'Order #99 (mug)',
    });
    expect(sendCmd).toBe(
      `scruple-cash --network mainnet send --fed-id ${fedId} --amount 25000000 --memo 'Order #99 (mug)'`,
    );

    const token = encodeScashToken({
      fedId,
      gatewayUrl: 'https://scruple.grownostr.org',
      notes: [{ treeId: 0, leafIndex: 3, amount: 25_000_000n, secret: secret1 }],
    });
    const recvCmd = buildScrupleCashReceiveCommand({
      token,
      network: 'mainnet',
      walletDir: './merchant wallet',
    });
    expect(recvCmd).toBe(
      `scruple-cash --network mainnet --wallet-dir './merchant wallet' receive ${token}`,
    );
  });
});
