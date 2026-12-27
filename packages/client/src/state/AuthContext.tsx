import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { pubkeyToNpub, type ModerationPolicy } from '@scruple-marketplace/shared';
import {
  buildNip98VerifyTemplate,
  claimDevAdminSession,
  fetchAuthSession,
  logoutAuthSession,
  requestAuthChallenge,
  verifyAuthChallenge,
  type HttpSessionResponse,
} from '../lib/api-client';
import {
  clearSignerSession,
  isNip07Available,
  loadSignerSession,
  LocalKeySigner,
  Nip07Signer,
  Nip46BunkerSigner,
  saveSignerSession,
  type NostrSigner,
  type SignerMode,
} from '../lib/signer';
import { profilePool } from '../lib/profile-pool';

export interface AuthContextValue {
  signer: NostrSigner | null;
  pubkey: string | null;
  npub: string | null;
  mode: SignerMode | null;
  supportsNip44: boolean;
  nip07Detected: boolean;
  connecting: boolean;
  statusMessage: string | null;
  bunkerAuthUrl: string | null;
  error: string | null;
  authModalOpen: boolean;
  httpSession: HttpSessionResponse | null;
  httpSessionVerifiedForActivePubkey: boolean;
  isAdmin: boolean;
  sessionLoading: boolean;
  sessionError: string | null;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  clearError: () => void;
  clearSessionError: () => void;
  refreshNip07Detection: () => boolean;
  connectNip07: () => Promise<boolean>;
  connectBunker: (uri: string, remember?: boolean) => Promise<boolean>;
  createLocalIdentity: () => Promise<boolean>;
  importLocalNsec: (nsec: string) => Promise<boolean>;
  signOut: () => Promise<void>;
  exportLocalNsec: () => string | null;
  refreshHttpSession: () => Promise<HttpSessionResponse | null>;
  establishHttpSession: () => Promise<HttpSessionResponse | null>;
  claimDevAdmin: () => Promise<HttpSessionResponse | null>;
  logoutHttpSession: () => Promise<void>;
  syncSessionPolicy: (policy: ModerationPolicy) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [signer, setSigner] = useState<NostrSigner | null>(null);
  const [pubkey, setPubkey] = useState<string | null>(null);
  const [npub, setNpub] = useState<string | null>(null);
  const [mode, setMode] = useState<SignerMode | null>(null);
  const [supportsNip44, setSupportsNip44] = useState(false);
  const [nip07Detected, setNip07Detected] = useState(() => isNip07Available());
  const [connecting, setConnecting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [bunkerAuthUrl, setBunkerAuthUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [httpSession, setHttpSession] = useState<HttpSessionResponse | null>(null);
  const [initialSessionChecked, setInitialSessionChecked] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const signerRef = useRef<NostrSigner | null>(null);
  const pubkeyRef = useRef<string | null>(null);
  const restoreAttemptedRef = useRef(false);
  const autoAuthAttemptedPubkeyRef = useRef<string | null>(null);
  const establishInFlightRef = useRef<{
    pubkey: string;
    promise: Promise<HttpSessionResponse | null>;
  } | null>(null);

  const activateSigner = useCallback(async (nextSigner: NostrSigner, pk: string) => {
    const prev = signerRef.current;
    if (prev && prev !== nextSigner) {
      await prev.disconnect().catch(() => {});
    }
    signerRef.current = nextSigner;
    pubkeyRef.current = pk;
    setSigner(nextSigner);
    setPubkey(pk);
    setNpub(pubkeyToNpub(pk));
    setMode(nextSigner.mode);
    setSupportsNip44(nextSigner.supportsNip44);
    setError(null);
    setSessionError(null);
    setStatusMessage(null);
    setBunkerAuthUrl(null);
  }, []);

  const refreshHttpSession = useCallback(async (): Promise<HttpSessionResponse | null> => {
    setSessionLoading(true);
    try {
      const session = await fetchAuthSession();
      setHttpSession(session);
      setSessionError(null);
      return session;
    } catch {
      return null;
    } finally {
      setSessionLoading(false);
      setInitialSessionChecked(true);
    }
  }, []);

  const establishHttpSession = useCallback(async (): Promise<HttpSessionResponse | null> => {
    const activeSigner = signerRef.current;
    if (!activeSigner) {
      setSessionError('Sign in with a Nostr identity before verifying an HTTP session.');
      return null;
    }

    const activePubkey = pubkeyRef.current ?? (await activeSigner.getPublicKey());
    if (establishInFlightRef.current?.pubkey === activePubkey) {
      return establishInFlightRef.current.promise;
    }

    const run = (async (): Promise<HttpSessionResponse | null> => {
      setSessionLoading(true);
      setSessionError(null);
      try {
        const { challenge } = await requestAuthChallenge(activePubkey);
        const template = buildNip98VerifyTemplate(challenge);
        const signed = await activeSigner.signEvent(template);
        const verified = await verifyAuthChallenge(signed);
        setHttpSession(verified);
        return verified;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Failed to verify Nostr HTTP session (NIP-98).';
        setSessionError(msg);
        return null;
      } finally {
        setSessionLoading(false);
        if (establishInFlightRef.current?.pubkey === activePubkey) {
          establishInFlightRef.current = null;
        }
      }
    })();

    establishInFlightRef.current = { pubkey: activePubkey, promise: run };
    return run;
  }, []);

  const claimDevAdmin = useCallback(async (): Promise<HttpSessionResponse | null> => {
    setSessionLoading(true);
    setSessionError(null);
    try {
      const currentPk = pubkeyRef.current;
      const alreadyVerified = Boolean(
        currentPk && httpSession?.authenticated && httpSession.pubkey === currentPk,
      );
      if (!alreadyVerified && signerRef.current) {
        const verified = await establishHttpSession();
        if (!verified?.authenticated) {
          return null;
        }
      }
      const updated = await claimDevAdminSession();
      setHttpSession(updated);
      return updated;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to claim local dev admin access.';
      setSessionError(msg);
      return null;
    } finally {
      setSessionLoading(false);
    }
  }, [httpSession, establishHttpSession]);

  const logoutHttpSession = useCallback(async (): Promise<void> => {
    try {
      await logoutAuthSession();
    } catch {
      // Ignore network errors during logout
    }
    setHttpSession((prev) =>
      prev
        ? {
            ...prev,
            authenticated: false,
            pubkey: null,
            isAdmin: false,
            actorType: 'none',
            actorId: null,
            scopes: [],
          }
        : null,
    );
    setSessionError(null);
  }, []);

  const syncSessionPolicy = useCallback((policy: ModerationPolicy) => {
    setHttpSession((prev) => (prev ? { ...prev, policy } : prev));
  }, []);

  const refreshNip07Detection = useCallback(() => {
    const available = isNip07Available();
    setNip07Detected(available);
    return available;
  }, []);

  // Poll briefly on mount because some NIP-07 extensions inject window.nostr asynchronously
  useEffect(() => {
    if (nip07Detected) return;
    let checks = 0;
    const timer = setInterval(() => {
      checks += 1;
      if (isNip07Available()) {
        setNip07Detected(true);
        clearInterval(timer);
      } else if (checks >= 12) {
        clearInterval(timer);
      }
    }, 300);
    return () => clearInterval(timer);
  }, [nip07Detected]);

  // Hydrate any existing HttpOnly session cookie (plus devMode/adminConfigured/policy) on mount
  useEffect(() => {
    void refreshHttpSession();
  }, [refreshHttpSession]);

  // Automatically and silently establish HTTP session when using LocalKeySigner
  useEffect(() => {
    if (!initialSessionChecked) return;
    if (!signer || !pubkey || mode !== 'local') return;
    if (httpSession?.authenticated && httpSession.pubkey === pubkey) {
      autoAuthAttemptedPubkeyRef.current = pubkey;
      return;
    }
    if (autoAuthAttemptedPubkeyRef.current === pubkey) return;
    autoAuthAttemptedPubkeyRef.current = pubkey;
    void establishHttpSession();
  }, [initialSessionChecked, signer, pubkey, mode, httpSession, establishHttpSession]);

  const openAuthModal = useCallback(() => {
    setError(null);
    setStatusMessage(null);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const clearSessionError = useCallback(() => {
    setSessionError(null);
  }, []);

  const connectNip07 = useCallback(async (): Promise<boolean> => {
    setConnecting(true);
    setError(null);
    setBunkerAuthUrl(null);
    setStatusMessage('Requesting public key from NIP-07 extension…');
    try {
      const next = new Nip07Signer();
      const pk = await next.getPublicKey();
      saveSignerSession({ mode: 'nip07' });
      await activateSigner(next, pk);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect NIP-07 extension.');
      setStatusMessage(null);
      return false;
    } finally {
      setConnecting(false);
    }
  }, [activateSigner]);

  const connectBunker = useCallback(
    async (uri: string, remember = true): Promise<boolean> => {
      setConnecting(true);
      setError(null);
      setBunkerAuthUrl(null);
      setStatusMessage('Connecting to remote NIP-46 bunker signer…');
      try {
        const next = await Nip46BunkerSigner.connect({
          bunkerUri: uri,
          remember,
          onStatus: (msg) => setStatusMessage(msg),
          onAuthUrl: (url) => setBunkerAuthUrl(url),
        });
        const pk = await next.getPublicKey();
        await activateSigner(next, pk);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to connect remote bunker signer.');
        setStatusMessage(null);
        return false;
      } finally {
        setConnecting(false);
      }
    },
    [activateSigner],
  );

  const createLocalIdentity = useCallback(async (): Promise<boolean> => {
    setConnecting(true);
    setError(null);
    setBunkerAuthUrl(null);
    setStatusMessage('Generating local session keypair…');
    try {
      const next = LocalKeySigner.generate();
      const pk = await next.getPublicKey();
      profilePool.markUnpublished(pk);
      saveSignerSession({
        mode: 'local',
        localSecretKeyHex: next.exportSecretKeyHex(),
      });
      await activateSigner(next, pk);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create local session keypair.');
      setStatusMessage(null);
      return false;
    } finally {
      setConnecting(false);
    }
  }, [activateSigner]);

  const importLocalNsec = useCallback(
    async (nsec: string): Promise<boolean> => {
      setConnecting(true);
      setError(null);
      setBunkerAuthUrl(null);
      setStatusMessage('Importing private key into session signer…');
      try {
        const next = LocalKeySigner.fromNsecOrHex(nsec);
        const pk = await next.getPublicKey();
        saveSignerSession({
          mode: 'local',
          localSecretKeyHex: next.exportSecretKeyHex(),
        });
        await activateSigner(next, pk);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to import nsec / hex secret key.');
        setStatusMessage(null);
        return false;
      } finally {
        setConnecting(false);
      }
    },
    [activateSigner],
  );

  const signOut = useCallback(async (): Promise<void> => {
    const current = signerRef.current;
    signerRef.current = null;
    pubkeyRef.current = null;
    autoAuthAttemptedPubkeyRef.current = null;
    clearSignerSession();
    setSigner(null);
    setPubkey(null);
    setNpub(null);
    setMode(null);
    setSupportsNip44(false);
    setError(null);
    setStatusMessage(null);
    setBunkerAuthUrl(null);
    await logoutHttpSession();
    if (current) {
      await current.disconnect().catch(() => {});
    }
  }, [logoutHttpSession]);

  const exportLocalNsec = useCallback((): string | null => {
    const current = signerRef.current;
    if (!current || current.mode !== 'local') return null;
    return current.exportSecretNsec?.() ?? null;
  }, []);

  // Auto-restore previous session cleanly on mount
  useEffect(() => {
    if (restoreAttemptedRef.current) return;
    restoreAttemptedRef.current = true;
    const saved = loadSignerSession();
    if (!saved) return;

    if (saved.mode === 'local' && saved.localSecretKeyHex) {
      try {
        const next = LocalKeySigner.fromNsecOrHex(saved.localSecretKeyHex);
        void next.getPublicKey().then((pk) => activateSigner(next, pk));
      } catch {
        clearSignerSession();
      }
      return;
    }

    if (saved.mode === 'nip07') {
      const tryRestoreNip07 = () => {
        if (!isNip07Available()) return;
        const next = new Nip07Signer();
        void next
          .getPublicKey()
          .then((pk) => activateSigner(next, pk))
          .catch(() => {});
      };
      if (isNip07Available()) {
        tryRestoreNip07();
      } else {
        setTimeout(tryRestoreNip07, 700);
      }
      return;
    }

    if (saved.mode === 'bunker' && saved.bunkerUri) {
      void Nip46BunkerSigner.connect({
        bunkerUri: saved.bunkerUri,
        clientSecretKeyHex: saved.clientSecretKeyHex,
        remember: saved.remember,
        timeoutMs: 20_000,
      })
        .then(async (next) => {
          const pk = await next.getPublicKey();
          await activateSigner(next, pk);
        })
        .catch(() => {
          // Silent failure on auto-reconnect; user can manually reconnect
        });
    }
  }, [activateSigner]);

  // Cleanup signer on unmount
  useEffect(() => {
    return () => {
      const current = signerRef.current;
      if (current) {
        void current.disconnect().catch(() => {});
      }
    };
  }, []);

  const httpSessionVerifiedForActivePubkey = Boolean(
    pubkey && httpSession?.authenticated && httpSession.pubkey === pubkey,
  );
  const isAdmin = Boolean(
    httpSession?.authenticated &&
      httpSession.isAdmin &&
      (!pubkey || !httpSession.pubkey || httpSession.pubkey === pubkey),
  );

  return (
    <AuthContext.Provider
      value={{
        signer,
        pubkey,
        npub,
        mode,
        supportsNip44,
        nip07Detected,
        connecting,
        statusMessage,
        bunkerAuthUrl,
        error,
        authModalOpen,
        httpSession,
        httpSessionVerifiedForActivePubkey,
        isAdmin,
        sessionLoading,
        sessionError,
        openAuthModal,
        closeAuthModal,
        clearError,
        clearSessionError,
        refreshNip07Detection,
        connectNip07,
        connectBunker,
        createLocalIdentity,
        importLocalNsec,
        signOut,
        exportLocalNsec,
        refreshHttpSession,
        establishHttpSession,
        claimDevAdmin,
        logoutHttpSession,
        syncSessionPolicy,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}
