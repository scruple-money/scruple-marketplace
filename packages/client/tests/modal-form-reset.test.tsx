// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MerchantStall } from '@scruple-marketplace/shared';

// React 19 act environment flag for jsdom tests
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../src/state/AuthContext', () => ({
  useAuth: () => ({
    signer: null,
    pubkey: 'ab'.repeat(32),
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
      defaultEcashMints: ['https://mint.scruple.money'],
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
    publishListing: vi.fn(),
    publishStall: vi.fn(),
  }),
}));

import { ListingEditorModal } from '../src/components/ListingEditorModal';
import { StallSettingsModal } from '../src/components/StallSettingsModal';

function makeStall(overrides?: Partial<MerchantStall>): MerchantStall {
  return {
    id: 'stall-ev-1',
    pubkey: 'ab'.repeat(32),
    createdAt: 1700000000,
    stallId: 'default',
    addressTag: `30017:${'ab'.repeat(32)}:default`,
    name: 'Original Storefront',
    tagline: 'Original tagline',
    description: '',
    avatarUrl: null,
    bannerUrl: null,
    location: 'Austin, TX',
    shippingOrigin: 'Austin, TX',
    responseTime: '2 hours',
    website: null,
    acceptedRails: ['xsl-ecash'],
    xslAddress: null,
    ecashMints: ['https://mint.scruple.money'],
    shippingPolicy: null,
    returnPolicy: null,
    raw: {} as MerchantStall['raw'],
    ...overrides,
  };
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Modal form-state preservation across parent re-renders', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  it('ListingEditorModal preserves typed title, price, and description when onClose or defaultStall props change while open', () => {
    act(() => {
      root.render(
        React.createElement(ListingEditorModal, {
          open: true,
          onClose: () => {},
          initialListing: null,
          defaultStall: makeStall(),
        }),
      );
    });

    const titleInput = container.querySelector<HTMLInputElement>('#listing-title')!;
    const priceInput = container.querySelector<HTMLInputElement>('#listing-price-xsl')!;
    const descInput = container.querySelector<HTMLTextAreaElement>('#listing-description')!;
    const categoryOptions = container.querySelectorAll('#listing-category option');
    expect(titleInput).not.toBeNull();
    expect(priceInput).not.toBeNull();
    expect(descInput).not.toBeNull();
    expect(categoryOptions.length).toBe(30);
    expect(container.querySelector('#listing-xsl-addr')).toBeNull();

    act(() => {
      setInputValue(titleInput, 'Handcrafted Ceramic Mug');
      setInputValue(priceInput, '3.75');
      setInputValue(descInput, 'Wheel-thrown stoneware mug glazed in archival sage.');
    });

    expect(titleInput.value).toBe('Handcrafted Ceramic Mug');
    expect(priceInput.value).toBe('3.75');
    expect(descInput.value).toBe('Wheel-thrown stoneware mug glazed in archival sage.');

    // Simulate parent re-renders passing brand-new inline onClose & refreshed defaultStall objects
    act(() => {
      root.render(
        React.createElement(ListingEditorModal, {
          open: true,
          onClose: () => {},
          initialListing: null,
          defaultStall: makeStall({ location: 'Portland, OR' }),
        }),
      );
    });

    expect(container.querySelector<HTMLInputElement>('#listing-title')!.value).toBe(
      'Handcrafted Ceramic Mug',
    );
    expect(container.querySelector<HTMLInputElement>('#listing-price-xsl')!.value).toBe('3.75');
    expect(container.querySelector<HTMLTextAreaElement>('#listing-description')!.value).toBe(
      'Wheel-thrown stoneware mug glazed in archival sage.',
    );

    // Closing and reopening should cleanly reset the form for a new listing
    act(() => {
      root.render(
        React.createElement(ListingEditorModal, {
          open: false,
          onClose: () => {},
          initialListing: null,
          defaultStall: makeStall(),
        }),
      );
    });
    act(() => {
      root.render(
        React.createElement(ListingEditorModal, {
          open: true,
          onClose: () => {},
          initialListing: null,
          defaultStall: makeStall(),
        }),
      );
    });

    expect(container.querySelector<HTMLInputElement>('#listing-title')!.value).toBe('');
    expect(container.querySelector<HTMLInputElement>('#listing-price-xsl')!.value).toBe('');
    expect(container.querySelector<HTMLTextAreaElement>('#listing-description')!.value).toBe('');
  });

  it('StallSettingsModal preserves typed storefront fields when onClose or initialStall props change while open', () => {
    act(() => {
      root.render(
        React.createElement(StallSettingsModal, {
          open: true,
          onClose: () => {},
          initialStall: makeStall(),
        }),
      );
    });

    const nameInput = container.querySelector<HTMLInputElement>('#stall-name')!;
    const taglineInput = container.querySelector<HTMLInputElement>('#stall-tagline')!;
    expect(nameInput.value).toBe('Original Storefront');

    act(() => {
      setInputValue(nameInput, 'Updated Foundry Shop');
      setInputValue(taglineInput, 'Small-batch hardware shipped worldwide');
    });

    // Re-render with fresh inline onClose and new initialStall reference while open
    act(() => {
      root.render(
        React.createElement(StallSettingsModal, {
          open: true,
          onClose: () => {},
          initialStall: makeStall({ name: 'Server Refreshed Name' }),
        }),
      );
    });

    expect(container.querySelector<HTMLInputElement>('#stall-name')!.value).toBe(
      'Updated Foundry Shop',
    );
    expect(container.querySelector<HTMLInputElement>('#stall-tagline')!.value).toBe(
      'Small-batch hardware shipped worldwide',
    );
  });
});
