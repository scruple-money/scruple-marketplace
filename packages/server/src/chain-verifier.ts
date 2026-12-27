import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import {
  formatAddressBech32m,
  isHex64,
  normalizeNetwork,
  parseScrupleAddress,
  type ChainAddressCheckResponse,
  type ChainAddressRecentTxDTO,
  type ChainTxOutputDTO,
  type ChainTxVerificationResponse,
  type ScrupleNetwork,
} from '@scruple-marketplace/shared';

export type ChainBackendMode = 'explorer' | 'rpc' | 'mock';

export interface ChainHealthInfo {
  mode: ChainBackendMode;
  explorerUrl: string;
  reachable: boolean;
  height?: number;
  mempoolLen?: number;
  error?: string;
}

export interface MockTxOutputInput {
  address?: string | null;
  addrHash?: string;
  amountGrains: number;
}

export interface MockTxInput {
  txid: string;
  confirmations?: number;
  inMempool?: boolean;
  doubleSpendDetected?: boolean;
  blockHeight?: number | null;
  outputs: MockTxOutputInput[];
}

export interface ChainVerifierOptions {
  mode?: ChainBackendMode;
  network?: ScrupleNetwork;
  explorerUrl?: string;
  rpcUrl?: string;
  rpcCookie?: string;
  rpcCookieFile?: string;
  rpcDataDir?: string;
  timeoutMs?: number;
  mempoolCacheTtlMs?: number;
  confirmedCacheTtlMs?: number;
  addressCacheTtlMs?: number;
  maxCacheEntries?: number;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}

export interface ChainVerifier {
  readonly mode: ChainBackendMode;
  readonly network: ScrupleNetwork;
  readonly explorerUrl: string;
  verifyTransaction(txid: string): Promise<ChainTxVerificationResponse>;
  checkAddress(address: string): Promise<ChainAddressCheckResponse>;
  getHealth(): Promise<ChainHealthInfo>;
  registerMockTx(input: MockTxInput): ChainTxVerificationResponse;
  clearMockTxs(): void;
  clearCache(): void;
}

export class ChainUpstreamError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'ChainUpstreamError';
    this.statusCode = statusCode;
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface ExplorerInfoResponse {
  network?: string;
  height?: number;
  blockHeight?: number;
  block_height?: number;
  mempool_len?: number;
  mempoolLen?: number;
  mempool?: { count?: number; len?: number };
  blocks?: Array<{ height?: number }>;
}

interface ExplorerTxOutput {
  addr_hash?: string;
  addrHash?: string;
  address?: string;
  bech32m?: string;
  legacy?: string;
  amount?: number | string;
  amount_grains?: number | string;
  value?: number | string;
}

interface ExplorerTxResponse {
  txid?: string;
  status?: string;
  confirmations?: number;
  in_mempool?: boolean;
  block_height?: number | null;
  double_spend_detected?: boolean;
  outputs?: ExplorerTxOutput[];
  vout?: ExplorerTxOutput[];
  wallet_outputs?: ExplorerTxOutput[];
}

interface ExplorerWalletOutput {
  addr_hash?: string;
  amount?: number | string;
  out_index?: number;
}

interface ExplorerHistoryEntry {
  txid?: string;
  direction?: string;
  amount?: number | string;
  confirmations?: number;
  block_height?: number | null;
  wallet_outputs?: ExplorerWalletOutput[];
}

interface ExplorerAddressResponse {
  bech32m?: string;
  legacy?: string;
  hash?: string;
  network?: string;
  balance?: string | number;
  received?: string | number;
  txCount?: number;
  tx_count?: number;
  history?: ExplorerHistoryEntry[];
}

interface RpcEnvelope<T> {
  ok: boolean;
  result?: T;
  error?: string;
}

