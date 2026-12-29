import React, { useEffect, useMemo, useState } from 'react';
import type { DerivedOrder, OrderAction } from '@scruple-marketplace/shared';
import { Avatar } from '../components/Avatar';
import { EmptyState } from '../components/EmptyState';
import { OrderWorkbench, type LeaveReviewParams } from '../components/OrderWorkbench';
import { RailBadges } from '../components/RailBadges';
import { ScrupleAmount } from '../components/ScrupleAmount';
import { StatusBadge } from '../components/StatusBadge';
import { formatRelativeTime } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { ordersPath } from '../lib/routes';
import { SITE_NAME, usePageSeo } from '../lib/seo';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useHydrateProfiles } from '../state/useProfile';

export type { LeaveReviewParams };

export interface OrdersPageProps {
  selectedOrderId?: string;
  onNavigate: (path: string) => void;
  onLeaveReview: (params: LeaveReviewParams) => void;
}

type OrderFilterTab = 'all' | 'buying' | 'selling' | 'action_needed';

const PRIMARY_ACTION_LABELS: Partial<Record<OrderAction, string>> = {
  accept: 'ACCEPT ORDER',
  send_payment: 'PAY NOW',
  confirm_payment: 'CONFIRM PAYMENT',
  fulfill: 'SHIP / DELIVER',
  complete: 'CONFIRM RECEIPT',
};

function getPrimaryActionLabel(order: DerivedOrder): string | null {
  for (const action of order.allowedActions) {
    if (action === 'accept' && order.rail === 'xsl-l1') {
      return 'SEND ADDRESS';
    }
    const label = PRIMARY_ACTION_LABELS[action];
    if (label) return label;
  }
  return null;
}

