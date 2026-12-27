import React, { useState } from 'react';
import type { MarketplaceListing } from '@scruple-marketplace/shared';
import { AuthModal } from './components/AuthModal';
import { EmptyState } from './components/EmptyState';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { OrderCheckoutModal } from './components/OrderCheckoutModal';
import { ReviewModal } from './components/ReviewModal';
import { ordersPath, useRoute } from './lib/routes';
import { usePageSeo } from './lib/seo';
import { AdminPage } from './pages/AdminPage';
import { BrowsePage } from './pages/BrowsePage';
import { ListingDetailPage } from './pages/ListingDetailPage';
import { MerchantDashboardPage } from './pages/MerchantDashboardPage';
import { MerchantPage } from './pages/MerchantPage';
import { MessagesPage } from './pages/MessagesPage';
import { OrdersPage, type LeaveReviewParams } from './pages/OrdersPage';
import { AuthProvider } from './state/AuthContext';
import { MarketplaceProvider } from './state/MarketplaceContext';
import { ThemeProvider } from './state/ThemeContext';

const NotFoundPage: React.FC<{
  path: string;
  onNavigate: (path: string) => void;
}> = ({ path, onNavigate }) => {
  usePageSeo({
    title: 'Page Not Found — Scruple Marketplace',
    description: 'The page you requested could not be found on Scruple Marketplace.',
    canonicalPath: path,
    robots: 'noindex, nofollow',
    jsonLd: null,
  });

  return (
    <section className="page-section">
      <div className="container">
        <EmptyState
          headingAs="h1"
          eyebrow="404 · PAGE NOT FOUND"
          title="Page not found"
          description={`No marketplace page matches "${path}".`}
          actionLabel="RETURN TO CATALOG →"
          onAction={() => onNavigate('/')}
        />
      </div>
    </section>
  );
};

const MarketplaceShell: React.FC = () => {
  const { route, pathname, navigate } = useRoute();
  const [checkoutListing, setCheckoutListing] = useState<MarketplaceListing | null>(null);
  const [reviewRequest, setReviewRequest] = useState<LeaveReviewParams | null>(null);

  const renderPage = () => {
    switch (route.name) {
      case 'browse':
        return <BrowsePage onNavigate={navigate} />;
      case 'listing':
        return (
          <ListingDetailPage
            pubkey={route.pubkey}
            slug={route.slug}
            onNavigate={navigate}
            onStartCheckout={(listing) => setCheckoutListing(listing)}
          />
        );
      case 'merchant':
        return <MerchantPage pubkey={route.pubkey} onNavigate={navigate} />;
      case 'sell':
        return <MerchantDashboardPage onNavigate={navigate} />;
      case 'orders':
        return (
          <OrdersPage
            selectedOrderId={route.orderId}
            onNavigate={navigate}
            onLeaveReview={(params) => setReviewRequest(params)}
          />
        );
      case 'messages':
        return (
          <MessagesPage
            selectedPeerPubkey={route.peerPubkey}
            onNavigate={navigate}
          />
        );
      case 'admin':
        return <AdminPage onNavigate={navigate} />;
      case 'not_found':
        return <NotFoundPage path={route.path} onNavigate={navigate} />;
    }
  };

  return (
    <div className="app-shell">
      <Header currentPath={pathname} onNavigate={navigate} />
      <main id="main-content" className="app-main">
        {renderPage()}
      </main>
      <Footer onNavigate={navigate} />
      <AuthModal />
      <OrderCheckoutModal
        listing={checkoutListing}
        open={checkoutListing !== null}
        onClose={() => setCheckoutListing(null)}
        onOrderCreated={(orderId) => {
          setCheckoutListing(null);
          navigate(ordersPath(orderId));
        }}
      />
      {reviewRequest && (
        <ReviewModal
          open={true}
          onClose={() => setReviewRequest(null)}
          merchantPubkey={reviewRequest.merchantPubkey}
          listingAddress={reviewRequest.listingAddress}
          listingTitle={reviewRequest.listingTitle}
          orderId={reviewRequest.orderId}
          defaultListingType={reviewRequest.listingType}
        />
      )}
    </div>
  );
};

export const App: React.FC = () => (
  <ThemeProvider>
    <AuthProvider>
      <MarketplaceProvider>
        <MarketplaceShell />
      </MarketplaceProvider>
    </AuthProvider>
  </ThemeProvider>
);
