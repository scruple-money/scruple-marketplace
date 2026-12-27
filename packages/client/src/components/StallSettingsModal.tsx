import React, { useEffect, useState } from 'react';
import {
  isValidMintUrl,
  validateScrupleAddress,
  validateStallInput,
  type MerchantStall,
  type MerchantStallInput,
  type ScrupleRail,
} from '@scruple-marketplace/shared';
import { useMarketplace } from '../state/MarketplaceContext';
import { MediaUploader } from './MediaUploader';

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
  const [acceptedRails, setAcceptedRails] = useState<ScrupleRail[]>(['xsl-l1', 'xsl-ecash']);
  const [xslAddress, setXslAddress] = useState('');
  const [ecashMints, setEcashMints] = useState<string[]>([]);
  const [mintInput, setMintInput] = useState('');
  const [shippingPolicy, setShippingPolicy] = useState('');
  const [returnPolicy, setReturnPolicy] = useState('');

  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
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
        : ['xsl-l1', 'xsl-ecash'],
    );
    setXslAddress(initialStall?.xslAddress ?? '');
    setEcashMints(
      initialStall?.ecashMints?.length
        ? [...initialStall.ecashMints]
        : config.defaultEcashMints.length > 0
          ? [...config.defaultEcashMints]
          : [],
    );
    setMintInput('');
    setShippingPolicy(initialStall?.shippingPolicy ?? '');
    setReturnPolicy(initialStall?.returnPolicy ?? '');
    setError(null);
    setSaving(false);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, initialStall, config.defaultEcashMints, onClose]);

  if (!open) return null;

  const trimmedAddr = xslAddress.trim();
  const addrValidation = trimmedAddr
    ? validateScrupleAddress(trimmedAddr, config.scrupleNetwork)
    : null;

  const toggleRail = (rail: ScrupleRail) => {
    setAcceptedRails((prev) => {
      if (prev.includes(rail)) {
        if (prev.length === 1) return prev; // Keep at least one active rail
        return prev.filter((r) => r !== rail);
      }
      return [...prev, rail];
    });
  };

  const handleAddMint = () => {
    const clean = mintInput.trim().replace(/\/+$/, '');
    if (!clean) return;
    if (!isValidMintUrl(clean)) {
      setError('Enter a valid https:// SIP-0002 eCash mint URL.');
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
      xslAddress: trimmedAddr || null,
      ecashMints,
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
      setError(err instanceof Error ? err.message : 'Failed to publish storefront settings.');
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
              MERCHANT STOREFRONT · KIND 30017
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
                placeholder="Introduce your craft, fulfillment workflow, security track record, or turnaround commitments…"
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

            {/* Payment Rails & Non-Custodial Settlement Defaults */}
            <div
              className="panel"
              style={{ padding: '1rem', background: 'var(--paper)', marginBottom: '1rem' }}
            >
              <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                NON-CUSTODIAL SCRUPLE SETTLEMENT DEFAULTS
              </div>

              <div className="field-group">
                <label className="field-label">ACCEPTED PAYMENT RAILS *</label>
                <div className="rail-toggle-grid">
                  <button
                    type="button"
                    className={`rail-toggle-btn${acceptedRails.includes('xsl-l1') ? ' selected' : ''}`}
                    onClick={() => toggleRail('xsl-l1')}
                  >
                    <span>LAYER 1 (XSL ON-CHAIN)</span>
                    <span className="mono-micro">
                      {acceptedRails.includes('xsl-l1') ? 'ENABLED ✓' : 'OFF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`rail-toggle-btn${acceptedRails.includes('xsl-ecash') ? ' selected' : ''}`}
                    onClick={() => toggleRail('xsl-ecash')}
                  >
                    <span>SIP-0002 ECASH</span>
                    <span className="mono-micro">
                      {acceptedRails.includes('xsl-ecash') ? 'ENABLED ✓' : 'OFF'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="stall-xsl-address" className="field-label">
                  DEFAULT L1 BECH32M ADDRESS ({config.scrupleNetwork.toUpperCase()})
                </label>
                <input
                  id="stall-xsl-address"
                  type="text"
                  className="input input-mono"
                  placeholder={
                    config.scrupleNetwork === 'testnet'
                      ? 'txsl1p...'
                      : config.scrupleNetwork === 'devnet'
                        ? 'dxsl1p...'
                        : 'xsl1p...'
                  }
                  value={xslAddress}
                  onChange={(e) => setXslAddress(e.target.value)}
                />
                {addrValidation && (
                  <div
                    className={addrValidation.ok ? 'field-hint' : 'field-error'}
                    style={addrValidation.ok ? { color: 'var(--olive)' } : undefined}
                  >
                    {addrValidation.ok
                      ? `✓ Valid ${addrValidation.parsed.format.toUpperCase()} v${addrValidation.parsed.version} Scruple address${addrValidation.parsed.network ? ` (${addrValidation.parsed.network})` : ''}.`
                      : addrValidation.error}
                  </div>
                )}
                <div className="field-hint">
                  You can also issue a fresh per-order receiving address whenever you accept an
                  encrypted order.
                </div>
              </div>

              <div className="field-group" style={{ marginBottom: 0 }}>
                <label htmlFor="stall-mint-input" className="field-label">
                  ACCEPTED SIP-0002 ECASH MINT URLS
                </label>
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <input
                    id="stall-mint-input"
                    type="url"
                    className="input input-mono"
                    placeholder="https://mint.scruple.money"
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
              SIGNED BY YOUR NOSTR KEY · STORED ON MARKETPLACE RELAY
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
                  ? 'UPLOADING MEDIA…'
                  : saving
                    ? 'PUBLISHING STOREFRONT…'
                    : 'SAVE STOREFRONT →'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
