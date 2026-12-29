import React, { useEffect, useRef, useState } from 'react';
import {
  isValidMintUrl,
  validateStallInput,
  type MerchantStall,
  type MerchantStallInput,
  type ScrupleRail,
} from '@scruple-marketplace/shared';
import { useMarketplace } from '../state/MarketplaceContext';
import { MediaUploader } from './MediaUploader';

const FALLBACK_DEFAULT_MINT = 'https://scruple.grownostr.org';

export interface StallSettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialStall?: MerchantStall | null;
  onSaved?: (stall: MerchantStall) => void;
}

export const StallSettingsModal: React.FC<StallSettingsModalProps> = ({
  open,
  onClose,
  initialStall,
  onSaved,
}) => {
  const { config, publishStall } = useMarketplace();

  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [avatarImages, setAvatarImages] = useState<string[]>([]);
  const [bannerImages, setBannerImages] = useState<string[]>([]);
  const [location, setLocation] = useState('');
  const [shippingOrigin, setShippingOrigin] = useState('');
  const [responseTime, setResponseTime] = useState('');
  const [website, setWebsite] = useState('');
  const [acceptedRails, setAcceptedRails] = useState<ScrupleRail[]>(['xsl-ecash', 'xsl-l1']);
  const [ecashMints, setEcashMints] = useState<string[]>([FALLBACK_DEFAULT_MINT]);
  const [mintInput, setMintInput] = useState('');
  const [shippingPolicy, setShippingPolicy] = useState('');
  const [returnPolicy, setReturnPolicy] = useState('');

  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Initialize form fields strictly on closed -> open transitions so parent re-renders never wipe typed input
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open || wasOpen) return;

    setName(initialStall?.name ?? '');
    setTagline(initialStall?.tagline ?? '');
    setDescription(initialStall?.description ?? '');
    setAvatarImages(initialStall?.avatarUrl ? [initialStall.avatarUrl] : []);
    setBannerImages(initialStall?.bannerUrl ? [initialStall.bannerUrl] : []);
    setLocation(initialStall?.location ?? '');
    setShippingOrigin(initialStall?.shippingOrigin ?? '');
    setResponseTime(initialStall?.responseTime ?? '');
    setWebsite(initialStall?.website ?? '');
    setAcceptedRails(
      initialStall?.acceptedRails?.length
        ? [...initialStall.acceptedRails]
        : ['xsl-ecash', 'xsl-l1'],
    );
    setEcashMints(
      initialStall?.ecashMints?.length
        ? [...initialStall.ecashMints]
        : config.defaultEcashMints.length > 0
          ? [...config.defaultEcashMints]
          : [FALLBACK_DEFAULT_MINT],
    );
    setMintInput('');
    setShippingPolicy(initialStall?.shippingPolicy ?? '');
    setReturnPolicy(initialStall?.returnPolicy ?? '');
    setError(null);
    setSaving(false);
  }, [open, initialStall, config.defaultEcashMints]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const toggleRail = (rail: ScrupleRail) => {
    setAcceptedRails((prev) => {
      if (prev.includes(rail)) {
        if (prev.length <= 1) return prev;
        return prev.filter((r) => r !== rail);
      }
      const next = [...prev, rail];
      return (['xsl-ecash', 'xsl-l1'] as const).filter((r) => next.includes(r));
    });
  };

  const handleAddMint = () => {
    const clean = mintInput.trim().replace(/\/+$/, '');
    if (!clean) return;
    if (!isValidMintUrl(clean)) {
      setError('Enter a valid https:// eCash mint URL.');
      return;
    }
    setError(null);
    if (!ecashMints.includes(clean)) {
      setEcashMints((prev) => [...prev, clean]);
    }
    setMintInput('');
  };

  const removeMint = (url: string) => {
    setEcashMints((prev) => prev.filter((m) => m !== url));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input: MerchantStallInput = {
      stallId: initialStall?.stallId ?? 'default',
      name: name.trim(),
      tagline: tagline.trim() || undefined,
      description: description.trim() || undefined,
      avatarUrl: avatarImages[0] ?? null,
      bannerUrl: bannerImages[0] ?? null,
      location: location.trim() || null,
      shippingOrigin: shippingOrigin.trim() || null,
      responseTime: responseTime.trim() || null,
      website: website.trim() || null,
      acceptedRails,
      xslAddress: null,
      ecashMints: acceptedRails.includes('xsl-ecash') ? ecashMints : [],
      shippingPolicy: shippingPolicy.trim() || null,
      returnPolicy: returnPolicy.trim() || null,
    };

    const valid = validateStallInput(input, config.scrupleNetwork);
    if (!valid.ok) {
      setError(valid.error);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const saved = await publishStall(input);
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save storefront settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stall-modal-title"
      onClick={onClose}
    >
      <div className="modal-panel modal-panel-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: '0.3rem' }}>
              MERCHANT STOREFRONT
            </div>
            <h2 id="stall-modal-title" className="modal-title">
              {initialStall ? 'Configure Storefront Settings' : 'Create Merchant Storefront'}
            </h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="Close storefront settings"
          >
            ×
          </button>
        </div>

        <form id="stall-settings-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="modal-body">
            {error && (
              <div className="callout" style={{ marginBottom: '1rem' }} role="alert">
                {error}
              </div>
            )}

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="stall-name" className="field-label">
                  STOREFRONT NAME *
                </label>
                <input
                  id="stall-name"
                  type="text"
                  className="input"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="e.g. Grain & Foundry Hardware"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="stall-tagline" className="field-label">
                  TAGLINE
                </label>
                <input
                  id="stall-tagline"
                  type="text"
                  className="input"
                  maxLength={240}
                  placeholder="Concise one-line description of what you craft or deliver"
                  value={tagline}
                  onChange={(e) => setTagline(e.target.value)}
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="stall-bio" className="field-label">
                STOREFRONT BIO (MARKDOWN)
              </label>
              <textarea
                id="stall-bio"
                className="textarea"
                rows={4}
                placeholder="Introduce your craft, fulfillment workflow, track record, or turnaround commitments…"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="form-grid-2" style={{ marginBottom: '1rem' }}>
              <MediaUploader
                label="STOREFRONT AVATAR"
                images={avatarImages}
                onChange={setAvatarImages}
                single
                onUploadingChange={setUploading}
              />
              <MediaUploader
                label="STOREFRONT BANNER"
                images={bannerImages}
                onChange={setBannerImages}
                single
                onUploadingChange={setUploading}
              />
            </div>

            <div className="form-grid-3">
              <div className="field-group">
                <label htmlFor="stall-location" className="field-label">
                  LOCATION
                </label>
                <input
                  id="stall-location"
                  type="text"
                  className="input"
                  placeholder="e.g. Zurich, CH / Remote"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="stall-origin" className="field-label">
                  SHIPPING ORIGIN
                </label>
                <input
                  id="stall-origin"
                  type="text"
                  className="input"
                  placeholder="e.g. Austin, TX (USA)"
                  value={shippingOrigin}
                  onChange={(e) => setShippingOrigin(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="stall-response" className="field-label">
                  RESPONSE TIME
                </label>
                <input
                  id="stall-response"
                  type="text"
                  className="input"
                  placeholder="e.g. Within 6 hours"
                  value={responseTime}
                  onChange={(e) => setResponseTime(e.target.value)}
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="stall-website" className="field-label">
                WEBSITE URL
              </label>
              <input
                id="stall-website"
                type="url"
                className="input input-mono"
                placeholder="https://example.org"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            {/* Scruple Payment Methods */}
            <div
              className="panel"
              style={{ padding: '1rem', background: 'var(--paper)', marginBottom: '1rem' }}
            >
              <div className="eyebrow" style={{ marginBottom: '0.65rem' }}>
                ACCEPTED SCRUPLE PAYMENT METHODS
              </div>

              <div className="field-group">
                <span className="field-label">PAYMENT OPTIONS *</span>
                <div className="rail-toggle-grid">
                  <button
                    type="button"
                    className={`rail-toggle-btn${acceptedRails.includes('xsl-ecash') ? ' selected' : ''}`}
                    aria-pressed={acceptedRails.includes('xsl-ecash')}
                    onClick={() => toggleRail('xsl-ecash')}
                  >
                    <span>
                      SCRUPLE ECASH
                      <span
                        className="mono-micro muted"
                        style={{ display: 'block', marginTop: '0.15rem' }}
                      >
                        Instant private tokens
                      </span>
                    </span>
                    <span className="mono-micro">
                      {acceptedRails.includes('xsl-ecash') ? 'ENABLED ✓' : 'OFF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`rail-toggle-btn${acceptedRails.includes('xsl-l1') ? ' selected' : ''}`}
                    aria-pressed={acceptedRails.includes('xsl-l1')}
                    onClick={() => toggleRail('xsl-l1')}
                  >
                    <span>
                      ON-CHAIN XSL
                      <span
                        className="mono-micro muted"
                        style={{ display: 'block', marginTop: '0.15rem' }}
                      >
                        Fresh address per order
                      </span>
                    </span>
                    <span className="mono-micro">
                      {acceptedRails.includes('xsl-l1') ? 'ENABLED ✓' : 'OFF'}
                    </span>
                  </button>
                </div>
              </div>

              {acceptedRails.includes('xsl-l1') && (
                <div
                  className="callout callout-olive"
                  style={{
                    marginBottom: acceptedRails.includes('xsl-ecash') ? '0.85rem' : 0,
                    fontSize: '0.88rem',
                  }}
                >
                  <strong>Privacy-first on-chain flow:</strong> No static address is published on
                  your storefront. When a buyer places an on-chain order, they wait for you to
                  provide a fresh Scruple receive address privately inside your{' '}
                  <strong>Orders</strong> inbox.
                </div>
              )}

              {acceptedRails.includes('xsl-ecash') && (
                <>
                  <div
                    className="callout callout-olive"
                    style={{ marginBottom: '0.85rem', fontSize: '0.88rem' }}
                  >
                    <strong>Scruple eCash:</strong> Buyers send encrypted eCash tokens directly to
                    you inside your <strong>Orders</strong> inbox — scan the QR or copy the token
                    into your wallet to claim.
                  </div>

                  <div className="field-group" style={{ marginBottom: 0 }}>
                    <label htmlFor="stall-mint-input" className="field-label">
                      ACCEPTED ECASH MINTS
                    </label>
                    <div style={{ display: 'flex', gap: '0.45rem' }}>
                      <input
                        id="stall-mint-input"
                        type="url"
                        className="input input-mono"
                        placeholder="https://scruple.grownostr.org"
                        value={mintInput}
                        onChange={(e) => setMintInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddMint();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-xs btn-subtle"
                        onClick={handleAddMint}
                        disabled={!mintInput.trim()}
                      >
                        + ADD MINT
                      </button>
                    </div>

                    {ecashMints.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.35rem',
                          marginTop: '0.6rem',
                        }}
                      >
                        {ecashMints.map((url) => (
                          <div
                            key={url}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: '0.5rem',
                              padding: '0.42rem 0.65rem',
                              border: '1px solid var(--line)',
                              background: 'var(--paper-hi)',
                            }}
                          >
                            <code className="mono" style={{ fontSize: '0.74rem', wordBreak: 'break-all' }}>
                              {url}
                            </code>
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              onClick={() => removeMint(url)}
                            >
                              REMOVE
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="form-grid-2">
              <div className="field-group" style={{ marginBottom: 0 }}>
                <label htmlFor="stall-shipping-policy" className="field-label">
                  SHIPPING POLICY
                </label>
                <textarea
                  id="stall-shipping-policy"
                  className="textarea"
                  rows={3}
                  style={{ minHeight: '90px' }}
                  placeholder="Dispatch windows, tracking carriers, customs handling…"
                  value={shippingPolicy}
                  onChange={(e) => setShippingPolicy(e.target.value)}
                />
              </div>

              <div className="field-group" style={{ marginBottom: 0 }}>
                <label htmlFor="stall-return-policy" className="field-label">
                  RETURN &amp; SERVICE POLICY
                </label>
                <textarea
                  id="stall-return-policy"
                  className="textarea"
                  rows={3}
                  style={{ minHeight: '90px' }}
                  placeholder="Revision rounds, defect replacements, dispute resolution terms…"
                  value={returnPolicy}
                  onChange={(e) => setReturnPolicy(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="modal-footer">
            <span className="mono-micro muted">
              SIGNED BY YOUR ACCOUNT · PUBLISHED TO SCRUPLE MARKETPLACE
            </span>
            <div style={{ display: 'flex', gap: '0.55rem' }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
                CANCEL
              </button>
              <button
                type="submit"
                className="btn btn-sm"
                disabled={saving || uploading}
              >
                {uploading
                  ? 'UPLOADING PHOTOS…'
                  : saving
                    ? 'SAVING STOREFRONT…'
                    : 'SAVE STOREFRONT →'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
