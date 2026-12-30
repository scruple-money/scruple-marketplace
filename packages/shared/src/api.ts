import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MarketplaceCategory } from './marketplace.js';
import type { ModerationPolicy } from './moderation.js';
import type { ScrupleNetwork } from './scruple-address.js';

export type HttpHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<boolean>;

export interface ApiError {
  error: string;
  message: string;
  details?: Record<string, unknown>;
}

/** Response for `GET /api/config`. */
export interface AppConfigResponse {
  relayUrl: string;
  blossomUrl: string;
  blossomUploadMaxBytes: number;
  scrupleNetwork: ScrupleNetwork;
  defaultEcashMints: string[];
  explorerUrl: string;
  profileRelays: string[];
  dmDiscoveryRelays?: string[];
  categories: MarketplaceCategory[];
  devMode: boolean;
  requireNip70?: boolean;
  grainsPerXsl?: number;
  dustFloorGrains?: number;
  moderationPolicy?: ModerationPolicy;
  mcpEndpoint?: string;
  adminConfigured?: boolean;
}

/** Response for `GET /api/health`. */
export interface HealthResponse {
  ok: boolean;
  version?: string;
  uptimeSec?: number;
  scrupleNetwork: ScrupleNetwork;
  relay: {
    connectedClients?: number;
    storedEvents: number;
    activeListings: number;
  };
  blossom: {
    enabled: boolean;
    blobCount: number;
  };
  chain: {
    explorerUrl: string;
    reachable: boolean;
    height?: number;
    mempoolLen?: number;
    error?: string;
  };
}

export interface ChainTxOutputDTO {
  address: string | null;
  addrHash: string;
  amountGrains: number;
}

/**
 * Response for `GET /api/chain/tx/:txid`.
 * Read-only L1 transaction verification proxied from `explorer.scruple.money`
 * or an optional Scruple full-node RPC — strictly zero custody.
 */
export interface ChainTxVerificationResponse {
  found: boolean;
  txid: string;
  confirmations: number;
  inMempool: boolean;
  doubleSpendDetected: boolean;
  blockHeight: number | null;
  outputs: ChainTxOutputDTO[];
}

export interface ChainAddressRecentTxDTO {
  txid: string;
  confirmations: number;
  inMempool: boolean;
  amountGrains: number;
  blockHeight: number | null;
}

/** Response for optional `GET /api/chain/address/:address`. */
export interface ChainAddressCheckResponse {
  valid: boolean;
  address: string;
  addrHash: string | null;
  network: ScrupleNetwork | null;
  balanceGrains?: number;
  receivedGrains?: number;
  txCount?: number;
  recentTxs?: ChainAddressRecentTxDTO[];
}

export interface MintGuardianInfoDTO {
  guardianId: number;
  name: string;
  url: string;
}

/**
 * Response for `GET /api/mint/info?url=<mintUrl>`.
 * Read-only, cryptographically verified SIP-0002 federation metadata proxied from
 * `<mintUrl>/v1/info` so browser clients can identify all guardians sharing a `federation_id`.
 */
export interface MintInfoResponse {
  url: string;
  reachable: boolean;
  federationId: string | null;
  federationIdVerified: boolean;
  network: ScrupleNetwork | null;
  suiteId: number | null;
  status: 'ACTIVE' | 'MIGRATING' | null;
  migrationTargetFedId: string | null;
  custodyMode: string | null;
  threshold: number | null;
  guardiansTotal: number | null;
  guardians: MintGuardianInfoDTO[];
  guardianUrls: string[];
  error?: string;
}
