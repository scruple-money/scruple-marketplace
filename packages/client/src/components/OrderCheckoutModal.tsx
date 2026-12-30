import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  DUST_FLOOR_GRAINS_NUMBER,
  formatGrains,
  formatPriceXsl,
  isBelowL1DustFloor,
  SCRUPLE_SYMBOL,
  type MarketplaceListing,
  type OrderStepCreated,
  type ScrupleRail,
  type ShippingAddress,
  type ShippingZone,
} from '@scruple-marketplace/shared';
import { isSafeImageUrl } from '../lib/content';
import { generateOrderId } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';
import { Avatar } from './Avatar';
import { RailBadges } from './RailBadges';
import { ScrupleAmount } from './ScrupleAmount';
import { StatusBadge } from './StatusBadge';

export interface OrderCheckoutModalProps {
  listing: MarketplaceListing | null;
  open: boolean;
  onClose: () => void;
  onOrderCreated: (orderId: string) => void;
}

const EMPTY_SHIPPING: ShippingAddress = {
  recipientName: '',
  line1: '',
  line2: '',
  city: '',
  region: '',
  postalCode: '',
  country: '',
  phone: '',
  instructions: '',
};

export const OrderCheckoutModal: React.FC<OrderCheckoutModalProps> = ({
  listing,
  open,
  onClose,
  onOrderCreated,
}) => {
  const { signer, pubkey, supportsNip44, authModalOpen, openAuthModal } = useAuth();
  const { sendOrderStep, prefetchDmRelays, getStall } = useMarketplace();
  const merchantProfile = useProfile(listing?.pubkey ?? null);

  const [quantity, setQuantity] = useState(1);
  const [selectedRail, setSelectedRail] = useState<ScrupleRail>('xsl-ecash');
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [shippingAddress, setShippingAddress] = useState<ShippingAddress>(EMPTY_SHIPPING);
  const [projectBrief, setProjectBrief] = useState('');
  const [buyerNote, setBuyerNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Initialize modal form state strictly on closed -> open transitions so parent re-renders never wipe typed input
  useEffect(() => {
    const isActive = open && Boolean(listing);
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isActive;
    if (!isActive || wasOpen || !listing) return;

    setQuantity(1);
    const defaultRail: ScrupleRail =
      isBelowL1DustFloor(listing.priceGrains) && listing.acceptedRails.includes('xsl-ecash')
        ? 'xsl-ecash'
        : listing.acceptedRails.includes('xsl-ecash')
          ? 'xsl-ecash'
          : (listing.acceptedRails[0] ?? 'xsl-ecash');
    setSelectedRail(defaultRail);
    setSelectedZoneId(listing.shippingZones[0]?.id ?? '');
    setShippingAddress(EMPTY_SHIPPING);
    setProjectBrief('');
    setBuyerNote('');
    setSubmitting(false);
    setError(null);
  }, [open, listing]);

  // Escape key dismissal (defer while nested AuthModal is open)
  useEffect(() => {
    if (!open || authModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, authModalOpen, submitting]);

  // Prefetch merchant's NIP-17 DM relays while buyer fills out checkout
  useEffect(() => {
    if (!open || !listing || !pubkey || !signer || !supportsNip44) return;
    if (pubkey === listing.pubkey) return;
    if (listing.status !== 'active' || (listing.stock !== null && listing.stock <= 0)) return;
    prefetchDmRelays?.([listing.pubkey]);
  }, [open, listing, pubkey, signer, supportsNip44, prefetchDmRelays]);

  const stall = useMemo(
    () => (listing ? getStall(listing.pubkey, listing.stallId ?? undefined) : null),
    [listing, getStall],
  );

  if (!open || !listing) return null;

  const isPhysical = listing.listingType === 'physical';
  const maxQuantity =
    listing.stock !== null && listing.stock > 0 ? Math.min(listing.stock, 999) : 99;
  const clampedQuantity = Math.max(1, Math.min(quantity, maxQuantity));
  const selectedZone: ShippingZone | null = isPhysical
    ? (listing.shippingZones.find((z) => z.id === selectedZoneId) ??
      listing.shippingZones[0] ??
      null)
    : null;

  const subtotalGrains = listing.priceGrains * clampedQuantity;
  const shippingGrains = isPhysical && selectedZone ? selectedZone.priceGrains : 0;
  const totalGrains = subtotalGrains + shippingGrains;
  const belowL1Dust = isBelowL1DustFloor(totalGrains);
  const effectiveRail: ScrupleRail = listing.acceptedRails.includes(selectedRail)
    ? selectedRail
    : (listing.acceptedRails[0] ?? 'xsl-ecash');

  const hasValidSigner = Boolean(pubkey && signer && supportsNip44);
  const isSelfListing = Boolean(pubkey && pubkey === listing.pubkey);
  const isUnavailable =
    listing.status !== 'active' || (listing.stock !== null && listing.stock <= 0);
  const merchantName = stall?.name || getDisplayName(listing.pubkey, merchantProfile);
  const coverImage = listing.images.find((url) => isSafeImageUrl(url)) ?? null;

  const updateAddressField = <K extends keyof ShippingAddress>(
    field: K,
    value: ShippingAddress[K],
  ) => {
    setShippingAddress((prev) => ({ ...prev, [field]: value }));
  };

  const handleQuantityChange = (next: number) => {
    if (!Number.isFinite(next)) return;
    setQuantity(Math.max(1, Math.min(Math.trunc(next), maxQuantity)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!hasValidSigner) {
      openAuthModal();
      return;
    }
    if (isSelfListing) {
      setError('You cannot place an order on your own listing.');
      return;
    }
    if (isUnavailable) {
      setError('This listing is currently unavailable for checkout.');
      return;
    }

    let cleanedShipping: ShippingAddress | undefined;
    if (isPhysical) {
      if (
        !shippingAddress.recipientName.trim() ||
        !shippingAddress.line1.trim() ||
        !shippingAddress.city.trim() ||
        !shippingAddress.postalCode.trim() ||
        !shippingAddress.country.trim()
      ) {
        setError(
          'Please complete all required shipping fields (Full Name, Address Line 1, City, Postal Code, and Country).',
        );
        return;
      }
      cleanedShipping = {
        recipientName: shippingAddress.recipientName.trim(),
        line1: shippingAddress.line1.trim(),
        city: shippingAddress.city.trim(),
        postalCode: shippingAddress.postalCode.trim(),
        country: shippingAddress.country.trim(),
        ...(shippingAddress.line2?.trim() ? { line2: shippingAddress.line2.trim() } : {}),
        ...(shippingAddress.region?.trim() ? { region: shippingAddress.region.trim() } : {}),
        ...(shippingAddress.phone?.trim() ? { phone: shippingAddress.phone.trim() } : {}),
        ...(shippingAddress.instructions?.trim()
          ? { instructions: shippingAddress.instructions.trim() }
          : {}),
      };
    }

    setSubmitting(true);
    try {
      const orderId = generateOrderId();
      const payload: OrderStepCreated = {
        type: 'order_created',
        orderId,
        listingAddress: listing.addressTag,
        listingSlug: listing.slug,
        listingTitle: listing.title,
        listingType: listing.listingType,
        merchantPubkey: listing.pubkey,
        quantity: clampedQuantity,
        unitPriceGrains: listing.priceGrains,
        shippingGrains,
        totalGrains,
        rail: effectiveRail,
        ...(selectedZone
          ? { shippingZoneId: selectedZone.id, shippingZoneName: selectedZone.name }
          : {}),
        ...(cleanedShipping ? { shippingAddress: cleanedShipping } : {}),
        ...(!isPhysical && projectBrief.trim() ? { projectBrief: projectBrief.trim() } : {}),
        ...(buyerNote.trim() ? { buyerNote: buyerNote.trim() } : {}),
      };

      await sendOrderStep(listing.pubkey, payload);
      onClose();
      onOrderCreated(orderId);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to encrypt and transmit order request.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkout-modal-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div className="modal-panel modal-panel-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: '0.3rem' }}>
              PRIVATE CHECKOUT · END-TO-END ENCRYPTED
            </div>
            <h2 id="checkout-modal-title" className="modal-title">
              Encrypted Checkout
            </h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={() => {
              if (!submitting) onClose();
            }}
            aria-label="Close checkout dialog"
            disabled={submitting}
          >
            ×
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
            {/* Listing Header Strip */}
            <div
              className="panel"
              style={{
                padding: '0.85rem 1rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.95rem',
                flexWrap: 'wrap',
              }}
            >
              <div
                style={{
                  width: 84,
                  height: 56,
                  border: '1px solid var(--line-strong)',
                  background: 'var(--paper-lo)',
                  overflow: 'hidden',
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {coverImage ? (
                  <img
                    src={coverImage}
                    alt={listing.title}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                ) : (
                  <span
                    className="glyph"
                    style={{ fontSize: '1.5rem', color: 'var(--rust)' }}
                    aria-hidden="true"
                  >
                    {SCRUPLE_SYMBOL}
                  </span>
                )}
              </div>

              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <span className="badge badge-neutral">{listing.listingType.toUpperCase()}</span>
                  <StatusBadge status={listing.status} showDot={false} />
                  {listing.turnaround && (
                    <span className="mono-micro muted">SLA: {listing.turnaround}</span>
                  )}
                </div>
                <div
                  className="display"
                  style={{
                    fontSize: '1.35rem',
                    marginTop: '0.28rem',
                    color: 'var(--ink)',
                    lineHeight: 1.1,
                  }}
                >
                  {listing.title}
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    marginTop: '0.35rem',
                    fontSize: '0.84rem',
                    color: 'var(--ink-2)',
                  }}
                >
                  <Avatar
                    pubkey={listing.pubkey}
                    profile={merchantProfile}
                    src={stall?.avatarUrl}
                    name={merchantName}
                    size={20}
                  />
                  <span>{merchantName}</span>
                </div>
              </div>

              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div className="mono-micro muted" style={{ marginBottom: '0.2rem' }}>
                  UNIT PRICE
                </div>
                <ScrupleAmount grains={listing.priceGrains} size="md" showGrains />
              </div>
            </div>

            {/* Auth / Encryption Requirement Callout */}
            {!hasValidSigner && (
              <div className="callout callout-gold" role="alert">
                <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.35rem' }}>
                  SIGN IN REQUIRED FOR PRIVATE CHECKOUT
                </div>
                <p style={{ marginBottom: '0.75rem' }}>
                  {!pubkey
                    ? 'Sign in with a browser extension, remote signer, or Quick Account to place an end-to-end encrypted order.'
                    : 'Your active account signer does not support end-to-end encryption. Switch to a supported browser extension, remote signer, or Quick Account to place private orders.'}
                </p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={openAuthModal}
                >
                  {pubkey ? 'SWITCH ACCOUNT →' : 'SIGN IN →'}
                </button>
              </div>
            )}

            {/* Self-Order or Unavailable Warning */}
            {hasValidSigner && isSelfListing && (
              <div className="callout callout-gold" role="alert">
                <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
                  OWN LISTING DETECTED
                </div>
                You are signed in as the seller who published this listing. Switch to a separate
                buyer account to place an order.
              </div>
            )}

            {isUnavailable && (
              <div className="callout" role="alert">
                <div className="mono-label" style={{ color: 'var(--rust)', marginBottom: '0.25rem' }}>
                  LISTING UNAVAILABLE
                </div>
                This listing is currently {listing.status === 'paused' ? 'paused' : 'sold out'} and
                cannot accept new orders.
              </div>
            )}

            {/* Direct Payment Privacy Notice */}
            <div className="callout callout-olive">
              <div className="mono-label" style={{ color: 'var(--olive)', marginBottom: '0.25rem' }}>
                DIRECT PEER-TO-PEER SCRUPLE · END-TO-END ENCRYPTED
              </div>
              Your shipping address, project details, and Scruple payment details are end-to-end
              encrypted between you and the seller. No middleman can read your details or hold your
              funds.
            </div>

            {hasValidSigner && !isSelfListing && !isUnavailable && (
              <>
                {/* Quantity + Payment Method Selection */}
                <div className="form-grid-2" style={{ alignItems: 'start' }}>
                  <div className="field-group" style={{ marginBottom: 0 }}>
                    <label htmlFor="checkout-quantity" className="field-label">
                      QUANTITY
                      {listing.stock !== null && (
                        <span className="muted" style={{ marginLeft: '0.5rem' }}>
                          ({listing.stock} IN STOCK)
                        </span>
                      )}
                    </label>
                    <div style={{ display: 'flex', alignItems: 'stretch' }}>
                      <button
                        type="button"
                        className="btn btn-subtle btn-sm"
                        style={{ minWidth: 40, padding: 0 }}
                        aria-label="Decrease quantity"
                        disabled={clampedQuantity <= 1 || submitting}
                        onClick={() => handleQuantityChange(clampedQuantity - 1)}
                      >
                        −
                      </button>
                      <input
                        id="checkout-quantity"
                        type="number"
                        className="input input-mono"
                        min={1}
                        max={maxQuantity}
                        value={clampedQuantity}
                        onChange={(e) => handleQuantityChange(Number(e.target.value))}
                        disabled={submitting}
                        style={{
                          textAlign: 'center',
                          borderLeft: 'none',
                          borderRight: 'none',
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-subtle btn-sm"
                        style={{ minWidth: 40, padding: 0 }}
                        aria-label="Increase quantity"
                        disabled={clampedQuantity >= maxQuantity || submitting}
                        onClick={() => handleQuantityChange(clampedQuantity + 1)}
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div className="field-group" style={{ marginBottom: 0 }}>
                    <span className="field-label">PAYMENT METHOD</span>
                    {listing.acceptedRails.length > 1 ? (
                      <div className="rail-toggle-grid" role="group" aria-label="Payment method">
                        {listing.acceptedRails.includes('xsl-ecash') && (
                          <button
                            type="button"
                            className={`rail-toggle-btn ${effectiveRail === 'xsl-ecash' ? 'selected' : ''}`}
                            aria-pressed={effectiveRail === 'xsl-ecash'}
                            disabled={submitting}
                            onClick={() => setSelectedRail('xsl-ecash')}
                          >
                            <span>
                              SCRUPLE ECASH
                              <span
                                className="mono-micro muted"
                                style={{ display: 'block', marginTop: '0.15rem' }}
                              >
                                Instant private payment
                              </span>
                            </span>
                            <span>{effectiveRail === 'xsl-ecash' ? '●' : '○'}</span>
                          </button>
                        )}
                        {listing.acceptedRails.includes('xsl-l1') && (
                          <button
                            type="button"
                            className={`rail-toggle-btn ${effectiveRail === 'xsl-l1' ? 'selected' : ''}`}
                            aria-pressed={effectiveRail === 'xsl-l1'}
                            disabled={submitting}
                            onClick={() => setSelectedRail('xsl-l1')}
                          >
                            <span>
                              ON-CHAIN XSL
                              <span
                                className="mono-micro muted"
                                style={{ display: 'block', marginTop: '0.15rem' }}
                              >
                                Seller sends fresh address
                              </span>
                            </span>
                            <span>{effectiveRail === 'xsl-l1' ? '●' : '○'}</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div
                        className="panel"
                        style={{
                          padding: '0.62rem 0.85rem',
                          background: 'var(--paper)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--ink)' }}>
                            {effectiveRail === 'xsl-l1' ? 'On-Chain Scruple (XSL)' : 'Scruple eCash'}
                          </div>
                          <div className="mono-micro muted">
                            {effectiveRail === 'xsl-l1'
                              ? 'Fresh address provided by seller'
                              : 'Instant Direct Payment'}
                          </div>
                        </div>
                        <RailBadges
                          rails={[effectiveRail]}
                          selectedRail={effectiveRail}
                          compact
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* On-Chain Fresh Per-Order Address Privacy Notice */}
                {effectiveRail === 'xsl-l1' && (
                  <div className="callout callout-olive" role="status">
                    <div
                      className="mono-label"
                      style={{ color: 'var(--olive)', marginBottom: '0.25rem' }}
                    >
                      HOW ON-CHAIN CHECKOUT WORKS · NO ADDRESS REUSE
                    </div>
                    Do not send funds yet. After you place this order, wait for the seller to accept
                    and privately provide a fresh Scruple receiving address just for this order.
                  </div>
                )}

                {/* Sub-Dust Floor Gold Warning for On-Chain */}
                {effectiveRail === 'xsl-l1' && belowL1Dust && (
                  <div className="callout callout-gold" role="status">
                    <div
                      className="mono-label"
                      style={{ color: 'var(--gold)', marginBottom: '0.3rem' }}
                    >
                      BELOW ON-CHAIN DUST FLOOR ({formatGrains(DUST_FLOOR_GRAINS_NUMBER)})
                    </div>
                    <p
                      style={{
                        marginBottom: listing.acceptedRails.includes('xsl-ecash') ? '0.65rem' : 0,
                      }}
                    >
                      This order total ({formatGrains(totalGrains)}) is below Scruple&apos;s
                      standard 5,000-grain on-chain dust floor (0.00005 {SCRUPLE_SYMBOL}). We
                      recommend <strong>Scruple eCash</strong> for sub-dust payments.
                    </p>
                    {listing.acceptedRails.includes('xsl-ecash') && (
                      <button
                        type="button"
                        className="btn btn-sm btn-subtle"
                        onClick={() => setSelectedRail('xsl-ecash')}
                      >
                        SWITCH TO SCRUPLE ECASH →
                      </button>
                    )}
                  </div>
                )}

                {/* Physical Listing: Shipping Zone + Encrypted Shipping Address */}
                {isPhysical ? (
                  <>
                    <div className="field-group" style={{ marginBottom: 0 }}>
                      <span className="field-label">SHIPPING ZONE</span>
                      {listing.shippingZones.length > 0 ? (
                        <div className="listing-shipping-list" role="radiogroup" aria-label="Shipping zone">
                          {listing.shippingZones.map((zone) => {
                            const isSelected = selectedZone?.id === zone.id;
                            return (
                              <label
                                key={zone.id}
                                className={`listing-shipping-row ${isSelected ? 'selected' : ''}`}
                                style={{ cursor: 'pointer' }}
                              >
                                <span style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem' }}>
                                  <input
                                    type="radio"
                                    name="checkout-shipping-zone"
                                    value={zone.id}
                                    checked={isSelected}
                                    onChange={() => setSelectedZoneId(zone.id)}
                                    disabled={submitting}
                                    style={{ marginTop: '0.25rem' }}
                                  />
                                  <span>
                                    <span style={{ fontWeight: 600, display: 'block', color: 'var(--ink)' }}>
                                      {zone.name}
                                    </span>
                                    <span className="mono-micro muted" style={{ display: 'block', marginTop: '0.15rem' }}>
                                      {zone.regions.length > 0 ? zone.regions.join(', ') : 'All regions'}
                                      {zone.eta ? ` · ETA ${zone.eta}` : ''}
                                    </span>
                                  </span>
                                </span>
                                <span style={{ flexShrink: 0 }}>
                                  {zone.priceGrains === 0 ? (
                                    <span className="badge badge-olive">FREE SHIPPING</span>
                                  ) : (
                                    <ScrupleAmount grains={zone.priceGrains} size="sm" />
                                  )}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="panel" style={{ padding: '0.75rem 0.9rem' }}>
                          <div className="mono-label" style={{ color: 'var(--ink-2)' }}>
                            ARRANGE SHIPPING WITH MERCHANT
                          </div>
                          <p className="field-hint" style={{ marginTop: '0.25rem' }}>
                            No fixed shipping zones are configured for this listing. Shipping fee is
                            set to 0 {SCRUPLE_SYMBOL} here — coordinate shipping directly inside the
                            encrypted order thread.
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="panel" style={{ padding: '1rem 1.05rem' }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                          marginBottom: '0.85rem',
                        }}
                      >
                        <span className="mono-label">ENCRYPTED SHIPPING ADDRESS</span>
                        <span className="badge badge-olive">END-TO-END ENCRYPTED</span>
                      </div>

                      <div className="form-grid-2">
                        <div className="field-group">
                          <label htmlFor="ship-name" className="field-label">
                            FULL NAME *
                          </label>
                          <input
                            id="ship-name"
                            type="text"
                            className="input"
                            placeholder="Recipient full name or pseudonym"
                            value={shippingAddress.recipientName}
                            onChange={(e) => updateAddressField('recipientName', e.target.value)}
                            disabled={submitting}
                            required
                          />
                        </div>
                        <div className="field-group">
                          <label htmlFor="ship-phone" className="field-label">
                            PHONE (OPTIONAL)
                          </label>
                          <input
                            id="ship-phone"
                            type="tel"
                            className="input"
                            placeholder="For courier delivery notifications"
                            value={shippingAddress.phone ?? ''}
                            onChange={(e) => updateAddressField('phone', e.target.value)}
                            disabled={submitting}
                          />
                        </div>
                      </div>

                      <div className="field-group">
                        <label htmlFor="ship-line1" className="field-label">
                          ADDRESS LINE 1 *
                        </label>
                        <input
                          id="ship-line1"
                          type="text"
                          className="input"
                          placeholder="Street address, PO box, or parcel locker"
                          value={shippingAddress.line1}
                          onChange={(e) => updateAddressField('line1', e.target.value)}
                          disabled={submitting}
                          required
                        />
                      </div>

                      <div className="field-group">
                        <label htmlFor="ship-line2" className="field-label">
                          ADDRESS LINE 2 (OPTIONAL)
                        </label>
                        <input
                          id="ship-line2"
                          type="text"
                          className="input"
                          placeholder="Apartment, suite, unit, floor"
                          value={shippingAddress.line2 ?? ''}
                          onChange={(e) => updateAddressField('line2', e.target.value)}
                          disabled={submitting}
                        />
                      </div>

                      <div className="form-grid-3">
                        <div className="field-group">
                          <label htmlFor="ship-city" className="field-label">
                            CITY *
                          </label>
                          <input
                            id="ship-city"
                            type="text"
                            className="input"
                            placeholder="City"
                            value={shippingAddress.city}
                            onChange={(e) => updateAddressField('city', e.target.value)}
                            disabled={submitting}
                            required
                          />
                        </div>
                        <div className="field-group">
                          <label htmlFor="ship-region" className="field-label">
                            STATE / REGION
                          </label>
                          <input
                            id="ship-region"
                            type="text"
                            className="input"
                            placeholder="State / Province"
                            value={shippingAddress.region ?? ''}
                            onChange={(e) => updateAddressField('region', e.target.value)}
                            disabled={submitting}
                          />
                        </div>
                        <div className="field-group">
                          <label htmlFor="ship-postal" className="field-label">
                            POSTAL CODE *
                          </label>
                          <input
                            id="ship-postal"
                            type="text"
                            className="input input-mono"
                            placeholder="Postal / ZIP"
                            value={shippingAddress.postalCode}
                            onChange={(e) => updateAddressField('postalCode', e.target.value)}
                            disabled={submitting}
                            required
                          />
                        </div>
                      </div>

                      <div className="form-grid-2">
                        <div className="field-group" style={{ marginBottom: 0 }}>
                          <label htmlFor="ship-country" className="field-label">
                            COUNTRY *
                          </label>
                          <input
                            id="ship-country"
                            type="text"
                            className="input"
                            placeholder="Country"
                            value={shippingAddress.country}
                            onChange={(e) => updateAddressField('country', e.target.value)}
                            disabled={submitting}
                            required
                          />
                        </div>
                        <div className="field-group" style={{ marginBottom: 0 }}>
                          <label htmlFor="ship-instructions" className="field-label">
                            DELIVERY NOTES (OPTIONAL)
                          </label>
                          <input
                            id="ship-instructions"
                            type="text"
                            className="input"
                            placeholder="Gate code, signature preference, customs note"
                            value={shippingAddress.instructions ?? ''}
                            onChange={(e) => updateAddressField('instructions', e.target.value)}
                            disabled={submitting}
                          />
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  /* Digital / Service Listing: Requirements + Project Brief */
                  <div className="panel" style={{ padding: '1rem 1.05rem' }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                        marginBottom: '0.75rem',
                      }}
                    >
                      <span className="mono-label">
                        {listing.listingType === 'service'
                          ? 'SERVICE SCOPE & REQUIREMENTS'
                          : 'DIGITAL DELIVERY DETAILS'}
                      </span>
                      {listing.turnaround && (
                        <span className="badge badge-olive">TURNAROUND: {listing.turnaround}</span>
                      )}
                    </div>

                    {listing.requirements && (
                      <div
                        className="callout callout-gold"
                        style={{ marginBottom: '0.85rem', fontSize: '0.88rem' }}
                      >
                        <div className="mono-micro" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
                          MERCHANT REQUIREMENTS PROMPT
                        </div>
                        {listing.requirements}
                      </div>
                    )}

                    {listing.deliverables.length > 0 && (
                      <div style={{ marginBottom: '0.85rem' }}>
                        <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                          INCLUDED DELIVERABLES
                        </div>
                        <ul className="listing-deliverables-list">
                          {listing.deliverables.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="field-group" style={{ marginBottom: 0 }}>
                      <label htmlFor="checkout-project-brief" className="field-label">
                        PROJECT BRIEF / REPOSITORY / SCOPE NOTES
                      </label>
                      <textarea
                        id="checkout-project-brief"
                        className="textarea"
                        placeholder={
                          listing.listingType === 'service'
                            ? 'Share repository URLs, target milestones, acceptance criteria, or environment details (encrypted end-to-end)…'
                            : 'Share delivery handle, license recipient, or any format preferences (encrypted end-to-end)…'
                        }
                        value={projectBrief}
                        onChange={(e) => setProjectBrief(e.target.value)}
                        disabled={submitting}
                      />
                    </div>
                  </div>
                )}

                {/* Optional Buyer Note */}
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="checkout-buyer-note" className="field-label">
                    NOTE TO MERCHANT (OPTIONAL)
                  </label>
                  <textarea
                    id="checkout-buyer-note"
                    className="textarea"
                    style={{ minHeight: 74 }}
                    placeholder="Any timing preferences, questions, or handoff notes…"
                    value={buyerNote}
                    onChange={(e) => setBuyerNote(e.target.value)}
                    disabled={submitting}
                  />
                </div>

                {/* Live Itemized Total Receipt */}
                <div className="receipt">
                  <span className="stamp stamp-olive">DIRECT PEER-TO-PEER</span>
                  <div className="receipt-header">ITEMIZED ORDER SUMMARY</div>
                  <dl className="ledger-dl">
                    <div className="ledger-row">
                      <dt>
                        SUBTOTAL ({clampedQuantity} × {formatPriceXsl(listing.priceGrains)})
                      </dt>
                      <dd>
                        {formatPriceXsl(subtotalGrains)}{' '}
                        <span className="muted">({formatGrains(subtotalGrains)})</span>
                      </dd>
                    </div>
                    {isPhysical && (
                      <div className="ledger-row">
                        <dt>
                          SHIPPING ({selectedZone ? selectedZone.name : 'ARRANGE WITH MERCHANT'})
                        </dt>
                        <dd>
                          {shippingGrains > 0
                            ? `${formatPriceXsl(shippingGrains)} (${formatGrains(shippingGrains)})`
                            : `0 ${SCRUPLE_SYMBOL}`}
                        </dd>
                      </div>
                    )}
                    <div className="ledger-row">
                      <dt>PAYMENT METHOD</dt>
                      <dd>
                        <RailBadges rails={[effectiveRail]} selectedRail={effectiveRail} />
                      </dd>
                    </div>
                    <div className="ledger-row" style={{ alignItems: 'center', paddingTop: '0.8rem' }}>
                      <dt style={{ color: 'var(--ink)' }}>EXACT ORDER TOTAL</dt>
                      <dd>
                        <ScrupleAmount grains={totalGrains} size="lg" showGrains />
                      </dd>
                    </div>
                  </dl>
                </div>
              </>
            )}

            {error && (
              <div className="callout" role="alert">
                {error}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-subtle btn-sm"
              onClick={onClose}
              disabled={submitting}
            >
              CANCEL
            </button>
            <button
              type="submit"
              className="btn"
              disabled={submitting || !hasValidSigner || isSelfListing || isUnavailable}
            >
              {submitting
                ? 'ENCRYPTING & SENDING ORDER…'
                : `SEND ENCRYPTED ORDER (${formatPriceXsl(totalGrains)}) →`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
