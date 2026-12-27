import React, { useEffect, useRef, useState } from 'react';
import { truncateNpub } from '@scruple-marketplace/shared';
import { copyToClipboard } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { adminPath, merchantPath, messagesPath, ordersPath, sellPath } from '../lib/routes';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { THEME_INFO, useTheme } from '../state/ThemeContext';
import { useProfile } from '../state/useProfile';
import { Avatar } from './Avatar';
import { BrandMark } from './BrandMark';
import { ThemeIcon, ThemeToggle } from './ThemeToggle';

export interface HeaderProps {
  currentPath: string;
  onNavigate: (path: string) => void;
}

export const Header: React.FC<HeaderProps> = ({ currentPath, onNavigate }) => {
  const { pubkey, npub, mode, isAdmin, httpSession, openAuthModal, signOut, exportLocalNsec } =
    useAuth();
  const {
    config,
    relayState,
    pendingOrderActionCount,
    unreadDmCount,
    adminPendingCount,
    reconnectRelay,
  } = useMarketplace();
  const { nextTheme, cycleTheme } = useTheme();
  const profile = useProfile(pubkey);

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [copiedNpub, setCopiedNpub] = useState(false);
  const [copiedNsec, setCopiedNsec] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!dropdownOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDropdownOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [dropdownOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const navClick = (e: React.MouseEvent, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    setMobileOpen(false);
    setDropdownOpen(false);
    onNavigate(path);
  };

  const handleCopyNpub = async () => {
    if (!npub) return;
    if (await copyToClipboard(npub)) {
      setCopiedNpub(true);
      setTimeout(() => setCopiedNpub(false), 1600);
    }
  };

  const handleCopyNsec = async () => {
    const nsec = exportLocalNsec();
    if (!nsec) return;
    if (await copyToClipboard(nsec)) {
      setCopiedNsec(true);
      setTimeout(() => setCopiedNsec(false), 2000);
    }
  };

  const isLoggedIn = Boolean(pubkey && npub);
  const displayName = pubkey ? getDisplayName(pubkey, profile) : '';
  const devMode = httpSession?.devMode ?? config.devMode;
  const adminConfigured = httpSession?.adminConfigured ?? Boolean(config.adminConfigured);
  const showAdminNav = isAdmin || (devMode && !adminConfigured);
  const hasMenuBadges =
    (isLoggedIn && (pendingOrderActionCount > 0 || unreadDmCount > 0)) ||
    (showAdminNav && adminPendingCount > 0);

  const isBrowseActive =
    currentPath === '/' ||
    currentPath.startsWith('/listing/') ||
    currentPath.startsWith('/merchant/');
  const isSellActive = currentPath === '/sell';
  const isOrdersActive = currentPath === '/orders' || currentPath.startsWith('/orders/');
  const isMessagesActive = currentPath === '/messages' || currentPath.startsWith('/messages/');
  const isAdminActive = currentPath === '/admin' || currentPath.startsWith('/admin/');

  const modeLabel =
    mode === 'bunker' ? 'REMOTE SIGNER' : mode === 'local' ? 'QUICK ACCOUNT' : 'BROWSER EXT';

  const connectionLabel =
    relayState.state === 'authenticated' || relayState.state === 'connected'
      ? 'LIVE'
      : relayState.state === 'connecting' || relayState.state === 'authenticating'
        ? 'CONNECTING…'
        : 'OFFLINE';

  const relayDotClass =
    relayState.state === 'authenticated' || relayState.state === 'connected'
      ? 'status-dot-olive'
      : relayState.state === 'error'
        ? 'status-dot-rust'
        : 'status-dot-gold status-dot-pulse';

  return (
    <>
      <header className="site-header">
        <div className="container header-inner">
          <BrandMark onNavigate={onNavigate} />

          <nav className="primary-nav" aria-label="Primary navigation">
            <a
              href="/"
              className={`nav-link ${isBrowseActive ? 'active' : ''}`}
              onClick={(e) => navClick(e, '/')}
            >
              BROWSE
            </a>
            <a
              href={sellPath()}
              className={`nav-link ${isSellActive ? 'active' : ''}`}
              onClick={(e) => navClick(e, sellPath())}
            >
              SELL
            </a>
            <a
              href={ordersPath()}
              className={`nav-link ${isOrdersActive ? 'active' : ''}`}
              onClick={(e) => navClick(e, ordersPath())}
            >
              ORDERS
              {isLoggedIn && pendingOrderActionCount > 0 && (
                <span
                  className="nav-badge-count"
                  aria-label={`${pendingOrderActionCount} orders needing attention`}
                >
                  {pendingOrderActionCount}
                </span>
              )}
            </a>
            <a
              href={messagesPath()}
              className={`nav-link ${isMessagesActive ? 'active' : ''}`}
              onClick={(e) => navClick(e, messagesPath())}
            >
              MESSAGES
              {isLoggedIn && unreadDmCount > 0 && (
                <span
                  className="nav-badge-count"
                  aria-label={`${unreadDmCount} unread messages`}
                >
                  {unreadDmCount}
                </span>
              )}
            </a>
            {showAdminNav && (
              <a
                href={adminPath()}
                className={`nav-link ${isAdminActive ? 'active' : ''}`}
                data-testid="nav-admin-link"
                onClick={(e) => navClick(e, adminPath())}
              >
                ADMIN
                {adminPendingCount > 0 && (
                  <span
                    className="nav-badge-count"
                    aria-label={`${adminPendingCount} items pending moderation`}
                  >
                    {adminPendingCount}
                  </span>
                )}
              </a>
            )}
          </nav>

          <div className="header-actions">
            <ThemeToggle />

            {!isLoggedIn ? (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                data-testid="header-signin-btn"
                onClick={openAuthModal}
              >
                SIGN IN
              </button>
            ) : (
              <div className="profile-menu-wrap" ref={menuRef}>
                <button
                  type="button"
                  className="profile-pill"
                  aria-expanded={dropdownOpen}
                  aria-label={`${displayName} account menu`}
                  onClick={() => {
                    setMobileOpen(false);
                    setDropdownOpen((o) => !o);
                  }}
                >
                  <Avatar pubkey={pubkey!} profile={profile} size={22} />
                  <span className="profile-pill-name">{displayName}</span>
                  <span className={`status-dot ${relayDotClass}`} aria-hidden="true" />
                </button>

                {dropdownOpen && (
                  <div className="profile-dropdown" role="menu">
                    <div className="profile-dropdown-head">
                      <div style={{ fontWeight: 600, fontSize: '0.96rem', color: 'var(--ink)' }}>
                        {displayName}
                      </div>
                      {profile?.nip05 && (
                        <div className="mono-micro" style={{ color: 'var(--olive)', marginTop: '0.15rem' }}>
                          ✓ {profile.nip05}
                        </div>
                      )}
                      <div className="profile-dropdown-npub">{truncateNpub(npub!, 16, 10)}</div>
                      <div style={{ marginTop: '0.45rem', display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <span className="badge badge-neutral">{modeLabel}</span>
                        <span
                          className={`badge ${
                            relayState.authenticated || relayState.state === 'connected'
                              ? 'badge-olive'
                              : 'badge-gold'
                          }`}
                        >
                          {connectionLabel}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="profile-dropdown-item"
                      onClick={() => {
                        setDropdownOpen(false);
                        onNavigate(merchantPath(pubkey!));
                      }}
                    >
                      <span>MY STOREFRONT</span>
                      <span>→</span>
                    </button>
                    <button
                      type="button"
                      className="profile-dropdown-item"
                      onClick={() => {
                        setDropdownOpen(false);
                        onNavigate(sellPath());
                      }}
                    >
                      <span>MERCHANT DASHBOARD</span>
                      <span>→</span>
                    </button>
                    <button
                      type="button"
                      className="profile-dropdown-item"
                      onClick={() => {
                        setDropdownOpen(false);
                        onNavigate(ordersPath());
                      }}
                    >
                      <span>YOUR ORDERS</span>
                      <span>→</span>
                    </button>
                    {showAdminNav && (
                      <button
                        type="button"
                        className="profile-dropdown-item"
                        onClick={() => {
                          setDropdownOpen(false);
                          onNavigate(adminPath());
                        }}
                      >
                        <span>
                          ADMIN CONSOLE
                          {adminPendingCount > 0 ? ` (${adminPendingCount})` : ''}
                        </span>
                        <span>→</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="profile-dropdown-item"
                      onClick={() => void handleCopyNpub()}
                    >
                      <span>{copiedNpub ? 'COPIED ID ✓' : 'COPY ACCOUNT ID'}</span>
                      <span>⎘</span>
                    </button>
                    {mode === 'local' && (
                      <button
                        type="button"
                        className="profile-dropdown-item"
                        onClick={() => void handleCopyNsec()}
                      >
                        <span>{copiedNsec ? 'COPIED KEY ✓' : 'EXPORT ACCOUNT KEY'}</span>
                        <span>🔑</span>
                      </button>
                    )}
                    {!relayState.authenticated && (
                      <button
                        type="button"
                        className="profile-dropdown-item"
                        onClick={() => {
                          setDropdownOpen(false);
                          reconnectRelay();
                        }}
                      >
                        <span>RECONNECT</span>
                        <span>↻</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="profile-dropdown-item"
                      onClick={(e) => cycleTheme(e.currentTarget)}
                    >
                      <span>SWITCH TO {THEME_INFO[nextTheme].name.toUpperCase()}</span>
                      <span className="theme-dropdown-icon">
                        <ThemeIcon target={nextTheme} size={15} />
                      </span>
                    </button>
                    <button
                      type="button"
                      className="profile-dropdown-item"
                      onClick={() => {
                        setDropdownOpen(false);
                        void signOut();
                      }}
                    >
                      <span>SIGN OUT</span>
                      <span>×</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              className="menu-toggle"
              aria-expanded={mobileOpen}
              aria-label="Toggle navigation menu"
              onClick={() => {
                setDropdownOpen(false);
                setMobileOpen((o) => !o);
              }}
            >
              <span>MENU</span>
              <span className="menu-icon" aria-hidden="true">
                <span />
                <span />
              </span>
              {!mobileOpen && hasMenuBadges && (
                <span className="menu-toggle-dot" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div className="mobile-drawer" data-testid="mobile-drawer">
            <div className="mobile-nav-list">
              <a href="/" className="mobile-nav-link" onClick={(e) => navClick(e, '/')}>
                <span className="idx">01</span>
                <span className="label">Browse Catalog</span>
              </a>
              <a href={sellPath()} className="mobile-nav-link" onClick={(e) => navClick(e, sellPath())}>
                <span className="idx">02</span>
                <span className="label">Sell &amp; Storefront</span>
              </a>
              <a href={ordersPath()} className="mobile-nav-link" onClick={(e) => navClick(e, ordersPath())}>
                <span className="idx">03</span>
                <span className="label">
                  Orders
                  {isLoggedIn && pendingOrderActionCount > 0 && (
                    <span className="nav-badge-count">{pendingOrderActionCount}</span>
                  )}
                </span>
              </a>
              <a href={messagesPath()} className="mobile-nav-link" onClick={(e) => navClick(e, messagesPath())}>
                <span className="idx">04</span>
                <span className="label">
                  Messages
                  {isLoggedIn && unreadDmCount > 0 && (
                    <span className="nav-badge-count">{unreadDmCount}</span>
                  )}
                </span>
              </a>
              {showAdminNav && (
                <a href={adminPath()} className="mobile-nav-link" onClick={(e) => navClick(e, adminPath())}>
                  <span className="idx">05</span>
                  <span className="label">
                    Admin Console
                    {adminPendingCount > 0 && (
                      <span className="nav-badge-count">{adminPendingCount}</span>
                    )}
                  </span>
                </a>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {isLoggedIn ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ width: '100%' }}
                  onClick={() => {
                    setMobileOpen(false);
                    void signOut();
                  }}
                >
                  SIGN OUT / SWITCH ACCOUNT
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ width: '100%' }}
                  onClick={() => {
                    setMobileOpen(false);
                    openAuthModal();
                  }}
                >
                  SIGN IN →
                </button>
              )}
            </div>
          </div>
        )}
      </header>
      {mobileOpen && (
        <div
          className="mobile-drawer-backdrop"
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
        />
      )}
    </>
  );
};
