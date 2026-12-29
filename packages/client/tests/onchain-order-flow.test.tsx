// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatAddressBech32m,
  type ChainAddressCheckResponse,
  type ChainTxVerificationResponse,
  type DerivedOrder,
  type MarketplaceListing,
} from '@scruple-marketplace/shared';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BUYER_PK = '11'.repeat(32);
const SELLER_PK = '22'.repeat(32);
const HASH_FRESH = 'aa'.repeat(32);
const HASH_REUSED = 'bb'.repeat(32);
const FRESH_ADDR = formatAddressBech32m('mainnet', 1, HASH_FRESH)!;
const REUSED_ADDR = formatAddressBech32m('mainnet', 1, HASH_REUSED)!;
const TXID_1 = '9'.repeat(64);

let activeViewerPubkey = BUYER_PK;
let mockOrders: DerivedOrder[] = [];
const sendOrderStepMock = vi.fn(async () => ({}));
const verifyChainTxMock = vi.fn<() => Promise<ChainTxVerificationResponse>>(async () => ({
  found: true,
  txid: TXID_1,
  confirmations: 2,
  inMempool: false,
  doubleSpendDetected: false,
  blockHeight: 123_456,
  outputs: [{ address: FRESH_ADDR, addrHash: HASH_FRESH, amountGrains: 250_000_000 }],
}));
const checkChainAddressMock = vi.fn<() => Promise<ChainAddressCheckResponse>>(async () => ({
  valid: true,
  address: FRESH_ADDR,
  addrHash: HASH_FRESH,
  network: 'mainnet',
  balanceGrains: 250_000_000,
  receivedGrains: 250_000_000,
  txCount: 1,
  recentTxs: [
    {
      txid: TXID_1,
      confirmations: 1,
      inMempool: false,
      amountGrains: 250_000_000,
      blockHeight: 123_455,
    },
  ],
}));

vi.mock('../src/state/AuthContext', () => ({
  useAuth: () => ({
    signer: { getPublicKey: async () => activeViewerPubkey },
    pubkey: activeViewerPubkey,
    npub: 'npub1test',
    mode: 'local',
    supportsNip44: true,
    authModalOpen: false,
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
    moderationPolicy: {
      listingsRequireApproval: true,
      stallsRequireApproval: false,
      reviewsRequireApproval: false,
    },
    orders: mockOrders,
    reviews: [],
    sendOrderStep: sendOrderStepMock,
    publishOrderReceipt: vi.fn(),
    publishListing: vi.fn(),
    publishStall: vi.fn(),
    verifyChainTx: verifyChainTxMock,
    checkChainAddress: checkChainAddressMock,
    getListingByAddress: () => ({
      ecashMints: ['https://scruple.grownostr.org'],
      stallId: 'default',
      turnaround: '2 days',
      xslAddress: null,
    }),
    getStall: () => ({
      name: 'Foundry Hardware',
      ecashMints: ['https://scruple.grownostr.org'],
      acceptedRails: ['xsl-ecash', 'xsl-l1'],
      xslAddress: null,
    }),
    isOrderVerified: () => false,
    hasPublishedReceipt: () => false,
  }),
}));

vi.mock('../src/state/useProfile', () => ({
  useProfile: () => null,
}));

vi.mock('../src/components/QrCodeBox', () => ({
  QrCodeBox: ({ value, label }: { value: string; label?: string }) =>
    React.createElement('div', { 'data-testid': 'qr-box', 'data-qr-value': value }, label ?? ''),
}));

import { ListingEditorModal } from '../src/components/ListingEditorModal';
import { OrderCheckoutModal } from '../src/components/OrderCheckoutModal';
import { OrderWorkbench } from '../src/components/OrderWorkbench';
import { StallSettingsModal } from '../src/components/StallSettingsModal';

