import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { publicPlayApi, type PublicPlayStatus } from '@/lib/publicPlayApi';

type Lookup = { ok: true; status: PublicPlayStatus } | { ok: false; installed: boolean };

// One lookup per visitor (signed-in person or anonymous), shared by everything that asks:
// the header renders twice and the homepage section asks too. While a slow database is still answering, every
// caller shares that one waiting request instead of each sending its own.
const lookups = new Map<string, Promise<Lookup>>();
const listeners = new Set<() => void>();

/** How long a good answer is reused, and how soon to look again after a failed one. */
const REUSE_ANSWER_MS = 60_000;
const REUSE_FAILURE_MS = 10_000;
/** After a failed lookup: try again a few times, then stop (a database that is down doesn't need more traffic). */
const RETRY_AFTER_MS = 12_000;
const MAX_RETRIES = 3;

/** Forget what we know and ask again (after choosing a public name, say). Every hook instance updates. */
export function refreshPublicPlayAccess() {
  lookups.clear();
  listeners.forEach((l) => l());
}

export interface PublicPlayAccess {
  /**
   * Public play is open to this visitor right now. It stays true until the database says otherwise: while the
   * answer is still on its way, and when the lookup fails (a slow or unreachable database). Public play is open to
   * everyone, so a hiccup must not make Quick Play vanish; the Play page checks for real when someone opens it.
   */
  available: boolean;
  /** Only the admin can see it (the switch is on "Just me"), so ordinary visitors see nothing. */
  adminPreview: boolean;
  /** Signed in (public play itself needs an account). */
  signedIn: boolean;
  /** Has a player name strangers see (taken from their settings automatically); needed before joining or hosting. */
  hasName: boolean;
  /** When they have no name yet: why the one in their settings couldn't be used (shown above the name form). */
  nameReason: string | null;
  /** Has a real answer arrived from the database? (False while waiting, and after a failed lookup.) */
  ready: boolean;
}

/**
 * What we assume before the database has answered (or when it couldn't): public play is open, we know whether they
 * are signed in from their login (not from the database), and we don't know their player name yet.
 */
function assumeOpen(signedIn: boolean): PublicPlayAccess {
  return { available: true, adminPreview: false, signedIn, hasName: false, nameReason: null, ready: false };
}

/** Public play isn't installed on this database at all: show nothing. */
const NOT_INSTALLED: PublicPlayAccess = { available: false, adminPreview: false, signedIn: false, hasName: false, nameReason: null, ready: true };

function fromStatus(s: PublicPlayStatus): PublicPlayAccess {
  return {
    available: s.available === true,
    adminPreview: s.available === true && s.mode === 'admin_only' && s.is_admin === true,
    signedIn: s.signed_in === true,
    hasName: s.has_public_name === true,
    nameReason: s.name_reason ?? null,
    ready: true,
  };
}

function lookup(key: string): Promise<Lookup> {
  let p = lookups.get(key);
  if (!p) {
    p = publicPlayApi.statusWithName().then(
      (status): Lookup => ({ ok: true, status }),
      (err): Lookup => ({
        ok: false,
        // PostgREST says "Could not find the function" when the database doesn't have public play installed.
        installed: !/could not find the function/i.test(err instanceof Error ? err.message : ''),
      }),
    );
    lookups.set(key, p);
    const mine = p;
    // Re-check now and then so the link appears soon after the switch is turned on; look again sooner after a failure.
    void mine.then((r) => {
      setTimeout(() => {
        if (lookups.get(key) === mine) lookups.delete(key);
      }, r.ok ? REUSE_ANSWER_MS : REUSE_FAILURE_MS);
    });
  }
  return p;
}

/**
 * Is public play open to this visitor? Decides whether the homepage band and the header "Play" link show.
 * Signed-out visitors are asked too: when the switch is on "Everyone", they should see the invitation
 * (the Play page then asks them to sign in). It assumes "open" while waiting and when the lookup fails, so a slow
 * database never hides it; only a real "closed" answer, or public play not being installed, hides it.
 */
export function usePublicPlayAccess(): PublicPlayAccess {
  const { user } = useAuth();
  const key = user?.id ?? 'anon';
  const signedIn = key !== 'anon';
  const [answer, setAnswer] = useState<{ key: string; access: PublicPlayAccess } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const ask = (attempt: number) => {
      void lookup(key).then((r) => {
        if (cancelled) return;
        if (r.ok) {
          setAnswer({ key, access: fromStatus(r.status) });
          return;
        }
        setAnswer({ key, access: r.installed ? assumeOpen(signedIn) : NOT_INSTALLED });
        if (r.installed && attempt < MAX_RETRIES) retryTimer = setTimeout(() => ask(attempt + 1), RETRY_AFTER_MS);
      });
    };
    ask(0);

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [key, signedIn, tick]);

  return useMemo(() => (answer && answer.key === key ? answer.access : assumeOpen(signedIn)), [answer, key, signedIn]);
}

/** Just the yes/no, for the header link. */
export function usePublicPlayAvailable(): boolean {
  return usePublicPlayAccess().available;
}

/** Stable reference for callers that want to refresh from an effect or handler. */
export function useRefreshPublicPlayAccess() {
  return useCallback(() => refreshPublicPlayAccess(), []);
}
