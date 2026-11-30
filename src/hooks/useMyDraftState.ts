import { useEffect, useState } from 'react';
import { publicPlayApi, type MyDraftState } from '@/lib/publicPlayApi';

/**
 * Whether the signed-in player is in a started public draft and whether they left it. The draft screen's own data
 * doesn't carry this, so it is asked once when the draft opens.
 *
 * `enabled` should be true only for a started, unfinished public draft. Any other draft (private, still a lobby,
 * finished) is never asked about. A failed lookup just leaves the answer empty: this is a nicety on top of the
 * draft, never a reason to break it.
 */
export function useMyDraftState(draftId: string | undefined, enabled: boolean) {
  const [state, setState] = useState<MyDraftState | null>(null);

  useEffect(() => {
    setState(null);   // a different draft: forget the last one's answer
    if (!enabled || !draftId) return;
    let stale = false;
    publicPlayApi.myDraftState(draftId)
      .then((next) => { if (!stale && next) setState(next); })
      .catch(() => { /* keep going without it */ });
    return () => { stale = true; };
  }, [draftId, enabled]);

  return { state };
}