function setInputValue(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeOrder(overrides: Partial<DerivedOrder> = {}): DerivedOrder {
  return {
    orderId: 'ord-onchain-1',
    status: 'requested',
    listingAddress: `30402:${SELLER_PK}:brass-weights`,
    listingSlug: 'brass-weights',
    listingTitle: 'Brass Scruple Weight Set',
    listingType: 'digital',
    buyerPubkey: BUYER_PK,
    merchantPubkey: SELLER_PK,
    viewerRole: 'buyer',
    counterpartyPubkey: SELLER_PK,
    quantity: 1,
    unitPriceGrains: 250_000_000,
    shippingGrains: 0,
    totalGrains: 250_000_000,
    rail: 'xsl-l1',
    shippingZoneId: null,
    shippingZoneName: null,
    shippingAddress: null,
    projectBrief: null,
    buyerNote: null,
    merchantPaymentAddress: null,
    merchantEcashMintUrl: null,
    merchantEcashMints: [],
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
    allowedActions: ['cancel', 'note'],
    ...overrides,
  };
}

function makeListing(overrides: Partial<MarketplaceListing> = {}): MarketplaceListing {
  return {
    id: 'ev-1',
    pubkey: SELLER_PK,
    slug: 'brass-weights',
    addressTag: `30402:${SELLER_PK}:brass-weights`,
    createdAt: 1_700_000_000,
    publishedAt: 1_700_000_000,
    title: 'Brass Scruple Weight Set',
    summary: 'Precision brass weights',
    description: 'Hand-calibrated set.',
    listingType: 'digital',
    category: 'digital-downloads',
    priceGrains: 250_000_000,
    priceXsl: '2.5',
    acceptedRails: ['xsl-ecash', 'xsl-l1'],
    status: 'active',
    stock: null,
    condition: null,
    location: null,
    turnaround: '24 hours',
    images: [],
    shippingZones: [],
    deliverables: [],
    requirements: null,
    specs: [],
    xslAddress: null,
    ecashMints: ['https://scruple.grownostr.org'],
    tags: [],
    stallId: 'default',
    event: {} as MarketplaceListing['event'],
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Privacy-first per-order on-chain XSL flow', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    activeViewerPubkey = BUYER_PK;
    mockOrders = [];
    sendOrderStepMock.mockClear();
    verifyChainTxMock.mockClear();
    checkChainAddressMock.mockClear();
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

  it('lets buyer select On-Chain XSL at checkout, explains waiting for a fresh address, and sends rail: xsl-l1', async () => {
    const onOrderCreated = vi.fn();
    const onClose = vi.fn();

    act(() => {
      root.render(
        React.createElement(OrderCheckoutModal, {
          listing: makeListing(),
          open: true,
          onClose,
          onOrderCreated,
        }),
      );
    });

    // Click ON-CHAIN XSL toggle button
    const buttons = Array.from(container.querySelectorAll('button'));
    const onChainBtn = buttons.find((b) => b.textContent?.includes('ON-CHAIN XSL'));
    expect(onChainBtn).toBeDefined();

    act(() => {
      onChainBtn!.click();
    });

    expect(container.textContent).toContain('HOW ON-CHAIN CHECKOUT WORKS · NO ADDRESS REUSE');
    expect(container.textContent).toContain('wait for the seller to accept');

    // Submit checkout form
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(sendOrderStepMock).toHaveBeenCalledTimes(1);
    const [recipient, payload] = sendOrderStepMock.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(recipient).toBe(SELLER_PK);
    expect(payload.type).toBe('order_created');
    expect(payload.rail).toBe('xsl-l1');
    expect(onOrderCreated).toHaveBeenCalledTimes(1);
  });

  it('shows buyer waiting for seller receive address when on-chain order is requested', () => {
    const order = makeOrder({ status: 'requested', viewerRole: 'buyer' });
    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });

    expect(container.textContent).toContain('AWAITING SELLER RECEIVE ADDRESS');
    expect(container.textContent).toContain('no static address is reused');
    expect(container.querySelector(`#txid-input-${order.orderId}`)).toBeNull();
  });

  it('requires seller to enter a fresh address (starts empty), warns on local address reuse, and sends order_accepted with paymentAddress', async () => {
    activeViewerPubkey = SELLER_PK;
    const previousOrder = makeOrder({
      orderId: 'ord-previous-99',
      listingTitle: 'Earlier Order',
      status: 'completed',
      viewerRole: 'merchant',
      merchantPaymentAddress: REUSED_ADDR,
    });
    const order = makeOrder({
      orderId: 'ord-new-100',
      status: 'requested',
      viewerRole: 'merchant',
      counterpartyPubkey: BUYER_PK,
      allowedActions: ['accept', 'decline', 'note'],
    });
    mockOrders = [previousOrder, order];

    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });

    const addrInput = container.querySelector<HTMLInputElement>(`#accept-l1-${order.orderId}`)!;
    expect(addrInput).not.toBeNull();
    // Must NEVER be prefilled with any static or prior address
    expect(addrInput.value).toBe('');

    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);

    // Entering an address already used on another order triggers local privacy reuse warning
    act(() => {
      setInputValue(addrInput, REUSED_ADDR);
    });
    expect(container.textContent).toContain('ADDRESS REUSE WARNING · PRIVACY RISK');
    expect(container.textContent).toContain('ord-previous-99');
    expect(submitBtn.textContent).toContain('ACCEPT WITH REUSED ADDRESS ANYWAY');

    // Entering a brand-new address clears the reuse warning
    act(() => {
      setInputValue(addrInput, FRESH_ADDR);
    });
    expect(container.textContent).not.toContain('ADDRESS REUSE WARNING');
    expect(submitBtn.disabled).toBe(false);
    expect(submitBtn.textContent).toContain('ACCEPT ORDER & SEND RECEIVE ADDRESS');

    const form = addrInput.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(sendOrderStepMock).toHaveBeenCalledTimes(1);
    const [recipient, payload] = sendOrderStepMock.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(recipient).toBe(BUYER_PK);
    expect(payload).toMatchObject({
      type: 'order_accepted',
      orderId: order.orderId,
      rail: 'xsl-l1',
      paymentAddress: FRESH_ADDR,
    });
  });

  it('shows buyer the fresh per-order QR & address once accepted and submits on-chain txid proof', async () => {
    activeViewerPubkey = BUYER_PK;
    const order = makeOrder({
      status: 'accepted',
      viewerRole: 'buyer',
      merchantPaymentAddress: FRESH_ADDR,
      allowedActions: ['send_payment', 'cancel', 'note'],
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

    expect(container.textContent).toContain(FRESH_ADDR);
    const qrBox = container.querySelector('[data-testid="qr-box"]')!;
    expect(qrBox.getAttribute('data-qr-value')).toContain(`scruple:${FRESH_ADDR}?amount=2.5`);

    const txInput = container.querySelector<HTMLInputElement>(`#txid-input-${order.orderId}`)!;
    act(() => {
      setInputValue(txInput, TXID_1);
    });

    const form = txInput.closest('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(sendOrderStepMock).toHaveBeenCalledTimes(1);
    expect(sendOrderStepMock.mock.calls[0]?.[1]).toMatchObject({
      type: 'payment_sent',
      orderId: order.orderId,
      rail: 'xsl-l1',
      txid: TXID_1,
      amountGrains: 250_000_000,
    });
  });

  it('lets seller check per-order address while accepted, and verify txid output match & confirm when payment_sent', async () => {
    activeViewerPubkey = SELLER_PK;

    // 1. Accepted state: seller can opt-in check address for incoming payment
    const acceptedOrder = makeOrder({
      status: 'accepted',
      viewerRole: 'merchant',
      counterpartyPubkey: BUYER_PK,
      merchantPaymentAddress: FRESH_ADDR,
      allowedActions: ['confirm_payment', 'cancel', 'note'],
    });

    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order: acceptedOrder,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });

    expect(container.textContent).toContain(FRESH_ADDR);
    const checkAddrBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('CHECK ADDRESS FOR PAYMENT'),
    )!;
    expect(checkAddrBtn).toBeDefined();

    await act(async () => {
      checkAddrBtn.click();
    });
    await flushMicrotasks();

    expect(checkChainAddressMock).toHaveBeenCalledWith(FRESH_ADDR);
    expect(container.textContent).toContain('1 CONF');

    // 2. Payment sent state: seller verifies txid output against per-order address & confirms
    const sentOrder = makeOrder({
      status: 'payment_sent',
      viewerRole: 'merchant',
      counterpartyPubkey: BUYER_PK,
      merchantPaymentAddress: FRESH_ADDR,
      paymentTxid: TXID_1,
      paymentSentAt: 1_700_000_200,
      allowedActions: ['confirm_payment', 'fulfill', 'note'],
    });

    act(() => {
      root.render(
        React.createElement(OrderWorkbench, {
          order: sentOrder,
          onNavigate: () => {},
          onLeaveReview: () => {},
        }),
      );
    });

    const verifyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('VERIFY ON-CHAIN'),
    )!;
    await act(async () => {
      verifyBtn.click();
    });
    await flushMicrotasks();

    expect(verifyChainTxMock).toHaveBeenCalledWith(TXID_1);
    expect(container.textContent).toContain('OUTPUT MATCHED ✓');
    expect(container.textContent).toContain('2 CONFIRMATIONS');

    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('CONFIRM PAYMENT RECEIVED'),
    )!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(sendOrderStepMock).toHaveBeenCalledWith(
      BUYER_PK,
      expect.objectContaining({
        type: 'payment_confirmed',
        orderId: sentOrder.orderId,
        rail: 'xsl-l1',
        txid: TXID_1,
        confirmations: 2,
      }),
    );
  });

  it('offers eCash and On-Chain XSL toggles on StallSettingsModal & ListingEditorModal with ZERO static address inputs', () => {
    act(() => {
      root.render(
        React.createElement(StallSettingsModal, {
          open: true,
          onClose: () => {},
          initialStall: null,
        }),
      );
    });
    expect(container.textContent).toContain('SCRUPLE ECASH');
    expect(container.textContent).toContain('ON-CHAIN XSL');
    expect(container.textContent).toContain('No static address is published');
    expect(container.querySelector('#stall-xsl-address')).toBeNull();

    act(() => {
      root.render(
        React.createElement(ListingEditorModal, {
          open: true,
          onClose: () => {},
          initialListing: null,
          defaultStall: null,
        }),
      );
    });
    expect(container.textContent).toContain('SCRUPLE ECASH');
    expect(container.textContent).toContain('ON-CHAIN XSL');
    expect(container.textContent).toContain('No static address is published');
    expect(container.querySelector('#listing-xsl-addr')).toBeNull();
  });
});
