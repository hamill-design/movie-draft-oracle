import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { LeagueDraftResult } from '@/lib/leagueScore';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { type Quarter, getQuarter, currentQuarter, quarterId, compareQuartersDesc } from '@/lib/seasons';

// ── Types ────────────────────────────────────────────────────────────────────

export interface League {
  id: string;
  name: string;
  slug: string;
  admin_id: string;
  created_at: string;
  updated_at: string;
  /** 'private' (invite only, the default) or 'public' (anyone signed in can find and join it). */
  visibility?: LeagueVisibility;
  /** Public leagues stop taking new members at this number. */
  member_cap?: number;
  /** When the league last went public (the "now public" notice is for members who joined before this). */
  made_public_at?: string | null;
  /** Filled by useUserLeagues when available */
  member_count?: number;
  draft_count?: number;
}

export type LeagueVisibility = 'private' | 'public';

/** One card in the "Public leagues" list (what list_public_leagues returns). Safe for signed-out visitors. */
export interface PublicLeagueCard {
  league_id: string;
  name: string;
  member_count: number;
  member_cap: number;
  drafts_played: number;
  last_draft_at: string | null;
  is_full: boolean;
  is_member: boolean;
}

/** The header numbers of a public league (what get_public_league returns). Never an email, never a member id. */
export interface PublicLeagueInfo {
  id: string;
  name: string;
  member_count: number;
  member_cap: number;
  is_full: boolean;
  drafts_played: number;
  upcoming_drafts: number;
  /** The admin's public name. */
  admin_name: string | null;
  created_at: string;
  made_public_at: string | null;
  is_member: boolean;
  /** The admin removed this person and blocked them from asking to join. */
  blocked_me: boolean;
  /** Has the signed-in person asked to join? 'declined' means the admin said no and asking is closed for a week. */
  my_request: 'pending' | 'declined' | null;
  /** When a declined person may ask again. */
  my_request_retry_at: string | null;
  /** Only given to the league admin: how many people are waiting to be let in. */
  pending_requests: number | null;
}

/** One of the signed-in person's own join requests (what list_my_league_requests returns). */
export interface MyLeagueRequest {
  league_id: string;
  status: 'pending' | 'declined';
  /** For a declined request: when asking opens up again. */
  retry_at: string | null;
}

/** One person in a public league's member list (what list_public_league_members returns). Public name and picture only: never an email, never an id. */
export interface PublicLeagueMember {
  public_name: string;
  avatar_url: string | null;
  is_admin: boolean;
  joined_at: string;
}

/** Someone waiting to be let into a league (what list_league_join_requests returns, to the admin only). */
export interface LeagueJoinRequest {
  user_id: string;
  public_name: string;
  avatar_url: string | null;
  requested_at: string;
}

/** What the league actions answer: worked, or the plain-English reason it did not (written by the database). */
export type LeagueActionResult = { ok: true } | { ok: false; error: string };

export interface LeagueMember {
  id: string;
  league_id: string;
  user_id: string;
  role: 'admin' | 'member';
  joined_at: string;
  profile?: {
    name: string | null;
    avatar_url: string | null;
    email: string | null;
  };
}

export interface LeagueInvite {
  id: string;
  league_id: string;
  invited_by: string;
  invited_email: string | null;
  invited_user_id: string | null;
  token: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired';
  expires_at: string;
  created_at: string;
  league?: { name: string };
  inviter?: { name: string | null };
}

export interface LeagueStanding {
  league_id: string;
  user_id: string;
  display_name: string | null;
  photo_url: string | null;
  /** Drafts that count so far */
  draft_count: number;
  /** Finished drafts still waiting for a score or for voting to close */
  scoring_count: number;
  movies_counted: number;
  /** Average plus/minus against par, weighted by movies. Null until a draft counts. */
  league_number: number | null;
  wins: number;
  /** Under 20 counted movies: listed below players who have them */
  provisional: boolean;
  rank: number;
}

export interface LeagueSeasonStanding extends LeagueStanding {
  season_year: number;
  season_quarter: number;
}

