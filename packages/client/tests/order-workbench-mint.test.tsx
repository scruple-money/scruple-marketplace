// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  encodeScashToken,
  summarizeScashToken,
  type DerivedOrder,
  type MintInfoResponse,
} from '@scruple-marketplace/shared';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BUYER_PK = '11'.repeat(32);
const SELLER_PK = '22'.repeat(32);
const FED_ID = '927995125a1100a2e1ee6d56d048632008d18a52911047bec85b2f7ffbf0f9f5';
const OTHER_FED_ID = 'de'.repeat(32);

const FED_INFO_GROWNOSTR: MintInfoResponse = {
  url: 'https://scruple.grownostr.org',
  reachable: true,
  federationId: FED_ID,
  federationIdVerified: true,
  network: 'mainnet',
  suiteId: 1,
  status: 'ACTIVE',
  migrationTargetFedId: null,
  custodyMode: 'federated_xsl2_tiered',
  threshold: 4,
  guardiansTotal: 5,
  guardians: [
    { guardianId: 1, name: 'satoshirouter', url: 'https://scruple.satoshirouter.com' },
    { guardianId: 2, name: 'grownostr', url: 'https://scruple.grownostr.org' },
    { guardianId: 3, name: 'nostrlobby', url: 'https://scruple.nostrlobby.com' },
    { guardianId: 4, name: 'scruple-eu', url: 'https://mint.scruple.eu' },
    { guardianId: 5, name: 'peekbtc', url: 'https://scruple.peekbtc.com' },
  ],
  guardianUrls: [
    'https://scruple.satoshirouter.com',
    'https://scruple.grownostr.org',
    'https://scruple.nostrlobby.com',
    'https://mint.scruple.eu',
    'https://scruple.peekbtc.com',
  ],
};

let activeViewerPubkey = BUYER_PK;

const fetchMintInfoMock = vi.fn(async (url: string): Promise<MintInfoResponse> => {
  if (url.includes('grownostr.org')) return FED_INFO_GROWNOSTR;
  return {
    url,
    reachable: false,
    federationId: null,
    federationIdVerified: false,
    network: null,
    suiteId: null,
    status: null,
    migrationTargetFedId: null,
    custodyMode: null,
    threshold: null,
    guardiansTotal: null,
    guardians: [],
    guardianUrls: [],
    error: 'unreachable',
  };
});

vi.mock('../src/lib/api-client', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/api-client')>(
    '../src/lib/api-client',
  );
  return {
    ...actual,
    fetchMintInfo: (url: string) => fetchMintInfoMock(url),
  };
});

vi.mock('../src/state/AuthContext', () => ({
  useAuth: () => ({
    signer: null,
    pubkey: activeViewerPubkey,
    npub: 'npub1test',
    mode: 'local',
    supportsNip44: true,
    openAuthModal: vi.fn(),
  }),
}));

vi.mock('../src/state/MarketplaceContext', () => ({
  useMarketplace: () => ({
    config: {
      relayUrl: 'ws://127.0.0.1:3001/ws',
      blossomUrl: '/media',
      blossomUploadMaxBytes: 10 * 1024 * 1024,
      scrupleNetwork: 'mainnet',
      defaultEcashMints: ['https://scruple.grownostr.org'],
      profileRelays: [],
      explorerUrl: 'https://explorer.scruple.money',
      requireNip70: false,
      devMode: true,
    },
    reviews: [],
    sendOrderStep: vi.fn(),
    publishOrderReceipt: vi.fn(),
    getListingByAddress: () => ({
      ecashMints: ['https://scruple.grownostr.org'],
      stallId: 'default',
      turnaround: '2 days',
    }),
    getStall: () => ({
      ecashMints: ['https://scruple.grownostr.org'],
    }),
    isOrderVerified: () => false,
    hasPublishedReceipt: () => false,
  }),
}));

vi.mock('../src/state/useProfile', () => ({
  useProfile: () => null,
}));

vi.mock('../src/components/QrCodeBox', () => ({
  QrCodeBox: () => React.createElement('div', { 'data-testid': 'qr-box' }),
}));

