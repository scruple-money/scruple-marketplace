import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  isHex64,
  type AppConfigResponse,
  type HealthResponse,
  type HttpHandler,
} from '@scruple-marketplace/shared';
import {
  ChainUpstreamError,
  type ChainHealthInfo,
  type ChainVerifier,
  type MockTxInput,
} from './chain-verifier.js';
import {
  BodyReadError,
  buildCorsHeaders,
  readJsonBody,
  sendApiError,
  sendJson,
} from './cors.js';
import {
  MintUrlRejectedError,
  createMintResolver,
  type MintResolver,
} from './mint-resolver.js';

export interface ApiRouterOptions {
  config: AppConfigResponse;
  /** Optional dynamic config getter (e.g. to reflect live moderationPolicy updates). */
  getConfig?: () => AppConfigResponse;
  chainVerifier: ChainVerifier;
  mintResolver?: MintResolver;
  getRelayStats: () => {
    connectedClients: number;
    storedEvents: number;
    activeListings: number;
  };
  getBlossomStats: () => {
    enabled: boolean;
    blobCount: number;
  };
  /** Strictly true ONLY when `NODE_ENV !== 'production' && chainVerifier.mode === 'mock'`. */
  allowDevMockTx: boolean;
  corsOrigin?: string;
  version?: string;
  startedAtMs?: number;
}

function parseMockTxRequest(body: unknown): { ok: true; input: MockTxInput } | { ok: false; message: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Body must be a JSON object.' };
  }
  const obj = body as Record<string, unknown>;
  if (typeof obj.txid !== 'string' || !isHex64(obj.txid.trim())) {
    return { ok: false, message: 'txid must be a 64-character hexadecimal string.' };
  }
  if (!Array.isArray(obj.outputs) || obj.outputs.length === 0) {
    return { ok: false, message: 'outputs must be a non-empty array.' };
  }

  const outputs: MockTxInput['outputs'] = [];
  for (const raw of obj.outputs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, message: 'Each output must be an object.' };
    }
    const o = raw as Record<string, unknown>;
    if (typeof o.amountGrains !== 'number' || !Number.isSafeInteger(o.amountGrains) || o.amountGrains <= 0) {
      return { ok: false, message: 'Each output requires a positive safe integer amountGrains.' };
    }
    const address = typeof o.address === 'string' ? o.address.trim() : undefined;
    const addrHash = typeof o.addrHash === 'string' ? o.addrHash.trim() : undefined;
    if (!address && !addrHash) {
      return { ok: false, message: 'Each output requires address or addrHash.' };
    }
    outputs.push({ address, addrHash, amountGrains: o.amountGrains });
  }

  let confirmations: number | undefined;
  if (obj.confirmations !== undefined) {
    if (typeof obj.confirmations !== 'number' || !Number.isSafeInteger(obj.confirmations) || obj.confirmations < 0) {
      return { ok: false, message: 'confirmations must be a non-negative integer.' };
    }
    confirmations = obj.confirmations;
  }

  let inMempool: boolean | undefined;
  if (obj.inMempool !== undefined) {
    if (typeof obj.inMempool !== 'boolean') {
      return { ok: false, message: 'inMempool must be a boolean.' };
    }
    inMempool = obj.inMempool;
  }

  let doubleSpendDetected: boolean | undefined;
  if (obj.doubleSpendDetected !== undefined) {
    if (typeof obj.doubleSpendDetected !== 'boolean') {
      return { ok: false, message: 'doubleSpendDetected must be a boolean.' };
    }
    doubleSpendDetected = obj.doubleSpendDetected;
  }

  let blockHeight: number | null | undefined;
  if (obj.blockHeight !== undefined) {
    if (
      obj.blockHeight !== null &&
      (typeof obj.blockHeight !== 'number' || !Number.isSafeInteger(obj.blockHeight) || obj.blockHeight < 0)
    ) {
      return { ok: false, message: 'blockHeight must be a non-negative integer or null.' };
    }
    blockHeight = obj.blockHeight;
  }

  return {
    ok: true,
    input: {
      txid: obj.txid.trim().toLowerCase(),
      confirmations,
      inMempool,
      doubleSpendDetected,
      blockHeight,
      outputs,
    },
  };
}

/**
 * Lightweight, strictly non-custodial HTTP API router mounted at `/api/*`.
 */
