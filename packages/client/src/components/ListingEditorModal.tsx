import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  DUST_FLOOR_GRAINS_NUMBER,
  formatGrains,
  formatGrainsAsXsl,
  getCategoriesByGroup,
  getCategoryBySlug,
  isBelowL1DustFloor,
  isValidMintUrl,
  parseXslToSafeGrains,
  PHYSICAL_CONDITIONS,
  SCRUPLE_SYMBOL,
  validateListingInput,
  type ListingSpec,
  type ListingStatus,
  type ListingType,
  type MarketplaceListing,
  type MarketplaceListingInput,
  type MerchantStall,
  type PhysicalCondition,
  type ScrupleRail,
  type ShippingZone,
} from '@scruple-marketplace/shared';
import { slugify } from '../lib/format';
import { useMarketplace, type PublishListingResult } from '../state/MarketplaceContext';
import { ContentRenderer } from './ContentRenderer';
import { MediaUploader } from './MediaUploader';

export interface ListingEditorModalProps {
  open: boolean;
  onClose: () => void;
  initialListing?: MarketplaceListing | null;
  defaultStall?: MerchantStall | null;
  onSaved?: (result: PublishListingResult) => void;
}

interface ShippingZoneDraft {
  key: string;
  id: string;
  name: string;
  priceXsl: string;
  regionsText: string;
  eta: string;
}

interface SpecDraft {
  key: string;
  label: string;
  value: string;
}

interface ListingTemplatePreset {
  id: string;
  label: string;
  badge: string;
  listingType: ListingType;
  category: string;
  title: string;
  summary: string;
  description: string;
  priceXsl: string;
  condition?: PhysicalCondition;
  stock?: string;
  turnaround?: string;
  deliverables?: string[];
  requirements?: string;
  shippingZones?: Array<{ name: string; priceXsl: string; regionsText: string; eta: string }>;
  specs?: Array<{ label: string; value: string }>;
  tags: string[];
}

const PHYSICAL_CATEGORIES = getCategoriesByGroup('physical');
const DIGITAL_SERVICE_CATEGORIES = getCategoriesByGroup('digital-service');

const QUICK_TEMPLATES: readonly ListingTemplatePreset[] = [
  {
    id: 'physical-product',
    label: 'PHYSICAL PRODUCT',
    badge: 'SHIPPED',
    listingType: 'physical',
    category: 'hardware-electronics',
    title: 'Hand-Assembled Scruple Full-Node Enclosure',
    summary: 'Precision machined enclosure shipped directly with tracked courier and full hardware kit.',
    description: `### Overview
Describe build quality, materials, dimensions, and what arrives in the box.

### Included in Box
- Main unit inspected and tested prior to dispatch
- Mounting hardware & printed quickstart card

### Fulfillment
Dispatched within 2 business days after Scruple payment is confirmed.`,
    priceXsl: '12.5',
    condition: 'new',
    stock: '10',
    shippingZones: [
      { name: 'Domestic Tracked', priceXsl: '0.5', regionsText: 'US', eta: '3–5 business days' },
      {
        name: 'International Courier',
        priceXsl: '1.75',
        regionsText: 'CA, EU, UK, Worldwide',
        eta: '7–14 business days',
      },
    ],
    specs: [
      { label: 'Material', value: 'Anodized Aluminum' },
      { label: 'Warranty', value: '12 Months Direct Replacement' },
    ],
    tags: ['hardware', 'scruple', 'tracked-shipping'],
  },
  {
    id: 'code-review',
    label: 'CODE REVIEW',
    badge: 'AUDIT',
    listingType: 'service',
    category: 'code-review-audit',
    title: 'Fixed-Scope Security & Architecture Code Audit',
    summary: 'Line-by-line review of up to 3,000 LOC in TypeScript or Rust with written report and patch verification.',
    description: `### Scope
Focused security, cryptographic hygiene, and correctness audit for Nostr apps, wallets, relays, or backend services.

### Methodology
1. Threat model & trust-boundary analysis
2. Manual line-by-line source audit & dependency review
3. Actionable remediation report with PoCs and severity ratings
4. One follow-up review pass on your fix PR`,
    priceXsl: '25',
    turnaround: '3–5 business days',
    deliverables: [
      'Line-by-line security and correctness audit report (Markdown & PDF)',
      'Prioritized list of findings with concrete patch suggestions',
      'Follow-up verification review of remediation commits',
    ],
    requirements:
      'Include your Git repository URL (or tarball link), target commit hash, scope files/directories, and any specific threat concerns.',
    specs: [
      { label: 'Scope Cap', value: 'Up to 3,000 LOC' },
      { label: 'Languages', value: 'TypeScript, Rust, Go' },
      { label: 'Follow-Up Pass', value: '1 PR Verification Included' },
    ],
    tags: ['audit', 'security', 'code-review', 'nostr'],
  },
  {
    id: 'website-build',
    label: 'WEBSITE BUILD',
    badge: 'WEB',
    listingType: 'service',
    category: 'web-app-builds',
    title: 'Fixed-Price Editorial Landing Page & Static Site Build',
    summary: 'Fast, responsive, accessible multi-section website delivered as clean source code ready to deploy.',
    description: `### What You Get
A bespoke, zero-bloat web presence built with semantic HTML/CSS/TypeScript, crisp typography, and sub-second page loads.

### Process
- Scope confirmation via encrypted order thread
- Staging preview delivered for 2 rounds of revisions
- Final clean Git repository + deployment guide`,
    priceXsl: '40',
    turnaround: '7–10 business days',
    deliverables: [
      'Responsive desktop + mobile site (up to 5 pages/sections)',
      'Dark & light mode support with WCAG AA contrast',
      'Clean Git repository + deployment documentation',
      '2 included revision rounds before final handoff',
    ],
    requirements:
      'Share your project overview, copy/content draft, brand colors or references, and target hosting platform.',
    specs: [
      { label: 'Stack', value: 'React / Vite or Static HTML+CSS' },
      { label: 'Revisions', value: '2 Rounds Included' },
      { label: 'License', value: '100% Ownership Transferred' },
    ],
    tags: ['web-design', 'frontend', 'landing-page', 'typescript'],
  },
  {
    id: 'app-build',
    label: 'APP BUILD',
    badge: 'APP',
    listingType: 'service',
    category: 'web-app-builds',
    title: 'Fixed-Scope Nostr / Scruple Tool or Full-Stack App MVP',
    summary: 'End-to-end build of a scoped web app, CLI utility, or Nostr bot with automated tests and docs.',
    description: `### Fixed-Price Engineering Sprint
Ideal for shipping a working MVP, wallet integration, custom Nostr client view, or automated CLI tool without hourly billing surprises.

### Handoff
All source code, unit tests, and runbooks delivered directly to your repository.`,
    priceXsl: '85',
    turnaround: '2–3 weeks',
    deliverables: [
      'Production-ready source code with strict TypeScript / Rust typing',
      'Automated test suite covering core business logic',
      'Architecture README & self-hosting instructions',
      '7 days of post-delivery bug-fix support',
    ],
    requirements:
      'Provide a concise feature specification, preferred tech stack, target platforms, and any external APIs or Nostr NIPs required.',
    specs: [
      { label: 'Delivery Format', value: 'Git Repo / Pull Request' },
      { label: 'Testing', value: 'Unit & Integration Tests Included' },
      { label: 'Post-Handoff', value: '7-Day Defect Warranty' },
    ],
    tags: ['app-build', 'fullstack', 'nostr', 'scruple'],
  },
];

