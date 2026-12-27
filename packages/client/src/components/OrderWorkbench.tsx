import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildScrupleCashReceiveCommand,
  buildScrupleCashSendCommand,
  buildScrupleUri,
  extractScashToken,
  formatGrains,
  formatGrainsAsXsl,
  formatGrainsWithXsl,
  formatPriceXsl,
  isBelowL1DustFloor,
  isHex64,
  isValidMediaUrl,
  isValidMintUrl,
  parseScrupleAddress,
  SCRUPLE_SYMBOL,
  summarizeScashToken,
  truncateNpub,
  validateBearerScashToken,
  validateScrupleAddress,
  type ChainTxVerificationResponse,
  type DerivedOrder,
  type ListingType,
  type OrderStatus,
  type OrderTimelineEntry,
} from '@scruple-marketplace/shared';
import { isSafeHttpLink } from '../lib/content';
import {
  copyToClipboard,
  explorerAddressUrl,
  explorerTxUrl,
  formatExactTimestamp,
  formatRelativeTime,
  truncateMiddle,
} from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { listingPath, merchantPath, messagesPath } from '../lib/routes';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';
import { Avatar } from './Avatar';
import { ContentRenderer } from './ContentRenderer';
import { QrCodeBox } from './QrCodeBox';
import { RailBadges } from './RailBadges';
import { ScrupleAmount } from './ScrupleAmount';
import { StatusBadge } from './StatusBadge';

export interface LeaveReviewParams {
  merchantPubkey: string;
  listingAddress: string;
  listingTitle: string;
  orderId: string;
  listingType: ListingType;
}

export interface OrderWorkbenchProps {
  order: DerivedOrder;
  onNavigate: (path: string) => void;
  onLeaveReview: (params: LeaveReviewParams) => void;
}

const STEPPER_STAGES: ReadonlyArray<{
  key: OrderStatus;
  num: string;
  label: string;
}> = [
  { key: 'requested', num: '1', label: 'REQUESTED' },
  { key: 'accepted', num: '2', label: 'ACCEPTED' },
  { key: 'payment_sent', num: '3', label: 'PAY SENT' },
  { key: 'payment_confirmed', num: '4', label: 'PAID' },
  { key: 'fulfilled', num: '5', label: 'FULFILLED' },
  { key: 'completed', num: '6', label: 'COMPLETED' },
];

const STAGE_INDEX: Record<OrderStatus, number> = {
  requested: 0,
  accepted: 1,
  payment_sent: 2,
  payment_confirmed: 3,
  fulfilled: 4,
  completed: 5,
  declined: -1,
  cancelled: -1,
};

function normalizeMintUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function stepTypeLabel(type: OrderTimelineEntry['payload']['type']): string {
  switch (type) {
    case 'order_created':
      return 'ORDER REQUESTED';
    case 'order_accepted':
      return 'ORDER ACCEPTED';
    case 'order_declined':
      return 'ORDER DECLINED';
    case 'payment_sent':
      return 'PAYMENT SENT';
    case 'payment_confirmed':
      return 'PAYMENT CONFIRMED';
    case 'order_fulfilled':
      return 'ORDER FULFILLED';
    case 'order_completed':
      return 'ORDER COMPLETED';
    case 'order_cancelled':
      return 'ORDER CANCELLED';
    case 'order_note':
      return 'PRIVATE NOTE';
  }
}