export function createApiRouter(options: ApiRouterOptions): HttpHandler {
  const corsOrigin = options.corsOrigin?.trim() || '*';
  const version = options.version ?? '0.1.0';
  const startedAtMs = options.startedAtMs ?? Date.now();
  const mintResolver = options.mintResolver ?? createMintResolver();

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return false;
    }
    const { pathname } = reqUrl;

    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      return false;
    }

    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(req, corsOrigin));
      res.end();
      return true;
    }

    // GET /api/config
    if (pathname === '/api/config') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(req, res, 405, 'method_not_allowed', 'Only GET is allowed for /api/config.', corsOrigin);
        return true;
      }
      const liveConfig = options.getConfig ? options.getConfig() : options.config;
      sendJson(req, res, 200, liveConfig, corsOrigin, { method });
      return true;
    }

    // GET /api/health
    if (pathname === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(req, res, 405, 'method_not_allowed', 'Only GET is allowed for /api/health.', corsOrigin);
        return true;
      }
      const relayStats = options.getRelayStats();
      const blossomStats = options.getBlossomStats();
      const chainHealth: ChainHealthInfo = await options.chainVerifier.getHealth().catch(
        (err): ChainHealthInfo => ({
          mode: options.chainVerifier.mode,
          explorerUrl: options.chainVerifier.explorerUrl,
          reachable: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );

      const response: HealthResponse = {
        ok: true,
        version,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
        scrupleNetwork: options.config.scrupleNetwork,
        relay: {
          connectedClients: relayStats.connectedClients,
          storedEvents: relayStats.storedEvents,
          activeListings: relayStats.activeListings,
        },
        blossom: {
          enabled: blossomStats.enabled,
          blobCount: blossomStats.blobCount,
        },
        chain: {
          explorerUrl: chainHealth.explorerUrl,
          reachable: chainHealth.reachable,
          ...(chainHealth.height !== undefined ? { height: chainHealth.height } : {}),
          ...(chainHealth.mempoolLen !== undefined ? { mempoolLen: chainHealth.mempoolLen } : {}),
          ...(chainHealth.error ? { error: chainHealth.error } : {}),
        },
      };

      sendJson(req, res, 200, response, corsOrigin, { method });
      return true;
    }

    // GET /api/chain/tx/:txid
    if (pathname.startsWith('/api/chain/tx/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Only GET is allowed for /api/chain/tx/:txid.',
          corsOrigin,
        );
        return true;
      }

      const rawParam = pathname.slice('/api/chain/tx/'.length);
      let txid: string;
      try {
        txid = decodeURIComponent(rawParam).trim();
      } catch {
        sendApiError(req, res, 400, 'invalid_txid', 'Malformed URL encoding in txid.', corsOrigin);
        return true;
      }

      if (!isHex64(txid)) {
        sendApiError(
          req,
          res,
          400,
          'invalid_txid',
          'Transaction ID must be a 64-character hexadecimal string.',
          corsOrigin,
        );
        return true;
      }

      try {
        const result = await options.chainVerifier.verifyTransaction(txid);
        sendJson(req, res, 200, result, corsOrigin, { method });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Upstream Scruple chain verification failed.';
        const status = err instanceof ChainUpstreamError && err.statusCode >= 500 ? err.statusCode : 502;
        sendApiError(req, res, status, 'chain_upstream_error', message, corsOrigin);
      }
      return true;
    }

    // GET /api/chain/address/:address
    if (pathname.startsWith('/api/chain/address/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Only GET is allowed for /api/chain/address/:address.',
          corsOrigin,
        );
        return true;
      }

      const rawParam = pathname.slice('/api/chain/address/'.length);
      let address: string;
      try {
        address = decodeURIComponent(rawParam).trim();
      } catch {
        sendApiError(req, res, 400, 'invalid_address', 'Malformed URL encoding in address.', corsOrigin);
        return true;
      }

      if (!address) {
        sendApiError(req, res, 400, 'invalid_address', 'Scruple address is required.', corsOrigin);
        return true;
      }

      try {
        const result = await options.chainVerifier.checkAddress(address);
        sendJson(req, res, 200, result, corsOrigin, { method });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Upstream Scruple address verification failed.';
        const status = err instanceof ChainUpstreamError && err.statusCode >= 500 ? err.statusCode : 502;
        sendApiError(req, res, status, 'chain_upstream_error', message, corsOrigin);
      }
      return true;
    }

    // GET /api/mint/info?url=<encoded-mint-url>
    if (pathname === '/api/mint/info') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Only GET is allowed for /api/mint/info.',
          corsOrigin,
        );
        return true;
      }

      const rawMintUrl = reqUrl.searchParams.get('url')?.trim() ?? '';
      if (!rawMintUrl) {
        sendApiError(
          req,
          res,
          400,
          'invalid_mint_url',
          'Query parameter "url" is required.',
          corsOrigin,
        );
        return true;
      }

      try {
        const info = await mintResolver.resolveMintInfo(rawMintUrl);
        sendJson(req, res, 200, info, corsOrigin, { method });
      } catch (err) {
        if (err instanceof MintUrlRejectedError) {
          sendApiError(req, res, err.statusCode, err.code, err.message, corsOrigin);
        } else {
          const message =
            err instanceof Error ? err.message : 'Failed to resolve eCash mint federation info.';
          sendApiError(req, res, 502, 'mint_upstream_error', message, corsOrigin);
        }
      }
      return true;
    }

    // POST /api/dev/mock-tx (strictly gated to non-production mock mode!)
    if (pathname === '/api/dev/mock-tx') {
      if (!options.allowDevMockTx) {
        sendApiError(
          req,
          res,
          403,
          'forbidden',
          'Mock transaction registration is disabled outside non-production mock mode.',
          corsOrigin,
        );
        return true;
      }

      if (method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Only POST is allowed for /api/dev/mock-tx.',
          corsOrigin,
        );
        return true;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        if (err instanceof BodyReadError) {
          sendApiError(req, res, err.statusCode, err.code, err.message, corsOrigin);
        } else {
          sendApiError(req, res, 400, 'invalid_json', 'Failed to read request body.', corsOrigin);
        }
        return true;
      }

      const parsed = parseMockTxRequest(body);
      if (!parsed.ok) {
        sendApiError(req, res, 400, 'invalid_mock_tx', parsed.message, corsOrigin);
        return true;
      }

      try {
        const registered = options.chainVerifier.registerMockTx(parsed.input);
        sendJson(req, res, 201, registered, corsOrigin);
      } catch (err) {
        sendApiError(
          req,
          res,
          400,
          'invalid_mock_tx',
          err instanceof Error ? err.message : 'Failed to register mock transaction.',
          corsOrigin,
        );
      }
      return true;
    }

    sendApiError(req, res, 404, 'not_found', 'API route not found.', corsOrigin);
    return true;
  };
}