import { OrderWorkbench } from '../src/components/OrderWorkbench';
import { clearMintInfoCache } from '../src/state/useMintInfo';

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeOrder(overrides: Partial<DerivedOrder> = {}): DerivedOrder {
  return {
    orderId: 'ord-fed-1',
    status: 'accepted',
    listingAddress: `30402:${SELLER_PK}:handmade-mug`,
    listingSlug: 'handmade-mug',
    listingTitle: 'Handmade Stoneware Mug',
    listingType: 'physical',
    buyerPubkey: BUYER_PK,
    merchantPubkey: SELLER_PK,
    viewerRole: 'buyer',
    counterpartyPubkey: SELLER_PK,
    quantity: 1,
    unitPriceGrains: 100_000_000,
    shippingGrains: 0,
    totalGrains: 100_000_000,
    rail: 'xsl-ecash',
    shippingZoneId: null,
    shippingZoneName: null,
    shippingAddress: null,
    projectBrief: null,
    buyerNote: null,
    merchantPaymentAddress: null,
    merchantEcashMintUrl: 'https://scruple.grownostr.org',
    merchantEcashMints: ['https://scruple.grownostr.org'],
    estimatedFulfillment: null,
    paymentTxid: null,
    paymentEcashToken: null,
    paymentEcashSummary: null,
    paymentSentAt: null,
    paymentConfirmedAt: null,
    paymentConfirmations: null,
    fulfillment: null,
    declineReason: null,
    cancelReason: null,
    cancelledBy: null,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_100,
    completedAt: null,
    timeline: [],
    allowedActions: ['send_payment', 'cancel', 'note'],
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('OrderWorkbench multi-guardian federation mint verification', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    activeViewerPubkey = BUYER_PK;
    clearMintInfoCache();
    fetchMintInfoMock.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('accepts a token from scruple.satoshirouter.com when seller listed scruple.grownostr.org (same 4-of-5 federation)', async () => {
    const order = makeOrder();
    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });
    await flushMicrotasks();

    // Buyer CLI command should automatically include the resolved federation_id
    expect(container.textContent).toContain(`--fed-id ${FED_ID}`);
    expect(container.textContent).toContain('4-of-5 federation');
    expect(container.textContent).toContain('scruple.satoshirouter.com');

    // Buyer pastes a token whose gatewayUrl is scruple.satoshirouter.com (Guardian #1)
    const tokenFromSatoshirouter = encodeScashToken({
      fedId: FED_ID,
      gatewayUrl: 'https://scruple.satoshirouter.com',
      notes: [{ treeId: 0, leafIndex: 5, amount: 100_000_000n, secret: new Uint8Array(32).fill(7) }],
    });

    const textarea = container.querySelector<HTMLTextAreaElement>(`#ecash-paste-${order.orderId}`)!;
    expect(textarea).not.toBeNull();
    act(() => {
      setTextareaValue(textarea, tokenFromSatoshirouter);
    });

    expect(container.textContent).not.toContain('UNRECOGNIZED MINT');
    expect(container.textContent).toContain('SAME FEDERATION ✓');
    expect(container.textContent).toContain('satoshirouter');
    expect(container.textContent).toContain('SEND ENCRYPTED ECASH TOKEN →');
    expect(container.textContent).not.toContain('ANYWAY');
  });

  it('flags UNRECOGNIZED MINT when token federation_id differs even if gatewayUrl spoofs scruple.grownostr.org', async () => {
    const order = makeOrder();
    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });
    await flushMicrotasks();

    const spoofedToken = encodeScashToken({
      fedId: OTHER_FED_ID,
      gatewayUrl: 'https://scruple.grownostr.org',
      notes: [{ treeId: 0, leafIndex: 9, amount: 100_000_000n, secret: new Uint8Array(32).fill(9) }],
    });

    const textarea = container.querySelector<HTMLTextAreaElement>(`#ecash-paste-${order.orderId}`)!;
    act(() => {
      setTextareaValue(textarea, spoofedToken);
    });

    expect(container.textContent).toContain('UNRECOGNIZED MINT:');
    expect(container.textContent).toContain('SEND ENCRYPTED ECASH TOKEN ANYWAY →');
  });

  it('shows no mismatch warning on seller payment receipt when paid from another guardian of the same federation', async () => {
    activeViewerPubkey = SELLER_PK;
    const tokenFromSatoshirouter = encodeScashToken({
      fedId: FED_ID,
      gatewayUrl: 'https://scruple.satoshirouter.com',
      notes: [{ treeId: 0, leafIndex: 11, amount: 100_000_000n, secret: new Uint8Array(32).fill(3) }],
    });
    const order = makeOrder({
      status: 'payment_sent',
      viewerRole: 'merchant',
      counterpartyPubkey: BUYER_PK,
      paymentEcashToken: tokenFromSatoshirouter,
      paymentEcashSummary: summarizeScashToken(tokenFromSatoshirouter),
      paymentSentAt: 1_700_000_200,
      allowedActions: ['confirm_payment', 'fulfill', 'note'],
    });

    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).not.toContain('does not match');
    expect(container.textContent).toContain('satoshirouter');
  });
});