export interface LeagueDraftEntry {
  id: string;
  league_id: string;
  draft_id: string | null;
  scheduled_at: string | null;
  draft_type: string | null;
  theme: string | null;
  categories: string[];
  notes: string | null;
  is_multiplayer: boolean;
  player_ids: string[];
  added_at: string;
  /** Only on rows from usePublicLeagueDrafts (a stranger's view): where the draft stands. */
  public_status?: 'scheduled' | 'in_progress' | 'completed';
  draft?: {
    id: string;
    title: string;
    theme: string;
    is_complete: boolean;
    created_at: string;
    updated_at?: string | null;
    user_id: string;
    option?: string;
    is_multiplayer?: boolean | null;
    categories?: string[] | null;
  };
}

export interface LeagueMessage {
  id: string;
  league_id: string;
  user_id: string;
  parent_id: string | null;
  content: string;
  created_at: string;
  updated_at: string;
  author?: {
    name: string | null;
    avatar_url: string | null;
  };
}

// ── User's leagues ───────────────────────────────────────────────────────────

export const useUserLeagues = () => {
  const { user } = useAuth();
  const [leagues, setLeagues] = useState<League[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchLeagues = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setLoading(true);
    const { data, error } = await supabase
      .from('league_members')
      .select(
        `
        league_id,
        joined_at,
        leagues (
          id,
          name,
          slug,
          admin_id,
          created_at,
          updated_at,
          visibility,
          member_cap,
          made_public_at,
          league_members (count),
          league_drafts (count)
        )
      `,
      )
      .eq('user_id', user.id)
      .order('joined_at', { ascending: false });

    if (!error && data) {
      setLeagues(
        data
          .map((row: any) => {
            const L = row.leagues;
            if (!L) return null;
            const nestedMembers = L.league_members;
            const nestedDrafts = L.league_drafts;
            const member_count =
              Array.isArray(nestedMembers) && nestedMembers[0] && 'count' in nestedMembers[0]
                ? Number(nestedMembers[0].count)
                : 0;
            const draft_count =
              Array.isArray(nestedDrafts) && nestedDrafts[0] && 'count' in nestedDrafts[0]
                ? Number(nestedDrafts[0].count)
                : 0;
            const { league_members: _lm, league_drafts: _ld, ...rest } = L;
            return { ...rest, member_count, draft_count } as League;
          })
          .filter(Boolean) as League[],
      );
    }
    setLoading(false);
  }, [user]);

  useEffect(() => { fetchLeagues(); }, [fetchLeagues]);
  return { leagues, loading, refetch: fetchLeagues };
};

// ── Single league ────────────────────────────────────────────────────────────

/** Reads again when someone signs in or out while the page is open, so it never keeps the old person's answer. */
const useRefetchOnUserChange = (refetch: () => void) => {
  const userId = useAuth().user?.id ?? null;
  const previous = useRef(userId);
  useEffect(() => {
    if (previous.current === userId) return;
    previous.current = userId;
    refetch();
  }, [userId, refetch]);
};