interface RpcDsProofEntry {
  original_txid?: string;
  conflicting_txid?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MEMPOOL_CACHE_TTL_MS = 5_000;
const DEFAULT_CONFIRMED_CACHE_TTL_MS = 60_000;
const DEFAULT_ADDRESS_CACHE_TTL_MS = 5_000;
const DEFAULT_MAX_CACHE_ENTRIES = 500;

export function defaultExplorerUrl(network: ScrupleNetwork): string {
  return network === 'testnet'
    ? 'https://explorer.scruple.money/testnet'
    : 'https://explorer.scruple.money';
}

export function resolveChainBackendMode(raw?: string): ChainBackendMode {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'rpc' || normalized === 'mock' || normalized === 'explorer') {
    return normalized;
  }
  return 'explorer';
}

function toSafeGrains(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  try {
    const val = typeof raw === 'bigint' ? raw : BigInt(String(raw).trim());
    if (val < 0n || val > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(val);
  } catch {
    return null;
  }
}

function parseRawOutputs(
  rawOutputs: ExplorerTxOutput[] | undefined,
  network: ScrupleNetwork,
): ChainTxOutputDTO[] {
  if (!Array.isArray(rawOutputs)) return [];
  const outputs: ChainTxOutputDTO[] = [];

  for (const out of rawOutputs) {
    if (!out || typeof out !== 'object') continue;
    let addrHash: string | null = null;
    let version: 1 | 2 = 1;
    let explicitBech32m: string | null = null;

    const candidateAddr = out.bech32m ?? out.address ?? out.legacy;
    if (typeof candidateAddr === 'string' && candidateAddr.trim()) {
      const parsed = parseScrupleAddress(candidateAddr);
      if (parsed.ok) {
        addrHash = parsed.addrHash;
        version = parsed.version;
        if (parsed.format === 'bech32m') {
          explicitBech32m = parsed.bech32m;
        }
      }
    }

    const rawHash = out.addr_hash ?? out.addrHash;
    if (!addrHash && typeof rawHash === 'string' && isHex64(rawHash.trim())) {
      addrHash = rawHash.trim().toLowerCase();
    }
    if (!addrHash) continue;

    const amountGrains = toSafeGrains(out.amount ?? out.amount_grains ?? out.value);
    if (amountGrains === null || amountGrains <= 0) continue;

    const address = explicitBech32m ?? formatAddressBech32m(network, version, addrHash);
    outputs.push({ address, addrHash, amountGrains });
  }

  return outputs;
}

function emptyTxResponse(txid: string): ChainTxVerificationResponse {
  return {
    found: false,
    txid,
    confirmations: 0,
    inMempool: false,
    doubleSpendDetected: false,
    blockHeight: null,
    outputs: [],
  };
}

/**
 * Strictly read-only, non-custodial Scruple L1 chain verification service.
 * Holds zero private keys, zero wallet state, and never constructs or signs transactions.
 *
 * Supports:
 * - `explorer` (default): proxies read-only queries to `explorer.scruple.money`
 * - `rpc`: queries a local Scruple full-node JSON-RPC with dynamic `.cookie` auth
 * - `mock`: deterministic in-memory transaction store for offline unit & E2E testing
 */
export class ScrupleChainVerifier implements ChainVerifier {
  readonly mode: ChainBackendMode;
  readonly network: ScrupleNetwork;
  readonly explorerUrl: string;

  private readonly rpcUrl: string;
  private readonly explicitRpcCookie?: string;
  private readonly rpcCookieFile?: string;
  private readonly timeoutMs: number;
  private readonly mempoolCacheTtlMs: number;
  private readonly confirmedCacheTtlMs: number;
  private readonly addressCacheTtlMs: number;
  private readonly maxCacheEntries: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;

  private readonly txCache = new Map<string, CacheEntry<ChainTxVerificationResponse>>();
  private readonly addressCache = new Map<string, CacheEntry<ChainAddressCheckResponse>>();
  private readonly mockTxs = new Map<string, ChainTxVerificationResponse>();

  constructor(options: ChainVerifierOptions = {}) {
    this.network = options.network ?? 'mainnet';
    this.mode = options.mode ?? 'explorer';
    const rawExplorer = options.explorerUrl?.trim() || defaultExplorerUrl(this.network);
    this.explorerUrl = rawExplorer.replace(/\/+$/, '');
    this.rpcUrl =
      options.rpcUrl?.trim() ||
      (this.network === 'testnet' ? 'http://127.0.0.1:28332' : 'http://127.0.0.1:18332');
    this.explicitRpcCookie = options.rpcCookie?.trim() || undefined;
    this.rpcCookieFile =
      options.rpcCookieFile?.trim() ||
      (options.rpcDataDir?.trim() ? join(options.rpcDataDir.trim(), '.cookie') : undefined);
    this.timeoutMs = Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.mempoolCacheTtlMs = Math.max(0, options.mempoolCacheTtlMs ?? DEFAULT_MEMPOOL_CACHE_TTL_MS);
    this.confirmedCacheTtlMs = Math.max(
      0,
      options.confirmedCacheTtlMs ?? DEFAULT_CONFIRMED_CACHE_TTL_MS,
    );
    this.addressCacheTtlMs = Math.max(0, options.addressCacheTtlMs ?? DEFAULT_ADDRESS_CACHE_TTL_MS);
    this.maxCacheEntries = Math.max(16, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  clearCache(): void {
    this.txCache.clear();
    this.addressCache.clear();
  }

  clearMockTxs(): void {
    this.mockTxs.clear();
    this.clearCache();
  }

  registerMockTx(input: MockTxInput): ChainTxVerificationResponse {
    const normalizedTxid = input.txid.trim().toLowerCase();
    if (!isHex64(normalizedTxid)) {
      throw new Error('Mock transaction txid must be a 64-character hex string.');
    }
    if (!Array.isArray(input.outputs) || input.outputs.length === 0) {
      throw new Error('Mock transaction must include at least one output.');
    }

    const outputs: ChainTxOutputDTO[] = [];
    for (const raw of input.outputs) {
      if (!raw || typeof raw !== 'object') {
        throw new Error('Invalid mock transaction output entry.');
      }
      if (!Number.isSafeInteger(raw.amountGrains) || raw.amountGrains <= 0) {
        throw new Error('Mock output amountGrains must be a positive safe integer.');
      }

      let addrHash: string | null = null;
      let address: string | null = null;
      let version: 1 | 2 = 1;

      if (typeof raw.address === 'string' && raw.address.trim()) {
        const parsed = parseScrupleAddress(raw.address);
        if (!parsed.ok) {
          throw new Error(`Invalid mock output address: ${parsed.error}`);
        }
        addrHash = parsed.addrHash;
        version = parsed.version;
        address = parsed.bech32m ?? formatAddressBech32m(this.network, version, addrHash);
      }

      if (typeof raw.addrHash === 'string' && raw.addrHash.trim()) {
        if (!isHex64(raw.addrHash.trim())) {
          throw new Error('Mock output addrHash must be a 64-character hex string.');
        }
        const normHash = raw.addrHash.trim().toLowerCase();
        if (addrHash && addrHash !== normHash) {
          throw new Error('Mock output address and addrHash do not match.');
        }
        addrHash = normHash;
      }

      if (!addrHash) {
        throw new Error('Each mock output requires a valid address or 64-hex addrHash.');
      }
      if (!address) {
        address = formatAddressBech32m(this.network, version, addrHash);
      }

      outputs.push({ address, addrHash, amountGrains: raw.amountGrains });
    }

    const confirmations = Math.max(0, Math.trunc(input.confirmations ?? 0));
    const inMempool = input.inMempool ?? confirmations === 0;
    const doubleSpendDetected = inMempool && Boolean(input.doubleSpendDetected);
    const blockHeight =
      input.blockHeight !== undefined
        ? input.blockHeight
        : confirmations > 0
          ? 100_000
          : null;

    const record: ChainTxVerificationResponse = {
      found: true,
      txid: normalizedTxid,
      confirmations,
      inMempool,
      doubleSpendDetected,
      blockHeight,
      outputs,
    };

    this.mockTxs.set(normalizedTxid, record);
    this.clearCache();
    return structuredClone(record);
  }

  async verifyTransaction(txid: string): Promise<ChainTxVerificationResponse> {
    const normalizedTxid = txid.trim().toLowerCase();
    if (!isHex64(normalizedTxid)) {
      return emptyTxResponse(normalizedTxid);
    }

    if (this.mode === 'mock') {
      const found = this.mockTxs.get(normalizedTxid);
      return found ? structuredClone(found) : emptyTxResponse(normalizedTxid);
    }

    const cached = this.getCached(this.txCache, normalizedTxid);
    if (cached) {
      return structuredClone(cached);
    }

    const result =
      this.mode === 'rpc'
        ? await this.verifyTransactionRpc(normalizedTxid)
        : await this.verifyTransactionExplorer(normalizedTxid);

    const ttlMs =
      result.found && result.confirmations >= 1
        ? this.confirmedCacheTtlMs
        : this.mempoolCacheTtlMs;
    this.setCached(this.txCache, normalizedTxid, result, ttlMs);
    return structuredClone(result);
  }

  async checkAddress(address: string): Promise<ChainAddressCheckResponse> {
    const trimmed = typeof address === 'string' ? address.trim() : '';
    const parsed = parseScrupleAddress(trimmed);
    if (!parsed.ok) {
      return {
        valid: false,
        address: trimmed,
        addrHash: null,
        network: null,
      };
    }

    const effectiveNetwork = parsed.network ?? this.network;
    const queryAddress =
      parsed.bech32m ??
      formatAddressBech32m(effectiveNetwork, parsed.version, parsed.addrHash) ??
      parsed.address;

    if (this.mode === 'mock') {
      return this.checkAddressMock(parsed.address, parsed.addrHash, parsed.network);
    }

    const cacheKey = `${parsed.addrHash}:${parsed.network ?? 'legacy'}`;
    const cached = this.getCached(this.addressCache, cacheKey);
    if (cached) {
      return structuredClone(cached);
    }

    const result =
      this.mode === 'rpc'
        ? await this.checkAddressRpc(parsed.address, parsed.addrHash, parsed.network)
        : await this.checkAddressExplorer(
            parsed.address,
            queryAddress,
            parsed.addrHash,
            parsed.network,
          );

    this.setCached(this.addressCache, cacheKey, result, this.addressCacheTtlMs);
    return structuredClone(result);
  }

  async getHealth(): Promise<ChainHealthInfo> {
    if (this.mode === 'mock') {
      let mempoolLen = 0;
      for (const tx of this.mockTxs.values()) {
        if (tx.inMempool) mempoolLen += 1;
      }
      return {
        mode: 'mock',
        explorerUrl: this.explorerUrl,
        reachable: true,
        height: 100_000,
        mempoolLen,
      };
    }

    if (this.mode === 'rpc') {
      try {
        const info = await this.rpcCall<ExplorerInfoResponse>('info', {});
        return {
          mode: 'rpc',
          explorerUrl: this.explorerUrl,
          reachable: true,
          height: typeof info?.height === 'number' ? info.height : undefined,
          mempoolLen: typeof info?.mempool_len === 'number' ? info.mempool_len : undefined,
        };
      } catch (err) {
        return {
          mode: 'rpc',
          explorerUrl: this.explorerUrl,
          reachable: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // Explorer mode: check `/api/info`, gracefully falling back to `/api/status` or `/api/blocks?limit=1`
    const endpoints = ['/api/info', '/api/status', '/api/blocks?limit=1'];
    let lastError: string | undefined;

    for (const path of endpoints) {
      try {
        const data = await this.explorerGetJson<ExplorerInfoResponse | Array<{ height?: number }>>(
          path,
        );
        if (Array.isArray(data)) {
          const topHeight = typeof data[0]?.height === 'number' ? data[0].height : undefined;
          return {
            mode: 'explorer',
            explorerUrl: this.explorerUrl,
            reachable: true,
            height: topHeight,
          };
        }
        const height =
          typeof data?.height === 'number'
            ? data.height
            : typeof data?.blockHeight === 'number'
              ? data.blockHeight
              : typeof data?.block_height === 'number'
                ? data.block_height
                : typeof data?.blocks?.[0]?.height === 'number'
                  ? data.blocks[0].height
                  : undefined;
        const mempoolLen =
          typeof data?.mempool_len === 'number'
            ? data.mempool_len
            : typeof data?.mempoolLen === 'number'
              ? data.mempoolLen
              : typeof data?.mempool?.count === 'number'
                ? data.mempool.count
                : typeof data?.mempool?.len === 'number'
                  ? data.mempool.len
                  : undefined;
        return {
          mode: 'explorer',
          explorerUrl: this.explorerUrl,
          reachable: true,
          height,
          mempoolLen,
        };
      } catch (err) {
        if (err instanceof ChainUpstreamError && err.statusCode === 404) {
          lastError = err.message;
          continue;
        }
        return {
          mode: 'explorer',
          explorerUrl: this.explorerUrl,
          reachable: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return {
      mode: 'explorer',
      explorerUrl: this.explorerUrl,
      reachable: false,
      error: lastError ?? 'Scruple explorer health endpoint unavailable.',
    };
  }

  private getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
    const entry = map.get(key);
    if (!entry) return null;
    if (this.nowMs() >= entry.expiresAt) {
      map.delete(key);
      return null;
    }
    return entry.value;
  }

  private setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;
    if (map.size >= this.maxCacheEntries && !map.has(key)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }
    map.set(key, { value: structuredClone(value), expiresAt: this.nowMs() + ttlMs });
  }

  private async explorerGetJson<T>(path: string): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(`${this.explorerUrl}${path}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new ChainUpstreamError(
          `Scruple Explorer GET ${path} failed with HTTP ${res.status}: ${text.slice(0, 200)}`,
          res.status,
        );
      }
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof ChainUpstreamError) throw err;
      throw new ChainUpstreamError(
        err instanceof Error ? err.message : `Scruple Explorer GET ${path} failed`,
        502,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async verifyTransactionExplorer(txid: string): Promise<ChainTxVerificationResponse> {
    let tx: ExplorerTxResponse | null;
    try {
      tx = await this.explorerGetJson<ExplorerTxResponse>(
        `/api/tx/${encodeURIComponent(txid)}`,
      );
    } catch (err) {
      if (err instanceof ChainUpstreamError && err.statusCode === 404) {
        return emptyTxResponse(txid);
      }
      throw err;
    }

    if (!tx || typeof tx !== 'object') {
      return emptyTxResponse(txid);
    }

    const confirmations = Math.max(0, Number(tx.confirmations ?? 0));
    const inMempool =
      confirmations === 0 &&
      (tx.status === 'mempool' || tx.in_mempool === true || tx.status !== 'confirmed');
    const blockHeight =
      tx.block_height === null || tx.block_height === undefined ? null : Number(tx.block_height);
    const doubleSpendDetected = inMempool && Boolean(tx.double_spend_detected);
    const outputs = parseRawOutputs(tx.outputs ?? tx.vout ?? tx.wallet_outputs, this.network);

    return {
      found: true,
      txid,
      confirmations,
      inMempool,
      doubleSpendDetected,
      blockHeight,
      outputs,
    };
  }

  private async checkAddressExplorer(
    displayAddress: string,
    queryAddress: string,
    addrHash: string,
    parsedNetwork: ScrupleNetwork | null,
  ): Promise<ChainAddressCheckResponse> {
    let data: ExplorerAddressResponse | null;
    try {
      data = await this.explorerGetJson<ExplorerAddressResponse>(
        `/api/address/${encodeURIComponent(queryAddress)}`,
      );
    } catch (err) {
      if (err instanceof ChainUpstreamError && err.statusCode === 404) {
        return {
          valid: true,
          address: displayAddress,
          addrHash,
          network: parsedNetwork,
          balanceGrains: 0,
          receivedGrains: 0,
          txCount: 0,
          recentTxs: [],
        };
      }
      throw err;
    }

    const balanceGrains = toSafeGrains(data?.balance) ?? 0;
    const receivedGrains = toSafeGrains(data?.received) ?? balanceGrains;
    const history = Array.isArray(data?.history) ? data.history : [];
    const recentTxs = this.extractRecentTxs(history, addrHash);
    const txCount =
      typeof data?.txCount === 'number'
        ? data.txCount
        : typeof data?.tx_count === 'number'
          ? data.tx_count
          : history.length;

    return {
      valid: true,
      address: displayAddress,
      addrHash,
      network: parsedNetwork ?? normalizeNetwork(data?.network),
      balanceGrains,
      receivedGrains,
      txCount,
      recentTxs,
    };
  }

  private checkAddressMock(
    displayAddress: string,
    addrHash: string,
    parsedNetwork: ScrupleNetwork | null,
  ): ChainAddressCheckResponse {
    let receivedGrains = 0;
    const recentTxs: ChainAddressRecentTxDTO[] = [];

    for (const tx of this.mockTxs.values()) {
      let matchedGrains = 0;
      for (const out of tx.outputs) {
        if (out.addrHash === addrHash) {
          matchedGrains += out.amountGrains;
        }
      }
      if (matchedGrains > 0) {
        receivedGrains += matchedGrains;
        recentTxs.push({
          txid: tx.txid,
          confirmations: tx.confirmations,
          inMempool: tx.inMempool,
          amountGrains: matchedGrains,
          blockHeight: tx.blockHeight,
        });
      }
    }

    return {
      valid: true,
      address: displayAddress,
      addrHash,
      network: parsedNetwork,
      balanceGrains: receivedGrains,
      receivedGrains,
      txCount: recentTxs.length,
      recentTxs,
    };
  }

  private extractRecentTxs(
    history: ExplorerHistoryEntry[],
    addrHash: string,
  ): ChainAddressRecentTxDTO[] {
    const out: ChainAddressRecentTxDTO[] = [];
    for (const entry of history.slice(0, 25)) {
      if (!entry || typeof entry.txid !== 'string' || !isHex64(entry.txid.trim())) continue;
      let amountGrains = 0;
      if (Array.isArray(entry.wallet_outputs) && entry.wallet_outputs.length > 0) {
        for (const wo of entry.wallet_outputs) {
          if (typeof wo?.addr_hash === 'string' && wo.addr_hash.toLowerCase() === addrHash) {
            const g = toSafeGrains(wo.amount);
            if (g !== null) amountGrains += g;
          }
        }
      } else {
        amountGrains = toSafeGrains(entry.amount) ?? 0;
      }
      const confirmations = Math.max(0, Number(entry.confirmations ?? 0));
      const blockHeight =
        entry.block_height === null || entry.block_height === undefined
          ? null
          : Number(entry.block_height);
      out.push({
        txid: entry.txid.trim().toLowerCase(),
        confirmations,
        inMempool: confirmations === 0,
        amountGrains,
        blockHeight,
      });
    }
    return out;
  }

  private readRpcCookie(): string | undefined {
    if (this.explicitRpcCookie) return this.explicitRpcCookie;
    if (!this.rpcCookieFile) return undefined;
    try {
      const token = readFileSync(this.rpcCookieFile, 'utf8').trim();
      return token || undefined;
    } catch {
      return undefined;
    }
  }

  private postRpcRaw(
    payload: Buffer,
    cookie?: string,
  ): Promise<{ statusCode: number; body: string }> {
    return new Promise((resolve, reject) => {
      const url = new URL(this.rpcUrl);
      const isHttps = url.protocol === 'https:';
      const requester = isHttps ? httpsRequest : httpRequest;

      const headers: Record<string, string | number> = {
        'Content-Type': 'application/json',
        'Content-Length': payload.byteLength,
        Accept: 'application/json',
      };
      if (cookie) {
        headers['X-Scruple-Cookie'] = cookie;
      }

      const req = requester(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port ? Number(url.port) : isHttps ? 443 : 80,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers,
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error(`Scruple RPC request timed out after ${this.timeoutMs}ms`));
      });
      req.on('error', reject);

      req.write(payload);
      req.end();
    });
  }

  private async rpcCall<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const payload = Buffer.from(JSON.stringify({ method, params }), 'utf8');

    let cookie = this.readRpcCookie();
    let response = await this.postRpcRaw(payload, cookie);

    // Retry once on 401/403 after re-reading `.cookie` (handles node restarts)
    if (
      (response.statusCode === 401 || response.statusCode === 403) &&
      !this.explicitRpcCookie &&
      this.rpcCookieFile
    ) {
      cookie = this.readRpcCookie();
      response = await this.postRpcRaw(payload, cookie);
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ChainUpstreamError(
        `Scruple RPC "${method}" failed with HTTP ${response.statusCode}: ${response.body.slice(0, 200)}`,
        response.statusCode,
      );
    }

    let parsed: RpcEnvelope<T>;
    try {
      parsed = JSON.parse(response.body) as RpcEnvelope<T>;
    } catch {
      throw new ChainUpstreamError(`Scruple RPC "${method}" returned invalid JSON.`, 502);
    }

    if (!parsed || typeof parsed !== 'object' || parsed.ok !== true) {
      throw new ChainUpstreamError(
        `Scruple RPC "${method}" error: ${parsed?.error ?? 'unknown error'}`,
        502,
      );
    }

    return parsed.result as T;
  }

  private async verifyTransactionRpc(txid: string): Promise<ChainTxVerificationResponse> {
    let tx: ExplorerTxResponse | null | undefined;
    let dsproofs: RpcDsProofEntry[];

    try {
      [tx, dsproofs] = await Promise.all([
        this.rpcCall<ExplorerTxResponse | null>('get_tx', { txid }),
        this.rpcCall<RpcDsProofEntry[]>('dsproofs', {}).catch(() => [] as RpcDsProofEntry[]),
      ]);
    } catch (err) {
      if (err instanceof ChainUpstreamError && err.statusCode === 404) {
        return emptyTxResponse(txid);
      }
      if (
        err instanceof Error &&
        /Scruple RPC "get_tx" error:/i.test(err.message) &&
        /not found|unknown|no such/i.test(err.message)
      ) {
        return emptyTxResponse(txid);
      }
      throw err;
    }

    if (!tx || typeof tx !== 'object') {
      return emptyTxResponse(txid);
    }

    const dsproofTxids = new Set<string>();
    if (Array.isArray(dsproofs)) {
      for (const proof of dsproofs) {
        if (typeof proof?.original_txid === 'string' && proof.original_txid) {
          dsproofTxids.add(proof.original_txid.toLowerCase());
        }
        if (typeof proof?.conflicting_txid === 'string' && proof.conflicting_txid) {
          dsproofTxids.add(proof.conflicting_txid.toLowerCase());
        }
      }
    }

    const confirmations = Math.max(0, Number(tx.confirmations ?? 0));
    const inMempool =
      confirmations === 0 &&
      (tx.status === 'mempool' || tx.in_mempool === true || tx.status !== 'confirmed');
    const blockHeight =
      tx.block_height === null || tx.block_height === undefined ? null : Number(tx.block_height);
    const doubleSpendDetected =
      inMempool && (Boolean(tx.double_spend_detected) || dsproofTxids.has(txid));
    const outputs = parseRawOutputs(tx.outputs ?? tx.vout ?? tx.wallet_outputs, this.network);

    return {
      found: true,
      txid,
      confirmations,
      inMempool,
      doubleSpendDetected,
      blockHeight,
      outputs,
    };
  }

  private async checkAddressRpc(
    displayAddress: string,
    addrHash: string,
    parsedNetwork: ScrupleNetwork | null,
  ): Promise<ChainAddressCheckResponse> {
    const history = await this.rpcCall<ExplorerHistoryEntry[]>('address_history', {
      addr_hashes: [addrHash],
      include_mempool: true,
      limit: 25,
    });
    const list = Array.isArray(history) ? history : [];
    const recentTxs = this.extractRecentTxs(list, addrHash);
    const receivedGrains = recentTxs.reduce((sum, tx) => sum + tx.amountGrains, 0);

    return {
      valid: true,
      address: displayAddress,
      addrHash,
      network: parsedNetwork,
      receivedGrains,
      txCount: recentTxs.length,
      recentTxs,
    };
  }
}

export function createChainVerifier(options: ChainVerifierOptions = {}): ChainVerifier {
  return new ScrupleChainVerifier(options);
}