export const OrdersPage: React.FC<OrdersPageProps> = ({
  selectedOrderId,
  onNavigate,
  onLeaveReview,
}) => {
  const { signer, pubkey, supportsNip44, openAuthModal } = useAuth();
  const {
    orders,
    privateLoaded,
    getProfile,
    isOrderVerified,
    markOrderRead,
  } = useMarketplace();

  const [filterTab, setFilterTab] = useState<OrderFilterTab>('all');

  const counterpartyPubkeys = useMemo(() => {
    const set = new Set<string>();
    for (const o of orders) {
      if (o.counterpartyPubkey) set.add(o.counterpartyPubkey);
    }
    return Array.from(set);
  }, [orders]);
  useHydrateProfiles(counterpartyPubkeys);

  const counts = useMemo(() => {
    let buying = 0;
    let selling = 0;
    let actionNeeded = 0;
    let verified = 0;
    for (const o of orders) {
      if (o.viewerRole === 'buyer') buying += 1;
      if (o.viewerRole === 'merchant') selling += 1;
      if (getPrimaryActionLabel(o) !== null) actionNeeded += 1;
      if (isOrderVerified(o.orderId, o.listingAddress)) verified += 1;
    }
    return { all: orders.length, buying, selling, actionNeeded, verified };
  }, [orders, isOrderVerified]);

  const filteredOrders = useMemo(() => {
    switch (filterTab) {
      case 'buying':
        return orders.filter((o) => o.viewerRole === 'buyer');
      case 'selling':
        return orders.filter((o) => o.viewerRole === 'merchant');
      case 'action_needed':
        return orders.filter((o) => getPrimaryActionLabel(o) !== null);
      default:
        return orders;
    }
  }, [orders, filterTab]);

  const activeOrder = useMemo(() => {
    if (selectedOrderId) {
      const exact = orders.find((o) => o.orderId === selectedOrderId);
      if (exact) return exact;
    }
    return filteredOrders[0] ?? null;
  }, [selectedOrderId, orders, filteredOrders]);

  // Mark active order as read whenever viewed or updated
  useEffect(() => {
    if (activeOrder) {
      markOrderRead(activeOrder.orderId);
    }
  }, [activeOrder?.orderId, activeOrder?.updatedAt, markOrderRead]);

  usePageSeo({
    title:
      selectedOrderId && activeOrder
        ? `Order: ${activeOrder.listingTitle} — ${SITE_NAME}`
        : `Your Orders — ${SITE_NAME}`,
    description: 'View and manage your private Scruple Marketplace orders, payments, and deliveries.',
    canonicalPath: selectedOrderId ? ordersPath(selectedOrderId) : ordersPath(),
    robots: 'noindex, nofollow',
    jsonLd: null,
  });

  // Auth / Encryption Guard
  if (!pubkey || !signer || !supportsNip44) {
    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            headingAs="h1"
            eyebrow="05 / YOUR ORDERS"
            title="Sign in to view your orders"
            description={
              !pubkey
                ? 'Your orders, shipping addresses, and Scruple payment details are end-to-end encrypted. Sign in to view and manage your purchases and sales.'
                : 'Your active account signer does not support end-to-end encryption. Switch to a supported browser extension, remote signer, or Quick Account to view your private orders.'
            }
            actionLabel={pubkey ? 'SWITCH ACCOUNT →' : 'SIGN IN →'}
            onAction={openAuthModal}
          />
        </div>
      </section>
    );
  }

  return (
    <section className="page-section">
      <div className="container">
        {/* Masthead */}
        <header className="sell-dashboard-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: '0.45rem' }}>
              05 / YOUR ORDERS
            </div>
            <h1
              className="display"
              style={{ fontSize: 'clamp(2rem, 4vw, 3rem)', color: 'var(--ink)' }}
            >
              Your <em>Orders</em>
            </h1>
            <p className="muted" style={{ marginTop: '0.45rem', maxWidth: '62ch' }}>
              Every order step is end-to-end encrypted between buyer and seller. Pay directly with
              Scruple eCash or on-chain XSL (with fresh per-order receiving addresses).
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span className="badge badge-olive">END-TO-END ENCRYPTED</span>
            {counts.actionNeeded > 0 && (
              <span className="badge badge-rust">{counts.actionNeeded} ACTION NEEDED</span>
            )}
            {counts.verified > 0 && (
              <span className="badge badge-olive">{counts.verified} VERIFIED</span>
            )}
          </div>
        </header>

        {/* Role & Action Filter Tabs */}
        <div className="panel" style={{ marginBottom: '1.25rem' }}>
          <div className="segmented-tabs" role="tablist" aria-label="Filter orders">
            <button
              type="button"
              role="tab"
              aria-selected={filterTab === 'all'}
              className={`segmented-tab ${filterTab === 'all' ? 'active' : ''}`}
              onClick={() => setFilterTab('all')}
            >
              ALL
              <span className="badge badge-neutral">{counts.all}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterTab === 'buying'}
              className={`segmented-tab ${filterTab === 'buying' ? 'active' : ''}`}
              onClick={() => setFilterTab('buying')}
            >
              BUYING
              <span className="badge badge-neutral">{counts.buying}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterTab === 'selling'}
              className={`segmented-tab ${filterTab === 'selling' ? 'active' : ''}`}
              onClick={() => setFilterTab('selling')}
            >
              SELLING
              <span className="badge badge-neutral">{counts.selling}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterTab === 'action_needed'}
              className={`segmented-tab ${filterTab === 'action_needed' ? 'active' : ''}`}
              onClick={() => setFilterTab('action_needed')}
            >
              ACTION NEEDED
              {counts.actionNeeded > 0 && (
                <span className="badge badge-rust">{counts.actionNeeded}</span>
              )}
            </button>
          </div>
        </div>

        {/* Empty / Loading States */}
        {!privateLoaded && orders.length === 0 ? (
          <EmptyState
            eyebrow="LOADING ORDERS"
            title="Loading your encrypted orders…"
            description="Decrypting your private order history on this device."
          />
        ) : orders.length === 0 ? (
          <EmptyState
            eyebrow="NO ORDERS YET"
            title="You have no orders yet"
            description="Place a private order on any product or fixed-price service, or list your own items to start receiving direct Scruple payments."
            actionLabel="BROWSE MARKETPLACE →"
            onAction={() => onNavigate('/')}
          />
        ) : (
          <div className="orders-layout">
            {/* Left Orders List */}
            <aside className="orders-list" aria-label="Order list">
              {filteredOrders.length === 0 ? (
                <div style={{ padding: '1.5rem 1rem', textAlign: 'center' }}>
                  <div className="mono-label muted">NO MATCHING ORDERS</div>
                  <p className="field-hint" style={{ marginTop: '0.35rem' }}>
                    Switch filter tabs above to view your other orders.
                  </p>
                </div>
              ) : (
                filteredOrders.map((order) => {
                  const actionPrompt = getPrimaryActionLabel(order);
                  const isActive = activeOrder?.orderId === order.orderId;
                  const peerProfile = order.counterpartyPubkey
                    ? getProfile(order.counterpartyPubkey)
                    : null;
                  const peerName = order.counterpartyPubkey
                    ? getDisplayName(order.counterpartyPubkey, peerProfile)
                    : 'Counterparty';
                  const verified = isOrderVerified(order.orderId, order.listingAddress);

                  return (
                    <button
                      key={order.orderId}
                      type="button"
                      className={`order-row-card${actionPrompt ? ' needs-action' : ''}${isActive ? ' active' : ''}`}
                      onClick={() => {
                        markOrderRead(order.orderId);
                        onNavigate(ordersPath(order.orderId));
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.45rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <span className="badge badge-neutral">
                            {order.viewerRole === 'merchant' ? 'SELL' : 'BUY'}
                          </span>
                          <StatusBadge status={order.status} />
                        </div>
                        <span className="mono-micro muted">
                          {formatRelativeTime(order.updatedAt)}
                        </span>
                      </div>

                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: '0.96rem',
                          color: 'var(--ink)',
                          lineHeight: 1.25,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                        }}
                      >
                        {order.listingTitle}
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                        }}
                      >
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.4rem',
                            minWidth: 0,
                            fontSize: '0.82rem',
                            color: 'var(--ink-2)',
                          }}
                        >
                          {order.counterpartyPubkey && (
                            <Avatar
                              pubkey={order.counterpartyPubkey}
                              profile={peerProfile}
                              size={20}
                            />
                          )}
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {peerName}
                          </span>
                        </span>
                        <span className="mono-micro muted">{order.orderId}</span>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                          flexWrap: 'wrap',
                          paddingTop: '0.35rem',
                          borderTop: '1px dashed var(--line)',
                        }}
                      >
                        <ScrupleAmount grains={order.totalGrains} size="sm" />
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <RailBadges rails={[order.rail]} compact />
                          {actionPrompt && (
                            <span className="badge badge-rust">{actionPrompt}</span>
                          )}
                          {verified && <span className="badge badge-olive">VERIFIED ✓</span>}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </aside>

            {/* Right Active Order Workbench */}
            <div style={{ minWidth: 0 }}>
              {activeOrder ? (
                <OrderWorkbench
                  order={activeOrder}
                  onNavigate={onNavigate}
                  onLeaveReview={onLeaveReview}
                />
              ) : (
                <EmptyState
                  eyebrow="ORDER NOT FOUND"
                  title={
                    selectedOrderId
                      ? `Order ${selectedOrderId} was not found`
                      : 'Select an order to inspect'
                  }
                  description="Choose an order from the list on the left to review payment details, delivery status, and private notes."
                />
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