export const useLeague = (leagueId: string | undefined) => {
  const [league, setLeague] = useState<League | null>(null);
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(async () => {
    if (!leagueId) return;
    const { data } = await supabase.from('leagues').select('*').eq('id', leagueId).maybeSingle();
    setLeague(data ?? null);
  }, [leagueId]);

  useEffect(() => {
    if (!leagueId) {
      setLeague(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    supabase
      .from('leagues')
      .select('*')
      .eq('id', leagueId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) {
          setLeague(data ?? null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [leagueId]);

  useRefetchOnUserChange(refetch);

  return { league, loading, refetch };
};

// ── Public leagues (what strangers can see) ──────────────────────────────────

/** The list on the /league page: public leagues, busy ones first. `null` while loading. Works signed out. */
export const usePublicLeagues = (limit = 24) => {
  const [leagues, setLeagues] = useState<PublicLeagueCard[] | null>(null);
  // The answer says whether you're a member, so it is read again when you sign in or out.
  const userId = useAuth().user?.id ?? null;
  const latest = useRef(0);

  const load = useCallback(async () => {
    const ask = ++latest.current;
    const { data, error } = await (supabase as any).rpc('list_public_leagues', { p_limit: limit });
    if (ask !== latest.current) return;
    // A hiccup (or public leagues not installed yet) shows the empty state rather than an error.
    setLeagues(error || !Array.isArray(data) ? [] : (data as PublicLeagueCard[]));
  }, [limit, userId]);

  useEffect(() => { load(); }, [load]);
  return { leagues, reload: load };
};

/** The header numbers for one public league. `info` is null for a private or missing league. Works signed out. */
export const usePublicLeague = (leagueId: string | undefined) => {
  const [info, setInfo] = useState<PublicLeagueInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const userId = useAuth().user?.id ?? null;
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!leagueId) { setInfo(null); setLoading(false); return; }
    const ask = ++latest.current;
    const { data, error } = await (supabase as any).rpc('get_public_league', { p_league: leagueId });
    if (ask !== latest.current) return;
    setInfo(error || !data ? null : (data as PublicLeagueInfo));
    setLoading(false);
  }, [leagueId, userId]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  return { info, loading, refetch: load };
};

/** The signed-in person's own join requests, by league id. Empty when signed out. */
export const useMyLeagueRequests = () => {
  const { user } = useAuth();
  const [requests, setRequests] = useState<Record<string, MyLeagueRequest>>({});

  const load = useCallback(async () => {
    if (!user) { setRequests({}); return; }
    const { data, error } = await (supabase as any).rpc('list_my_league_requests');
    setRequests(
      error || !Array.isArray(data)
        ? {}
        : Object.fromEntries((data as MyLeagueRequest[]).map((r) => [r.league_id, r])),
    );
  }, [user]);

  useEffect(() => { load(); }, [load]);
  return { requests, reload: load };
};

/** League admin only: who is waiting to be let in, oldest first. Names and photos, never emails. */
export const useLeagueJoinRequests = (leagueId: string | undefined, enabled: boolean) => {
  const [requests, setRequests] = useState<LeagueJoinRequest[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!leagueId || !enabled) { setRequests([]); setLoading(false); return; }
    const { data, error } = await (supabase as any).rpc('list_league_join_requests', { p_league: leagueId });
    setRequests(error || !Array.isArray(data) ? [] : (data as LeagueJoinRequest[]));
    setLoading(false);
  }, [leagueId, enabled]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  return { requests, loading, reload: load };
};

/** What get_public_league_drafts returns for one draft. */
interface PublicLeagueDraftRow {
  entry_id: string;
  /** Only given once the draft is finished. */
  draft_id: string | null;
  status: 'scheduled' | 'in_progress' | 'completed';
  draft_type: string | null;
  theme: string | null;
  draft_title: string | null;
  scheduled_at: string | null;
  added_at: string;
}

/** Same theme names the draft rows carry (start_league_scheduled_draft maps them the same way). */
const draftThemeForType = (draftType: string | null): string =>
  draftType === 'year' ? 'year' : draftType === 'spec-draft' ? 'spec-draft' : 'people';

/** Shapes a stranger's row like a member's league draft, so the same cards can show it. */
const publicRowToEntry = (leagueId: string, r: PublicLeagueDraftRow): LeagueDraftEntry => ({
  id: r.entry_id,
  league_id: leagueId,
  draft_id: r.draft_id,
  scheduled_at: r.scheduled_at,
  draft_type: r.draft_type,
  theme: r.theme,
  categories: [],
  notes: null,
  is_multiplayer: true,
  player_ids: [],
  added_at: r.added_at,
  public_status: r.status,
  draft: r.status === 'scheduled'
    ? undefined
    : {
        id: r.draft_id ?? r.entry_id,
        title: r.draft_title ?? '',
        theme: draftThemeForType(r.draft_type),
        is_complete: r.status === 'completed',
        created_at: r.scheduled_at ?? r.added_at,
        user_id: '',
        option: r.theme ?? '',
        is_multiplayer: true,
        categories: [],
      },
});

/** A public league's drafts for someone who is not a member (upcoming, in progress, finished). */
export const usePublicLeagueDrafts = (leagueId: string | undefined, enabled: boolean) => {
  const [drafts, setDrafts] = useState<LeagueDraftEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!leagueId || !enabled) { setDrafts([]); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    (supabase as any)
      .rpc('get_public_league_drafts', { p_league: leagueId })
      .then(({ data, error }: { data: PublicLeagueDraftRow[] | null; error: unknown }) => {
        if (cancelled) return;
        setDrafts(error || !Array.isArray(data) ? [] : data.map((r) => publicRowToEntry(leagueId, r)));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [leagueId, enabled]);

  return { drafts, loading };
};

/** Who is in a public league, for someone who is not a member (members read their own list from useLeagueMembers). */
export const usePublicLeagueMembers = (leagueId: string | undefined, enabled: boolean) => {
  const [members, setMembers] = useState<PublicLeagueMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!leagueId || !enabled) { setMembers([]); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    (supabase as any)
      .rpc('list_public_league_members', { p_league: leagueId })
      .then(({ data, error }: { data: PublicLeagueMember[] | null; error: unknown }) => {
        if (cancelled) return;
        setFailed(!!error || !Array.isArray(data));
        setMembers(error || !Array.isArray(data) ? [] : data);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [leagueId, enabled]);

  return { members, loading, failed };
};

// ── League members ───────────────────────────────────────────────────────────

export const useLeagueMembers = (leagueId: string | undefined) => {
  const [members, setMembers] = useState<LeagueMember[]>([]);
  const [loading, setLoading] = useState(true);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  const fetchMembers = useCallback(async () => {
    if (!leagueId) { setLoading(false); return; }

    // Fetch members without an embedded join — avoids INNER JOIN filtering
    // out members whose profiles can't be read under the old RLS policy.
    const { data: memberRows, error } = await supabase
      .from('league_members')
      .select('*')
      .eq('league_id', leagueId)
      .order('joined_at', { ascending: true });

    if (error || !memberRows) { setLoading(false); return; }

    // Separately fetch the members' profiles. The profiles table is private (you can only read your own row), so
    // this goes through get_league_profiles(), which only answers for a league you belong to.
    let profileMap: Record<string, { name: string | null; avatar_url: string | null; email: string | null }> = {};
    if (memberRows.length > 0) {
      const { data: profileData } = await (supabase as any).rpc('get_league_profiles', { p_league_id: leagueId });
      if (profileData) {
        profileMap = Object.fromEntries(
          (profileData as any[]).map((p) => [p.user_id, { name: p.name, avatar_url: p.avatar_url, email: p.email }])
        );
      }
    }

    const merged = memberRows.map((m: any) => ({
      ...m,
      profile: profileMap[m.user_id] ?? null,
    }));

    setMembers(merged as unknown as LeagueMember[]);
    setLoading(false);
  }, [leagueId]);

  useEffect(() => {
    if (!leagueId) return;
    fetchMembers();

    channelRef.current = supabase
      .channel(`league_members:${leagueId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'league_members',
        filter: `league_id=eq.${leagueId}`,
      }, () => { fetchMembers(); })
      .subscribe();

    return () => { channelRef.current?.unsubscribe(); };
  }, [leagueId, fetchMembers]);

  useRefetchOnUserChange(fetchMembers);

  return { members, loading, refetch: fetchMembers };
};

// ── All-time standings ───────────────────────────────────────────────────────

export const useLeagueStandings = (leagueId: string | undefined) => {
  const [standings, setStandings] = useState<LeagueStanding[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!leagueId) { setLoading(false); return; }
    (supabase as any).from('league_par_standings').select('*').eq('league_id', leagueId)
      .order('rank', { ascending: true })
      .then(({ data }: { data: unknown }) => {
        setStandings((data as LeagueStanding[]) ?? []);
        setLoading(false);
      });
  }, [leagueId]);

  return { standings, loading };
};

// ── Season standings ─────────────────────────────────────────────────────────

export const useLeagueSeasonStandings = (leagueId: string | undefined, quarter: Quarter | undefined) => {
  const [standings, setStandings] = useState<LeagueSeasonStanding[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!leagueId || !quarter) { setStandings([]); setLoading(false); return; }
    setLoading(true);
    (supabase as any).from('league_season_par_standings').select('*')
      .eq('league_id', leagueId)
      .eq('season_year', quarter.year)
      .eq('season_quarter', quarter.quarter)
      .order('rank', { ascending: true })
      .then(({ data }: { data: unknown }) => {
        setStandings((data as LeagueSeasonStanding[]) ?? []);
        setLoading(false);
      });
  }, [leagueId, quarter?.year, quarter?.quarter]);

  return { standings, loading };
};

// ── Per-draft results (each member's number and place in each league draft) ──

export const useLeagueDraftResults = (leagueId: string | undefined, draftsKey: string) => {
  const [results, setResults] = useState<LeagueDraftResult[]>([]);

  useEffect(() => {
    if (!leagueId) { setResults([]); return; }
    let cancelled = false;
    (supabase as any).from('league_draft_results').select('*').eq('league_id', leagueId)
      .then(({ data }: { data: unknown }) => {
        if (!cancelled) setResults((data as LeagueDraftResult[]) ?? []);
      });
    return () => { cancelled = true; };
    // draftsKey: read again when the league's list of drafts changes (one added, or one just finished)
  }, [leagueId, draftsKey]);

  return results;
};

// ── Seasons (universal calendar quarters, computed from draft dates) ─────────

/**
 * Derives the set of quarters a league's drafts fall into — a draft's quarter
 * is COALESCE(scheduled_at, draft.created_at), mirroring league_season_par_standings.
 * Always includes the current quarter, even if it has no drafts yet.
 */
export const useLeagueQuarters = (drafts: LeagueDraftEntry[]) => {
  return useMemo(() => {
    const byId = new Map<string, Quarter>();
    const now = currentQuarter();
    byId.set(quarterId(now), now);

    for (const entry of drafts) {
      const dateStr = entry.scheduled_at ?? entry.draft?.created_at;
      if (!dateStr) continue;
      const q = getQuarter(dateStr);
      byId.set(quarterId(q), q);
    }

    const quarters = Array.from(byId.values()).sort(compareQuartersDesc);
    return { quarters, activeQuarter: now };
  }, [drafts]);
};

// ── League drafts ────────────────────────────────────────────────────────────

export const useLeagueDrafts = (leagueId: string | undefined) => {
  const [drafts, setDrafts] = useState<LeagueDraftEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const linkedDraftsChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  // Which draft IDs are currently linked to this league — lets the `drafts`
  // subscription below ignore unrelated drafts elsewhere in the app and only
  // refetch when one of *our* linked drafts actually changes.
  const linkedDraftIdsRef = useRef<string[]>([]);

  const fetchDrafts = useCallback(async () => {
    if (!leagueId) { setLoading(false); return; }

    // Fetch all league_drafts rows — no embedded join so scheduled entries
    // (draft_id = null) are never filtered out by a PostgREST inner-join.
    const { data: entries, error } = await supabase
      .from('league_drafts')
      .select('*')
      .eq('league_id', leagueId)
      .order('added_at', { ascending: false });

    if (error || !entries) { setLoading(false); return; }

    // Separately enrich rows that have a linked draft.
    const draftIds = entries
      .filter((e: any) => e.draft_id)
      .map((e: any) => e.draft_id as string);
    linkedDraftIdsRef.current = draftIds;

    let draftMap: Record<string, any> = {};
    if (draftIds.length > 0) {
      const { data: draftData } = await supabase
        .from('drafts')
        .select('id, title, theme, is_complete, created_at, updated_at, user_id, option, is_multiplayer, categories')
        .in('id', draftIds);
      if (draftData) {
        draftMap = Object.fromEntries((draftData as any[]).map((d) => [d.id, d]));
      }
    }

    const merged = entries.map((e: any) => ({
      ...e,
      draft: e.draft_id ? (draftMap[e.draft_id] ?? null) : null,
    }));

    setDrafts(merged as unknown as LeagueDraftEntry[]);
    setLoading(false);
  }, [leagueId]);

  useEffect(() => {
    if (!leagueId) return;
    fetchDrafts();

    // No row-level filter here because league_drafts lacks REPLICA IDENTITY FULL;
    // filtered UPDATE events would be silently dropped. We re-fetch on any change
    // to the table and filter by league_id in the query instead.
    channelRef.current = supabase
      .channel(`league_drafts:${leagueId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'league_drafts',
      }, () => { fetchDrafts(); })
      .subscribe();

    // The enriched `entry.draft` fields (is_complete, is_multiplayer, ...) live
    // on the `drafts` table, not `league_drafts`. A draft finishing is an UPDATE
    // on `drafts` — it never touches `league_drafts`, so the subscription above
    // never fires, and cards keep showing stale data ("In progress" / "Continue
    // Draft" forever, even after the draft is actually complete). Listen for
    // `drafts` UPDATEs too, and refetch only when one of *this league's* linked
    // drafts is the one that changed (avoid refetching for unrelated drafts
    // elsewhere in the app — e.g. every pick made in someone else's game).
    linkedDraftsChannelRef.current = supabase
      .channel(`league_drafts_linked:${leagueId}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'drafts',
      }, (payload) => {
        const updatedId = (payload.new as { id?: string } | null)?.id;
        if (updatedId && linkedDraftIdsRef.current.includes(updatedId)) {
          fetchDrafts();
        }
      })
      .subscribe();

    return () => {
      channelRef.current?.unsubscribe();
      linkedDraftsChannelRef.current?.unsubscribe();
    };
  }, [leagueId, fetchDrafts]);

  useRefetchOnUserChange(fetchDrafts);

  return { drafts, loading, refetch: fetchDrafts };
};

// ── Messages (real-time, threaded) ───────────────────────────────────────────

export const useLeagueMessages = (leagueId: string | undefined) => {
  const { user } = useAuth();
  const [messages, setMessages] = useState<LeagueMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  const fetchMessages = useCallback(async () => {
    if (!leagueId) { setLoading(false); return; }

    // Step 1: fetch raw messages
    const { data: rawMessages, error } = await supabase
      .from('league_messages')
      .select('*')
      .eq('league_id', leagueId)
      .order('created_at', { ascending: true });

    if (error || !rawMessages) { setLoading(false); return; }

    // Step 2: fetch the authors' names and avatars. get_league_profiles() answers for current members and for
    // people who posted here and have since left, and only if you are in this league.
    const { data: profiles } = rawMessages.length
      ? await (supabase as any).rpc('get_league_profiles', { p_league_id: leagueId })
      : { data: [] };

    const profileMap = Object.fromEntries(
      (profiles ?? []).map((p: any) => [p.user_id, { name: p.name, avatar_url: p.avatar_url }])
    );

    const enriched: LeagueMessage[] = rawMessages.map((m: any) => ({
      ...m,
      author: profileMap[m.user_id] ?? { name: null, avatar_url: null },
    }));

    setMessages(enriched);
    setLoading(false);
  }, [leagueId]);

  // Subscribe to realtime inserts/deletes
  useEffect(() => {
    if (!leagueId) return;
    fetchMessages();

    channelRef.current = supabase
      .channel(`league_messages:${leagueId}`)
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'league_messages',
        filter: `league_id=eq.${leagueId}`,
      }, () => { fetchMessages(); })
      .on('postgres_changes', {
        event: 'DELETE',
        schema: 'public',
        table: 'league_messages',
        filter: `league_id=eq.${leagueId}`,
      }, () => { fetchMessages(); })
      .subscribe();

    return () => {
      channelRef.current?.unsubscribe();
    };
  }, [leagueId, fetchMessages]);

  /** Posts a message or a reply. Returns null when it went through, otherwise what to tell the person. */
  const postMessage = async (content: string, parentId?: string): Promise<string | null> => {
    if (!user || !leagueId) return 'Sign in to post.';
    const { error } = await supabase.from('league_messages').insert({
      league_id: leagueId,
      user_id: user.id,
      content: content.trim(),
      parent_id: parentId ?? null,
    });
    if (!error) { fetchMessages(); return null; }
    // P0001 is the database's own wording (posting too fast, suspended); anything else is not meant for people.
    return error.code === 'P0001' ? error.message : 'Could not post message.';
  };

  /** Reports someone else's message to the site's reports page. Returns null when sent, otherwise what went wrong. */
  const reportMessage = async (messageId: string, reason: string, details: string): Promise<string | null> => {
    const { error } = await (supabase as any).rpc('report_league_message', {
      p_message: messageId,
      p_reason: reason,
      p_details: details.trim() || null,
    });
    if (!error) return null;
    return error.code === 'P0001' ? error.message : 'Please try again.';
  };

  const deleteMessage = async (messageId: string): Promise<boolean> => {
    const { error } = await supabase.from('league_messages').delete().eq('id', messageId);
    if (!error) fetchMessages();
    return !error;
  };

  // Organise into top-level posts + replies map
  const posts = messages.filter(m => m.parent_id === null);
  const repliesMap = messages.reduce<Record<string, LeagueMessage[]>>((acc, m) => {
    if (m.parent_id) {
      acc[m.parent_id] = [...(acc[m.parent_id] ?? []), m];
    }
    return acc;
  }, {});

  return { posts, repliesMap, loading, postMessage, reportMessage, deleteMessage, refetch: fetchMessages };
};

// ── Pending invites for current user ────────────────────────────────────────

export const usePendingLeagueInvites = () => {
  const { user } = useAuth();
  const [invites, setInvites] = useState<LeagueInvite[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchInvites = useCallback(async () => {
    if (!user) { setLoading(false); return; }

    // Embed the league name (valid FK: league_invites.league_id -> leagues.id),
    // but resolve the inviter's profile separately. There is no FK from
    // league_invites.invited_by -> profiles, so an embedded
    // `inviter:profiles!...` join has no relationship to hint at and
    // PostgREST rejects the whole query with a 400 — which silently left
    // `invites` empty (no pending-invite UI anywhere) without an error toast.
    const { data, error } = await supabase
      .from('league_invites')
      .select('*, league:leagues(name)')
      .eq('invited_user_id', user.id)
      .eq('status', 'pending');

    if (error || !data) { setLoading(false); return; }

    // The inviters' names come from get_my_league_inviters() (names only, and only for people who invited you).
    let inviterMap: Record<string, { name: string | null }> = {};
    if (data.length > 0) {
      const { data: profileData } = await (supabase as any).rpc('get_my_league_inviters');
      if (profileData) {
        inviterMap = Object.fromEntries(
          (profileData as any[]).map((p) => [p.user_id, { name: p.name }])
        );
      }
    }

    const merged = data.map((inv: any) => ({
      ...inv,
      inviter: inviterMap[inv.invited_by] ?? null,
    }));

    setInvites(merged as unknown as LeagueInvite[]);
    setLoading(false);
  }, [user]);

  useEffect(() => { fetchInvites(); }, [fetchInvites]);
  return { invites, loading, refetch: fetchInvites };
};

// ── All actions ──────────────────────────────────────────────────────────────

export const useLeagueActions = () => {
  const { user } = useAuth();

  const createLeague = async (name: string): Promise<League | null> => {
    if (!user) return null;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const { data: league, error } = await supabase
      .from('leagues').insert({ name, slug, admin_id: user.id }).select().single();
    if (error || !league) { console.error('Error creating league:', error); return null; }
    await supabase.from('league_members').insert({ league_id: league.id, user_id: user.id, role: 'admin' });
    return league as League;
  };

  /** Ask to join a public league (one tap). The admin decides. The database refuses, with a plain-English reason, if you can't. */
  const requestToJoinPublicLeague = async (leagueId: string): Promise<LeagueActionResult> => {
    const { error } = await (supabase as any).rpc('request_to_join_public_league', { p_league: leagueId });
    return error ? { ok: false, error: error.message || 'Could not send your request.' } : { ok: true };
  };

  /** Take back a request that is still waiting. */
  const cancelJoinRequest = async (leagueId: string): Promise<LeagueActionResult> => {
    const { error } = await (supabase as any).rpc('cancel_league_join_request', { p_league: leagueId });
    return error ? { ok: false, error: error.message || 'Could not cancel your request.' } : { ok: true };
  };

  /** Admin only: let someone who asked into the league. */
  const approveJoinRequest = async (leagueId: string, userId: string): Promise<LeagueActionResult> => {
    const { error } = await (supabase as any).rpc('approve_league_join_request', { p_league: leagueId, p_user: userId });
    return error ? { ok: false, error: error.message || 'Could not approve this request.' } : { ok: true };
  };

  /** Admin only: say no. With block = true they can never ask this league again. */
  const declineJoinRequest = async (leagueId: string, userId: string, block = false): Promise<LeagueActionResult> => {
    const { error } = await (supabase as any).rpc('decline_league_join_request', { p_league: leagueId, p_user: userId, p_block: block });
    return error ? { ok: false, error: error.message || 'Could not decline this request.' } : { ok: true };
  };

  /** Admin only: make a league public or private again. Going public checks the league's name and your public name. */
  const setLeagueVisibility = async (leagueId: string, visibility: LeagueVisibility): Promise<LeagueActionResult> => {
    const { error } = await (supabase as any).rpc('set_league_visibility', { p_league: leagueId, p_visibility: visibility });
    return error ? { ok: false, error: error.message || 'Could not change who can join.' } : { ok: true };
  };

  /** Admin only: remove a member of a public league and stop them asking to join again. */
  const removeAndBlockMember = async (leagueId: string, userId: string): Promise<LeagueActionResult> => {
    const { error } = await (supabase as any).rpc('remove_and_block_league_member', { p_league: leagueId, p_user: userId });
    return error ? { ok: false, error: error.message || 'Could not remove this member.' } : { ok: true };
  };

  const updateLeagueName = async (leagueId: string, name: string): Promise<boolean> => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const { error } = await supabase.from('leagues')
      .update({ name, slug, updated_at: new Date().toISOString() }).eq('id', leagueId);
    return !error;
  };

  // ── Drafts ──
  const addDraftToLeague = async (leagueId: string, draftId: string): Promise<boolean> => {
    const { error } = await supabase.from('league_drafts')
      .insert({ league_id: leagueId, draft_id: draftId });
    return !error;
  };

  const removeDraftFromLeague = async (leagueId: string, draftId: string): Promise<boolean> => {
    const { error } = await supabase.from('league_drafts')
      .delete().eq('league_id', leagueId).eq('draft_id', draftId);
    return !error;
  };

  const scheduleDraft = async (
    leagueId: string,
    scheduledAt: string,
    draftType: string,
    notes?: string,
    theme?: string,
    categories?: string[],
    isMultiplayer?: boolean,
    playerIds?: string[],
  ): Promise<boolean> => {
    const { error } = await supabase.from('league_drafts').insert({
      league_id: leagueId,
      draft_id: null,
      scheduled_at: scheduledAt,
      draft_type: draftType,
      notes: notes ?? null,
      theme: theme ?? null,
      categories: categories ?? [],
      is_multiplayer: isMultiplayer ?? false,
      player_ids: playerIds ?? [],
    });
    return !error;
  };

  const removeScheduledDraft = async (entryId: string): Promise<boolean> => {
    const { error } = await supabase.from('league_drafts').delete().eq('id', entryId);
    return !error;
  };

  const updateScheduledDraft = async (
    entryId: string,
    updates: {
      scheduled_at?: string;
      draft_type?: string;
      theme?: string | null;
      categories?: string[];
      notes?: string | null;
      is_multiplayer?: boolean;
      player_ids?: string[];
    },
  ): Promise<boolean> => {
    const { error } = await supabase.from('league_drafts').update(updates).eq('id', entryId);
    return !error;
  };

  // ── Members ──
  const inviteByUsername = async (leagueId: string, targetUserId: string): Promise<boolean> => {
    if (!user) return false;
    const { error } = await supabase.from('league_invites')
      .insert({ league_id: leagueId, invited_by: user.id, invited_user_id: targetUserId });
    return !error;
  };

  const removeMember = async (leagueId: string, userId: string): Promise<boolean> => {
    const { error } = await supabase.from('league_members')
      .delete().eq('league_id', leagueId).eq('user_id', userId);
    return !error;
  };

  // ── Invites ──
  const acceptInvite = async (inviteId: string): Promise<string | null> => {
    const { data, error } = await supabase.rpc('accept_league_invite', { invite_id_param: inviteId });
    if (error) { console.error(error); return null; }
    return data as string;
  };

  const declineInvite = async (inviteId: string): Promise<boolean> => {
    const { error } = await supabase.from('league_invites')
      .update({ status: 'declined' }).eq('id', inviteId);
    return !error;
  };

  const acceptInviteByToken = async (token: string): Promise<string | null> => {
    const { data, error } = await supabase.rpc('accept_league_invite_by_token', { token_param: token });
    if (error) { console.error(error); return null; }
    return data as string;
  };

  return {
    createLeague, updateLeagueName,
    requestToJoinPublicLeague, cancelJoinRequest, approveJoinRequest, declineJoinRequest,
    setLeagueVisibility, removeAndBlockMember,
    addDraftToLeague, removeDraftFromLeague, scheduleDraft, removeScheduledDraft, updateScheduledDraft,
    inviteByUsername, removeMember,
    acceptInvite, declineInvite, acceptInviteByToken,
  };
};
