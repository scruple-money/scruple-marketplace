import { useEffect, useState } from 'react';
import { normalizePubkey, type UserProfile } from '@scruple-marketplace/shared';
import { profilePool } from '../lib/profile-pool';

/** React hook returning a live-hydrated Nostr `kind: 0` profile for `pubkey`. */
export function useProfile(pubkey: string | null | undefined): UserProfile | null {
  const normalized = pubkey ? normalizePubkey(pubkey) : null;
  const [profile, setProfile] = useState<UserProfile | null>(() =>
    normalized ? profilePool.getCached(normalized) : null,
  );

  useEffect(() => {
    if (!normalized) {
      setProfile(null);
      return;
    }
    setProfile(profilePool.getCached(normalized));
    profilePool.request([normalized]);
    return profilePool.subscribePubkey(normalized, () => {
      setProfile(profilePool.getCached(normalized));
    });
  }, [normalized]);

  return profile;
}

/** Batch-hydrate multiple pubkeys via the external/local profile pool. */
export function useHydrateProfiles(pubkeys: readonly string[]): void {
  const key = pubkeys.join(',');
  useEffect(() => {
    if (pubkeys.length === 0) return;
    profilePool.request(pubkeys);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