let draftCounter = 0;
function nextDraftKey(prefix: string): string {
  draftCounter += 1;
  return `${prefix}-${draftCounter}`;
}

function sanitizeTagToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

const CONDITION_LABEL: Record<PhysicalCondition, string> = {
  new: 'New',
  'like-new': 'Like New',
  used: 'Used',
  handmade: 'Handmade',
};

export const ListingEditorModal: React.FC<ListingEditorModalProps> = ({
  open,
  onClose,
  initialListing,
  defaultStall,
  onSaved,
}) => {
  const { config, moderationPolicy, publishListing } = useMarketplace();
  const isEditing = Boolean(initialListing);
  const requiresApproval = moderationPolicy.listingsRequireApproval;

  const [listingType, setListingType] = useState<ListingType>('physical');
  const [category, setCategory] = useState<string>('hardware-electronics');
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [summary, setSummary] = useState('');
  const [description, setDescription] = useState('');
  const [descTab, setDescTab] = useState<'write' | 'preview'>('write');
  const [images, setImages] = useState<string[]>([]);

  const [priceXsl, setPriceXsl] = useState('');
  const [status, setStatus] = useState<ListingStatus>('active');
  const [acceptedRails, setAcceptedRails] = useState<ScrupleRail[]>(['xsl-ecash', 'xsl-l1']);
  const [showPaymentOverrides, setShowPaymentOverrides] = useState(false);
  const [ecashMints, setEcashMints] = useState<string[]>([]);
  const [mintInput, setMintInput] = useState('');

  // Physical-specific
  const [stock, setStock] = useState('');
  const [condition, setCondition] = useState<PhysicalCondition | ''>('new');
  const [location, setLocation] = useState('');
  const [shippingZones, setShippingZones] = useState<ShippingZoneDraft[]>([]);

  // Digital/Service-specific
  const [turnaround, setTurnaround] = useState('');
  const [deliverables, setDeliverables] = useState<string[]>([]);
  const [deliverableInput, setDeliverableInput] = useState('');
  const [requirements, setRequirements] = useState('');

  // Specs & Tags
  const [specs, setSpecs] = useState<SpecDraft[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');

  const [uploadingMedia, setUploadingMedia] = useState(false);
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

    if (initialListing) {
      setListingType(initialListing.listingType);
      setCategory(initialListing.category);
      setTitle(initialListing.title);
      setSlug(initialListing.slug);
      setSlugManuallyEdited(true);
      setSummary(initialListing.summary);
      setDescription(initialListing.description);
      setImages([...initialListing.images]);
      setPriceXsl(formatGrainsAsXsl(initialListing.priceGrains));
      setStatus(initialListing.status);
      setAcceptedRails(
        initialListing.acceptedRails.length > 0
          ? [...initialListing.acceptedRails]
          : ['xsl-ecash', 'xsl-l1'],
      );
      setEcashMints([...initialListing.ecashMints]);
      setShowPaymentOverrides(initialListing.ecashMints.length > 0);
      setStock(initialListing.stock !== null ? String(initialListing.stock) : '');
      setCondition(initialListing.condition ?? '');
      setLocation(initialListing.location ?? '');
      setShippingZones(
        initialListing.shippingZones.map((z) => ({
          key: nextDraftKey('zone'),
          id: z.id,
          name: z.name,
          priceXsl: formatGrainsAsXsl(z.priceGrains),
          regionsText: z.regions.join(', '),
          eta: z.eta,
        })),
      );
      setTurnaround(initialListing.turnaround ?? '');
      setDeliverables([...initialListing.deliverables]);
      setRequirements(initialListing.requirements ?? '');
      setSpecs(
        initialListing.specs.map((s) => ({
          key: nextDraftKey('spec'),
          label: s.label,
          value: s.value,
        })),
      );
      setTags([...initialListing.tags]);
    } else {
      setListingType('physical');
      setCategory('hardware-electronics');
      setTitle('');
      setSlug('');
      setSlugManuallyEdited(false);
      setSummary('');
      setDescription('');
      setImages([]);
      setPriceXsl('');
      setStatus('active');
      setAcceptedRails(
        defaultStall?.acceptedRails?.length
          ? [...defaultStall.acceptedRails]
          : ['xsl-ecash', 'xsl-l1'],
      );
      setEcashMints([]);
      setShowPaymentOverrides(false);
      setStock('');
      setCondition('new');
      setLocation(defaultStall?.shippingOrigin ?? defaultStall?.location ?? '');
      setShippingZones([]);
      setTurnaround('');
      setDeliverables([]);
      setRequirements('');
      setSpecs([]);
      setTags([]);
    }

    setDescTab('write');
    setMintInput('');
    setDeliverableInput('');
    setTagInput('');
    setError(null);
    setSaving(false);
  }, [open, initialListing, defaultStall]);

  // Escape key dismissal kept separate so changing onClose never resets form state
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const parsedPriceGrains = useMemo(() => parseXslToSafeGrains(priceXsl), [priceXsl]);

  if (!open) return null;

  const handleTitleChange = (val: string) => {
    setTitle(val);
    if (!isEditing && !slugManuallyEdited) {
      setSlug(val.trim() ? slugify(val, 64) : '');
    }
  };

  const handleTypeChange = (nextType: ListingType) => {
    setListingType(nextType);
    const currentCat = getCategoryBySlug(category);
    const desiredGroup = nextType === 'physical' ? 'physical' : 'digital-service';
    if (!currentCat || currentCat.group !== desiredGroup) {
      setCategory(nextType === 'physical' ? 'hardware-electronics' : 'code-review-audit');
    }
  };

  const applyTemplate = (tpl: ListingTemplatePreset) => {
    setListingType(tpl.listingType);
    setCategory(tpl.category);
    setTitle(tpl.title);
    if (!isEditing) {
      setSlug(slugify(tpl.title, 64));
      setSlugManuallyEdited(false);
    }
    setSummary(tpl.summary);
    setDescription(tpl.description);
    setPriceXsl(tpl.priceXsl);
    setCondition(tpl.condition ?? '');
    setStock(tpl.stock ?? '');
    setTurnaround(tpl.turnaround ?? '');
    setDeliverables(tpl.deliverables ? [...tpl.deliverables] : []);
    setRequirements(tpl.requirements ?? '');
    setShippingZones(
      (tpl.shippingZones ?? []).map((z, idx) => ({
        key: nextDraftKey('zone'),
        id: slugify(z.name, 32) || `zone-${idx + 1}`,
        name: z.name,
        priceXsl: z.priceXsl,
        regionsText: z.regionsText,
        eta: z.eta,
      })),
    );
    setSpecs(
      (tpl.specs ?? []).map((s) => ({
        key: nextDraftKey('spec'),
        label: s.label,
        value: s.value,
      })),
    );
    setTags([...tpl.tags]);
    setError(null);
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

  const addShippingZone = () => {
    setShippingZones((prev) => [
      ...prev,
      {
        key: nextDraftKey('zone'),
        id: `zone-${prev.length + 1}`,
        name: '',
        priceXsl: '0',
        regionsText: '',
        eta: '',
      },
    ]);
  };

  const updateShippingZone = (key: string, patch: Partial<ShippingZoneDraft>) => {
    setShippingZones((prev) => prev.map((z) => (z.key === key ? { ...z, ...patch } : z)));
  };

  const removeShippingZone = (key: string) => {
    setShippingZones((prev) => prev.filter((z) => z.key !== key));
  };

  const addDeliverable = () => {
    const clean = deliverableInput.trim();
    if (!clean) return;
    setDeliverables((prev) => [...prev, clean]);
    setDeliverableInput('');
  };

  const removeDeliverable = (idx: number) => {
    setDeliverables((prev) => prev.filter((_, i) => i !== idx));
  };

  const addSpec = () => {
    setSpecs((prev) => [...prev, { key: nextDraftKey('spec'), label: '', value: '' }]);
  };

  const updateSpec = (key: string, patch: Partial<SpecDraft>) => {
    setSpecs((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  };

  const removeSpec = (key: string) => {
    setSpecs((prev) => prev.filter((s) => s.key !== key));
  };

  const commitTagsFromInput = (raw: string) => {
    const parts = raw.split(/[,\n]+/);
    const next = [...tags];
    for (const part of parts) {
      const clean = sanitizeTagToken(part);
      if (clean && !next.includes(clean) && next.length < 20) {
        next.push(clean);
      }
    }
    setTags(next);
    setTagInput('');
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (parsedPriceGrains === null || parsedPriceGrains <= 0) {
      setError('Enter a valid positive listing price in XSL (up to 8 decimal places).');
      return;
    }

    let parsedStock: number | null = null;
    if (listingType === 'physical' && stock.trim() !== '') {
      if (!/^\d+$/.test(stock.trim())) {
        setError('Stock must be a whole non-negative integer or left blank.');
        return;
      }
      parsedStock = Number(stock.trim());
    }

    // Parse shipping zones
    const compiledZones: ShippingZone[] = [];
    if (listingType === 'physical') {
      const usedZoneIds = new Set<string>();
      for (let i = 0; i < shippingZones.length; i += 1) {
        const z = shippingZones[i];
        if (!z.name.trim() && !z.regionsText.trim() && !z.eta.trim()) continue;
        if (!z.name.trim()) {
          setError(`Shipping zone #${i + 1} requires a name.`);
          return;
        }
        const zGrains = parseXslToSafeGrains(z.priceXsl.trim() || '0');
        if (zGrains === null || zGrains < 0) {
          setError(`Shipping zone "${z.name.trim()}" has an invalid XSL cost.`);
          return;
        }
        let baseId = slugify(z.id.trim() || z.name.trim(), 48);
        if (!baseId) baseId = `zone-${i + 1}`;
        let uniqueId = baseId;
        let suffix = 2;
        while (usedZoneIds.has(uniqueId)) {
          uniqueId = `${baseId}-${suffix}`;
          suffix += 1;
        }
        usedZoneIds.add(uniqueId);
        compiledZones.push({
          id: uniqueId,
          name: z.name.trim(),
          priceGrains: zGrains,
          regions: z.regionsText
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean),
          eta: z.eta.trim(),
        });
      }
    }

    // Parse specs
    const compiledSpecs: ListingSpec[] = [];
    for (const s of specs) {
      if (!s.label.trim() && !s.value.trim()) continue;
      if (!s.label.trim() || !s.value.trim()) {
        setError('Each specification row requires both a label and a value.');
        return;
      }
      compiledSpecs.push({ label: s.label.trim(), value: s.value.trim() });
    }

    // Include any uncommitted text sitting in deliverable/tag inputs
    const finalDeliverables = [...deliverables];
    if (deliverableInput.trim()) {
      finalDeliverables.push(deliverableInput.trim());
    }
    const finalTags = [...tags];
    if (tagInput.trim()) {
      for (const part of tagInput.split(/[,\n]+/)) {
        const clean = sanitizeTagToken(part);
        if (clean && !finalTags.includes(clean) && finalTags.length < 20) {
          finalTags.push(clean);
        }
      }
    }

    const effectiveSlug = isEditing
      ? initialListing!.slug
      : (slug.trim() ? slugify(slug, 64) : slugify(title, 64));

    const input: MarketplaceListingInput = {
      slug: effectiveSlug,
      title: title.trim(),
      summary: summary.trim() || undefined,
      description: description.trim(),
      listingType,
      category,
      priceGrains: parsedPriceGrains,
      acceptedRails,
      status,
      stock: listingType === 'physical' ? parsedStock : null,
      condition: listingType === 'physical' && condition ? condition : null,
      location: location.trim() || null,
      turnaround: listingType !== 'physical' ? turnaround.trim() || null : null,
      images,
      shippingZones: listingType === 'physical' ? compiledZones : [],
      deliverables: listingType !== 'physical' ? finalDeliverables : [],
      requirements: listingType !== 'physical' ? requirements.trim() || null : null,
      specs: compiledSpecs,
      xslAddress: null,
      ecashMints: acceptedRails.includes('xsl-ecash') ? ecashMints : [],
      tags: finalTags,
      stallId: initialListing?.stallId ?? defaultStall?.stallId ?? 'default',
      publishedAt: initialListing?.publishedAt,
    };

    const valid = validateListingInput(input, config.scrupleNetwork);
    if (!valid.ok) {
      setError(valid.error);
      return;
    }

    setSaving(true);
    try {
      const result = await publishListing(input);
      onSaved?.(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish listing.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="listing-editor-title"
      onClick={onClose}
    >
      <div className="modal-panel modal-panel-workbench" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: '0.3rem' }}>
              MARKETPLACE LISTING
            </div>
            <h2 id="listing-editor-title" className="modal-title">
              {isEditing ? `Edit Listing — ${initialListing!.title}` : 'Publish a New Listing'}
            </h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="Close listing editor"
          >
            ×
          </button>
        </div>

        <form id="listing-editor-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="modal-body">
            {error && (
              <div className="callout" style={{ marginBottom: '1rem' }} role="alert">
                {error}
              </div>
            )}

            {/* Quick Templates Strip (new listings only) */}
            {!isEditing && (
              <div
                className="panel"
                style={{ padding: '0.85rem 1rem', background: 'var(--paper)', marginBottom: '1.15rem' }}
              >
                <div className="mono-micro" style={{ color: 'var(--rust)', marginBottom: '0.5rem' }}>
                  QUICK TEMPLATES · PRE-FILL SENSIBLE STRUCTURE
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))',
                    gap: '0.45rem',
                  }}
                >
                  {QUICK_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className="btn btn-xs btn-subtle"
                      style={{ justifyContent: 'space-between' }}
                      onClick={() => applyTemplate(tpl)}
                    >
                      <span>{tpl.label}</span>
                      <span className="mono-micro muted">{tpl.badge}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 1. Listing Type & Category */}
            <div className="field-group">
              <label className="field-label">LISTING TYPE *</label>
              <div className="form-grid-3">
                {(
                  [
                    { value: 'physical', label: 'PHYSICAL GOOD', sub: 'SHIPPED ITEM' },
                    { value: 'digital', label: 'DIGITAL PRODUCT', sub: 'DOWNLOAD / LICENSE' },
                    { value: 'service', label: 'FIXED SERVICE', sub: 'SCOPED WORK' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`rail-toggle-btn${listingType === opt.value ? ' selected' : ''}`}
                    onClick={() => handleTypeChange(opt.value)}
                  >
                    <span>{opt.label}</span>
                    <span className="mono-micro muted">{opt.sub}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="listing-category" className="field-label">
                  CATEGORY *
                </label>
                <select
                  id="listing-category"
                  className="select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <optgroup label="Physical Goods">
                    {PHYSICAL_CATEGORIES.map((c) => (
                      <option key={c.slug} value={c.slug}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Digital & Fixed Services">
                    {DIGITAL_SERVICE_CATEGORIES.map((c) => (
                      <option key={c.slug} value={c.slug}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>

              <div className="field-group">
                <label htmlFor="listing-status" className="field-label">
                  LISTING STATUS *
                </label>
                <select
                  id="listing-status"
                  className="select"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as ListingStatus)}
                >
                  <option value="active">Active — Visible &amp; Orderable</option>
                  <option value="paused">Paused — Temporarily Unavailable</option>
                  <option value="sold">Sold Out — Archived</option>
                </select>
              </div>
            </div>

            {/* 2. Title, Slug, Summary */}
            <div className="form-grid-2">
              <div className="field-group">
                <label htmlFor="listing-title" className="field-label">
                  TITLE *
                </label>
                <input
                  id="listing-title"
                  type="text"
                  className="input"
                  required
                  minLength={3}
                  maxLength={140}
                  placeholder="Clear, descriptive title (3–140 chars)"
                  value={title}
                  onChange={(e) => handleTitleChange(e.target.value)}
                />
              </div>

              <div className="field-group">
                <label htmlFor="listing-slug" className="field-label">
                  URL SLUG *
                </label>
                <input
                  id="listing-slug"
                  type="text"
                  className="input input-mono"
                  required
                  readOnly={isEditing}
                  placeholder="my-item-slug"
                  value={slug}
                  onChange={(e) => {
                    setSlugManuallyEdited(true);
                    setSlug(e.target.value);
                  }}
                />
                <div className="field-hint">
                  {isEditing
                    ? 'Slug is locked while editing so reviews & links stay bound to this listing.'
                    : 'Auto-generated from title; becomes /listing/<pubkey>/<slug>.'}
                </div>
              </div>
            </div>

            <div className="field-group">
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <label htmlFor="listing-summary" className="field-label">
                  SHORT SUMMARY
                </label>
                <span className="mono-micro muted">{summary.length}/280</span>
              </div>
              <input
                id="listing-summary"
                type="text"
                className="input"
                maxLength={280}
                placeholder="1–2 sentence preview displayed on catalog cards"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
              />
            </div>

            {/* 3. Markdown Description */}
            <div className="field-group">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '0.4rem',
                }}
              >
                <label htmlFor="listing-description" className="field-label" style={{ marginBottom: 0 }}>
                  FULL DESCRIPTION (MARKDOWN) *
                </label>
                <div style={{ display: 'flex', gap: '0.3rem' }}>
                  <button
                    type="button"
                    className={`filter-pill${descTab === 'write' ? ' active' : ''}`}
                    onClick={() => setDescTab('write')}
                  >
                    WRITE
                  </button>
                  <button
                    type="button"
                    className={`filter-pill${descTab === 'preview' ? ' active' : ''}`}
                    onClick={() => setDescTab('preview')}
                  >
                    PREVIEW
                  </button>
                </div>
              </div>

              {descTab === 'write' ? (
                <textarea
                  id="listing-description"
                  className="textarea"
                  rows={6}
                  required
                  maxLength={32000}
                  placeholder="Detail specifications, scope, materials, timelines, and expectations using Markdown…"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ) : (
                <div
                  className="panel"
                  style={{ padding: '0.9rem 1rem', minHeight: '140px', background: 'var(--paper)' }}
                >
                  {description.trim() ? (
                    <ContentRenderer content={description} />
                  ) : (
                    <span className="muted">Nothing to preview yet.</span>
                  )}
                </div>
              )}
            </div>

            {/* 4. Photo Gallery */}
            <div className="field-group">
              <MediaUploader
                label="LISTING PHOTOS (UP TO 8 PHOTOS · FIRST PHOTO IS COVER)"
                images={images}
                onChange={setImages}
                maxImages={8}
                onUploadingChange={setUploadingMedia}
              />
            </div>

            {/* 5. Pricing & Scruple Payments */}
            <div
              className="panel"
              style={{ padding: '1rem', background: 'var(--paper)', marginBottom: '1rem' }}
            >
              <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                PRICING &amp; SCRUPLE PAYMENTS
              </div>

              <div className="form-grid-2" style={{ alignItems: 'start' }}>
                <div className="field-group">
                  <label htmlFor="listing-price-xsl" className="field-label">
                    FIXED PRICE ({SCRUPLE_SYMBOL} XSL) *
                  </label>
                  <input
                    id="listing-price-xsl"
                    type="text"
                    inputMode="decimal"
                    className="input input-mono"
                    required
                    placeholder="e.g. 4.5 or 0.0005"
                    value={priceXsl}
                    onChange={(e) => setPriceXsl(e.target.value)}
                  />
                  {priceXsl.trim() && (
                    <div
                      className={
                        parsedPriceGrains !== null && parsedPriceGrains > 0
                          ? 'field-hint'
                          : 'field-error'
                      }
                    >
                      {parsedPriceGrains !== null && parsedPriceGrains > 0
                        ? `Exact ledger amount: ${formatGrains(parsedPriceGrains)}`
                        : 'Invalid XSL amount (positive decimal, max 8 fractional digits).'}
                    </div>
                  )}
                </div>

                <div className="field-group">
                  <span className="field-label">ACCEPTED PAYMENT METHODS *</span>
                  <div className="rail-toggle-grid">
                    <button
                      type="button"
                      className={`rail-toggle-btn${acceptedRails.includes('xsl-ecash') ? ' selected' : ''}`}
                      aria-pressed={acceptedRails.includes('xsl-ecash')}
                      onClick={() => toggleRail('xsl-ecash')}
                    >
                      <span>SCRUPLE ECASH</span>
                      <span className="mono-micro">
                        {acceptedRails.includes('xsl-ecash') ? 'ON ✓' : 'OFF'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`rail-toggle-btn${acceptedRails.includes('xsl-l1') ? ' selected' : ''}`}
                      aria-pressed={acceptedRails.includes('xsl-l1')}
                      onClick={() => toggleRail('xsl-l1')}
                    >
                      <span>ON-CHAIN XSL</span>
                      <span className="mono-micro">
                        {acceptedRails.includes('xsl-l1') ? 'ON ✓' : 'OFF'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {acceptedRails.includes('xsl-l1') &&
                parsedPriceGrains !== null &&
                parsedPriceGrains > 0 &&
                isBelowL1DustFloor(parsedPriceGrains) && (
                  <div
                    className="callout callout-gold"
                    style={{ marginBottom: '0.8rem', fontSize: '0.84rem' }}
                  >
                    <strong>Below on-chain dust floor:</strong> This price is under{' '}
                    {formatGrains(DUST_FLOOR_GRAINS_NUMBER)} (0.00005 {SCRUPLE_SYMBOL}). Enable{' '}
                    <strong>Scruple eCash</strong> so buyers can pay sub-dust amounts cleanly.
                  </div>
                )}

              {acceptedRails.includes('xsl-l1') && (
                <div
                  className="callout callout-olive"
                  style={{
                    marginBottom: acceptedRails.includes('xsl-ecash') ? '0.75rem' : 0,
                    fontSize: '0.84rem',
                  }}
                >
                  <strong>Per-order on-chain privacy:</strong> No static address is published on
                  this listing. Buyers wait for you to send a fresh Scruple address privately when
                  you accept each on-chain order.
                </div>
              )}

              {acceptedRails.includes('xsl-ecash') && (
                <>
                  <button
                    type="button"
                    className="btn btn-xs btn-ghost"
                    onClick={() => setShowPaymentOverrides((v) => !v)}
                  >
                    {showPaymentOverrides
                      ? 'HIDE PER-LISTING ECASH MINT OVERRIDES ▲'
                      : 'OPTIONAL: OVERRIDE ACCEPTED ECASH MINTS ▼'}
                  </button>

                  {showPaymentOverrides && (
                    <div style={{ marginTop: '0.85rem' }}>
                      <div className="field-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="listing-mint-input" className="field-label">
                          PER-LISTING ACCEPTED ECASH MINTS (LEAVE BLANK TO USE STOREFRONT DEFAULT)
                        </label>
                        <div style={{ display: 'flex', gap: '0.45rem' }}>
                          <input
                            id="listing-mint-input"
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
                            + ADD
                          </button>
                        </div>
                        {ecashMints.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.5rem' }}>
                            {ecashMints.map((url) => (
                              <span key={url} className="badge badge-gold">
                                {url}
                                <button
                                  type="button"
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'inherit',
                                    padding: 0,
                                    marginLeft: '0.25rem',
                                  }}
                                  aria-label={`Remove ${url}`}
                                  onClick={() => setEcashMints((prev) => prev.filter((m) => m !== url))}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 6. Conditional Physical OR Digital/Service Fields */}
            {listingType === 'physical' ? (
              <div
                className="panel"
                style={{ padding: '1rem', background: 'var(--paper)', marginBottom: '1rem' }}
              >
                <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                  PHYSICAL GOODS &amp; SHIPPING ZONES
                </div>

                <div className="form-grid-3">
                  <div className="field-group">
                    <label htmlFor="listing-stock" className="field-label">
                      STOCK QUANTITY
                    </label>
                    <input
                      id="listing-stock"
                      type="number"
                      min={0}
                      step={1}
                      className="input input-mono"
                      placeholder="Blank = unlimited"
                      value={stock}
                      onChange={(e) => setStock(e.target.value)}
                    />
                  </div>

                  <div className="field-group">
                    <label htmlFor="listing-condition" className="field-label">
                      CONDITION
                    </label>
                    <select
                      id="listing-condition"
                      className="select"
                      value={condition}
                      onChange={(e) =>
                        setCondition((e.target.value || '') as PhysicalCondition | '')
                      }
                    >
                      <option value="">Not specified</option>
                      {PHYSICAL_CONDITIONS.map((cond) => (
                        <option key={cond} value={cond}>
                          {CONDITION_LABEL[cond]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field-group">
                    <label htmlFor="listing-location" className="field-label">
                      SHIPS FROM / LOCATION
                    </label>
                    <input
                      id="listing-location"
                      type="text"
                      className="input"
                      placeholder="e.g. Portland, OR (USA)"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: '0.5rem',
                    }}
                  >
                    <label className="field-label" style={{ marginBottom: 0 }}>
                      SHIPPING ZONES ({shippingZones.length}/16)
                    </label>
                    <button
                      type="button"
                      className="btn btn-xs btn-subtle"
                      disabled={shippingZones.length >= 16}
                      onClick={addShippingZone}
                    >
                      + ADD SHIPPING ZONE
                    </button>
                  </div>

                  {shippingZones.length === 0 ? (
                    <div className="field-hint">
                      No shipping zones added yet. Add domestic/international flat rates in XSL, or
                      leave empty to arrange shipping directly with buyers.
                    </div>
                  ) : (
                    shippingZones.map((zone, idx) => (
                      <div key={zone.key} className="shipping-zone-editor">
                        <div className="form-grid-2" style={{ marginBottom: '0.55rem' }}>
                          <div>
                            <label className="mono-micro muted">ZONE NAME *</label>
                            <input
                              type="text"
                              className="input"
                              placeholder="e.g. Domestic Tracked"
                              value={zone.name}
                              onChange={(e) =>
                                updateShippingZone(zone.key, {
                                  name: e.target.value,
                                  id: slugify(e.target.value, 32) || `zone-${idx + 1}`,
                                })
                              }
                            />
                          </div>
                          <div>
                            <label className="mono-micro muted">SHIPPING COST (XSL) *</label>
                            <input
                              type="text"
                              inputMode="decimal"
                              className="input input-mono"
                              placeholder="0 for free shipping"
                              value={zone.priceXsl}
                              onChange={(e) =>
                                updateShippingZone(zone.key, { priceXsl: e.target.value })
                              }
                            />
                          </div>
                        </div>

                        <div className="form-grid-2">
                          <div>
                            <label className="mono-micro muted">REGIONS (COMMA-SEPARATED)</label>
                            <input
                              type="text"
                              className="input"
                              placeholder="US, CA, EU, Worldwide"
                              value={zone.regionsText}
                              onChange={(e) =>
                                updateShippingZone(zone.key, { regionsText: e.target.value })
                              }
                            />
                          </div>
                          <div>
                            <label className="mono-micro muted">ESTIMATED TRANSIT TIME</label>
                            <div style={{ display: 'flex', gap: '0.45rem' }}>
                              <input
                                type="text"
                                className="input"
                                placeholder="3–5 business days"
                                value={zone.eta}
                                onChange={(e) =>
                                  updateShippingZone(zone.key, { eta: e.target.value })
                                }
                              />
                              <button
                                type="button"
                                className="btn btn-xs btn-ghost"
                                onClick={() => removeShippingZone(zone.key)}
                                aria-label="Remove shipping zone"
                              >
                                ×
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <div
                className="panel"
                style={{ padding: '1rem', background: 'var(--paper)', marginBottom: '1rem' }}
              >
                <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
                  DIGITAL PRODUCT / FIXED SERVICE DETAILS
                </div>

                <div className="form-grid-2">
                  <div className="field-group">
                    <label htmlFor="listing-turnaround" className="field-label">
                      TURNAROUND SLA
                    </label>
                    <input
                      id="listing-turnaround"
                      type="text"
                      className="input"
                      placeholder="e.g. 48 hours, 5 business days, Instant delivery"
                      value={turnaround}
                      onChange={(e) => setTurnaround(e.target.value)}
                    />
                  </div>

                  <div className="field-group">
                    <label htmlFor="listing-service-loc" className="field-label">
                      TIMEZONE / REGION (OPTIONAL)
                    </label>
                    <input
                      id="listing-service-loc"
                      type="text"
                      className="input"
                      placeholder="e.g. Remote · UTC-5"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                    />
                  </div>
                </div>

                {/* Deliverables Checklist Editor */}
                <div className="field-group">
                  <label htmlFor="listing-deliverable-input" className="field-label">
                    DELIVERABLES CHECKLIST ({deliverables.length})
                  </label>
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <input
                      id="listing-deliverable-input"
                      type="text"
                      className="input"
                      placeholder="e.g. Written audit PDF + annotated PR comments"
                      value={deliverableInput}
                      onChange={(e) => setDeliverableInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addDeliverable();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-xs btn-subtle"
                      onClick={addDeliverable}
                      disabled={!deliverableInput.trim()}
                    >
                      + ADD
                    </button>
                  </div>

                  {deliverables.length > 0 && (
                    <ul
                      className="listing-deliverables-list"
                      style={{ marginTop: '0.65rem' }}
                    >
                      {deliverables.map((item, idx) => (
                        <li
                          key={`${item}-${idx}`}
                          style={{
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '0.35rem 0.55rem',
                            border: '1px solid var(--line)',
                            background: 'var(--paper-hi)',
                          }}
                        >
                          <span style={{ flex: 1 }}>{item}</span>
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            onClick={() => removeDeliverable(idx)}
                            aria-label="Remove deliverable"
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Buyer Requirements Prompt */}
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="listing-requirements" className="field-label">
                    BUYER REQUIREMENTS PROMPT
                  </label>
                  <textarea
                    id="listing-requirements"
                    className="textarea"
                    rows={3}
                    style={{ minHeight: '84px' }}
                    placeholder="What should the buyer provide in their encrypted checkout brief (repo link, scope, assets, format)?"
                    value={requirements}
                    onChange={(e) => setRequirements(e.target.value)}
                  />
                </div>
              </div>
            )}

            {/* 7. Structured Specs Editor */}
            <div className="field-group">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '0.45rem',
                }}
              >
                <label className="field-label" style={{ marginBottom: 0 }}>
                  SPECIFICATIONS ({specs.length}/24)
                </label>
                <button
                  type="button"
                  className="btn btn-xs btn-subtle"
                  disabled={specs.length >= 24}
                  onClick={addSpec}
                >
                  + ADD SPEC
                </button>
              </div>
              {specs.map((spec) => (
                <div key={spec.key} className="spec-editor-row">
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <input
                      type="text"
                      className="input"
                      placeholder="Label (e.g. Dimensions, Stack)"
                      value={spec.label}
                      onChange={(e) => updateSpec(spec.key, { label: e.target.value })}
                    />
                    <input
                      type="text"
                      className="input"
                      placeholder="Value (e.g. 120×80mm, Rust)"
                      value={spec.value}
                      onChange={(e) => updateSpec(spec.key, { value: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => removeSpec(spec.key)}
                      aria-label="Remove spec row"
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* 8. Search Tags */}
            <div className="field-group" style={{ marginBottom: 0 }}>
              <label htmlFor="listing-tags-input" className="field-label">
                SEARCH TAGS ({tags.length}/20)
              </label>
              <div style={{ display: 'flex', gap: '0.45rem' }}>
                <input
                  id="listing-tags-input"
                  type="text"
                  className="input input-mono"
                  placeholder="Comma-separated tags (e.g. rust, hardware, nostr) + Enter"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      commitTagsFromInput(tagInput);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-xs btn-subtle"
                  onClick={() => commitTagsFromInput(tagInput)}
                  disabled={!tagInput.trim() || tags.length >= 20}
                >
                  + ADD
                </button>
              </div>
              {tags.length > 0 && (
                <div className="listing-tags" style={{ marginTop: '0.55rem' }}>
                  {tags.map((t) => (
                    <span key={t} className="badge badge-neutral">
                      #{t}
                      <button
                        type="button"
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: 'inherit',
                          padding: 0,
                          marginLeft: '0.25rem',
                        }}
                        aria-label={`Remove tag ${t}`}
                        onClick={() => removeTag(t)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <span className="mono-micro muted">
              {requiresApproval
                ? 'PRE-MODERATION ENABLED · QUEUED FOR APPROVAL BEFORE APPEARING PUBLICLY'
                : 'PUBLISHED DIRECTLY TO SCRUPLE MARKETPLACE'}
            </span>
            <div style={{ display: 'flex', gap: '0.55rem' }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
                CANCEL
              </button>
              <button
                type="submit"
                className="btn btn-sm"
                disabled={saving || uploadingMedia}
              >
                {uploadingMedia
                  ? 'UPLOADING PHOTOS…'
                  : saving
                    ? requiresApproval
                      ? 'SUBMITTING FOR APPROVAL…'
                      : 'PUBLISHING LISTING…'
                    : requiresApproval
                      ? 'SUBMIT FOR APPROVAL →'
                      : isEditing
                        ? 'SAVE CHANGES →'
                        : 'PUBLISH LISTING →'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