export const OrderWorkbench: React.FC<OrderWorkbenchProps> = ({
  order,
  onNavigate,
  onLeaveReview,
}) => {
  const { pubkey } = useAuth();
  const {
    config,
    reviews,
    sendOrderStep,
    publishOrderReceipt,
    verifyChainTx,
    getListingByAddress,
    getStall,
    isOrderVerified,
    hasPublishedReceipt,
  } = useMarketplace();

  const listing = useMemo(
    () => getListingByAddress(order.listingAddress),
    [getListingByAddress, order.listingAddress],
  );
  const merchantStall = useMemo(
    () => getStall(order.merchantPubkey, listing?.stallId ?? undefined),
    [getStall, order.merchantPubkey, listing?.stallId],
  );
  const counterpartyProfile = useProfile(order.counterpartyPubkey);
  const buyerProfile = useProfile(order.buyerPubkey);
  const merchantProfile = useProfile(order.merchantPubkey);

  // Copy feedback state
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const flashCopy = async (key: string, text: string) => {
    if (await copyToClipboard(text)) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    }
  };

  // Busy & error states
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Merchant Accept / Decline state
  const candidateMints = useMemo(() => {
    const raw = [
      ...(order.merchantEcashMintUrl ? [order.merchantEcashMintUrl] : []),
      ...(listing?.ecashMints ?? []),
      ...(merchantStall?.ecashMints ?? []),
      ...(config.defaultEcashMints ?? []),
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const url of raw) {
      const clean = url.trim().replace(/\/+$/, '');
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        out.push(clean);
      }
    }
    return out;
  }, [order.merchantEcashMintUrl, listing?.ecashMints, merchantStall?.ecashMints, config.defaultEcashMints]);

  const defaultL1Address =
    order.merchantPaymentAddress ?? listing?.xslAddress ?? merchantStall?.xslAddress ?? '';

  const [acceptAddress, setAcceptAddress] = useState(defaultL1Address);
  const [acceptMintUrl, setAcceptMintUrl] = useState(candidateMints[0] ?? '');
  const [acceptEta, setAcceptEta] = useState(listing?.turnaround ?? '');
  const acceptTouchedRef = useRef({ address: false, mint: false, eta: false });
  const [acceptNote, setAcceptNote] = useState('');
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');

  // Buyer Payment state
  const [l1Txid, setL1Txid] = useState('');
  const [ecashTokenInput, setEcashTokenInput] = useState('');
  const [paymentNote, setPaymentNote] = useState('');

  // On-Chain Read-Only Verification state
  const [verifyingChain, setVerifyingChain] = useState(false);
  const [chainResult, setChainResult] = useState<ChainTxVerificationResponse | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);

  // Merchant Confirm Payment state
  const [confirmPayNote, setConfirmPayNote] = useState('');

  // Merchant Fulfillment state
  const [carrier, setCarrier] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [trackingUrl, setTrackingUrl] = useState('');
  const [deliveryUrl, setDeliveryUrl] = useState('');
  const [deliveryNotes, setDeliveryNotes] = useState('');

  // Buyer Completion state
  const [completeNote, setCompleteNote] = useState('');

  // Cancel state
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  // Private Order Note composer state
  const [noteText, setNoteText] = useState('');

  // Reset form states when switching to a different order
  useEffect(() => {
    setActionError(null);
    setBusyAction(null);
    setAcceptAddress(
      order.merchantPaymentAddress ?? listing?.xslAddress ?? merchantStall?.xslAddress ?? '',
    );
    setAcceptMintUrl(candidateMints[0] ?? '');
    setAcceptEta(listing?.turnaround ?? '');
    acceptTouchedRef.current = { address: false, mint: false, eta: false };
    setAcceptNote('');
    setDeclineOpen(false);
    setDeclineReason('');
    setL1Txid('');
    setEcashTokenInput('');
    setPaymentNote('');
    setChainResult(null);
    setChainError(null);
    setVerifyingChain(false);
    setConfirmPayNote('');
    setCarrier('');
    setTrackingNumber('');
    setTrackingUrl('');
    setDeliveryUrl('');
    setDeliveryNotes('');
    setCompleteNote('');
    setCancelOpen(false);
    setCancelReason('');
    setNoteText('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.orderId]);

  // Backfill default L1 address / mint URL / turnaround only if user has not edited them yet
  useEffect(() => {
    if (!acceptTouchedRef.current.address && !acceptAddress && defaultL1Address) {
      setAcceptAddress(defaultL1Address);
    }
  }, [acceptAddress, defaultL1Address]);

  useEffect(() => {
    if (!acceptTouchedRef.current.mint && !acceptMintUrl && candidateMints.length > 0) {
      setAcceptMintUrl(candidateMints[0]);
    }
  }, [acceptMintUrl, candidateMints]);

  useEffect(() => {
    if (!acceptTouchedRef.current.eta && !acceptEta && listing?.turnaround) {
      setAcceptEta(listing.turnaround);
    }
  }, [acceptEta, listing?.turnaround]);

  // Clear stale chain check if paymentTxid changes
  useEffect(() => {
    setChainResult(null);
    setChainError(null);
  }, [order.paymentTxid]);

  const navClick = (e: React.MouseEvent, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  // Real-time validation for Merchant Accept L1 address
  const acceptAddressCheck = useMemo(() => {
    if (!acceptAddress.trim()) return null;
    return validateScrupleAddress(acceptAddress.trim(), config.scrupleNetwork);
  }, [acceptAddress, config.scrupleNetwork]);

  // Real-time SIP-0002 eCash inspection for buyer paste box (100% client-side, zero server transmission)
  const ecashInspection = useMemo(() => {
    const raw = ecashTokenInput.trim();
    if (!raw) return null;
    const extracted = extractScashToken(raw);
    if (!extracted) {
      return {
        valid: false as const,
        error: 'No SIP-0002 scashA… bearer token found in pasted text.',
      };
    }
    const bearerCheck = validateBearerScashToken(extracted);
    if (!bearerCheck.ok) {
      return {
        valid: false as const,
        error: bearerCheck.error,
      };
    }
    const summary = summarizeScashToken(extracted);
    if (!summary) {
      return {
        valid: false as const,
        error: 'Unable to summarize decoded SIP-0002 token.',
      };
    }
    const acceptedSet = new Set(candidateMints.map(normalizeMintUrl));
    const tokenGatewayNorm = normalizeMintUrl(summary.gatewayUrl);
    const mintAccepted =
      acceptedSet.size === 0 || (tokenGatewayNorm.length > 0 && acceptedSet.has(tokenGatewayNorm));
    const amountShortfall = Math.max(0, order.totalGrains - summary.totalAmountGrains);
    return {
      valid: true as const,
      extracted,
      summary,
      mintAccepted,
      amountShortfall,
    };
  }, [ecashTokenInput, candidateMints, order.totalGrains]);

  // Decoded summary for an already-submitted eCash payment
  const paidEcashSummary = useMemo(() => {
    if (!order.paymentEcashToken) return null;
    return order.paymentEcashSummary ?? summarizeScashToken(order.paymentEcashToken);
  }, [order.paymentEcashToken, order.paymentEcashSummary]);

  const paidEcashMintAccepted = useMemo(() => {
    if (!paidEcashSummary) return true;
    const acceptedSet = new Set(candidateMints.map(normalizeMintUrl));
    if (acceptedSet.size === 0) return true;
    return acceptedSet.has(normalizeMintUrl(paidEcashSummary.gatewayUrl));
  }, [paidEcashSummary, candidateMints]);

  // Automatic Output Match check for read-only on-chain L1 verification
  const expectedL1Address =
    order.merchantPaymentAddress ?? listing?.xslAddress ?? merchantStall?.xslAddress ?? null;

  const chainOutputMatch = useMemo(() => {
    if (!chainResult || !chainResult.found || !expectedL1Address) return null;
    const parsedExpected = parseScrupleAddress(expectedL1Address);
    if (!parsedExpected.ok) return null;
    const expectedHash = parsedExpected.addrHash.toLowerCase();
    const expectedBech32 = parsedExpected.address.toLowerCase();

    let matchedGrains = 0;
    let matchedOutputs = 0;
    for (const out of chainResult.outputs) {
      const hashMatches = out.addrHash && out.addrHash.toLowerCase() === expectedHash;
      const addrMatches =
        out.address && out.address.trim().toLowerCase() === expectedBech32;
      if (hashMatches || addrMatches) {
        matchedGrains += out.amountGrains;
        matchedOutputs += 1;
      }
    }

    return {
      expectedAddress: expectedL1Address,
      matchedGrains,
      matchedOutputs,
      meetsTotal: matchedGrains >= order.totalGrains,
      shortfallGrains: Math.max(0, order.totalGrains - matchedGrains),
    };
  }, [chainResult, expectedL1Address, order.totalGrains]);

  // Verified order proof (`kind: 30403`) & existing review check
  const myReceiptPublished = hasPublishedReceipt(order.orderId, pubkey ?? undefined);
  const peerReceiptPublished = order.counterpartyPubkey
    ? hasPublishedReceipt(order.orderId, order.counterpartyPubkey)
    : false;
  const mutuallyVerified = isOrderVerified(order.orderId, order.listingAddress);
  const alreadyReviewed = useMemo(
    () => Boolean(pubkey && reviews.some((r) => r.pubkey === pubkey && r.orderId === order.orderId)),
    [pubkey, reviews, order.orderId],
  );

  const counterpartyName = order.counterpartyPubkey
    ? getDisplayName(order.counterpartyPubkey, counterpartyProfile)
    : 'Counterparty';
  const counterpartyNpub = order.counterpartyPubkey
    ? truncateNpub(order.counterpartyPubkey, 12, 8)
    : '';

  const subtotalGrains = order.unitPriceGrains * order.quantity;
  const currentStageIndex = STAGE_INDEX[order.status];
  const isTerminalEnded = order.status === 'declined' || order.status === 'cancelled';

  const runOrderStep = async (
    actionKey: string,
    payload: Parameters<typeof sendOrderStep>[1],
    onSuccess?: () => void,
  ) => {
    if (!order.counterpartyPubkey) return;
    setActionError(null);
    setBusyAction(actionKey);
    try {
      await sendOrderStep(order.counterpartyPubkey, payload);
      onSuccess?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send encrypted order step.');
    } finally {
      setBusyAction(null);
    }
  };

  // Handlers
  const handleAcceptOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    if (order.rail === 'xsl-l1') {
      const check = validateScrupleAddress(acceptAddress.trim(), config.scrupleNetwork);
      if (!check.ok) {
        setActionError(`Valid ${config.scrupleNetwork} Scruple L1 receive address required: ${check.error}`);
        return;
      }
      await runOrderStep('accept', {
        type: 'order_accepted',
        orderId: order.orderId,
        rail: 'xsl-l1',
        paymentAddress: check.parsed.address,
        ...(acceptEta.trim() ? { estimatedFulfillment: acceptEta.trim() } : {}),
        ...(acceptNote.trim() ? { merchantNote: acceptNote.trim() } : {}),
      });
    } else {
      const mint = acceptMintUrl.trim().replace(/\/+$/, '');
      if (!isValidMintUrl(mint)) {
        setActionError('Please enter a valid https:// SIP-0002 eCash mint federation URL.');
        return;
      }
      await runOrderStep('accept', {
        type: 'order_accepted',
        orderId: order.orderId,
        rail: 'xsl-ecash',
        ecashMintUrl: mint,
        ...(acceptEta.trim() ? { estimatedFulfillment: acceptEta.trim() } : {}),
        ...(acceptNote.trim() ? { merchantNote: acceptNote.trim() } : {}),
      });
    }
  };

  const handleDeclineOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    await runOrderStep('decline', {
      type: 'order_declined',
      orderId: order.orderId,
      ...(declineReason.trim() ? { reason: declineReason.trim() } : {}),
    });
  };

  const handleSendL1Payment = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTxid = l1Txid.trim().toLowerCase();
    if (!isHex64(cleanTxid)) {
      setActionError('Transaction ID must be a 64-character hexadecimal string.');
      return;
    }
    await runOrderStep(
      'send_payment',
      {
        type: 'payment_sent',
        orderId: order.orderId,
        rail: 'xsl-l1',
        amountGrains: order.totalGrains,
        txid: cleanTxid,
        ...(paymentNote.trim() ? { note: paymentNote.trim() } : {}),
      },
      () => {
        setL1Txid('');
        setPaymentNote('');
      },
    );
  };

  const handleSendEcashPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ecashInspection || !ecashInspection.valid) {
      setActionError(ecashInspection?.error ?? 'Paste a valid SIP-0002 scashA… bearer token.');
      return;
    }
    await runOrderStep(
      'send_payment',
      {
        type: 'payment_sent',
        orderId: order.orderId,
        rail: 'xsl-ecash',
        amountGrains: ecashInspection.summary.totalAmountGrains,
        ecashToken: ecashInspection.extracted,
        ...(paymentNote.trim() ? { note: paymentNote.trim() } : {}),
      },
      () => {
        setEcashTokenInput('');
        setPaymentNote('');
      },
    );
  };

  const handleVerifyOnChain = async () => {
    if (!order.paymentTxid) return;
    setVerifyingChain(true);
    setChainError(null);
    try {
      const res = await verifyChainTx(order.paymentTxid);
      setChainResult(res);
    } catch (err) {
      setChainError(
        err instanceof Error
          ? err.message
          : 'Unable to query Scruple chain explorer right now.',
      );
    } finally {
      setVerifyingChain(false);
    }
  };

  const handleConfirmPayment = async () => {
    await runOrderStep('confirm_payment', {
      type: 'payment_confirmed',
      orderId: order.orderId,
      rail: order.rail,
      ...(order.paymentTxid ? { txid: order.paymentTxid } : {}),
      ...(chainResult?.found ? { confirmations: chainResult.confirmations } : {}),
      ...(confirmPayNote.trim() ? { note: confirmPayNote.trim() } : {}),
    });
  };

  const handleFulfillOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    if (order.listingType === 'physical') {
      if (trackingUrl.trim() && !isSafeHttpLink(trackingUrl.trim())) {
        setActionError('Tracking URL must start with https:// or http://.');
        return;
      }
      await runOrderStep('fulfill', {
        type: 'order_fulfilled',
        orderId: order.orderId,
        ...(carrier.trim() ? { carrier: carrier.trim() } : {}),
        ...(trackingNumber.trim() ? { trackingNumber: trackingNumber.trim() } : {}),
        ...(trackingUrl.trim() ? { trackingUrl: trackingUrl.trim() } : {}),
        ...(deliveryNotes.trim() ? { deliveryNotes: deliveryNotes.trim() } : {}),
      });
    } else {
      if (deliveryUrl.trim() && !isValidMediaUrl(deliveryUrl.trim())) {
        setActionError('Delivery URL must be a valid https://, http://, or /media/ link.');
        return;
      }
      if (!deliveryUrl.trim() && !deliveryNotes.trim()) {
        setActionError('Provide a delivery URL or handoff notes before marking delivered.');
        return;
      }
      await runOrderStep('fulfill', {
        type: 'order_fulfilled',
        orderId: order.orderId,
        ...(deliveryUrl.trim() ? { deliveryUrl: deliveryUrl.trim() } : {}),
        ...(deliveryNotes.trim() ? { deliveryNotes: deliveryNotes.trim() } : {}),
      });
    }
  };

  const handleCompleteOrder = async () => {
    await runOrderStep('complete', {
      type: 'order_completed',
      orderId: order.orderId,
      ...(completeNote.trim() ? { note: completeNote.trim() } : {}),
    });
  };

  const handleCancelOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    await runOrderStep('cancel', {
      type: 'order_cancelled',
      orderId: order.orderId,
      ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
    });
  };

  const handlePublishReceipt = async () => {
    if (!order.counterpartyPubkey) return;
    setActionError(null);
    setBusyAction('publish_receipt');
    try {
      await publishOrderReceipt({
        orderId: order.orderId,
        counterpartyPubkey: order.counterpartyPubkey,
        listingAddress: order.listingAddress,
        role: order.viewerRole === 'buyer' ? 'buyer' : 'seller',
        outcome: 'completed',
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to publish completion receipt.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = noteText.trim();
    if (!clean) return;
    await runOrderStep(
      'note',
      {
        type: 'order_note',
        orderId: order.orderId,
        text: clean,
      },
      () => setNoteText(''),
    );
  };

  const buyerEcashSendCmd = useMemo(() => {
    try {
      return buildScrupleCashSendCommand({
        amountGrains: order.totalGrains,
        network: config.scrupleNetwork,
        memo: order.orderId,
      });
    } catch {
      return '';
    }
  }, [order.totalGrains, order.orderId, config.scrupleNetwork]);

  const merchantEcashReceiveCmd = useMemo(() => {
    if (!order.paymentEcashToken) return '';
    try {
      return buildScrupleCashReceiveCommand({
        token: order.paymentEcashToken,
        network: config.scrupleNetwork,
      });
    } catch {
      return '';
    }
  }, [order.paymentEcashToken, config.scrupleNetwork]);

  const showPaymentSection = Boolean(
    order.paymentTxid ||
      order.paymentEcashToken ||
      order.status === 'payment_sent' ||
      order.status === 'payment_confirmed' ||
      order.status === 'fulfilled' ||
      order.status === 'completed',
  );

  return (
    <article className="order-workbench" aria-label={`Order ${order.orderId}`}>
      {/* Workbench Header */}
      <div
        style={{
          padding: '1.15rem 1.25rem',
          borderBottom: '1px solid var(--line-strong)',
          background: 'var(--paper)',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.75rem',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span className="badge badge-neutral">
              {order.viewerRole === 'merchant' ? 'SELLING' : 'BUYING'}
            </span>
            <StatusBadge status={order.status} />
            {mutuallyVerified && <StatusBadge status="verified" label="VERIFIED PURCHASE ✓" />}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <code
              className="inline-code"
              style={{ fontSize: '0.72rem' }}
              title={order.orderId}
            >
              {order.orderId}
            </code>
            <button
              type="button"
              className="btn btn-xs btn-subtle"
              onClick={() => void flashCopy('orderId', order.orderId)}
            >
              {copiedKey === 'orderId' ? 'COPIED ✓' : 'COPY ID'}
            </button>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: '1rem',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <a
              href={listingPath(order.merchantPubkey, order.listingSlug)}
              onClick={(e) => navClick(e, listingPath(order.merchantPubkey, order.listingSlug))}
              className="display"
              style={{
                fontSize: 'clamp(1.45rem, 2.5vw, 1.95rem)',
                color: 'var(--ink)',
                textDecoration: 'none',
                display: 'inline-block',
              }}
            >
              {order.listingTitle} →
            </a>

            {order.counterpartyPubkey && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.6rem',
                  marginTop: '0.55rem',
                  flexWrap: 'wrap',
                }}
              >
                <a
                  href={merchantPath(order.counterpartyPubkey)}
                  onClick={(e) => navClick(e, merchantPath(order.counterpartyPubkey!))}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    textDecoration: 'none',
                    color: 'var(--ink-2)',
                    fontWeight: 600,
                    fontSize: '0.9rem',
                  }}
                >
                  <Avatar
                    pubkey={order.counterpartyPubkey}
                    profile={counterpartyProfile}
                    size={26}
                  />
                  <span>
                    {order.viewerRole === 'buyer' ? 'Merchant: ' : 'Buyer: '}
                    {counterpartyName}
                  </span>
                </a>
                <span className="mono-micro muted">{counterpartyNpub}</span>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => onNavigate(messagesPath(order.counterpartyPubkey!))}
                >
                  MESSAGE →
                </button>
              </div>
            )}
          </div>

          <div style={{ textAlign: 'right', flexShrink: 0 }}>
            <ScrupleAmount grains={order.totalGrains} size="lg" showGrains />
          </div>
        </div>
      </div>

      {/* Visual Order Stepper */}
      <div className="order-stepper" role="list" aria-label="Order progress">
        {STEPPER_STAGES.map((stage, idx) => {
          const isDone = !isTerminalEnded && currentStageIndex > idx;
          const isActive = !isTerminalEnded && currentStageIndex === idx;
          return (
            <div
              key={stage.key}
              role="listitem"
              className={`order-step-item${isActive ? ' active' : ''}${isDone ? ' done' : ''}`}
              aria-current={isActive ? 'step' : undefined}
            >
              <span className="order-step-num" aria-hidden="true">
                {isDone ? '✓' : stage.num}
              </span>
              <span>{stage.label}</span>
            </div>
          );
        })}
      </div>

      {/* Body */}
      <div className="order-workbench-body">
        {/* Terminal Status Banner (Declined / Cancelled) */}
        {order.status === 'declined' && (
          <div className="callout" role="status">
            <div className="mono-label" style={{ color: 'var(--rust)', marginBottom: '0.25rem' }}>
              ORDER DECLINED BY MERCHANT
            </div>
            {order.declineReason
              ? order.declineReason
              : 'The merchant declined this order request. No funds were held or transferred.'}
          </div>
        )}

        {order.status === 'cancelled' && (
          <div className="callout callout-gold" role="status">
            <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
              ORDER CANCELLED
              {order.cancelledBy
                ? ` BY ${order.cancelledBy === order.buyerPubkey ? 'BUYER' : 'MERCHANT'}`
                : ''}
            </div>
            {order.cancelReason
              ? order.cancelReason
              : 'This order was cancelled prior to settlement.'}
          </div>
        )}

        {actionError && (
          <div className="callout" role="alert">
            {actionError}
          </div>
        )}

        {/* Order Ledger Summary + Decrypted Shipping / Brief */}
        <div className="order-workbench-grid">
          <div className="panel" style={{ padding: '1rem 1.1rem' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                marginBottom: '0.65rem',
                flexWrap: 'wrap',
              }}
            >
              <span className="mono-label">ORDER LEDGER SUMMARY</span>
              <RailBadges rails={[order.rail]} selectedRail={order.rail} />
            </div>
            <dl className="ledger-dl">
              <div className="ledger-row">
                <dt>ITEM TYPE</dt>
                <dd>{order.listingType.toUpperCase()}</dd>
              </div>
              <div className="ledger-row">
                <dt>SUBTOTAL</dt>
                <dd>
                  {order.quantity} × {formatPriceXsl(order.unitPriceGrains)} ={' '}
                  {formatPriceXsl(subtotalGrains)}
                </dd>
              </div>
              {order.listingType === 'physical' && (
                <div className="ledger-row">
                  <dt>SHIPPING</dt>
                  <dd>
                    {order.shippingZoneName ? `${order.shippingZoneName} · ` : ''}
                    {order.shippingGrains > 0
                      ? formatPriceXsl(order.shippingGrains)
                      : `0 ${SCRUPLE_SYMBOL}`}
                  </dd>
                </div>
              )}
              <div className="ledger-row">
                <dt>EXACT TOTAL</dt>
                <dd>{formatGrainsWithXsl(order.totalGrains)}</dd>
              </div>
              <div className="ledger-row">
                <dt>CREATED</dt>
                <dd>{formatExactTimestamp(order.createdAt)}</dd>
              </div>
              {order.estimatedFulfillment && (
                <div className="ledger-row">
                  <dt>EST. FULFILLMENT</dt>
                  <dd>{order.estimatedFulfillment}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="panel" style={{ padding: '1rem 1.1rem', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
              }}
            >
              <span className="mono-label">
                {order.listingType === 'physical'
                  ? 'DECRYPTED SHIPPING ADDRESS'
                  : 'DECRYPTED PROJECT BRIEF'}
              </span>
              <span className="badge badge-olive">NIP-59 E2EE</span>
            </div>

            {order.listingType === 'physical' ? (
              order.shippingAddress ? (
                <div style={{ fontSize: '0.92rem', lineHeight: 1.55, color: 'var(--ink-2)' }}>
                  <div style={{ fontWeight: 600, color: 'var(--ink)' }}>
                    {order.shippingAddress.recipientName}
                  </div>
                  <div>{order.shippingAddress.line1}</div>
                  {order.shippingAddress.line2 && <div>{order.shippingAddress.line2}</div>}
                  <div>
                    {order.shippingAddress.city}
                    {order.shippingAddress.region ? `, ${order.shippingAddress.region}` : ''}{' '}
                    {order.shippingAddress.postalCode}
                  </div>
                  <div>{order.shippingAddress.country}</div>
                  {order.shippingAddress.phone && (
                    <div className="mono-micro muted" style={{ marginTop: '0.35rem' }}>
                      PHONE: {order.shippingAddress.phone}
                    </div>
                  )}
                  {order.shippingAddress.instructions && (
                    <div
                      style={{
                        marginTop: '0.45rem',
                        paddingTop: '0.45rem',
                        borderTop: '1px dashed var(--line-strong)',
                        fontSize: '0.86rem',
                      }}
                    >
                      <span className="mono-micro muted">DELIVERY NOTES: </span>
                      {order.shippingAddress.instructions}
                    </div>
                  )}
                </div>
              ) : (
                <p className="muted" style={{ fontSize: '0.88rem' }}>
                  No shipping address was included on order creation. Share details via Encrypted
                  Order Notes below.
                </p>
              )
            ) : order.projectBrief ? (
              <ContentRenderer content={order.projectBrief} onNavigate={onNavigate} />
            ) : (
              <p className="muted" style={{ fontSize: '0.88rem' }}>
                No project brief was provided at checkout. Clarify scope details in the Encrypted
                Order Notes below.
              </p>
            )}

            {order.buyerNote && (
              <div
                style={{
                  marginTop: 'auto',
                  paddingTop: '0.6rem',
                  borderTop: '1px dashed var(--line-strong)',
                  fontSize: '0.88rem',
                }}
              >
                <div className="mono-micro muted" style={{ marginBottom: '0.2rem' }}>
                  BUYER NOTE
                </div>
                <div style={{ color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>{order.buyerNote}</div>
              </div>
            )}
          </div>
        </div>

        {/* ============================================================
            a. MERCHANT REVIEW (status === 'requested', merchant)
           ============================================================ */}
        {order.status === 'requested' && order.viewerRole === 'merchant' && (
          <section className="order-payment-card" aria-label="Merchant order review">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
              <span className="mono-label" style={{ color: 'var(--rust)' }}>
                ACTION REQUIRED · REVIEW &amp; ACCEPT ORDER
              </span>
              <RailBadges rails={[order.rail]} selectedRail={order.rail} />
            </div>

            <form onSubmit={(e) => void handleAcceptOrder(e)}>
              {order.rail === 'xsl-l1' ? (
                <div className="field-group">
                  <label htmlFor={`accept-l1-${order.orderId}`} className="field-label">
                    YOUR SCRUPLE L1 RECEIVE ADDRESS ({config.scrupleNetwork.toUpperCase()} BECH32M) *
                  </label>
                  <input
                    id={`accept-l1-${order.orderId}`}
                    type="text"
                    className="input input-mono"
                    placeholder="xsl1..."
                    value={acceptAddress}
                    onChange={(e) => {
                      acceptTouchedRef.current.address = true;
                      setAcceptAddress(e.target.value);
                    }}
                    disabled={busyAction !== null}
                    required
                  />
                  {acceptAddressCheck && (
                    <div
                      className={acceptAddressCheck.ok ? 'mono-micro' : 'field-error'}
                      style={{
                        marginTop: '0.35rem',
                        color: acceptAddressCheck.ok ? 'var(--olive)' : 'var(--rust)',
                      }}
                    >
                      {acceptAddressCheck.ok
                        ? `✓ VALID ${acceptAddressCheck.parsed.format.toUpperCase()} ADDRESS (${(acceptAddressCheck.parsed.network ?? config.scrupleNetwork).toUpperCase()})`
                        : acceptAddressCheck.error}
                    </div>
                  )}
                </div>
              ) : (
                <div className="field-group">
                  <label htmlFor={`accept-mint-${order.orderId}`} className="field-label">
                    ACCEPTED SIP-0002 ECASH MINT FEDERATION URL *
                  </label>
                  <input
                    id={`accept-mint-${order.orderId}`}
                    type="url"
                    className="input input-mono"
                    placeholder="https://scruple.grownostr.org"
                    value={acceptMintUrl}
                    onChange={(e) => {
                      acceptTouchedRef.current.mint = true;
                      setAcceptMintUrl(e.target.value);
                    }}
                    disabled={busyAction !== null}
                    required
                  />
                  {candidateMints.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.45rem' }}>
                      {candidateMints.map((mint) => (
                        <button
                          key={mint}
                          type="button"
                          className={`filter-pill ${normalizeMintUrl(acceptMintUrl) === normalizeMintUrl(mint) ? 'active' : ''}`}
                          onClick={() => setAcceptMintUrl(mint)}
                          disabled={busyAction !== null}
                        >
                          {mint}
                        </button>
                      ))}
                    </div>
                  )}
                  {acceptMintUrl.trim() && !isValidMintUrl(acceptMintUrl.trim()) && (
                    <div className="field-error">Enter a valid https:// mint gateway URL.</div>
                  )}
                </div>
              )}

              <div className="form-grid-2">
                <div className="field-group">
                  <label htmlFor={`accept-eta-${order.orderId}`} className="field-label">
                    ESTIMATED DELIVERY / TURNAROUND (OPTIONAL)
                  </label>
                  <input
                    id={`accept-eta-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder={
                      order.listingType === 'physical'
                        ? 'e.g. Ships within 2 business days'
                        : 'e.g. Delivered within 48 hours'
                    }
                    value={acceptEta}
                    onChange={(e) => {
                      acceptTouchedRef.current.eta = true;
                      setAcceptEta(e.target.value);
                    }}
                    disabled={busyAction !== null}
                  />
                </div>
                <div className="field-group">
                  <label htmlFor={`accept-note-${order.orderId}`} className="field-label">
                    MERCHANT NOTE (OPTIONAL)
                  </label>
                  <input
                    id={`accept-note-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="Confirmation message or special instructions"
                    value={acceptNote}
                    onChange={(e) => setAcceptNote(e.target.value)}
                    disabled={busyAction !== null}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  className="btn btn-olive"
                  disabled={busyAction !== null}
                >
                  {busyAction === 'accept'
                    ? 'ACCEPTING ORDER…'
                    : 'ACCEPT ORDER & SEND PAYMENT DETAILS →'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-rust-outline"
                  disabled={busyAction !== null}
                  onClick={() => setDeclineOpen((o) => !o)}
                >
                  {declineOpen ? 'HIDE DECLINE' : 'DECLINE ORDER…'}
                </button>
              </div>
            </form>

            {declineOpen && (
              <form
                onSubmit={(e) => void handleDeclineOrder(e)}
                style={{
                  paddingTop: '0.85rem',
                  borderTop: '1px dashed var(--line-strong)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.65rem',
                }}
              >
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label htmlFor={`decline-reason-${order.orderId}`} className="field-label">
                    REASON FOR DECLINING (ENCRYPTED TO BUYER)
                  </label>
                  <input
                    id={`decline-reason-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="e.g. Out of stock, cannot ship to region, schedule full"
                    value={declineReason}
                    onChange={(e) => setDeclineReason(e.target.value)}
                    disabled={busyAction !== null}
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    className="btn btn-sm btn-rust-outline"
                    disabled={busyAction !== null}
                  >
                    {busyAction === 'decline' ? 'DECLINING…' : 'CONFIRM DECLINE ORDER'}
                  </button>
                </div>
              </form>
            )}
          </section>
        )}

        {order.status === 'requested' && order.viewerRole === 'buyer' && (
          <div className="callout callout-gold" role="status">
            <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
              AWAITING MERCHANT ACCEPTANCE
            </div>
            Your encrypted order request has been delivered via NIP-59 gift wrap. Once the merchant
            accepts and provides their payment destination, direct settlement instructions will
            appear here.
          </div>
        )}

        {/* ============================================================
            b. BUYER PAYMENT (status === 'accepted', buyer)
           ============================================================ */}
        {order.status === 'accepted' && order.viewerRole === 'buyer' && (
          order.rail === 'xsl-l1' ? (
            <section className="receipt" aria-label="Layer 1 Scruple payment instructions">
              <span className="stamp">NON-CUSTODIAL L1</span>
              <div className="receipt-header">
                ACTION REQUIRED · PAY DIRECTLY ON SCRUPLE LAYER 1
              </div>

              {expectedL1Address ? (
                <div className="order-workbench-grid" style={{ alignItems: 'start', marginBottom: '1rem' }}>
                  <QrCodeBox
                    value={buildScrupleUri(expectedL1Address, order.totalGrains, order.orderId)}
                    size={196}
                    label="SCAN WITH SCRUPLE WALLET"
                    copyText={buildScrupleUri(expectedL1Address, order.totalGrains, order.orderId)}
                    copyLabel="COPY URI"
                    caption="BIP-21 Scruple L1 Payment URI"
                  />

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    <div>
                      <div className="mono-micro muted" style={{ marginBottom: '0.3rem' }}>
                        MERCHANT BECH32M RECEIVE ADDRESS
                      </div>
                      <div className="qr-uri-bar">
                        <code className="qr-uri-code" title={expectedL1Address}>
                          {expectedL1Address}
                        </code>
                        <button
                          type="button"
                          className="qr-copy-btn"
                          onClick={() => void flashCopy('payAddr', expectedL1Address)}
                        >
                          {copiedKey === 'payAddr' ? 'COPIED ✓' : 'COPY'}
                        </button>
                      </div>
                      <div style={{ marginTop: '0.3rem' }}>
                        <a
                          href={explorerAddressUrl(
                            expectedL1Address,
                            config.explorerUrl,
                            config.scrupleNetwork,
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mono-micro"
                          style={{ color: 'var(--rust-deep)' }}
                        >
                          VIEW ADDRESS ON EXPLORER ↗
                        </a>
                      </div>
                    </div>

                    <div>
                      <div className="mono-micro muted" style={{ marginBottom: '0.3rem' }}>
                        EXACT AMOUNT TO SEND
                      </div>
                      <div
                        className="panel"
                        style={{
                          padding: '0.7rem 0.85rem',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.75rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <ScrupleAmount grains={order.totalGrains} size="lg" showGrains />
                        <button
                          type="button"
                          className="btn btn-xs btn-subtle"
                          onClick={() =>
                            void flashCopy('payAmount', formatGrainsAsXsl(order.totalGrains))
                          }
                        >
                          {copiedKey === 'payAmount' ? 'COPIED ✓' : 'COPY XSL'}
                        </button>
                      </div>
                    </div>

                    {isBelowL1DustFloor(order.totalGrains) && (
                      <div className="callout callout-gold" style={{ fontSize: '0.86rem' }}>
                        Note: Total ({formatGrains(order.totalGrains)}) is below Scruple L1&apos;s
                        5,000-grain dust floor.
                      </div>
                    )}

                    <div className="callout callout-olive" style={{ fontSize: '0.88rem' }}>
                      Send directly from your Scruple wallet to the merchant&apos;s address above —
                      no intermediary ever holds funds. Then paste your 64-character transaction ID
                      below.
                    </div>
                  </div>
                </div>
              ) : (
                <div className="callout callout-gold" style={{ marginBottom: '1rem' }}>
                  The merchant did not attach a Scruple L1 address. Request one via the Encrypted
                  Order Notes below before sending funds.
                </div>
              )}

              <form onSubmit={(e) => void handleSendL1Payment(e)}>
                <div className="field-group">
                  <label htmlFor={`txid-input-${order.orderId}`} className="field-label">
                    SCRUPLE L1 TRANSACTION ID (64-CHAR HEX) *
                  </label>
                  <input
                    id={`txid-input-${order.orderId}`}
                    type="text"
                    className="input input-mono"
                    placeholder="64-character hex txid from your Scruple wallet"
                    value={l1Txid}
                    onChange={(e) => setL1Txid(e.target.value)}
                    disabled={busyAction !== null}
                    required
                  />
                  {l1Txid.trim().length > 0 && !isHex64(l1Txid.trim()) && (
                    <div className="field-error">
                      Expected exactly 64 hexadecimal characters ({l1Txid.trim().length}/64).
                    </div>
                  )}
                </div>

                <div className="field-group">
                  <label htmlFor={`pay-note-${order.orderId}`} className="field-label">
                    PAYMENT NOTE (OPTIONAL)
                  </label>
                  <input
                    id={`pay-note-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="Optional note to merchant"
                    value={paymentNote}
                    onChange={(e) => setPaymentNote(e.target.value)}
                    disabled={busyAction !== null}
                  />
                </div>

                <button
                  type="submit"
                  className="btn"
                  disabled={busyAction !== null || !isHex64(l1Txid.trim())}
                >
                  {busyAction === 'send_payment'
                    ? 'SENDING ENCRYPTED TXID…'
                    : 'SUBMIT L1 PAYMENT PROOF →'}
                </button>
              </form>
            </section>
          ) : (
            /* SIP-0002 eCash Buyer Payment Card */
            <section className="receipt" aria-label="SIP-0002 eCash payment instructions">
              <span className="stamp stamp-gold">SIP-0002 ECASH</span>
              <div className="receipt-header">
                ACTION REQUIRED · SEND POST-QUANTUM BEARER ECASH
              </div>

              <dl className="ledger-dl" style={{ marginBottom: '0.95rem' }}>
                <div className="ledger-row">
                  <dt>EXACT REQUIRED TOTAL</dt>
                  <dd>
                    <ScrupleAmount grains={order.totalGrains} size="md" showGrains />
                  </dd>
                </div>
                <div className="ledger-row">
                  <dt>ACCEPTED MINT FEDERATION</dt>
                  <dd>
                    {candidateMints.length > 0 ? (
                      <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.2rem' }}>
                        {candidateMints.map((m) => (
                          <code key={m} className="inline-code">
                            {m}
                          </code>
                        ))}
                      </span>
                    ) : (
                      'Coordinate mint URL with merchant'
                    )}
                  </dd>
                </div>
              </dl>

              {buyerEcashSendCmd && (
                <div style={{ marginBottom: '1rem' }}>
                  <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                    EXPORT EXACT BEARER NOTE WITH SCRUPLE-CASH CLI
                  </div>
                  <div className="code-block">
                    <div className="code-block-chrome">
                      <div className="code-chrome-left">
                        <span className="code-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        <span className="code-lang">scruple-cash send</span>
                      </div>
                      <button
                        type="button"
                        className="code-copy-btn"
                        onClick={() => void flashCopy('sendCmd', buyerEcashSendCmd)}
                      >
                        {copiedKey === 'sendCmd' ? 'COPIED ✓' : 'COPY CMD'}
                      </button>
                    </div>
                    <pre>
                      <code>{buyerEcashSendCmd}</code>
                    </pre>
                  </div>
                </div>
              )}

              <form onSubmit={(e) => void handleSendEcashPayment(e)}>
                <div className="field-group">
                  <label htmlFor={`ecash-paste-${order.orderId}`} className="field-label">
                    PASTE SIP-0002 BEARER TOKEN (scashA…) *
                  </label>
                  <textarea
                    id={`ecash-paste-${order.orderId}`}
                    className="textarea input-mono"
                    style={{ minHeight: 92 }}
                    placeholder="scashA…"
                    value={ecashTokenInput}
                    onChange={(e) => setEcashTokenInput(e.target.value)}
                    disabled={busyAction !== null}
                    required
                  />
                  <div className="field-hint">
                    Inspected 100% locally in your browser (zero server transmission). Transmitted
                    strictly inside a NIP-59 gift wrap directly to the merchant.
                  </div>
                </div>

                {/* Real-Time Client-Side SIP-0002 Token Inspector */}
                {ecashInspection && (
                  <div className="ecash-token-card" style={{ marginBottom: '1rem' }}>
                    {!ecashInspection.valid ? (
                      <div className="callout" role="alert" style={{ margin: 0 }}>
                        <div className="mono-micro" style={{ color: 'var(--rust)', marginBottom: '0.2rem' }}>
                          INVALID SIP-0002 TOKEN
                        </div>
                        {ecashInspection.error}
                      </div>
                    ) : (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.5rem',
                            flexWrap: 'wrap',
                          }}
                        >
                          <span className="mono-label">LOCAL SIP-0002 TOKEN INSPECTION</span>
                          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            <span className="badge badge-olive">VALID BLAKE3 CHECKSUM ✓</span>
                            <span className="badge badge-olive">UNCONDITIONAL BEARER ✓</span>
                          </div>
                        </div>

                        <dl className="ledger-dl">
                          <div className="ledger-row">
                            <dt>DECODED AMOUNT</dt>
                            <dd>
                              <strong>{formatGrainsWithXsl(ecashInspection.summary.totalAmountGrains)}</strong>
                              {' '}
                              <span className="muted">
                                (required: {formatGrainsWithXsl(order.totalGrains)})
                              </span>
                            </dd>
                          </div>
                          <div className="ledger-row">
                            <dt>NOTE COUNT</dt>
                            <dd>
                              {ecashInspection.summary.noteCount}{' '}
                              {ecashInspection.summary.noteCount === 1 ? 'note' : 'notes'}
                            </dd>
                          </div>
                          <div className="ledger-row">
                            <dt>MINT GATEWAY URL</dt>
                            <dd>
                              <code className="inline-code">
                                {ecashInspection.summary.gatewayUrl || '(none)'}
                              </code>
                            </dd>
                          </div>
                          <div className="ledger-row">
                            <dt>FEDERATION ID</dt>
                            <dd title={ecashInspection.summary.fedId}>
                              {truncateMiddle(ecashInspection.summary.fedId, 16, 12)}
                            </dd>
                          </div>
                          {ecashInspection.summary.memo && (
                            <div className="ledger-row">
                              <dt>TOKEN MEMO</dt>
                              <dd>{ecashInspection.summary.memo}</dd>
                            </div>
                          )}
                        </dl>

                        {ecashInspection.amountShortfall > 0 && (
                          <div className="callout" role="alert">
                            <strong>AMOUNT SHORTFALL:</strong> Token is short by{' '}
                            {formatGrainsWithXsl(ecashInspection.amountShortfall)} compared to the
                            order total.
                          </div>
                        )}

                        {!ecashInspection.mintAccepted && (
                          <div className="callout callout-gold" role="alert">
                            <strong>UNRECOGNIZED MINT:</strong> Gateway URL{' '}
                            <code className="inline-code">{ecashInspection.summary.gatewayUrl}</code>{' '}
                            is not in the merchant&apos;s accepted mint list. Confirm with the
                            merchant before sending.
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                <div className="field-group">
                  <label htmlFor={`ecash-note-${order.orderId}`} className="field-label">
                    PAYMENT NOTE (OPTIONAL)
                  </label>
                  <input
                    id={`ecash-note-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="Optional note to merchant"
                    value={paymentNote}
                    onChange={(e) => setPaymentNote(e.target.value)}
                    disabled={busyAction !== null}
                  />
                </div>

                <button
                  type="submit"
                  className="btn"
                  disabled={busyAction !== null || !ecashInspection?.valid}
                >
                  {busyAction === 'send_payment'
                    ? 'ENCRYPTING & SENDING BEARER NOTE…'
                    : ecashInspection?.valid &&
                        (ecashInspection.amountShortfall > 0 || !ecashInspection.mintAccepted)
                      ? 'SEND ENCRYPTED ECASH TOKEN ANYWAY →'
                      : 'SEND ENCRYPTED ECASH TOKEN →'}
                </button>
              </form>
            </section>
          )
        )}

        {order.status === 'accepted' && order.viewerRole === 'merchant' && (
          <div className="callout callout-gold" role="status">
            <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
              AWAITING BUYER PAYMENT
            </div>
            <p style={{ marginBottom: '0.65rem' }}>
              Your payment destination has been sent privately to the buyer. Once they submit an L1
              txid or SIP-0002 eCash token, it will appear here for verification.
            </p>
            <button
              type="button"
              className="btn btn-xs btn-subtle"
              disabled={busyAction !== null}
              onClick={() => void handleConfirmPayment()}
            >
              {busyAction === 'confirm_payment'
                ? 'CONFIRMING…'
                : 'RECEIVED OUT-OF-BAND? CONFIRM PAYMENT ✓'}
            </button>
          </div>
        )}

        {/* ============================================================
            c. PAYMENT VERIFICATION & MERCHANT CONFIRMATION
           ============================================================ */}
        {showPaymentSection && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }} aria-label="Payment verification">
            {/* L1 Chain Ledger Card */}
            {order.paymentTxid && (
              <div className="order-chain-ledger">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div className="mono-label" style={{ color: 'var(--olive)' }}>
                      SCRUPLE LAYER 1 PAYMENT PROOF
                    </div>
                    {order.paymentSentAt && (
                      <div className="mono-micro muted" style={{ marginTop: '0.18rem' }}>
                        SUBMITTED {formatExactTimestamp(order.paymentSentAt)}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <a
                      href={explorerTxUrl(
                        order.paymentTxid,
                        config.explorerUrl,
                        config.scrupleNetwork,
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-xs btn-subtle"
                    >
                      EXPLORER ↗
                    </a>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={verifyingChain}
                      onClick={() => void handleVerifyOnChain()}
                    >
                      {verifyingChain ? 'VERIFYING ON-CHAIN…' : 'VERIFY ON-CHAIN →'}
                    </button>
                  </div>
                </div>

                <div className="qr-uri-bar">
                  <code className="qr-uri-code" title={order.paymentTxid}>
                    {order.paymentTxid}
                  </code>
                  <button
                    type="button"
                    className="qr-copy-btn"
                    onClick={() => void flashCopy('txid', order.paymentTxid!)}
                  >
                    {copiedKey === 'txid' ? 'COPIED ✓' : 'COPY TXID'}
                  </button>
                </div>

                {chainError && (
                  <div className="callout" role="alert">
                    {chainError}
                  </div>
                )}

                {chainResult && (
                  <div
                    className="panel"
                    style={{
                      padding: '0.9rem 1rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.7rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span className="mono-micro muted">READ-ONLY ON-CHAIN VERIFICATION</span>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        {!chainResult.found ? (
                          <span className="badge badge-rust">NOT FOUND</span>
                        ) : chainResult.confirmations > 0 ? (
                          <span className="badge badge-olive">
                            {chainResult.confirmations}{' '}
                            {chainResult.confirmations === 1 ? 'CONFIRMATION' : 'CONFIRMATIONS'}
                            {chainResult.blockHeight !== null ? ` · BLOCK #${chainResult.blockHeight}` : ''}
                          </span>
                        ) : (
                          <span className="badge badge-gold">
                            {chainResult.inMempool ? 'IN MEMPOOL (0 CONF)' : 'UNCONFIRMED (0 CONF)'}
                          </span>
                        )}

                        {chainResult.found &&
                          (chainResult.doubleSpendDetected ? (
                            <span className="badge badge-rust">DOUBLE-SPEND PROOF ALERT!</span>
                          ) : (
                            <span className="badge badge-olive">NO DOUBLE-SPEND PROOF ✓</span>
                          ))}
                      </div>
                    </div>

                    {!chainResult.found ? (
                      <p className="field-hint" style={{ margin: 0 }}>
                        Transaction was not yet found on the Scruple explorer/node. If just
                        broadcast, wait a few seconds and re-verify.
                      </p>
                    ) : (
                      <>
                        {chainResult.doubleSpendDetected && (
                          <div className="callout" role="alert">
                            <strong>DOUBLE-SPEND PROOF DETECTED!</strong> A conflicting spend has
                            been observed for this transaction. Do not confirm payment or ship
                            until resolved on-chain.
                          </div>
                        )}

                        {chainOutputMatch && (
                          chainOutputMatch.meetsTotal ? (
                            <div className="callout callout-olive">
                              <strong>OUTPUT MATCHED ✓</strong> Found{' '}
                              {formatGrainsWithXsl(chainOutputMatch.matchedGrains)} paying merchant
                              address{' '}
                              <code className="inline-code">
                                {truncateMiddle(chainOutputMatch.expectedAddress, 14, 10)}
                              </code>{' '}
                              (meets required {formatGrainsWithXsl(order.totalGrains)}).
                            </div>
                          ) : chainOutputMatch.matchedGrains > 0 ? (
                            <div className="callout callout-gold">
                              <strong>PARTIAL OUTPUT MATCH:</strong> Found{' '}
                              {formatGrainsWithXsl(chainOutputMatch.matchedGrains)} to merchant
                              address, short by{' '}
                              {formatGrainsWithXsl(chainOutputMatch.shortfallGrains)}.
                            </div>
                          ) : (
                            <div className="callout" role="alert">
                              <strong>NO MATCHING OUTPUT:</strong> None of the{' '}
                              {chainResult.outputs.length} output(s) match merchant address{' '}
                              <code className="inline-code">
                                {truncateMiddle(chainOutputMatch.expectedAddress, 14, 10)}
                              </code>
                              .
                            </div>
                          )
                        )}

                        {chainResult.outputs.length > 0 && (
                          <dl className="ledger-dl">
                            {chainResult.outputs.map((out, idx) => (
                              <div className="ledger-row" key={`${out.addrHash}-${idx}`}>
                                <dt>OUTPUT #{idx + 1}</dt>
                                <dd>
                                  <span style={{ marginRight: '0.55rem' }}>
                                    {truncateMiddle(out.address ?? out.addrHash, 14, 10)}
                                  </span>
                                  <strong>{formatPriceXsl(out.amountGrains)}</strong>
                                </dd>
                              </div>
                            ))}
                          </dl>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SIP-0002 eCash Received / Sent Card */}
            {order.paymentEcashToken && (
              <div className="ecash-token-card">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div className="mono-label" style={{ color: 'var(--gold)' }}>
                      SIP-0002 BEARER ECASH PAYMENT (NIP-59 E2EE)
                    </div>
                    {order.paymentSentAt && (
                      <div className="mono-micro muted" style={{ marginTop: '0.18rem' }}>
                        DELIVERED {formatExactTimestamp(order.paymentSentAt)}
                      </div>
                    )}
                  </div>
                  {paidEcashSummary && (
                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      <span className="badge badge-olive">BLAKE3 VALID ✓</span>
                      {paidEcashSummary.isBearer ? (
                        <span className="badge badge-olive">BEARER ✓</span>
                      ) : (
                        <span className="badge badge-rust">LOCKED / NON-BEARER</span>
                      )}
                    </div>
                  )}
                </div>

                {paidEcashSummary && (
                  <>
                    <dl className="ledger-dl">
                      <div className="ledger-row">
                        <dt>TOKEN VALUE</dt>
                        <dd>
                          <strong>{formatGrainsWithXsl(paidEcashSummary.totalAmountGrains)}</strong>
                        </dd>
                      </div>
                      <div className="ledger-row">
                        <dt>NOTES</dt>
                        <dd>
                          {paidEcashSummary.noteCount}{' '}
                          {paidEcashSummary.noteCount === 1 ? 'note' : 'notes'}
                        </dd>
                      </div>
                      <div className="ledger-row">
                        <dt>MINT GATEWAY</dt>
                        <dd>
                          <code className="inline-code">
                            {paidEcashSummary.gatewayUrl || '(none)'}
                          </code>
                        </dd>
                      </div>
                      <div className="ledger-row">
                        <dt>FEDERATION ID</dt>
                        <dd title={paidEcashSummary.fedId}>
                          {truncateMiddle(paidEcashSummary.fedId, 16, 12)}
                        </dd>
                      </div>
                      {paidEcashSummary.memo && (
                        <div className="ledger-row">
                          <dt>MEMO</dt>
                          <dd>{paidEcashSummary.memo}</dd>
                        </div>
                      )}
                    </dl>

                    {paidEcashSummary.totalAmountGrains < order.totalGrains && (
                      <div className="callout" role="alert">
                        Token value is short by{' '}
                        {formatGrainsWithXsl(order.totalGrains - paidEcashSummary.totalAmountGrains)}
                        .
                      </div>
                    )}

                    {!paidEcashMintAccepted && (
                      <div className="callout callout-gold" role="alert">
                        Gateway URL does not match the accepted mint configured for this order.
                      </div>
                    )}
                  </>
                )}

                <div>
                  <div className="mono-micro muted" style={{ marginBottom: '0.3rem' }}>
                    BEARER TOKEN (scashA…)
                  </div>
                  <div className="qr-uri-bar">
                    <code className="qr-uri-code" title={order.paymentEcashToken}>
                      {order.paymentEcashToken}
                    </code>
                    <button
                      type="button"
                      className="qr-copy-btn"
                      onClick={() => void flashCopy('ecashTok', order.paymentEcashToken!)}
                    >
                      {copiedKey === 'ecashTok' ? 'COPIED ✓' : 'COPY TOKEN'}
                    </button>
                  </div>
                </div>

                {merchantEcashReceiveCmd && (
                  <div>
                    <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                      {order.viewerRole === 'merchant'
                        ? 'CLAIM BEARER NOTE INTO YOUR WALLET (STARK SWAP-ON-RECEIPT)'
                        : 'MERCHANT CLAIM COMMAND'}
                    </div>
                    <div className="code-block">
                      <div className="code-block-chrome">
                        <div className="code-chrome-left">
                          <span className="code-dots" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </span>
                          <span className="code-lang">scruple-cash receive</span>
                        </div>
                        <button
                          type="button"
                          className="code-copy-btn"
                          onClick={() => void flashCopy('recvCmd', merchantEcashReceiveCmd)}
                        >
                          {copiedKey === 'recvCmd' ? 'COPIED ✓' : 'COPY CMD'}
                        </button>
                      </div>
                      <pre>
                        <code>{merchantEcashReceiveCmd}</code>
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            )}

            {order.paymentConfirmedAt && (
              <div
                className="panel"
                style={{
                  padding: '0.7rem 0.95rem',
                  borderLeft: '3px solid var(--olive)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <span className="badge badge-olive">PAYMENT CONFIRMED BY MERCHANT ✓</span>
                <span className="mono-micro muted">
                  {formatExactTimestamp(order.paymentConfirmedAt)}
                  {order.paymentConfirmations !== null
                    ? ` · ${order.paymentConfirmations} CONF RECORDED`
                    : ''}
                </span>
              </div>
            )}

            {/* Merchant Confirm Payment CTA */}
            {order.status === 'payment_sent' && order.viewerRole === 'merchant' && (
              <div className="order-payment-card">
                <div className="mono-label" style={{ color: 'var(--olive)' }}>
                  ACTION REQUIRED · CONFIRM PAYMENT RECEIVED
                </div>
                <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)' }}>
                  {order.rail === 'xsl-l1'
                    ? 'Verify the transaction on-chain above (confirming zero double-spend proof and output match), then confirm receipt.'
                    : 'Claim the SIP-0002 bearer token into your own scruple-cash wallet above to finalize STARK swap-on-receipt, then confirm payment.'}
                </p>
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label htmlFor={`confirm-pay-note-${order.orderId}`} className="field-label">
                    CONFIRMATION NOTE (OPTIONAL)
                  </label>
                  <input
                    id={`confirm-pay-note-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="e.g. Payment confirmed, preparing shipment today"
                    value={confirmPayNote}
                    onChange={(e) => setConfirmPayNote(e.target.value)}
                    disabled={busyAction !== null}
                  />
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-olive"
                    disabled={busyAction !== null}
                    onClick={() => void handleConfirmPayment()}
                  >
                    {busyAction === 'confirm_payment'
                      ? 'CONFIRMING PAYMENT…'
                      : 'CONFIRM PAYMENT RECEIVED ✓'}
                  </button>
                </div>
              </div>
            )}

            {order.status === 'payment_sent' && order.viewerRole === 'buyer' && (
              <div className="callout callout-gold" role="status">
                <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
                  PAYMENT SENT · AWAITING MERCHANT CONFIRMATION
                </div>
                Your payment proof has been transmitted privately. The merchant will verify
                settlement and move your order to fulfillment.
              </div>
            )}
          </section>
        )}

        {/* ============================================================
            d. MERCHANT FULFILLMENT (status === 'payment_confirmed', merchant)
           ============================================================ */}
        {order.status === 'payment_confirmed' && order.viewerRole === 'merchant' && (
          <section className="order-payment-card" aria-label="Fulfill order">
            <div className="mono-label" style={{ color: 'var(--rust)' }}>
              ACTION REQUIRED ·{' '}
              {order.listingType === 'physical'
                ? 'DISPATCH SHIPMENT & TRACKING'
                : 'DELIVER DIGITAL GOODS / SERVICE'}
            </div>

            <form onSubmit={(e) => void handleFulfillOrder(e)}>
              {order.listingType === 'physical' ? (
                <>
                  <div className="form-grid-2">
                    <div className="field-group">
                      <label htmlFor={`fulfill-carrier-${order.orderId}`} className="field-label">
                        CARRIER
                      </label>
                      <input
                        id={`fulfill-carrier-${order.orderId}`}
                        type="text"
                        className="input"
                        placeholder="e.g. USPS Priority, DHL Express, FedEx"
                        value={carrier}
                        onChange={(e) => setCarrier(e.target.value)}
                        disabled={busyAction !== null}
                      />
                    </div>
                    <div className="field-group">
                      <label htmlFor={`fulfill-track-num-${order.orderId}`} className="field-label">
                        TRACKING NUMBER
                      </label>
                      <input
                        id={`fulfill-track-num-${order.orderId}`}
                        type="text"
                        className="input input-mono"
                        placeholder="Carrier tracking number"
                        value={trackingNumber}
                        onChange={(e) => setTrackingNumber(e.target.value)}
                        disabled={busyAction !== null}
                      />
                    </div>
                  </div>

                  <div className="field-group">
                    <label htmlFor={`fulfill-track-url-${order.orderId}`} className="field-label">
                      TRACKING URL (OPTIONAL)
                    </label>
                    <input
                      id={`fulfill-track-url-${order.orderId}`}
                      type="url"
                      className="input input-mono"
                      placeholder="https://tools.usps.com/..."
                      value={trackingUrl}
                      onChange={(e) => setTrackingUrl(e.target.value)}
                      disabled={busyAction !== null}
                    />
                  </div>

                  <div className="field-group">
                    <label htmlFor={`fulfill-notes-${order.orderId}`} className="field-label">
                      DISPATCH NOTES (OPTIONAL)
                    </label>
                    <textarea
                      id={`fulfill-notes-${order.orderId}`}
                      className="textarea"
                      style={{ minHeight: 82 }}
                      placeholder="Packaging details, customs declaration info, expected arrival…"
                      value={deliveryNotes}
                      onChange={(e) => setDeliveryNotes(e.target.value)}
                      disabled={busyAction !== null}
                    />
                  </div>

                  <button type="submit" className="btn btn-olive" disabled={busyAction !== null}>
                    {busyAction === 'fulfill' ? 'MARKING SHIPPED…' : 'MARK SHIPPED →'}
                  </button>
                </>
              ) : (
                <>
                  <div className="field-group">
                    <label htmlFor={`fulfill-deliv-url-${order.orderId}`} className="field-label">
                      DELIVERY URL (REPO / PR / DOWNLOAD / LIVE LINK)
                    </label>
                    <input
                      id={`fulfill-deliv-url-${order.orderId}`}
                      type="url"
                      className="input input-mono"
                      placeholder="https://... or /media/..."
                      value={deliveryUrl}
                      onChange={(e) => setDeliveryUrl(e.target.value)}
                      disabled={busyAction !== null}
                    />
                  </div>

                  <div className="field-group">
                    <label htmlFor={`fulfill-deliv-notes-${order.orderId}`} className="field-label">
                      DELIVERY &amp; HANDOFF NOTES
                    </label>
                    <textarea
                      id={`fulfill-deliv-notes-${order.orderId}`}
                      className="textarea"
                      style={{ minHeight: 96 }}
                      placeholder="Summarize deliverables, access credentials, SHA-256 checksums, or next steps…"
                      value={deliveryNotes}
                      onChange={(e) => setDeliveryNotes(e.target.value)}
                      disabled={busyAction !== null}
                    />
                  </div>

                  <button type="submit" className="btn btn-olive" disabled={busyAction !== null}>
                    {busyAction === 'fulfill' ? 'DELIVERING ORDER…' : 'DELIVER ORDER →'}
                  </button>
                </>
              )}
            </form>
          </section>
        )}

        {order.status === 'payment_confirmed' && order.viewerRole === 'buyer' && (
          <div className="callout callout-olive" role="status">
            <div className="mono-label" style={{ color: 'var(--olive)', marginBottom: '0.25rem' }}>
              PAYMENT CONFIRMED · PREPARING FULFILLMENT
            </div>
            The merchant confirmed receipt of your payment
            {order.paymentConfirmedAt ? ` on ${formatExactTimestamp(order.paymentConfirmedAt)}` : ''}.
            {order.listingType === 'physical'
              ? ' Tracking details will appear here once dispatched.'
              : ' Delivery links and handoff notes will appear here once completed.'}
          </div>
        )}

        {/* Fulfillment / Delivery Receipt (visible to both buyer & merchant once fulfilled) */}
        {order.fulfillment && (
          <section
            className="panel"
            style={{
              padding: '1rem 1.1rem',
              borderLeft: '3px solid var(--olive)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.7rem',
            }}
            aria-label="Fulfillment receipt"
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
                flexWrap: 'wrap',
              }}
            >
              <span className="mono-label" style={{ color: 'var(--olive)' }}>
                {order.listingType === 'physical'
                  ? 'SHIPMENT & TRACKING RECEIPT'
                  : 'DIGITAL / SERVICE DELIVERY RECEIPT'}
              </span>
              <span className="mono-micro muted">
                {formatExactTimestamp(order.fulfillment.fulfilledAt)}
              </span>
            </div>

            <dl className="ledger-dl">
              {order.fulfillment.carrier && (
                <div className="ledger-row">
                  <dt>CARRIER</dt>
                  <dd>{order.fulfillment.carrier}</dd>
                </div>
              )}
              {order.fulfillment.trackingNumber && (
                <div className="ledger-row">
                  <dt>TRACKING NUMBER</dt>
                  <dd style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                    <code className="inline-code">{order.fulfillment.trackingNumber}</code>
                    <button
                      type="button"
                      className="btn btn-xs btn-subtle"
                      onClick={() =>
                        void flashCopy('tracking', order.fulfillment!.trackingNumber!)
                      }
                    >
                      {copiedKey === 'tracking' ? 'COPIED ✓' : 'COPY'}
                    </button>
                  </dd>
                </div>
              )}
              {order.fulfillment.trackingUrl && isSafeHttpLink(order.fulfillment.trackingUrl) && (
                <div className="ledger-row">
                  <dt>TRACKING LINK</dt>
                  <dd>
                    <a
                      href={order.fulfillment.trackingUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="content-link"
                    >
                      TRACK SHIPMENT ↗
                    </a>
                  </dd>
                </div>
              )}
              {order.fulfillment.deliveryUrl &&
                isValidMediaUrl(order.fulfillment.deliveryUrl) && (
                  <div className="ledger-row">
                    <dt>DELIVERY LINK</dt>
                    <dd>
                      <a
                        href={order.fulfillment.deliveryUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="content-link"
                      >
                        {order.fulfillment.deliveryUrl} ↗
                      </a>
                    </dd>
                  </div>
                )}
            </dl>

            {order.fulfillment.deliveryNotes && (
              <div
                style={{
                  paddingTop: '0.6rem',
                  borderTop: '1px dashed var(--line-strong)',
                }}
              >
                <div className="mono-micro muted" style={{ marginBottom: '0.3rem' }}>
                  {order.listingType === 'physical' ? 'DISPATCH NOTES' : 'HANDOFF NOTES'}
                </div>
                <ContentRenderer content={order.fulfillment.deliveryNotes} onNavigate={onNavigate} />
              </div>
            )}
          </section>
        )}

        {/* ============================================================
            e. BUYER COMPLETION, VERIFIED RECEIPT (30403) & REVIEW
           ============================================================ */}
        {order.status === 'fulfilled' && order.viewerRole === 'buyer' && (
          <section className="order-payment-card" aria-label="Confirm receipt">
            <div className="mono-label" style={{ color: 'var(--olive)' }}>
              ACTION REQUIRED · CONFIRM RECEIPT &amp; COMPLETE ORDER
            </div>
            <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)' }}>
              Once you have received and inspected your{' '}
              {order.listingType === 'physical' ? 'shipment' : 'deliverables'}, mark the order
              complete to unlock privacy-preserving completion receipts and verified reviews.
            </p>
            <div className="field-group" style={{ marginBottom: 0 }}>
              <label htmlFor={`complete-note-${order.orderId}`} className="field-label">
                COMPLETION NOTE (OPTIONAL)
              </label>
              <input
                id={`complete-note-${order.orderId}`}
                type="text"
                className="input"
                placeholder="e.g. Arrived in great condition, thanks!"
                value={completeNote}
                onChange={(e) => setCompleteNote(e.target.value)}
                disabled={busyAction !== null}
              />
            </div>
            <div>
              <button
                type="button"
                className="btn btn-olive"
                disabled={busyAction !== null}
                onClick={() => void handleCompleteOrder()}
              >
                {busyAction === 'complete'
                  ? 'COMPLETING ORDER…'
                  : 'CONFIRM RECEIPT & COMPLETE ORDER ✓'}
              </button>
            </div>
          </section>
        )}

        {order.status === 'fulfilled' && order.viewerRole === 'merchant' && (
          <div className="callout callout-olive" role="status">
            <div className="mono-label" style={{ color: 'var(--olive)', marginBottom: '0.25rem' }}>
              FULFILLED · AWAITING BUYER RECEIPT CONFIRMATION
            </div>
            Once the buyer confirms receipt, both parties can publish privacy-preserving{' '}
            <code className="inline-code">kind: 30403</code> completion proofs.
          </div>
        )}

        {order.status === 'completed' && (
          <section className="receipt" aria-label="Verified order proof and review">
            {mutuallyVerified && <span className="stamp stamp-olive">MUTUALLY VERIFIED ✓</span>}
            <div className="receipt-header">
              VERIFIED ORDER PROOF (KIND: 30403) &amp; REPUTATION
            </div>

            <div className="callout callout-olive" style={{ marginBottom: '0.95rem', fontSize: '0.88rem' }}>
              Publishing a public completion receipt includes <strong>ZERO amounts</strong>,{' '}
              <strong>ZERO Scruple addresses</strong>, <strong>ZERO txids</strong>, and{' '}
              <strong>ZERO shipping or brief data</strong> — only the order ID and listing reference.
              When both buyer and merchant publish receipts, this order cryptographically unlocks
              the <strong>VERIFIED PURCHASE ✓</strong> badge.
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                flexWrap: 'wrap',
                marginBottom: '1rem',
              }}
            >
              {myReceiptPublished ? (
                <span className="badge badge-olive">YOUR RECEIPT PUBLISHED ✓</span>
              ) : (
                <span className="badge badge-neutral">YOUR RECEIPT: NOT PUBLISHED</span>
              )}
              {peerReceiptPublished ? (
                <span className="badge badge-olive">COUNTERPARTY PUBLISHED ✓</span>
              ) : (
                <span className="badge badge-gold">AWAITING COUNTERPARTY RECEIPT</span>
              )}
              {mutuallyVerified && (
                <span className="badge badge-olive">MUTUALLY VERIFIED ✓</span>
              )}
              {alreadyReviewed && (
                <span className="badge badge-olive">REVIEW PUBLISHED ✓</span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
              {!myReceiptPublished && order.counterpartyPubkey && (
                <button
                  type="button"
                  className="btn btn-olive"
                  disabled={busyAction !== null}
                  onClick={() => void handlePublishReceipt()}
                >
                  {busyAction === 'publish_receipt'
                    ? 'PUBLISHING RECEIPT…'
                    : 'PUBLISH COMPLETION RECEIPT →'}
                </button>
              )}

              {order.viewerRole === 'buyer' && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    onLeaveReview({
                      merchantPubkey: order.merchantPubkey,
                      listingAddress: order.listingAddress,
                      listingTitle: order.listingTitle,
                      orderId: order.orderId,
                      listingType: order.listingType,
                    })
                  }
                >
                  {alreadyReviewed ? 'UPDATE VERIFIED REVIEW ★' : 'LEAVE VERIFIED REVIEW ★'}
                </button>
              )}
            </div>
          </section>
        )}

        {/* ============================================================
            f. CANCEL ORDER (when allowed before payment)
           ============================================================ */}
        {order.allowedActions.includes('cancel') && (
          <div className="order-actions-bar" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
              <span className="mono-micro muted">
                NEED TO CANCEL THIS ORDER BEFORE PAYMENT?
              </span>
              <button
                type="button"
                className="btn btn-xs btn-rust-outline"
                disabled={busyAction !== null}
                onClick={() => setCancelOpen((o) => !o)}
              >
                {cancelOpen ? 'KEEP ORDER' : 'CANCEL ORDER…'}
              </button>
            </div>

            {cancelOpen && (
              <form
                onSubmit={(e) => void handleCancelOrder(e)}
                style={{
                  display: 'flex',
                  alignItems: 'flex-end',
                  gap: '0.6rem',
                  flexWrap: 'wrap',
                  paddingTop: '0.5rem',
                }}
              >
                <div style={{ flex: '1 1 240px' }}>
                  <label htmlFor={`cancel-reason-${order.orderId}`} className="field-label">
                    CANCELLATION REASON (OPTIONAL)
                  </label>
                  <input
                    id={`cancel-reason-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="Optional note explaining why you are cancelling"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    disabled={busyAction !== null}
                  />
                </div>
                <button
                  type="submit"
                  className="btn btn-sm btn-rust-outline"
                  disabled={busyAction !== null}
                >
                  {busyAction === 'cancel' ? 'CANCELLING…' : 'CONFIRM CANCELLATION'}
                </button>
              </form>
            )}
          </div>
        )}

        {/* ============================================================
            ENCRYPTED ORDER TIMELINE & PRIVATE NOTE COMPOSER
           ============================================================ */}
        <section style={{ paddingTop: '0.6rem', borderTop: '1px solid var(--line-strong)' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              marginBottom: '0.85rem',
              flexWrap: 'wrap',
            }}
          >
            <span className="mono-label">ENCRYPTED ORDER TIMELINE</span>
            <span className="badge badge-neutral">
              {order.timeline.length} {order.timeline.length === 1 ? 'STEP' : 'STEPS'} · KIND: 1420
            </span>
          </div>

          <div className="order-timeline">
            {order.timeline.map((entry) => {
              const isMine = entry.senderPubkey === pubkey;
              const senderName =
                entry.senderRole === 'buyer'
                  ? getDisplayName(order.buyerPubkey, buyerProfile)
                  : getDisplayName(order.merchantPubkey, merchantProfile);

              return (
                <div
                  key={entry.id}
                  className={`order-timeline-item ${isMine ? 'order-timeline-item--mine' : 'order-timeline-item--peer'}`}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.6rem',
                      flexWrap: 'wrap',
                      marginBottom: '0.35rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <span className="badge badge-neutral">{stepTypeLabel(entry.payload.type)}</span>
                      <span className="mono-micro" style={{ color: 'var(--ink-2)' }}>
                        {isMine ? 'YOU' : senderName} ({entry.senderRole.toUpperCase()})
                      </span>
                    </div>
                    <span
                      className="mono-micro muted"
                      title={formatExactTimestamp(entry.createdAt)}
                    >
                      {formatRelativeTime(entry.createdAt)}
                    </span>
                  </div>

                  <div style={{ fontSize: '0.88rem', color: 'var(--ink-2)', lineHeight: 1.5 }}>
                    {entry.payload.type === 'order_created' && (
                      <span>
                        Requested {entry.payload.quantity} × {entry.payload.listingTitle} · Total{' '}
                        <strong>{formatPriceXsl(entry.payload.totalGrains)}</strong> via{' '}
                        {entry.payload.rail === 'xsl-ecash' ? 'SIP-0002 eCash' : 'Layer 1 XSL'}.
                      </span>
                    )}
                    {entry.payload.type === 'order_accepted' && (
                      <div>
                        <span>Order accepted by merchant.</span>
                        {entry.payload.paymentAddress && (
                          <div className="mono-micro" style={{ marginTop: '0.2rem' }}>
                            L1 ADDRESS: {truncateMiddle(entry.payload.paymentAddress, 16, 10)}
                          </div>
                        )}
                        {entry.payload.ecashMintUrl && (
                          <div className="mono-micro" style={{ marginTop: '0.2rem' }}>
                            MINT: {entry.payload.ecashMintUrl}
                          </div>
                        )}
                        {entry.payload.merchantNote && (
                          <div style={{ marginTop: '0.25rem' }}>{entry.payload.merchantNote}</div>
                        )}
                      </div>
                    )}
                    {entry.payload.type === 'order_declined' && (
                      <span>
                        Declined{entry.payload.reason ? `: ${entry.payload.reason}` : '.'}
                      </span>
                    )}
                    {entry.payload.type === 'payment_sent' && (
                      <div>
                        {entry.payload.txid && (
                          <div className="mono-micro">
                            L1 TXID: {truncateMiddle(entry.payload.txid, 16, 12)}
                          </div>
                        )}
                        {entry.payload.ecashToken && (
                          <div className="mono-micro">
                            SIP-0002 BEARER NOTE SENT ({truncateMiddle(entry.payload.ecashToken, 16, 8)})
                          </div>
                        )}
                        {entry.payload.note && (
                          <div style={{ marginTop: '0.25rem' }}>{entry.payload.note}</div>
                        )}
                      </div>
                    )}
                    {entry.payload.type === 'payment_confirmed' && (
                      <span>
                        Merchant confirmed payment receipt
                        {entry.payload.confirmations !== undefined
                          ? ` (${entry.payload.confirmations} conf)`
                          : ''}
                        {entry.payload.note ? ` — ${entry.payload.note}` : '.'}
                      </span>
                    )}
                    {entry.payload.type === 'order_fulfilled' && (
                      <div>
                        <span>
                          Order marked fulfilled
                          {entry.payload.carrier ? ` via ${entry.payload.carrier}` : ''}
                          {entry.payload.trackingNumber
                            ? ` (${entry.payload.trackingNumber})`
                            : ''}
                          .
                        </span>
                        {entry.payload.deliveryNotes && (
                          <div style={{ marginTop: '0.25rem' }}>{entry.payload.deliveryNotes}</div>
                        )}
                      </div>
                    )}
                    {entry.payload.type === 'order_completed' && (
                      <span>
                        Buyer confirmed receipt and completed order
                        {entry.payload.note ? `: ${entry.payload.note}` : '.'}
                      </span>
                    )}
                    {entry.payload.type === 'order_cancelled' && (
                      <span>
                        Order cancelled
                        {entry.payload.reason ? `: ${entry.payload.reason}` : '.'}
                      </span>
                    )}
                    {entry.payload.type === 'order_note' && (
                      <ContentRenderer content={entry.payload.text} onNavigate={onNavigate} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Inline Private Order Note Composer */}
          {order.allowedActions.includes('note') && order.counterpartyPubkey && (
            <form
              onSubmit={(e) => void handleSendNote(e)}
              style={{
                marginTop: '0.9rem',
                display: 'flex',
                alignItems: 'flex-end',
                gap: '0.55rem',
              }}
            >
              <div style={{ flex: '1 1 auto' }}>
                <label htmlFor={`order-note-input-${order.orderId}`} className="field-label">
                  POST PRIVATE ORDER NOTE (NIP-59 E2EE)
                </label>
                <input
                  id={`order-note-input-${order.orderId}`}
                  type="text"
                  className="input"
                  placeholder="Add an encrypted note to this order timeline…"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  disabled={busyAction !== null}
                  maxLength={4000}
                />
              </div>
              <button
                type="submit"
                className="btn btn-sm"
                disabled={busyAction !== null || !noteText.trim()}
              >
                {busyAction === 'note' ? 'SENDING…' : 'POST NOTE →'}
              </button>
            </form>
          )}
        </section>
      </div>
    </article>
  );
};
