import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildScrupleCashReceiveCommand,
  buildScrupleCashSendCommand,
  buildScrupleUri,
  evaluateTokenMintMatch,
  extractScashToken,
  formatGrains,
  formatGrainsAsXsl,
  formatGrainsWithXsl,
  formatPriceXsl,
  isBelowL1DustFloor,
  isHex64,
  isValidMediaUrl,
  isValidMintUrl,
  normalizeMintUrl,
  parseScrupleAddress,
  SCRUPLE_SYMBOL,
  summarizeScashToken,
  truncateNpub,
  validateBearerScashToken,
  validateScrupleAddress,
  type ChainAddressCheckResponse,
  type ChainTxVerificationResponse,
  type DerivedOrder,
  type ListingType,
  type MintInfoResponse,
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
import { useResolvedMints } from '../state/useMintInfo';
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

const FALLBACK_DEFAULT_MINT = 'https://scruple.grownostr.org';

function formatMintHost(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname && parsed.pathname !== '/'
      ? `${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
      : parsed.host;
  } catch {
    return url;
  }
}

function stepTypeLabel(payload: OrderTimelineEntry['payload']): string {
  switch (payload.type) {
    case 'order_created':
      return 'ORDER REQUESTED';
    case 'order_accepted':
      return payload.paymentAddress ? 'ACCEPTED · ADDRESS SENT' : 'ORDER ACCEPTED';
    case 'order_declined':
      return 'ORDER DECLINED';
    case 'payment_sent':
      return payload.rail === 'xsl-l1' ? 'ON-CHAIN PAYMENT SENT' : 'ECASH SENT';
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
    orders = [],
    reviews,
    sendOrderStep,
    publishOrderReceipt,
    verifyChainTx,
    checkChainAddress,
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

  // Quick-pick mint suggestions for the seller acceptance form (order -> listing -> stall -> config -> fallback)
  const suggestedMints = useMemo(() => {
    const raw = [
      ...(order.merchantEcashMints ?? []),
      ...(order.merchantEcashMintUrl ? [order.merchantEcashMintUrl] : []),
      ...(listing?.ecashMints ?? []),
      ...(merchantStall?.ecashMints ?? []),
      ...(config.defaultEcashMints ?? []),
      FALLBACK_DEFAULT_MINT,
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const url of raw) {
      const clean = url.trim().replace(/\/+$/, '');
      const norm = normalizeMintUrl(clean);
      if (clean && norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(clean);
      }
    }
    return out;
  }, [
    order.merchantEcashMints,
    order.merchantEcashMintUrl,
    listing?.ecashMints,
    merchantStall?.ecashMints,
    config.defaultEcashMints,
  ]);

  // Authoritative accepted mints for this order (order override > listing > stall > default)
  const acceptedMints = useMemo(() => {
    const source =
      order.merchantEcashMints && order.merchantEcashMints.length > 0
        ? order.merchantEcashMints
        : order.merchantEcashMintUrl
          ? [order.merchantEcashMintUrl]
          : listing?.ecashMints?.length
            ? listing.ecashMints
            : merchantStall?.ecashMints?.length
              ? merchantStall.ecashMints
              : config.defaultEcashMints?.length
                ? config.defaultEcashMints
                : [FALLBACK_DEFAULT_MINT];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const url of source) {
      const clean = url.trim().replace(/\/+$/, '');
      const norm = normalizeMintUrl(clean);
      if (clean && norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(clean);
      }
    }
    return out;
  }, [
    order.merchantEcashMints,
    order.merchantEcashMintUrl,
    listing?.ecashMints,
    merchantStall?.ecashMints,
    config.defaultEcashMints,
  ]);

  // Always starts empty for on-chain orders so sellers supply a fresh per-order receive address
  const [acceptAddress, setAcceptAddress] = useState('');
  const [acceptMintUrl, setAcceptMintUrl] = useState(suggestedMints[0] ?? FALLBACK_DEFAULT_MINT);
  const [acceptEta, setAcceptEta] = useState(listing?.turnaround ?? '');
  const acceptTouchedRef = useRef({ mint: false, eta: false });
  const [acceptNote, setAcceptNote] = useState('');
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');

  // Buyer Payment state (On-Chain XSL + Scruple eCash)
  const [l1Txid, setL1Txid] = useState('');
  const [ecashTokenInput, setEcashTokenInput] = useState('');
  const [paymentNote, setPaymentNote] = useState('');

  // Read-Only On-Chain Verification state (opt-in on click)
  const [verifyingChain, setVerifyingChain] = useState(false);
  const [chainResult, setChainResult] = useState<ChainTxVerificationResponse | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);
  const [checkingAddress, setCheckingAddress] = useState(false);
  const [addressCheckResult, setAddressCheckResult] = useState<ChainAddressCheckResponse | null>(
    null,
  );
  const [addressCheckError, setAddressCheckError] = useState<string | null>(null);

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

  // Resolve SIP-0002 federation_id & guardian lists for eCash orders via `/api/mint/info`
  const mintsToResolve = useMemo(() => {
    if (order.rail !== 'xsl-ecash') return [];
    const urls = [...acceptedMints];
    if (
      order.status === 'requested' &&
      order.viewerRole === 'merchant' &&
      isValidMintUrl(acceptMintUrl.trim())
    ) {
      urls.push(acceptMintUrl.trim());
    }
    return urls;
  }, [acceptedMints, order.rail, order.status, order.viewerRole, acceptMintUrl]);

  const { resolvedMints } = useResolvedMints(mintsToResolve);

  const acceptedFederations = useMemo(() => {
    const seen = new Set<string>();
    const out: MintInfoResponse[] = [];
    for (const url of acceptedMints) {
      const info = resolvedMints.get(normalizeMintUrl(url));
      if (info?.reachable && info.federationId && info.federationIdVerified) {
        if (!seen.has(info.federationId)) {
          seen.add(info.federationId);
          out.push(info);
        }
      }
    }
    return out;
  }, [acceptedMints, resolvedMints]);

  const acceptMintInfo = useMemo(() => {
    const norm = normalizeMintUrl(acceptMintUrl);
    if (!norm) return null;
    const info = resolvedMints.get(norm);
    return info?.reachable && info.federationId && info.federationIdVerified ? info : null;
  }, [acceptMintUrl, resolvedMints]);

  // Reset form states only when switching to a different order
  useEffect(() => {
    setActionError(null);
    setBusyAction(null);
    setAcceptAddress('');
    setAcceptMintUrl(suggestedMints[0] ?? FALLBACK_DEFAULT_MINT);
    setAcceptEta(listing?.turnaround ?? '');
    acceptTouchedRef.current = { mint: false, eta: false };
    setAcceptNote('');
    setDeclineOpen(false);
    setDeclineReason('');
    setL1Txid('');
    setEcashTokenInput('');
    setPaymentNote('');
    setVerifyingChain(false);
    setChainResult(null);
    setChainError(null);
    setCheckingAddress(false);
    setAddressCheckResult(null);
    setAddressCheckError(null);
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

  // Clear stale chain check if paymentTxid or receiving address changes
  useEffect(() => {
    setChainResult(null);
    setChainError(null);
  }, [order.paymentTxid]);

  useEffect(() => {
    setAddressCheckResult(null);
    setAddressCheckError(null);
  }, [order.merchantPaymentAddress]);

  // Backfill default mint URL / turnaround only if user has not edited them yet
  useEffect(() => {
    if (!acceptTouchedRef.current.mint && !acceptMintUrl && suggestedMints.length > 0) {
      setAcceptMintUrl(suggestedMints[0]);
    }
  }, [acceptMintUrl, suggestedMints]);

  useEffect(() => {
    if (!acceptTouchedRef.current.eta && !acceptEta && listing?.turnaround) {
      setAcceptEta(listing.turnaround);
    }
  }, [acceptEta, listing?.turnaround]);

  const navClick = (e: React.MouseEvent, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  // Real-time local validation for Seller's fresh per-order Scruple receiving address
  const acceptAddressCheck = useMemo(() => {
    if (!acceptAddress.trim()) return null;
    return validateScrupleAddress(acceptAddress.trim(), config.scrupleNetwork);
  }, [acceptAddress, config.scrupleNetwork]);

  // Local 100%-client-side reuse detection across the seller's decrypted orders (zero server leak)
  const reusedAddressOrder = useMemo(() => {
    if (!acceptAddressCheck?.ok) return null;
    const candidateHash = acceptAddressCheck.parsed.addrHash.toLowerCase();
    for (const other of orders) {
      if (other.orderId === order.orderId || !other.merchantPaymentAddress) continue;
      const parsedOther = parseScrupleAddress(other.merchantPaymentAddress);
      if (parsedOther.ok && parsedOther.addrHash.toLowerCase() === candidateHash) {
        return other;
      }
    }
    return null;
  }, [acceptAddressCheck, orders, order.orderId]);

  // Strictly use the per-order address supplied by the seller in `order_accepted` (never a static fallback)
  const expectedL1Address = order.merchantPaymentAddress;

  // Automatic Output Match check for read-only on-chain verification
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

  // Real-time local eCash token inspection for buyer paste box (token stays 100% client-side;
  // mint federation matching compares token.fedId against verified `/api/mint/info` federation IDs)
  const ecashInspection = useMemo(() => {
    const raw = ecashTokenInput.trim();
    if (!raw) return null;
    const extracted = extractScashToken(raw);
    if (!extracted) {
      return {
        valid: false as const,
        error: 'No scashA… eCash token found in pasted text.',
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
        error: 'Unable to read this eCash token.',
      };
    }
    const mintMatch = evaluateTokenMintMatch(summary, acceptedMints, resolvedMints);
    const amountShortfall = Math.max(0, order.totalGrains - summary.totalAmountGrains);
    return {
      valid: true as const,
      extracted,
      summary,
      mintMatch,
      amountShortfall,
    };
  }, [ecashTokenInput, acceptedMints, resolvedMints, order.totalGrains]);

  // Decoded summary for an already-submitted eCash payment
  const paidEcashSummary = useMemo(() => {
    if (!order.paymentEcashToken) return null;
    return order.paymentEcashSummary ?? summarizeScashToken(order.paymentEcashToken);
  }, [order.paymentEcashToken, order.paymentEcashSummary]);

  const paidEcashMintMatch = useMemo(() => {
    if (!paidEcashSummary) return null;
    return evaluateTokenMintMatch(paidEcashSummary, acceptedMints, resolvedMints);
  }, [paidEcashSummary, acceptedMints, resolvedMints]);

  // Verified order proof & existing review check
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
        setActionError(
          `Enter a valid ${config.scrupleNetwork} Scruple receive address for this order: ${check.error}`,
        );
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
      return;
    }

    const mint = acceptMintUrl.trim().replace(/\/+$/, '');
    if (!isValidMintUrl(mint)) {
      setActionError('Please enter a valid https:// eCash mint URL.');
      return;
    }
    await runOrderStep('accept', {
      type: 'order_accepted',
      orderId: order.orderId,
      rail: 'xsl-ecash',
      ecashMintUrl: mint,
      ecashMints: [mint],
      ...(acceptEta.trim() ? { estimatedFulfillment: acceptEta.trim() } : {}),
      ...(acceptNote.trim() ? { merchantNote: acceptNote.trim() } : {}),
    });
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
      setActionError(ecashInspection?.error ?? 'Paste a valid scashA… eCash token.');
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

  const handleCheckAddressOnChain = async () => {
    if (!expectedL1Address) return;
    setCheckingAddress(true);
    setAddressCheckError(null);
    try {
      const res = await checkChainAddress(expectedL1Address);
      setAddressCheckResult(res);
    } catch (err) {
      setAddressCheckError(
        err instanceof Error
          ? err.message
          : 'Unable to check this Scruple address on-chain right now.',
      );
    } finally {
      setCheckingAddress(false);
    }
  };

  const handleConfirmPayment = async (override?: { txid?: string; confirmations?: number }) => {
    const effectiveTxid = override?.txid ?? order.paymentTxid ?? undefined;
    const effectiveConfirmations =
      override?.confirmations ?? (chainResult?.found ? chainResult.confirmations : undefined);
    await runOrderStep('confirm_payment', {
      type: 'payment_confirmed',
      orderId: order.orderId,
      rail: order.rail,
      ...(effectiveTxid ? { txid: effectiveTxid } : {}),
      ...(effectiveConfirmations !== undefined ? { confirmations: effectiveConfirmations } : {}),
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
        err instanceof Error ? err.message : 'Failed to confirm completed order.',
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
        fedId: acceptedFederations[0]?.federationId ?? undefined,
        network: config.scrupleNetwork,
        memo: order.orderId,
      });
    } catch {
      return '';
    }
  }, [order.totalGrains, order.orderId, config.scrupleNetwork, acceptedFederations]);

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
      {/* Header */}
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
                    {order.viewerRole === 'buyer' ? 'Seller: ' : 'Buyer: '}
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
              ORDER DECLINED BY SELLER
            </div>
            {order.declineReason
              ? order.declineReason
              : 'The seller declined this order request. No funds were held or transferred.'}
          </div>
        )}

        {order.status === 'cancelled' && (
          <div className="callout callout-gold" role="status">
            <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
              ORDER CANCELLED
              {order.cancelledBy
                ? ` BY ${order.cancelledBy === order.buyerPubkey ? 'BUYER' : 'SELLER'}`
                : ''}
            </div>
            {order.cancelReason
              ? order.cancelReason
              : 'This order was cancelled prior to payment.'}
          </div>
        )}

        {actionError && (
          <div className="callout" role="alert">
            {actionError}
          </div>
        )}

        {/* Order Details + Encrypted Shipping / Brief */}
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
              <span className="mono-label">ORDER DETAILS</span>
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

          <div
            className="panel"
            style={{ padding: '1rem 1.1rem', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.5rem',
              }}
            >
              <span className="mono-label">
                {order.listingType === 'physical' ? 'SHIPPING ADDRESS' : 'PROJECT BRIEF'}
              </span>
              <span className="badge badge-olive">END-TO-END ENCRYPTED</span>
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
                  No shipping address was included on order creation. Share details via Private
                  Order Notes below.
                </p>
              )
            ) : order.projectBrief ? (
              <ContentRenderer content={order.projectBrief} onNavigate={onNavigate} />
            ) : (
              <p className="muted" style={{ fontSize: '0.88rem' }}>
                No project brief was provided at checkout. Clarify scope details in the Private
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
            a. SELLER REVIEW (status === 'requested', merchant)
           ============================================================ */}
        {order.status === 'requested' && order.viewerRole === 'merchant' && (
          <section className="order-payment-card" aria-label="Seller order review">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '0.5rem',
              }}
            >
              <span className="mono-label" style={{ color: 'var(--rust)' }}>
                {order.rail === 'xsl-l1'
                  ? 'ACTION REQUIRED · ACCEPT & PROVIDE FRESH RECEIVE ADDRESS'
                  : 'ACTION REQUIRED · REVIEW & ACCEPT ORDER'}
              </span>
              <RailBadges rails={[order.rail]} selectedRail={order.rail} />
            </div>

            <p style={{ fontSize: '0.88rem', color: 'var(--ink-2)' }}>
              {order.rail === 'xsl-l1'
                ? 'The buyer requested an on-chain XSL payment and is waiting for your receiving address. Generate a fresh Scruple address in your wallet just for this order — never reuse addresses across orders.'
                : 'Confirm the eCash mint you accept below. Once accepted, the buyer will send an encrypted Scruple eCash token right here so you can scan its QR code or copy it into your wallet.'}
            </p>

            <form onSubmit={(e) => void handleAcceptOrder(e)}>
              {order.rail === 'xsl-l1' ? (
                <div className="field-group">
                  <label htmlFor={`accept-l1-${order.orderId}`} className="field-label">
                    FRESH SCRUPLE RECEIVE ADDRESS ({config.scrupleNetwork.toUpperCase()}) *
                  </label>
                  <input
                    id={`accept-l1-${order.orderId}`}
                    type="text"
                    className="input input-mono"
                    placeholder={
                      config.scrupleNetwork === 'testnet'
                        ? 'txsl1p…'
                        : config.scrupleNetwork === 'devnet'
                          ? 'dxsl1p…'
                          : 'xsl1p…'
                    }
                    value={acceptAddress}
                    onChange={(e) => setAcceptAddress(e.target.value)}
                    disabled={busyAction !== null}
                    autoComplete="off"
                    required
                  />
                  <div className="field-hint">
                    Generate a new unused address in your Scruple wallet for each order. Sent
                    end-to-end encrypted only to this buyer.
                  </div>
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
                  {reusedAddressOrder && (
                    <div className="callout callout-gold" role="alert" style={{ marginTop: '0.6rem' }}>
                      <div
                        className="mono-micro"
                        style={{ color: 'var(--gold)', marginBottom: '0.2rem' }}
                      >
                        ADDRESS REUSE WARNING · PRIVACY RISK
                      </div>
                      You already provided this address on order{' '}
                      <code className="inline-code">{reusedAddressOrder.orderId}</code> (
                      {reusedAddressOrder.listingTitle}). Reusing on-chain addresses links your
                      orders publicly on the blockchain. Please generate a brand-new address in your
                      Scruple wallet instead.
                    </div>
                  )}
                </div>
              ) : (
                <div className="field-group">
                  <label htmlFor={`accept-mint-${order.orderId}`} className="field-label">
                    ACCEPTED ECASH MINT URL *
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
                  {suggestedMints.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.45rem' }}>
                      {suggestedMints.map((mint) => (
                        <button
                          key={mint}
                          type="button"
                          className={`filter-pill ${normalizeMintUrl(acceptMintUrl) === normalizeMintUrl(mint) ? 'active' : ''}`}
                          onClick={() => {
                            acceptTouchedRef.current.mint = true;
                            setAcceptMintUrl(mint);
                          }}
                          disabled={busyAction !== null}
                        >
                          {mint}
                        </button>
                      ))}
                    </div>
                  )}
                  {acceptMintInfo?.federationId && (
                    <div className="field-hint" style={{ color: 'var(--olive)' }}>
                      {acceptMintInfo.threshold &&
                      acceptMintInfo.guardiansTotal &&
                      acceptMintInfo.guardiansTotal > 1
                        ? `Verified ${acceptMintInfo.threshold}-of-${acceptMintInfo.guardiansTotal} federation (${truncateMiddle(acceptMintInfo.federationId, 12, 8)}) — payments from any of its ${acceptMintInfo.guardiansTotal} guardian URLs will be accepted.`
                        : `Verified mint federation (${truncateMiddle(acceptMintInfo.federationId, 12, 8)}).`}
                    </div>
                  )}
                  {acceptMintUrl.trim() && !isValidMintUrl(acceptMintUrl.trim()) && (
                    <div className="field-error">Enter a valid https:// eCash mint URL.</div>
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
                    SELLER NOTE (OPTIONAL)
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
                  disabled={
                    busyAction !== null ||
                    (order.rail === 'xsl-l1' && !acceptAddressCheck?.ok)
                  }
                >
                  {busyAction === 'accept'
                    ? 'ACCEPTING ORDER…'
                    : order.rail === 'xsl-l1'
                      ? reusedAddressOrder
                        ? 'ACCEPT WITH REUSED ADDRESS ANYWAY →'
                        : 'ACCEPT ORDER & SEND RECEIVE ADDRESS →'
                      : 'ACCEPT ORDER & REQUEST ECASH →'}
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
              {order.rail === 'xsl-l1'
                ? 'AWAITING SELLER RECEIVE ADDRESS'
                : 'AWAITING SELLER ACCEPTANCE'}
            </div>
            {order.rail === 'xsl-l1'
              ? 'Your encrypted order request has been sent privately to the seller. Wait for the seller to accept and provide a fresh Scruple receiving address for this order before sending funds — no static address is reused.'
              : 'Your encrypted order request has been sent privately to the seller. Once they accept, direct Scruple eCash payment instructions will appear here.'}
          </div>
        )}

        {/* ============================================================
            b. BUYER PAYMENT (status === 'accepted', buyer)
           ============================================================ */}
        {order.status === 'accepted' && order.viewerRole === 'buyer' && (
          order.rail === 'xsl-l1' ? (
            <section className="receipt" aria-label="On-chain Scruple payment instructions">
              <span className="stamp stamp-olive">ON-CHAIN XSL</span>
              <div className="receipt-header">ACTION REQUIRED · SEND ON-CHAIN SCRUPLE (XSL)</div>

              {expectedL1Address ? (
                <div
                  className="ecash-claim-grid"
                  style={{ alignItems: 'start', marginBottom: '1rem' }}
                >
                  <QrCodeBox
                    value={buildScrupleUri(expectedL1Address, order.totalGrains, order.orderId)}
                    size={204}
                    label="SCAN TO PAY ON-CHAIN"
                    copyText={buildScrupleUri(expectedL1Address, order.totalGrains, order.orderId)}
                    copyLabel="COPY PAYMENT URI"
                    caption="Scan with your Scruple wallet or copy the payment URI"
                  />

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', minWidth: 0 }}>
                    <div>
                      <div className="mono-micro muted" style={{ marginBottom: '0.3rem' }}>
                        SELLER&apos;S FRESH PER-ORDER RECEIVE ADDRESS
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
                      <div className="callout callout-gold" style={{ fontSize: '0.86rem', margin: 0 }}>
                        Note: Total ({formatGrains(order.totalGrains)}) is below Scruple&apos;s
                        5,000-grain on-chain dust floor.
                      </div>
                    )}

                    <div className="callout callout-olive" style={{ fontSize: '0.88rem', margin: 0 }}>
                      The seller generated this address specifically for your order. Send directly
                      from your Scruple wallet, then paste your 64-character transaction ID below.
                    </div>
                  </div>
                </div>
              ) : (
                <div className="callout callout-gold" style={{ marginBottom: '1rem' }}>
                  No receiving address was attached to this order. Ask the seller for a fresh
                  Scruple address via Private Order Notes below before sending funds.
                </div>
              )}

              <form onSubmit={(e) => void handleSendL1Payment(e)}>
                <div className="field-group">
                  <label htmlFor={`txid-input-${order.orderId}`} className="field-label">
                    SCRUPLE TRANSACTION ID (64-CHAR HEX) *
                  </label>
                  <input
                    id={`txid-input-${order.orderId}`}
                    type="text"
                    className="input input-mono"
                    placeholder="64-character hex transaction ID from your Scruple wallet"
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
                    placeholder="Optional note to seller"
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
                    ? 'SENDING PAYMENT PROOF…'
                    : 'SUBMIT ON-CHAIN PAYMENT PROOF →'}
                </button>
              </form>
            </section>
          ) : (
            <section className="receipt" aria-label="Scruple eCash payment instructions">
            <span className="stamp stamp-gold">SCRUPLE ECASH</span>
            <div className="receipt-header">ACTION REQUIRED · SEND SCRUPLE ECASH</div>

            <dl className="ledger-dl" style={{ marginBottom: '0.95rem' }}>
              <div className="ledger-row">
                <dt>EXACT REQUIRED TOTAL</dt>
                <dd>
                  <ScrupleAmount grains={order.totalGrains} size="md" showGrains />
                </dd>
              </div>
              <div className="ledger-row">
                <dt>ACCEPTED ECASH MINT</dt>
                <dd>
                  <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.2rem' }}>
                    {acceptedMints.map((m) => (
                      <code key={m} className="inline-code">
                        {m}
                      </code>
                    ))}
                    {acceptedFederations.map((fed) =>
                      fed.guardians.length > 1 ? (
                        <span
                          key={fed.federationId}
                          className="mono-micro muted"
                          style={{ textAlign: 'right', maxWidth: '34rem' }}
                        >
                          {fed.threshold}-of-{fed.guardiansTotal} federation · any guardian gateway
                          accepted ({fed.guardianUrls.map(formatMintHost).join(', ')})
                        </span>
                      ) : null,
                    )}
                  </span>
                </dd>
              </div>
              {acceptedFederations.length > 0 && (
                <div className="ledger-row">
                  <dt>FEDERATION ID</dt>
                  <dd>
                    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.25rem' }}>
                      {acceptedFederations.map((fed) => (
                        <span
                          key={fed.federationId}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                        >
                          <code className="inline-code" title={fed.federationId ?? undefined}>
                            {truncateMiddle(fed.federationId!, 16, 12)}
                          </code>
                          <button
                            type="button"
                            className="btn btn-xs btn-subtle"
                            onClick={() =>
                              void flashCopy(`fedId-${fed.federationId}`, fed.federationId!)
                            }
                          >
                            {copiedKey === `fedId-${fed.federationId}` ? 'COPIED ✓' : 'COPY'}
                          </button>
                        </span>
                      ))}
                    </span>
                  </dd>
                </div>
              )}
            </dl>

            {buyerEcashSendCmd && (
              <div style={{ marginBottom: '1rem' }}>
                <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                  CREATE ECASH TOKEN WITH SCRUPLE-CASH CLI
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
                  PASTE ECASH TOKEN (scashA…) *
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
                  Verified locally in your browser before sending. Delivered end-to-end encrypted
                  directly to the seller.
                </div>
              </div>

              {/* Real-Time Client-Side eCash Token Check */}
              {ecashInspection && (
                <div className="ecash-token-card" style={{ marginBottom: '1rem' }}>
                  {!ecashInspection.valid ? (
                    <div className="callout" role="alert" style={{ margin: 0 }}>
                      <div className="mono-micro" style={{ color: 'var(--rust)', marginBottom: '0.2rem' }}>
                        INVALID ECASH TOKEN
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
                        <span className="mono-label">ECASH TOKEN CHECK</span>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <span className="badge badge-olive">VALID ECASH TOKEN ✓</span>
                          {ecashInspection.mintMatch.status === 'checking' ? (
                            <span className="badge badge-neutral">CHECKING MINT…</span>
                          ) : ecashInspection.mintMatch.status === 'accepted' &&
                            ecashInspection.mintMatch.matchedFederation ? (
                            <span className="badge badge-olive">
                              {ecashInspection.mintMatch.matchKind === 'federation_guardian'
                                ? 'SAME FEDERATION ✓'
                                : 'FEDERATION MATCH ✓'}
                            </span>
                          ) : (
                            <span className="badge badge-olive">READY TO SEND ✓</span>
                          )}
                        </div>
                      </div>

                      <dl className="ledger-dl">
                        <div className="ledger-row">
                          <dt>TOKEN AMOUNT</dt>
                          <dd>
                            <strong>{formatGrainsWithXsl(ecashInspection.summary.totalAmountGrains)}</strong>{' '}
                            <span className="muted">
                              (required: {formatGrainsWithXsl(order.totalGrains)})
                            </span>
                          </dd>
                        </div>
                        <div className="ledger-row">
                          <dt>NOTES</dt>
                          <dd>
                            {ecashInspection.summary.noteCount}{' '}
                            {ecashInspection.summary.noteCount === 1 ? 'note' : 'notes'}
                          </dd>
                        </div>
                        <div className="ledger-row">
                          <dt>MINT URL</dt>
                          <dd>
                            <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.15rem' }}>
                              <code className="inline-code">
                                {ecashInspection.summary.gatewayUrl || '(none)'}
                              </code>
                              {ecashInspection.mintMatch.status === 'accepted' &&
                                ecashInspection.mintMatch.matchKind === 'federation_guardian' &&
                                ecashInspection.mintMatch.matchedFederation && (
                                  <span className="mono-micro" style={{ color: 'var(--olive)' }}>
                                    Same{' '}
                                    {ecashInspection.mintMatch.matchedFederation.threshold &&
                                    ecashInspection.mintMatch.matchedFederation.guardiansTotal
                                      ? `${ecashInspection.mintMatch.matchedFederation.threshold}-of-${ecashInspection.mintMatch.matchedFederation.guardiansTotal} `
                                      : ''}
                                    federation
                                    {ecashInspection.mintMatch.matchedGuardian
                                      ? ` · guardian "${ecashInspection.mintMatch.matchedGuardian.name}"`
                                      : ''}
                                  </span>
                                )}
                            </span>
                          </dd>
                        </div>
                        <div className="ledger-row">
                          <dt>MINT ID</dt>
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

                      {ecashInspection.mintMatch.status === 'mismatch' && (
                        <div className="callout callout-gold" role="alert">
                          <strong>UNRECOGNIZED MINT:</strong> Token federation ID{' '}
                          <code className="inline-code">
                            {truncateMiddle(ecashInspection.summary.fedId, 14, 10)}
                          </code>
                          {ecashInspection.summary.gatewayUrl ? (
                            <>
                              {' '}
                              (
                              <code className="inline-code">
                                {ecashInspection.summary.gatewayUrl}
                              </code>
                              )
                            </>
                          ) : null}{' '}
                          does not match the seller&apos;s accepted federation
                          {ecashInspection.mintMatch.expectedFederations.length === 1 &&
                          ecashInspection.mintMatch.expectedFederations[0]?.federationId ? (
                            <>
                              {' '}
                              (
                              <code className="inline-code">
                                {truncateMiddle(
                                  ecashInspection.mintMatch.expectedFederations[0].federationId,
                                  14,
                                  10,
                                )}
                              </code>
                              )
                            </>
                          ) : null}
                          . Confirm with the seller before sending.
                        </div>
                      )}

                      {ecashInspection.mintMatch.status === 'unverified' && (
                        <div className="callout callout-gold" role="alert">
                          <strong>MINT UNVERIFIED:</strong> Could not reach the seller&apos;s mint
                          to verify whether{' '}
                          <code className="inline-code">
                            {ecashInspection.summary.gatewayUrl ||
                              truncateMiddle(ecashInspection.summary.fedId, 14, 10)}
                          </code>{' '}
                          belongs to the same federation. Confirm the Mint ID with the seller before
                          sending.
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
                  placeholder="Optional note to seller"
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
                  ? 'SENDING ECASH TOKEN…'
                  : ecashInspection?.valid &&
                      (ecashInspection.amountShortfall > 0 ||
                        ecashInspection.mintMatch.status === 'mismatch' ||
                        ecashInspection.mintMatch.status === 'unverified')
                    ? 'SEND ENCRYPTED ECASH TOKEN ANYWAY →'
                    : 'SEND ENCRYPTED ECASH TOKEN →'}
              </button>
            </form>
          </section>
          )
        )}

        {order.status === 'accepted' && order.viewerRole === 'merchant' && (
          order.rail === 'xsl-l1' ? (
            <div className="order-chain-ledger" role="status">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.65rem',
                  flexWrap: 'wrap',
                }}
              >
                <span className="mono-label" style={{ color: 'var(--gold)' }}>
                  AWAITING BUYER ON-CHAIN PAYMENT
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  {expectedL1Address && (
                    <a
                      href={explorerAddressUrl(
                        expectedL1Address,
                        config.explorerUrl,
                        config.scrupleNetwork,
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-xs btn-subtle"
                    >
                      EXPLORER ↗
                    </a>
                  )}
                  {expectedL1Address && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={checkingAddress}
                      onClick={() => void handleCheckAddressOnChain()}
                    >
                      {checkingAddress ? 'CHECKING ON-CHAIN…' : 'CHECK ADDRESS FOR PAYMENT →'}
                    </button>
                  )}
                </div>
              </div>

              <p style={{ fontSize: '0.88rem', color: 'var(--ink-2)', margin: 0 }}>
                Your fresh per-order Scruple address has been sent privately to the buyer. Once they
                broadcast their on-chain transaction, their transaction ID will appear here for
                verification.
              </p>

              {expectedL1Address && (
                <div>
                  <div className="mono-micro muted" style={{ marginBottom: '0.3rem' }}>
                    PER-ORDER RECEIVE ADDRESS YOU PROVIDED
                  </div>
                  <div className="qr-uri-bar">
                    <code className="qr-uri-code" title={expectedL1Address}>
                      {expectedL1Address}
                    </code>
                    <button
                      type="button"
                      className="qr-copy-btn"
                      onClick={() => void flashCopy('merchantAddr', expectedL1Address)}
                    >
                      {copiedKey === 'merchantAddr' ? 'COPIED ✓' : 'COPY'}
                    </button>
                  </div>
                </div>
              )}

              {addressCheckError && (
                <div className="callout" role="alert" style={{ margin: 0 }}>
                  {addressCheckError}
                </div>
              )}

              {addressCheckResult && (
                <div className="panel" style={{ padding: '0.8rem 0.95rem' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.5rem',
                      flexWrap: 'wrap',
                      marginBottom: '0.5rem',
                    }}
                  >
                    <span className="mono-micro muted">READ-ONLY ADDRESS CHECK</span>
                    <span
                      className={`badge ${
                        (addressCheckResult.receivedGrains ?? 0) >= order.totalGrains
                          ? 'badge-olive'
                          : 'badge-gold'
                      }`}
                    >
                      RECEIVED: {formatPriceXsl(addressCheckResult.receivedGrains ?? 0)}
                    </span>
                  </div>

                  {addressCheckResult.recentTxs && addressCheckResult.recentTxs.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      {addressCheckResult.recentTxs.map((tx) => (
                        <div
                          key={tx.txid}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.5rem',
                            flexWrap: 'wrap',
                            padding: '0.45rem 0.6rem',
                            border: '1px solid var(--line)',
                            background: 'var(--paper-hi)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                            <code className="inline-code" title={tx.txid}>
                              {truncateMiddle(tx.txid, 12, 8)}
                            </code>
                            <strong className="mono-micro">{formatPriceXsl(tx.amountGrains)}</strong>
                            <span className={`badge ${tx.confirmations > 0 ? 'badge-olive' : 'badge-gold'}`}>
                              {tx.confirmations > 0
                                ? `${tx.confirmations} CONF`
                                : 'MEMPOOL (0 CONF)'}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-xs btn-olive"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void handleConfirmPayment({
                                txid: tx.txid,
                                confirmations: tx.confirmations,
                              })
                            }
                          >
                            CONFIRM THIS TX ✓
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="field-hint" style={{ margin: 0 }}>
                      No incoming transactions observed on this address yet.
                    </p>
                  )}
                </div>
              )}

              <div>
                <button
                  type="button"
                  className="btn btn-xs btn-subtle"
                  disabled={busyAction !== null}
                  onClick={() => void handleConfirmPayment()}
                >
                  {busyAction === 'confirm_payment'
                    ? 'CONFIRMING…'
                    : 'ALREADY RECEIVED IN WALLET? CONFIRM PAYMENT ✓'}
                </button>
              </div>
            </div>
          ) : (
            <div className="callout callout-gold" role="status">
              <div className="mono-label" style={{ color: 'var(--gold)', marginBottom: '0.25rem' }}>
                AWAITING BUYER ECASH PAYMENT
              </div>
              <p style={{ marginBottom: '0.65rem' }}>
                Your accepted eCash mint has been shared privately with the buyer. Once they send an
                eCash token, a scannable QR code and claim button will appear right here.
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
          )
        )}

        {/* ============================================================
            c. PAYMENT PROOF VERIFICATION & SELLER CONFIRMATION
           ============================================================ */}
        {showPaymentSection && (
          <section
            style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
            aria-label="Scruple payment"
          >
            {/* On-Chain XSL Payment Proof Card */}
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
                      SCRUPLE ON-CHAIN PAYMENT PROOF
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

                <div>
                  <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                    TRANSACTION ID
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
                </div>

                {expectedL1Address && (
                  <div>
                    <div className="mono-micro muted" style={{ marginBottom: '0.25rem' }}>
                      PER-ORDER RECEIVE ADDRESS
                    </div>
                    <div className="qr-uri-bar">
                      <code className="qr-uri-code" title={expectedL1Address}>
                        {expectedL1Address}
                      </code>
                      <button
                        type="button"
                        className="qr-copy-btn"
                        onClick={() => void flashCopy('proofAddr', expectedL1Address)}
                      >
                        {copiedKey === 'proofAddr' ? 'COPIED ✓' : 'COPY'}
                      </button>
                    </div>
                  </div>
                )}

                {chainError && (
                  <div className="callout" role="alert" style={{ margin: 0 }}>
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
                            {chainResult.blockHeight !== null
                              ? ` · BLOCK #${chainResult.blockHeight}`
                              : ''}
                          </span>
                        ) : (
                          <span className="badge badge-gold">
                            {chainResult.inMempool ? 'IN MEMPOOL (0 CONF)' : 'UNCONFIRMED (0 CONF)'}
                          </span>
                        )}

                        {chainResult.found &&
                          (chainResult.doubleSpendDetected ? (
                            <span className="badge badge-rust">DOUBLE-SPEND ALERT!</span>
                          ) : (
                            <span className="badge badge-olive">NO DOUBLE-SPEND ✓</span>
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
                          <div className="callout" role="alert" style={{ margin: 0 }}>
                            <strong>DOUBLE-SPEND PROOF DETECTED!</strong> A conflicting spend has
                            been observed for this transaction. Do not confirm payment or ship
                            until resolved on-chain.
                          </div>
                        )}

                        {chainOutputMatch &&
                          (chainOutputMatch.meetsTotal ? (
                            <div className="callout callout-olive" style={{ margin: 0 }}>
                              <strong>OUTPUT MATCHED ✓</strong> Found{' '}
                              {formatGrainsWithXsl(chainOutputMatch.matchedGrains)} paying seller
                              address{' '}
                              <code className="inline-code">
                                {truncateMiddle(chainOutputMatch.expectedAddress, 14, 10)}
                              </code>{' '}
                              (meets required {formatGrainsWithXsl(order.totalGrains)}).
                            </div>
                          ) : chainOutputMatch.matchedGrains > 0 ? (
                            <div className="callout callout-gold" style={{ margin: 0 }}>
                              <strong>PARTIAL OUTPUT MATCH:</strong> Found{' '}
                              {formatGrainsWithXsl(chainOutputMatch.matchedGrains)} to seller
                              address, short by{' '}
                              {formatGrainsWithXsl(chainOutputMatch.shortfallGrains)}.
                            </div>
                          ) : (
                            <div className="callout" role="alert" style={{ margin: 0 }}>
                              <strong>NO MATCHING OUTPUT:</strong> None of the{' '}
                              {chainResult.outputs.length} output(s) match the seller&apos;s
                              per-order address{' '}
                              <code className="inline-code">
                                {truncateMiddle(chainOutputMatch.expectedAddress, 14, 10)}
                              </code>
                              .
                            </div>
                          ))}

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
                      SCRUPLE ECASH PAYMENT (END-TO-END ENCRYPTED)
                    </div>
                    {order.paymentSentAt && (
                      <div className="mono-micro muted" style={{ marginTop: '0.18rem' }}>
                        DELIVERED {formatExactTimestamp(order.paymentSentAt)}
                      </div>
                    )}
                  </div>
                  {paidEcashSummary && (
                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      <span className="badge badge-olive">VALID ECASH TOKEN ✓</span>
                      {paidEcashSummary.isBearer ? (
                        <span className="badge badge-olive">CLAIMABLE ✓</span>
                      ) : (
                        <span className="badge badge-rust">LOCKED TOKEN</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Scannable Claim QR Code + Token Summary & 1-2-3 Claiming Steps */}
                <div className="ecash-claim-grid">
                  <QrCodeBox
                    value={order.paymentEcashToken}
                    size={204}
                    label={
                      order.viewerRole === 'merchant'
                        ? 'SCAN TO CLAIM ECASH'
                        : 'ECASH TOKEN QR'
                    }
                    copyText={order.paymentEcashToken}
                    copyLabel="COPY TOKEN"
                    caption="Scan with your Scruple eCash wallet or copy the scashA… token"
                  />

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', minWidth: 0 }}>
                    {paidEcashSummary && (
                      <>
                        <dl className="ledger-dl">
                          <div className="ledger-row">
                            <dt>TOKEN VALUE</dt>
                            <dd>
                              <strong>
                                {formatGrainsWithXsl(paidEcashSummary.totalAmountGrains)}
                              </strong>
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
                            <dt>MINT URL</dt>
                            <dd>
                              <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.15rem' }}>
                                <code className="inline-code">
                                  {paidEcashSummary.gatewayUrl || '(none)'}
                                </code>
                                {paidEcashMintMatch?.status === 'accepted' &&
                                  paidEcashMintMatch.matchKind === 'federation_guardian' &&
                                  paidEcashMintMatch.matchedFederation && (
                                    <span className="mono-micro" style={{ color: 'var(--olive)' }}>
                                      Same{' '}
                                      {paidEcashMintMatch.matchedFederation.threshold &&
                                      paidEcashMintMatch.matchedFederation.guardiansTotal
                                        ? `${paidEcashMintMatch.matchedFederation.threshold}-of-${paidEcashMintMatch.matchedFederation.guardiansTotal} `
                                        : ''}
                                      federation
                                      {paidEcashMintMatch.matchedGuardian
                                        ? ` · guardian "${paidEcashMintMatch.matchedGuardian.name}"`
                                        : ''}
                                    </span>
                                  )}
                              </span>
                            </dd>
                          </div>
                          <div className="ledger-row">
                            <dt>MINT ID</dt>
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
                          <div className="callout" role="alert" style={{ margin: 0 }}>
                            Token value is short by{' '}
                            {formatGrainsWithXsl(
                              order.totalGrains - paidEcashSummary.totalAmountGrains,
                            )}
                            .
                          </div>
                        )}

                        {paidEcashMintMatch?.status === 'mismatch' && (
                          <div className="callout callout-gold" role="alert" style={{ margin: 0 }}>
                            Token federation ID does not match the accepted mint federation
                            configured for this order.
                          </div>
                        )}

                        {paidEcashMintMatch?.status === 'unverified' && (
                          <div className="callout callout-gold" role="alert" style={{ margin: 0 }}>
                            Could not verify whether this token&apos;s mint belongs to the accepted
                            federation configured for this order.
                          </div>
                        )}
                      </>
                    )}

                    {/* Clear 1-2-3 Claiming Steps for Sellers */}
                    {order.viewerRole === 'merchant' && (
                      <div
                        className="panel"
                        style={{ padding: '0.78rem 0.9rem', background: 'var(--paper)' }}
                      >
                        <div className="mono-micro" style={{ color: 'var(--olive)', marginBottom: '0.5rem' }}>
                          HOW TO CLAIM YOUR ECASH (DIRECT TO YOUR WALLET)
                        </div>
                        <ol className="ecash-claim-steps">
                          <li>
                            <span className="ecash-claim-step-num" aria-hidden="true">
                              1
                            </span>
                            <span>
                              <strong>Scan the QR code</strong> with your Scruple eCash wallet, or
                              copy the <code className="inline-code">scashA…</code> token / CLI
                              command below.
                            </span>
                          </li>
                          <li>
                            <span className="ecash-claim-step-num" aria-hidden="true">
                              2
                            </span>
                            <span>
                              <strong>Claim into your wallet</strong> so the mint swaps the token
                              into fresh eCash notes only you control.
                            </span>
                          </li>
                          <li>
                            <span className="ecash-claim-step-num" aria-hidden="true">
                              3
                            </span>
                            <span>
                              <strong>Confirm payment below</strong> to move this order to
                              fulfillment.
                            </span>
                          </li>
                        </ol>
                      </div>
                    )}
                  </div>
                </div>

                {merchantEcashReceiveCmd && (
                  <div>
                    <div className="mono-micro muted" style={{ marginBottom: '0.35rem' }}>
                      {order.viewerRole === 'merchant'
                        ? 'OR CLAIM VIA SCRUPLE-CASH CLI'
                        : 'SELLER CLAIM COMMAND'}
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
                <span className="badge badge-olive">PAYMENT CONFIRMED BY SELLER ✓</span>
                <span className="mono-micro muted">
                  {formatExactTimestamp(order.paymentConfirmedAt)}
                  {order.paymentConfirmations !== null
                    ? ` · ${order.paymentConfirmations} CONF RECORDED`
                    : ''}
                </span>
              </div>
            )}

            {/* Seller Confirm Payment CTA */}
            {order.status === 'payment_sent' && order.viewerRole === 'merchant' && (
              <div className="order-payment-card">
                <div className="mono-label" style={{ color: 'var(--olive)' }}>
                  {order.rail === 'xsl-l1'
                    ? 'ACTION REQUIRED · CONFIRM ON-CHAIN PAYMENT'
                    : 'ACTION REQUIRED · CONFIRM ECASH CLAIMED'}
                </div>
                <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)' }}>
                  {order.rail === 'xsl-l1'
                    ? 'Verify the on-chain transaction above (confirming no double-spend alert and output match to your per-order address), then confirm payment so you can ship or deliver.'
                    : 'Once you have scanned or claimed the eCash token into your own wallet above, confirm payment so you can ship or deliver the order.'}
                </p>
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label htmlFor={`confirm-pay-note-${order.orderId}`} className="field-label">
                    CONFIRMATION NOTE (OPTIONAL)
                  </label>
                  <input
                    id={`confirm-pay-note-${order.orderId}`}
                    type="text"
                    className="input"
                    placeholder="e.g. Payment claimed, preparing shipment today"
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
                  {order.rail === 'xsl-l1'
                    ? 'ON-CHAIN PAYMENT SENT · AWAITING SELLER CONFIRMATION'
                    : 'ECASH SENT · AWAITING SELLER CONFIRMATION'}
                </div>
                {order.rail === 'xsl-l1'
                  ? 'Your transaction ID has been delivered privately. The seller will verify payment on-chain and move your order to fulfillment.'
                  : 'Your encrypted eCash token has been delivered privately. The seller will claim it into their wallet and move your order to fulfillment.'}
              </div>
            )}
          </section>
        )}

        {/* ============================================================
            d. SELLER FULFILLMENT (status === 'payment_confirmed', merchant)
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
                      placeholder="Summarize deliverables, access credentials, checksums, or next steps…"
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
            The seller confirmed receipt of your{' '}
            {order.rail === 'xsl-l1' ? 'on-chain payment' : 'eCash payment'}
            {order.paymentConfirmedAt ? ` on ${formatExactTimestamp(order.paymentConfirmedAt)}` : ''}.
            {order.listingType === 'physical'
              ? ' Tracking details will appear here once dispatched.'
              : ' Delivery links and handoff notes will appear here once completed.'}
          </div>
        )}

        {/* Fulfillment / Delivery Receipt */}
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
            e. BUYER COMPLETION, VERIFIED PURCHASE PROOF & REVIEW
           ============================================================ */}
        {order.status === 'fulfilled' && order.viewerRole === 'buyer' && (
          <section className="order-payment-card" aria-label="Confirm receipt">
            <div className="mono-label" style={{ color: 'var(--olive)' }}>
              ACTION REQUIRED · CONFIRM RECEIPT &amp; COMPLETE ORDER
            </div>
            <p style={{ fontSize: '0.9rem', color: 'var(--ink-2)' }}>
              Once you have received and inspected your{' '}
              {order.listingType === 'physical' ? 'shipment' : 'deliverables'}, mark the order
              complete to unlock Verified Purchase proofs and reviews.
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
            Once the buyer confirms receipt, both parties can confirm the completed order to unlock
            Verified Purchase badges.
          </div>
        )}

        {order.status === 'completed' && (
          <section className="receipt" aria-label="Verified purchase proof and review">
            {mutuallyVerified && <span className="stamp stamp-olive">VERIFIED PURCHASE ✓</span>}
            <div className="receipt-header">VERIFIED PURCHASE PROOF &amp; REPUTATION</div>

            <div className="callout callout-olive" style={{ marginBottom: '0.95rem', fontSize: '0.88rem' }}>
              Confirming a completed order publishes <strong>ZERO amounts</strong>,{' '}
              <strong>ZERO Scruple addresses</strong>, <strong>ZERO transaction IDs</strong>,{' '}
              <strong>ZERO eCash tokens</strong>, and <strong>ZERO shipping or brief data</strong> —
              only the order reference. When both buyer and seller confirm, this order unlocks the{' '}
              <strong>VERIFIED PURCHASE ✓</strong> badge.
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
                <span className="badge badge-olive">YOUR CONFIRMATION PUBLISHED ✓</span>
              ) : (
                <span className="badge badge-neutral">YOUR CONFIRMATION: PENDING</span>
              )}
              {peerReceiptPublished ? (
                <span className="badge badge-olive">COUNTERPARTY CONFIRMED ✓</span>
              ) : (
                <span className="badge badge-gold">AWAITING COUNTERPARTY CONFIRMATION</span>
              )}
              {mutuallyVerified && <span className="badge badge-olive">VERIFIED PURCHASE ✓</span>}
              {alreadyReviewed && <span className="badge badge-olive">REVIEW PUBLISHED ✓</span>}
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
                    ? 'PUBLISHING PROOF…'
                    : 'CONFIRM COMPLETED ORDER →'}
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
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                flexWrap: 'wrap',
              }}
            >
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
            <span className="mono-label">ORDER TIMELINE</span>
            <span className="badge badge-neutral">
              {order.timeline.length} {order.timeline.length === 1 ? 'STEP' : 'STEPS'} · ENCRYPTED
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
                      <span className="badge badge-neutral">{stepTypeLabel(entry.payload)}</span>
                      <span className="mono-micro" style={{ color: 'var(--ink-2)' }}>
                        {isMine ? 'YOU' : senderName} ({entry.senderRole === 'merchant' ? 'SELLER' : 'BUYER'})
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
                        {entry.payload.rail === 'xsl-l1' ? 'On-Chain Scruple (XSL)' : 'Scruple eCash'}.
                      </span>
                    )}
                    {entry.payload.type === 'order_accepted' && (
                      <div>
                        <span>Order accepted by seller.</span>
                        {entry.payload.paymentAddress && (
                          <div className="mono-micro" style={{ marginTop: '0.2rem' }} title={entry.payload.paymentAddress}>
                            RECEIVE ADDRESS: {truncateMiddle(entry.payload.paymentAddress, 18, 10)}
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
                          <div className="mono-micro" title={entry.payload.txid}>
                            ON-CHAIN TXID: {truncateMiddle(entry.payload.txid, 18, 10)}
                          </div>
                        )}
                        {entry.payload.ecashToken && (
                          <div className="mono-micro">
                            ECASH TOKEN SENT ({truncateMiddle(entry.payload.ecashToken, 16, 8)})
                          </div>
                        )}
                        {entry.payload.note && (
                          <div style={{ marginTop: '0.25rem' }}>{entry.payload.note}</div>
                        )}
                      </div>
                    )}
                    {entry.payload.type === 'payment_confirmed' && (
                      <span>
                        Seller confirmed{' '}
                        {(entry.payload.rail ?? order.rail) === 'xsl-l1'
                          ? 'on-chain payment'
                          : 'eCash payment'}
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
                  POST PRIVATE ORDER NOTE (END-TO-END ENCRYPTED)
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
