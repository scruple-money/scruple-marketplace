import React from 'react';
import { adminPath, messagesPath, ordersPath, sellPath } from '../lib/routes';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { ScrupleMedallion } from './BrandMark';

export interface FooterProps {
  onNavigate: (path: string) => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  const { isAdmin, httpSession } = useAuth();
  const { config } = useMarketplace();
  const explorerUrl = config.explorerUrl?.trim() || 'https://explorer.scruple.money';
  const showAdminLink =
    isAdmin ||
    ((httpSession?.devMode ?? config.devMode) &&
      !(httpSession?.adminConfigured ?? Boolean(config.adminConfigured)));

  const navClick = (e: React.MouseEvent, path: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  };

  return (
    <footer className="site-footer">
      <div className="container footer-inner">
        <div className="footer-brand">
          <ScrupleMedallion size={26} />
          <div>
            <div className="footer-title">Scruple Marketplace</div>
            <div className="footer-meta">
              NON-CUSTODIAL NOSTR COMMERCE · L1 XSL (℈) &amp; SIP-0002 ECASH · NIP-59 ENCRYPTED ORDERS · ZERO ESCROW
            </div>
          </div>
        </div>

        <div className="footer-links">
          <a href="/" onClick={(e) => navClick(e, '/')}>
            BROWSE
          </a>
          <a href={sellPath()} onClick={(e) => navClick(e, sellPath())}>
            SELL
          </a>
          <a href={ordersPath()} onClick={(e) => navClick(e, ordersPath())}>
            ORDERS
          </a>
          <a href={messagesPath()} onClick={(e) => navClick(e, messagesPath())}>
            MESSAGES
          </a>
          {showAdminLink && (
            <a href={adminPath()} onClick={(e) => navClick(e, adminPath())}>
              ADMIN
            </a>
          )}
          <a href="https://scruple.money" target="_blank" rel="noopener noreferrer">
            SCRUPLE.MONEY ↗
          </a>
          <a href="https://talk.scruple.money" target="_blank" rel="noopener noreferrer">
            TALK ↗
          </a>
          <a href={explorerUrl} target="_blank" rel="noopener noreferrer">
            EXPLORER ↗
          </a>
        </div>
      </div>
    </footer>
  );
};
