import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { format } from 'date-fns';
import {
  Settings, CalendarClock, UserPlus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import {
  useLeague, useLeagueMembers, useLeagueStandings, useLeagueSeasonStandings,
  useLeagueDrafts, useLeagueQuarters, useLeagueActions, usePendingLeagueInvites, useLeagueDraftResults,
  usePublicLeague, usePublicLeagueDrafts,
  type LeagueStanding, type LeagueDraftEntry,
} from '@/hooks/useLeagues';
import { useRequestToJoinLeague } from '@/hooks/useRequestToJoinLeague';
import { SlidingTabs } from '@/components/SlidingTabs';
import {
  type Quarter, getQuarter, currentQuarter, quarterId, parseQuarterId, quarterLabel, quartersEqual,
} from '@/lib/seasons';
import LeagueStandingsChart from '@/components/league/LeagueStandingsChart';
import { IdentityAvatar } from '@/components/league/LeagueSetupSection';
import LeagueMessageBoard from '@/components/league/LeagueMessageBoard';
import { LeagueDraftCard } from '@/components/league/LeagueDraftCard';
import { ScheduledDraftDetailModal } from '@/components/league/ScheduledDraftDetailModal';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { MOVIE_DRAFTER_PURPLE_SHELL } from '@/lib/pageGradients';
import { cn, getCleanActorName } from '@/lib/utils';
import leagueTrophyIllustration from '@/assets/illustrations/illus/league-trophy.svg';
import { supabase } from '@/integrations/supabase/client';
import {
  buildLeagueDraftMetrics,
  draftPlacementRank,
  type LeagueDraftMetricPack,
  type DraftParticipantRow,
} from '@/lib/leagueDraftMetrics';
import { formatLeagueNumber, standingRanks, waitingLabel } from '@/lib/leagueScore';
import { HomeDraftSection } from '@/components/home/HomeDraftSection';

const DRAFT_TYPE_LABELS: Record<string, string> = {
  classic: 'Classic', year: 'By Year', people: 'By Filmmaker',
  'spec-draft': 'Special Draft', filmography: 'By Filmography',
};

/** Schedule tab card title — matches Profile drafts: name/theme only, no "By Filmography ·" prefix. */
function upcomingScheduledHeadline(
  entry: LeagueDraftEntry,
  specMeta: { name: string; photo_url: string | null } | undefined,
): string {
  const t = entry.draft_type;
  if (t === 'spec-draft') return specMeta?.name ?? 'Special draft';
  if (t === 'filmography' || t === 'people') {
    const name = getCleanActorName(entry.theme ?? '');
    return name || entry.theme?.trim() || 'Draft';
  }
  if (t === 'year') {
    const y = entry.theme?.trim();
    return y || 'Draft';
  }
  if (entry.theme?.trim()) return entry.theme.trim();
  return DRAFT_TYPE_LABELS[t ?? ''] ?? 'Draft';
}

type MainTab = 'standings' | 'drafts' | 'messages';

const MAIN_TABS: readonly MainTab[] = ['standings', 'drafts', 'messages'];

const MAIN_TAB_LABELS: Record<MainTab, string> = { standings: 'Standings', drafts: 'Drafts', messages: 'Messages' };

/** Where the draft stands on this page: a member's rows know it from the draft, a stranger's rows say it outright. */
function draftKind(d: LeagueDraftEntry): 'scheduled' | 'active' | 'completed' | 'other' {
  if (d.public_status) return d.public_status === 'in_progress' ? 'active' : d.public_status;
  if (!d.draft_id) return d.scheduled_at ? 'scheduled' : 'other';
  return d.draft?.is_complete ? 'completed' : 'active';
}

/** The "this league is now public" notice is dismissed per league, on this device. */
const noticeKey = (leagueId: string | undefined) => `md-public-league-notice-dismissed:${leagueId ?? ''}`;
function readNoticeDismissed(leagueId: string | undefined): boolean {
  try {
    return window.localStorage.getItem(noticeKey(leagueId)) === '1';
  } catch {
    return false;
  }
}

function isMainTab(value: string | null): value is MainTab {
  return !!value && (MAIN_TABS as readonly string[]).includes(value);
}

// ── Standing row (dashboard spec) ─────────────────────────────────────────────
const StandingRow: React.FC<{ s: LeagueStanding; rank: number | null; isYou?: boolean }> = ({
  s, rank: r, isYou,
}) => {
  // The big number is the average plus/minus against par (docs/league-scoring-plan.md); wins are a side stat.
  const scored = s.league_number != null;
  const scoreStr = scored ? formatLeagueNumber(Number(s.league_number)) : '—';
  const scoring = s.scoring_count > 0 ? `${s.scoring_count} scoring` : null;
  const subline = [
    s.draft_count > 0 ? `${s.draft_count} ${s.draft_count === 1 ? 'draft' : 'drafts'}` : 'No scored drafts yet',
    s.draft_count > 0 ? `${s.wins} ${s.wins === 1 ? 'win' : 'wins'}` : null,
    scoring,
  ].filter(Boolean).join(' · ');

  let rankBadge: React.ReactNode;

  if (r == null) {
    rankBadge = (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-base font-bold leading-6 text-greyscale-blue-400 outline outline-1 -outline-offset-1 outline-[#49474B] font-brockmann"
        aria-hidden
      >
        –
      </div>
    );
  } else if (r === 1) {
    rankBadge = (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#FFD60A] text-base font-bold leading-6 text-[#1D1D1F] outline outline-2 -outline-offset-2 outline-[#FFF2B2] font-brockmann tabular-nums"
        aria-hidden
      >
        {r}
      </div>
    );
  } else if (r === 2) {
    rankBadge = (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#CCCCCC] text-base font-bold leading-6 text-[#1D1D1F] outline outline-2 -outline-offset-2 outline-[#E5E5E5] font-brockmann tabular-nums"
        aria-hidden
      >
        {r}
      </div>
    );
  } else if (r === 3) {
    rankBadge = (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#DE7E3E] text-base font-bold leading-6 text-[#1D1D1F] outline outline-2 -outline-offset-2 outline-[#FFAE78] font-brockmann tabular-nums"
        aria-hidden
      >
        {r}
      </div>
    );
  } else {
    rankBadge = (
      <div
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#907AFF] text-base font-bold leading-6 text-[#0E0F0F] font-brockmann tabular-nums"
        aria-hidden
      >
        {r}
      </div>
    );
  }

  const nameClass = 'text-base font-semibold leading-6 tracking-[0.32px] text-greyscale-blue-100 font-brockmann m-0';
  const subClass = 'text-sm font-normal leading-5 font-brockmann m-0 text-[#BDC3C2]';
  const scoreClass = 'text-[32px] font-bold leading-9 tracking-wide tabular-nums font-brockmann m-0 text-[#907AFF]';

  return (
    <div
      className={cn(
        'flex items-center gap-4 rounded-lg py-4 pl-4 pr-6',
        isYou
          ? 'bg-[#160038] outline outline-2 -outline-offset-1 outline-[#907AFF]'
          : 'bg-[#1D1D1F] outline outline-1 -outline-offset-1 outline-[#49474B]',
      )}
    >
      {rankBadge}
      <div className="min-w-0 flex-1 pb-0.5">
        <p className={`${nameClass} truncate`}>
          {s.display_name ?? 'Unknown'}
        </p>
        <p className={subClass}>{subline}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className={cn(scoreClass, !scored && 'text-greyscale-blue-400')}>{scoreStr}</p>
        {scored && s.provisional && (
          <p className="text-xs font-brockmann m-0 text-greyscale-blue-400">Provisional</p>
        )}
      </div>
    </div>
  );
};

const SeasonStandingRows: React.FC<{
  standings: LeagueStanding[];
  currentUserId?: string;
}> = ({ standings, currentUserId }) => {
  const ranks = useMemo(() => standingRanks(standings), [standings]);

  if (!standings.length) {
    return (
      <div className="space-y-2 py-12 text-center">
        <p className="m-0 text-sm font-brockmann text-greyscale-blue-300">No scores yet.</p>
        <p className="m-0 text-xs font-brockmann text-greyscale-blue-400">
          Add completed drafts to start tracking standings.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {standings.map((s, i) => (
        <StandingRow
          key={s.user_id}
          s={s}
          rank={ranks[i]}
          isYou={s.user_id === currentUserId}
        />
      ))}
      {standings.some((s) => s.provisional && s.league_number != null) && (
        <p className="m-0 text-xs font-brockmann text-greyscale-blue-400">
          Provisional players have picked fewer than 20 movies here, and are listed below players who have.
        </p>
      )}
    </div>
  );
};

// ── Main page ─────────────────────────────────────────────────────────────────
const LeaguePage = () => {
  const { leagueId } = useParams<{ leagueId: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();

  const { league, loading: leagueLoading } = useLeague(leagueId);
  const { members } = useLeagueMembers(leagueId);
  const { drafts: memberDrafts, loading: memberDraftsLoading } = useLeagueDrafts(leagueId);
  const { info: publicInfo, loading: publicInfoLoading, refetch: refetchPublicInfo } = usePublicLeague(leagueId);
  const { removeScheduledDraft, acceptInvite, declineInvite, removeMember } = useLeagueActions();
  const { invites: pendingInvites, loading: invitesLoading } = usePendingLeagueInvites();

  // Public leagues: anyone can read them. A visitor who is not a member gets a read-only view with a Request to Join button.
  const isPublic = league?.visibility === 'public';
  // The admin counts as a member whatever the lists say, so they are never asked to join their own league.
  const isMember =
    members.some((m) => m.user_id === user?.id) || !!publicInfo?.is_member || (!!user && league?.admin_id === user.id);
  const showPublicView = isPublic && !isMember;
  const { drafts: strangerDrafts, loading: strangerDraftsLoading } = usePublicLeagueDrafts(leagueId, showPublicView);
  const drafts = showPublicView ? strangerDrafts : memberDrafts;
  const draftsLoading = showPublicView ? strangerDraftsLoading : memberDraftsLoading;
  const { quarters, activeQuarter } = useLeagueQuarters(drafts);

  // Asking (or taking the request back) only changes the button: read this league's header info again.
  const { request, cancel, busyId, prompt: joinPrompt } = useRequestToJoinLeague(
    `/league/${leagueId ?? ''}`,
    useCallback(() => { void refetchPublicInfo(); }, [refetchPublicInfo]),
  );
  const [noticeDismissed, setNoticeDismissed] = useState(() => readNoticeDismissed(leagueId));
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    setNoticeDismissed(readNoticeDismissed(leagueId));
  }, [leagueId]);

  const [mainTabState, setMainTab] = useState<MainTab>(() => {
    const initialTab = searchParams.get('tab');
    return isMainTab(initialTab) ? initialTab : 'standings';
  });
  // The message board is for members only: a visitor to a public league has no Messages tab
  // (and a ?tab=messages link lands on Standings).
  const visibleTabs = MAIN_TABS.filter((t) => !(showPublicView && t === 'messages'));
  const mainTab: MainTab = visibleTabs.includes(mainTabState) ? mainTabState : 'standings';
  const [selectedQuarterId, setSelectedQuarterId] = useState<string>(() => quarterId(currentQuarter()));
  const [showNewDraftFlow, setShowNewDraftFlow] = useState(false);

  /** Pending invite for this league, if the current user hasn't joined yet */
  const myInvite = useMemo(
    () => pendingInvites.find(inv => inv.league_id === leagueId) ?? null,
    [pendingInvites, leagueId],
  );
  const [inviteActionLoading, setInviteActionLoading] = useState<'accept' | 'decline' | null>(null);

  // ── Scheduled draft detail modal ──────────────────────────────────────────
  const [detailModalEntry, setDetailModalEntry] = useState<LeagueDraftEntry | null>(null);

  /** Entry ID currently being opened as a draft room (shows loading state on button) */
  const [openingDraftId, setOpeningDraftId] = useState<string | null>(null);

  /** Entry pending admin delete confirmation */
  const [entryToDelete, setEntryToDelete] = useState<LeagueDraftEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  /** One hour threshold — within this window admins can open the draft room */
  const ONE_HOUR_MS = 60 * 60 * 1000;

  useEffect(() => {
    setShowNewDraftFlow(false);
  }, [leagueId]);

  /** Keep selection valid if it ever falls outside the known quarters (falls back to current). */
  useEffect(() => {
    if (selectedQuarterId === 'all-time') return;
    if (!quarters.some(q => quarterId(q) === selectedQuarterId)) {
      setSelectedQuarterId(quarterId(activeQuarter));
    }
  }, [quarters, selectedQuarterId, activeQuarter]);

  const effectiveQuarter: Quarter | undefined =
    selectedQuarterId === 'all-time' ? undefined : parseQuarterId(selectedQuarterId);

  const { standings: allTimeStandings, loading: allTimeLoading } = useLeagueStandings(
    effectiveQuarter ? undefined : leagueId,
  );
  const { standings: seasonStandings, loading: seasonLoading } = useLeagueSeasonStandings(
    leagueId, effectiveQuarter,
  );

  // For someone who isn't in a public league: everyone's public picture, whichever season is showing.
  const { standings: publicStandings } = useLeagueStandings(showPublicView ? leagueId : undefined);

  const standings = effectiveQuarter ? seasonStandings : allTimeStandings;
  const standingsLoading = effectiveQuarter ? seasonLoading : allTimeLoading;

  const isAdmin = league?.admin_id === user?.id;

  // ── Open draft room (admin only, within 1hr of scheduled time) ────────────
  // Calls the RPC which creates the draft and pre-joins ALL selected members
  // into draft_participants. Admin then navigates to /draft/:id (the lobby).
  // Members on the league page get a realtime refresh via useLeagueDrafts and
  // see the card change to "Join Draft" → /draft/:id.
  const handleOpenDraftRoom = useCallback(
    async (entry: LeagueDraftEntry) => {
      if (openingDraftId) return;
      setOpeningDraftId(entry.id);
      try {
        const { data: draftId, error } = await (supabase as any).rpc(
          'start_league_scheduled_draft',
          { p_entry_id: entry.id },
        );
        if (error || !draftId) {
          toast({
            title: 'Could not open draft room',
            description: error?.message ?? 'Something went wrong. Please try again.',
            variant: 'destructive',
          });
          setOpeningDraftId(null);
          return;
        }
        navigate(`/draft/${draftId}`);
      } catch (err: any) {
        toast({
          title: 'Could not open draft room',
          description: err?.message ?? 'Unexpected error.',
          variant: 'destructive',
        });
        setOpeningDraftId(null);
      }
    },
    [openingDraftId, navigate, toast],
  );

  // ── Scheduled draft click handler ─────────────────────────────────────────
  const handleScheduledDraftClick = useCallback(
    (entry: LeagueDraftEntry) => {
      if (!entry.scheduled_at) return;
      if (showPublicView) {
        setDetailModalEntry(entry);
        return;
      }
      const msUntil = new Date(entry.scheduled_at).getTime() - Date.now();
      if (msUntil <= ONE_HOUR_MS) {
        if (isAdmin) {
          handleOpenDraftRoom(entry);
        } else {
          toast({
            title: 'Waiting for the admin',
            description: "The admin will open the draft room. You'll see a \"Join Draft\" button as soon as it's ready.",
          });
        }
      } else {
        // More than an hour away — show detail modal
        setDetailModalEntry(entry);
      }
    },
    [isAdmin, showPublicView, handleOpenDraftRoom, toast],
  );

  const draftInSelectedScope = useCallback(
    (d: LeagueDraftEntry) => {
      if (!effectiveQuarter) return true;
      const dateStr = d.scheduled_at ?? d.draft?.created_at;
      if (!dateStr) return false;
      return quartersEqual(getQuarter(dateStr), effectiveQuarter);
    },
    [effectiveQuarter],
  );

  // Scheduled (upcoming) drafts are always shown regardless of quarter scope —
  // they're future placeholders shown in their own "Scheduled" section.
  const scheduled = useMemo(
    () => drafts.filter(d => draftKind(d) === 'scheduled'),
    [drafts],
  );
  const active = useMemo(
    () => drafts.filter(d => draftKind(d) === 'active').filter(draftInSelectedScope),
    [drafts, draftInSelectedScope],
  );
  const completed = useMemo(
    () => drafts.filter(d => draftKind(d) === 'completed').filter(draftInSelectedScope),
    [drafts, draftInSelectedScope],
  );

  const [specDraftData, setSpecDraftData] = useState<Map<string, { name: string; photo_url: string | null }>>(
    () => new Map(),
  );

  const linkedDraftIdsKey = useMemo(
    () =>
      [...new Set(drafts.filter(d => d.draft_id).map(d => d.draft_id as string))]
        .sort()
        .join(','),
    [drafts],
  );

  // Each member's number and place per draft. Read again when a draft joins the league or one of them finishes.
  const finishedDraftsKey = useMemo(
    () => drafts.filter(d => d.draft_id && draftKind(d) === 'completed').map(d => d.draft_id as string).sort().join(','),
    [drafts],
  );
  const draftResults = useLeagueDraftResults(leagueId, `${linkedDraftIdsKey}|${finishedDraftsKey}`);
  const myResults = useMemo(
    () => new Map(draftResults.filter(r => r.user_id === user?.id).map(r => [r.draft_id, r])),
    [draftResults, user?.id],
  );

  const [draftPickData, setDraftPickData] = useState<{
    metrics: Record<string, LeagueDraftMetricPack>;
    participants: DraftParticipantRow[];
  } | null>(null);

  useEffect(() => {
    const opts: string[] = [];
    const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const d of drafts) {
      if (d.draft?.theme === 'spec-draft' && d.draft.option) opts.push(d.draft.option);
      if (!d.draft_id && d.draft_type === 'spec-draft' && d.theme && uuidLike.test(d.theme)) {
        opts.push(d.theme);
      }
    }
    const unique = [...new Set(opts)];
    if (unique.length === 0) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.from('spec_drafts').select('id, name, photo_url').in('id', unique);
      if (error || cancelled || !data) return;
      setSpecDraftData(prev => {
        const next = new Map(prev);
        for (const row of data as { id: string; name: string; photo_url: string | null }[]) {
          next.set(row.id, { name: row.name, photo_url: row.photo_url });
        }
        return next;
      });
    })();
    return () => { cancelled = true; };
  }, [drafts]);

  useEffect(() => {
    if (!linkedDraftIdsKey) {
      setDraftPickData(null);
      return;
    }
    const ids = linkedDraftIdsKey.split(',').filter(Boolean);
    if (ids.length === 0) {
      setDraftPickData(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const [picksRes, partsRes] = await Promise.all([
        supabase.from('draft_picks').select('draft_id, calculated_score, player_name').in('draft_id', ids),
        supabase.from('draft_participants').select('draft_id, user_id, participant_name, status').in('draft_id', ids),
      ]);
      if (cancelled) return;
      if (picksRes.error || partsRes.error) {
        setDraftPickData(null);
        return;
      }
      const picks = picksRes.data ?? [];
      const participants = (partsRes.data ?? []) as DraftParticipantRow[];
      const metrics: Record<string, LeagueDraftMetricPack> = {};
      for (const id of ids) {
        metrics[id] = buildLeagueDraftMetrics(id, picks, participants);
      }
      setDraftPickData({ metrics, participants });
    })();
    return () => { cancelled = true; };
  }, [linkedDraftIdsKey]);

  const handleViewLeagueDraft = useCallback(
    (entry: LeagueDraftEntry) => {
      const id = entry.draft_id;
      if (!id) return;
      if (entry.draft?.is_complete) {
        navigate(`/final-scores/${id}`);
      } else {
        navigate(`/draft/${id}`);
      }
    },
    [navigate],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!entryToDelete || deleting) return;
    setDeleting(true);
    const ok = await removeScheduledDraft(entryToDelete.id);
    setDeleting(false);
    setEntryToDelete(null);
    if (!ok) {
      toast({ title: 'Could not remove draft', description: 'Something went wrong. Please try again.', variant: 'destructive' });
    }
  }, [entryToDelete, deleting, removeScheduledDraft, toast]);

  const handleAcceptInvite = useCallback(async () => {
    if (!myInvite || inviteActionLoading) return;
    setInviteActionLoading('accept');
    const acceptedLeagueId = await acceptInvite(myInvite.id);
    if (acceptedLeagueId) {
      // Reload so every membership-gated query (members, drafts, standings,
      // message board, etc.) re-fetches with the user's new access.
      window.location.reload();
      return;
    }
    setInviteActionLoading(null);
    toast({ title: 'Could not accept invite', description: 'Something went wrong. Please try again.', variant: 'destructive' });
  }, [myInvite, inviteActionLoading, acceptInvite, toast]);

  const handleDeclineInvite = useCallback(async () => {
    if (!myInvite || inviteActionLoading) return;
    setInviteActionLoading('decline');
    const ok = await declineInvite(myInvite.id);
    setInviteActionLoading(null);
    if (ok) {
      navigate('/profile');
    } else {
      toast({ title: 'Could not decline invite', description: 'Something went wrong. Please try again.', variant: 'destructive' });
    }
  }, [myInvite, inviteActionLoading, declineInvite, navigate, toast]);

  if (leagueLoading || invitesLoading || publicInfoLoading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center font-brockmann"
        style={{ background: MOVIE_DRAFTER_PURPLE_SHELL }}
      >
        <p className="text-sm text-[#FCFFFF]">Loading…</p>
      </div>
    );
  }

  if (!league) {
    return (
      <div
        className="flex min-h-screen flex-col items-center justify-center gap-6 p-4 font-brockmann"
        style={{ background: MOVIE_DRAFTER_PURPLE_SHELL }}
      >
        <p className="m-0 text-sm text-greyscale-blue-200">League not found.</p>
        <Button variant="outline" onClick={() => navigate(user ? '/profile' : '/league')}>
          {user ? 'Back to profile' : 'Back to leagues'}
        </Button>
      </div>
    );
  }

  // ── Invite preview: the user has a pending invite to this league but
  // hasn't joined yet. Show Accept/Decline instead of the full dashboard
  // (most of which would be empty/inaccessible until they're a member).
  if (myInvite && !isMember) {
    return (
      <>
        <Helmet>
          <title>{league.name} — Movie Drafter</title>
          <meta name="robots" content="noindex" />
        </Helmet>
        <div
          className="flex min-h-screen flex-col items-center justify-center gap-6 p-4 font-brockmann"
          style={{ background: MOVIE_DRAFTER_PURPLE_SHELL }}
        >
          <div
            className="flex w-full max-w-[420px] flex-col items-center gap-4 rounded-card bg-greyscale-purp-900 p-6 text-center"
            style={{ boxShadow: 'var(--shadow-card-glow)', borderLeft: '3px solid #7142FF' }}
          >
            <p className="m-0 font-brockmann text-xs font-semibold uppercase tracking-[0.2em] text-brand-primary">
              League invite
            </p>
            <h1 className="m-0 font-brockmann text-xl font-bold leading-7 tracking-[0.8px] text-greyscale-blue-100">
              {league.name}
            </h1>
            <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">
              {myInvite.inviter?.name ?? 'Someone'} invited you to join this league.
            </p>
            <div className="flex w-full flex-wrap justify-center gap-3 pt-2">
              <Button
                className="bg-brand-primary text-greyscale-blue-100 hover:bg-purple-300 font-brockmann"
                disabled={inviteActionLoading !== null}
                onClick={handleAcceptInvite}
              >
                {inviteActionLoading === 'accept' ? 'Joining…' : 'Accept invite'}
              </Button>
              <Button
                variant="outline"
                className="border-greyscale-purp-500 text-greyscale-blue-300 hover:border-greyscale-blue-300 hover:bg-transparent hover:text-greyscale-blue-100 font-brockmann"
                disabled={inviteActionLoading !== null}
                onClick={handleDeclineInvite}
              >
                {inviteActionLoading === 'decline' ? 'Declining…' : 'Decline'}
              </Button>
            </div>
            <Button
              variant="ghost"
              className="font-brockmann text-greyscale-blue-300 hover:text-greyscale-blue-100"
              onClick={() => navigate('/profile')}
            >
              Back to profile
            </Button>
          </div>
        </div>
      </>
    );
  }

  const standingsHeading = effectiveQuarter
    ? `${quarterLabel(effectiveQuarter).toUpperCase()} STANDINGS`
    : 'ALL-TIME STANDINGS';

  const seasonSelect = (
    <Select value={selectedQuarterId} onValueChange={setSelectedQuarterId}>
      <SelectTrigger
        className="h-auto w-full rounded-[2px] border-0 bg-[#1D1D1F] px-4 py-3 text-sm font-brockmann text-[#BDC3C2] outline outline-1 -outline-offset-1 outline-[#BDC3C2] focus:ring-0 focus:ring-offset-0 md:w-[min(100%,229px)]"
      >
        <SelectValue placeholder="Season" />
      </SelectTrigger>
      <SelectContent>
        {quarters.map(q => {
          const id = quarterId(q);
          return (
            <SelectItem key={id} value={id} className="font-brockmann">
              {quarterLabel(q)}
              {quartersEqual(q, activeQuarter) && (
                <span className="ml-2 text-xs text-purple-400">· current</span>
              )}
            </SelectItem>
          );
        })}
        <SelectItem value="all-time" className="font-brockmann">All time</SelectItem>
      </SelectContent>
    </Select>
  );

  // ── Public league bits ────────────────────────────────────────────────────
  const memberCap = publicInfo?.member_cap ?? league.member_cap ?? 50;
  const myMembership = members.find((m) => m.user_id === user?.id);
  // Members who were here before the league went public are told, and can leave.
  const joinedBeforePublic =
    !!myMembership && !!league.made_public_at && new Date(myMembership.joined_at) < new Date(league.made_public_at);
  const showNowPublicNotice = isPublic && isMember && !isAdmin && joinedBeforePublic && !noticeDismissed;

  const dismissNotice = () => {
    try {
      window.localStorage.setItem(noticeKey(leagueId), '1');
    } catch {
      // Private browsing: the notice just comes back next visit.
    }
    setNoticeDismissed(true);
  };

  const handleLeaveLeague = async () => {
    if (!user || !leagueId || leaving) return;
    setLeaving(true);
    const ok = await removeMember(leagueId, user.id);
    setLeaving(false);
    setConfirmLeave(false);
    if (ok) {
      navigate('/league');
    } else {
      toast({ title: 'Could not leave the league', description: 'Something went wrong. Please try again.', variant: 'destructive' });
    }
  };

  // The visitor's request: waiting for the admin, or turned down (asking is closed for a week).
  const requestWaiting = publicInfo?.my_request === 'pending';
  const requestDeclined = publicInfo?.my_request === 'declined';
  const requestButtonLabel =
    busyId !== null ? 'Sending…'
    : publicInfo?.blocked_me ? "Can't Join"
    : publicInfo?.is_full ? 'League Full'
    : requestWaiting ? 'Request Sent'
    : requestDeclined ? 'Not Accepted'
    : 'Request to Join';
  // Hover note on a declined request: when asking opens up again.
  const requestDeclinedTitle =
    requestDeclined && publicInfo?.my_request_retry_at
      ? `You can ask again on ${format(new Date(publicInfo.my_request_retry_at), 'MMM d')}`
      : undefined;
  // Who runs the league. A public league shows the admin's public name; a private one shows their name to its members.
  const adminName = isPublic
    ? (publicInfo?.admin_name ?? null)
    : (members.find((m) => m.user_id === league.admin_id)?.profile?.name ?? null);
  // Their picture: members read it from the member list, everyone else from the public standings.
  const adminPhoto =
    members.find((m) => m.user_id === league.admin_id)?.profile?.avatar_url
    ?? publicStandings.find((s) => s.user_id === league.admin_id)?.photo_url
    ?? null;
  // The admin: how many people are waiting to be let in.
  const waitingRequests = isPublic && isAdmin ? (publicInfo?.pending_requests ?? 0) : 0;

  return (
    <>
      <Helmet>
        <title>{league.name} — Movie Drafter</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div
        className="min-h-screen w-full inline-flex flex-col items-center px-3 pt-6 pb-12 font-brockmann md:px-6 md:pt-5"
        style={{ background: MOVIE_DRAFTER_PURPLE_SHELL }}
      >
        <div className="flex w-full max-w-[1400px] flex-col items-center gap-6">
          {/* Hero — mobile: trophy absolute left; copy + settings align bottom */}
          <div className="relative w-full px-3 py-6 md:flex md:flex-nowrap md:items-center md:gap-0 md:px-6">
            <div
              className="pointer-events-none absolute -left-8 top-0 h-[118px] w-[124px] opacity-70 mix-blend-screen md:relative md:left-auto md:top-auto md:shrink-0"
              aria-hidden
            >
              <img
                src={leagueTrophyIllustration}
                alt=""
                width={124}
                height={118}
                decoding="async"
                className="h-full w-full object-contain object-center"
              />
            </div>
            <div className="relative flex w-full flex-1 flex-wrap items-end justify-end gap-6 md:-ml-10 md:flex-nowrap md:items-start md:justify-start">
              <div className="flex min-w-0 flex-1 flex-col gap-4 md:min-h-[94px]">
                <h1 className="m-0 font-chaney text-[48px] font-normal leading-[50px] tracking-wide text-greyscale-blue-100">
                  {league.name}
                </h1>
                {isPublic && (
                  // Under the title on a phone (the trophy sits top-left there), above it from tablet up.
                  <p className="m-0 text-xs font-semibold uppercase tracking-[0.2em] text-brand-primary md:order-first">
                    Public league
                  </p>
                )}
                {showPublicView && publicInfo ? (
                  <p className="m-0 text-xl font-medium leading-7 text-greyscale-blue-100">
                    {publicInfo.member_count} of {publicInfo.member_cap} members · {publicInfo.drafts_played}{' '}
                    {publicInfo.drafts_played === 1 ? 'draft' : 'drafts'} played
                  </p>
                ) : (
                  <p className="m-0 text-xl font-medium leading-7 text-greyscale-blue-100">
                    {isPublic ? `${members.length} of ${memberCap} members` : `${members.length} ${members.length === 1 ? 'member' : 'members'}`}
                    {' · '}
                    {drafts.length} {drafts.length === 1 ? 'draft' : 'drafts'}
                  </p>
                )}
                {adminName && (
                  <div className="-mt-1 flex items-center gap-2">
                    <span className="text-sm font-normal leading-5 text-[#BDC3C2]">Admin</span>
                    <span className="flex min-w-0 items-center gap-2 rounded-full bg-[var(--UI-Primary,#1D1D1F)] py-1.5 pl-2 pr-4 outline outline-1 outline-offset-[-1px] outline-[#49474B]">
                      <IdentityAvatar name={adminName} avatarUrl={adminPhoto} />
                      <span className="truncate text-sm font-medium leading-5 text-greyscale-blue-100">{adminName}</span>
                    </span>
                  </div>
                )}
              </div>
              {showPublicView && (
                // On a phone the button gets its own full-width row under the text (it would squeeze the text otherwise).
                <div className="flex w-full shrink-0 flex-col items-stretch gap-2 md:w-auto md:items-end md:self-auto">
                  {/* The button says where things stand, so there is no sentence under it. */}
                  <button
                    type="button"
                    onClick={() => request(leagueId!)}
                    disabled={busyId !== null || !!publicInfo?.blocked_me || !!publicInfo?.is_full || requestWaiting || requestDeclined}
                    title={requestDeclinedTitle}
                    className="inline-flex h-12 w-full items-center justify-center rounded-[2px] bg-[#7142FF] px-6 text-center font-brockmann text-base font-semibold leading-6 tracking-[0.32px] text-[#FCFFFF] transition-colors hover:bg-[#5e32e0] disabled:pointer-events-none disabled:opacity-50 md:w-auto"
                  >
                    {requestButtonLabel}
                  </button>
                  {requestWaiting && (
                    <button
                      type="button"
                      onClick={() => void cancel(leagueId!)}
                      disabled={busyId !== null}
                      className="self-center border-0 bg-transparent p-0 font-brockmann text-xs font-semibold leading-4 text-[#BCB2FF] underline underline-offset-2 hover:text-white disabled:opacity-50 md:self-end"
                    >
                      Cancel request
                    </button>
                  )}
                </div>
              )}
              {waitingRequests > 0 && (
                <button
                  type="button"
                  onClick={() => navigate(`/league/${leagueId}/settings?tab=requests`)}
                  className="inline-flex shrink-0 items-center gap-2 self-end rounded-[2px] bg-[#7142FF] px-3 py-2 text-sm font-semibold leading-5 text-[#FCFFFF] transition-colors hover:bg-[#5e32e0] md:self-auto"
                >
                  <UserPlus className="size-4" aria-hidden />
                  <span className="text-center">
                    {waitingRequests} {waitingRequests === 1 ? 'Request' : 'Requests'} to Join
                  </span>
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => navigate(`/league/${leagueId}/settings`)}
                  className="inline-flex shrink-0 items-center gap-2 self-end rounded-[2px] bg-[#1D1D1F] px-3 py-2 outline outline-1 -outline-offset-1 outline-[#666469] transition-colors hover:bg-[#252528] md:self-auto"
                >
                  <Settings className="size-4 text-[#BDC3C2]" aria-hidden />
                  <span className="text-center text-sm font-medium leading-5 text-[#BDC3C2]">
                    Settings
                  </span>
                </button>
              )}
            </div>
          </div>

          {showNowPublicNotice && (
            <div
              role="status"
              className="flex w-full flex-col gap-4 rounded-card bg-[#160038] p-5 sm:flex-row sm:items-center sm:justify-between"
              style={{ outline: '1px solid #907AFF', outlineOffset: '-1px' }}
            >
              <div className="flex min-w-0 flex-col gap-1">
                <p className="m-0 text-base font-semibold leading-6 text-greyscale-blue-100">This league is now public</p>
                <p className="m-0 text-sm font-normal leading-5 text-[#BDC3C2]">
                  Your name and photo are visible to everyone. Emails never are.
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmLeave(true)}
                  className="inline-flex items-center justify-center rounded-[2px] bg-[#1D1D1F] px-4 py-2 text-sm font-medium leading-5 text-greyscale-blue-100 outline outline-1 -outline-offset-1 outline-[#666469] transition-colors hover:bg-[#252528]"
                >
                  Leave league
                </button>
                <button
                  type="button"
                  onClick={dismissNotice}
                  className="inline-flex items-center justify-center rounded-[2px] px-4 py-2 text-sm font-medium leading-5 text-[#BDC3C2] transition-colors hover:text-greyscale-blue-100"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Tabs + draft actions */}
          <div className="flex w-full flex-col gap-4 md:flex-row md:flex-wrap md:items-center md:justify-between">
            <SlidingTabs
              ariaLabel="League sections"
              idPrefix="league-tab"
              tabs={visibleTabs.map((key) => [key, MAIN_TAB_LABELS[key]] as const)}
              value={mainTab}
              onChange={setMainTab}
            />

            <div className="flex flex-wrap items-center gap-3">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => navigate(`/league/${leagueId}/settings?tab=schedule`)}
                  className="inline-flex items-center justify-center gap-2 rounded-[2px] bg-[#1D1D1F] px-6 py-3 text-center text-base font-semibold leading-6 tracking-[0.32px] text-greyscale-blue-100 outline outline-1 -outline-offset-1 outline-[#666469] transition-colors hover:bg-[#252528] font-brockmann"
                >
                  <CalendarClock className="size-5" aria-hidden />
                  Schedule Draft
                </button>
              )}
              {!isPublic && (
                <button
                  type="button"
                  aria-pressed={showNewDraftFlow}
                  onClick={() => setShowNewDraftFlow((v) => !v)}
                  className={cn(
                    'inline-flex items-center justify-center gap-2 rounded-[2px] px-6 py-3 text-center text-base font-semibold leading-6 tracking-[0.32px] transition-colors font-brockmann',
                    showNewDraftFlow
                      ? 'bg-[#2B2510] text-[#FFD60A]'
                      : 'bg-[#FFD60A] text-[#2B2D2D] hover:bg-[#e6c109]',
                  )}
                >
                  Start New Draft
                </button>
              )}
            </div>
          </div>

          {/* Public leagues have no "Start New Draft": the admin schedules drafts from the settings. */}
          {!isPublic && (
            <>
              {/*
                Stays mounted (not conditionally rendered) so the Special Drafts fetch
                happens once up front and doesn't re-flicker every time this is reopened.
                The grid-template-rows 0fr→1fr transition animates height without knowing
                the content's size ahead of time — the overflow-hidden clip doubles as the
                "mask" sliding down to reveal the panel as it expands.
              */}
              <div
                className={cn(
                  'grid w-full transition-[grid-template-rows] duration-700 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  showNewDraftFlow ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
                )}
              >
                <div className="overflow-hidden min-h-0" aria-hidden={!showNewDraftFlow} inert={!showNewDraftFlow}>
                  <div
                    className={cn(
                      'flex w-full flex-col gap-4 transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      showNewDraftFlow ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2',
                    )}
                  >
                    <HomeDraftSection
                      key={leagueId}
                      leagueId={leagueId}
                      showJoinDraft={false}
                      className="w-full max-w-[1400px] mx-auto px-0 pb-8 pt-0"
                      innerClassName="max-w-[1400px] mx-auto w-full space-y-8"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Tab bodies */}
          {mainTab === 'standings' && (
            <div
              className="flex w-full flex-col gap-6 self-stretch rounded-card p-6"
              style={{
                background: 'var(--Section-Container, #0E0E0F)',
                boxShadow: 'var(--shadow-card-glow)',
              }}
            >
              <div className="flex w-full flex-col gap-4 self-stretch sm:flex-row sm:items-center sm:justify-between">
                <h2 className="m-0 text-left text-2xl font-bold leading-8 tracking-[0.96px] text-greyscale-blue-100">
                  {standingsHeading}
                </h2>
                <div className="w-full sm:w-auto">{seasonSelect}</div>
              </div>

              {standingsLoading ? (
                <p className="py-8 text-center text-sm text-[#FCFFFF]">Loading standings…</p>
              ) : (
                <>
                  <SeasonStandingRows standings={standings} currentUserId={user?.id} />
                  {standings.length > 0 && completed.length > 0 && (
                    <LeagueStandingsChart
                      standings={standings}
                      completedDrafts={completed}
                      results={draftResults}
                      specDraftData={specDraftData}
                    />
                  )}
                </>
              )}
            </div>
          )}

          {mainTab === 'drafts' && (
            <div
              className="flex w-full flex-col gap-6 rounded-card p-6"
              style={{
                background: 'var(--Section-Container, #0E0E0F)',
                boxShadow: 'var(--shadow-card-glow)',
              }}
            >
              <div className="flex w-full flex-col gap-4 self-stretch sm:flex-row sm:items-center sm:justify-between">
                <h2 className="m-0 text-left text-2xl font-bold leading-8 tracking-[0.96px] text-greyscale-blue-100 font-brockmann">
                  {effectiveQuarter ? `${quarterLabel(effectiveQuarter).toUpperCase()} DRAFTS` : 'LEAGUE DRAFTS'}
                </h2>
                <div className="w-full sm:w-auto">{seasonSelect}</div>
              </div>

              <div className="flex flex-col gap-4">
                {draftsLoading && (
                  <p className="py-6 text-center text-sm text-[#FCFFFF] font-brockmann">Loading drafts…</p>
                )}

                {!draftsLoading && scheduled.length === 0 && active.length === 0 && completed.length === 0 && (
                  <div className="space-y-2 py-12 text-center">
                    <p className="m-0 text-sm text-greyscale-blue-300 font-brockmann">No drafts yet.</p>
                    {isAdmin && (
                      <p className="m-0 text-xs text-greyscale-blue-400 font-brockmann">
                        {isPublic ? 'Use Schedule Draft to set one up.' : 'Click Start New Draft below or schedule one in settings.'}
                      </p>
                    )}
                  </div>
                )}

                {!draftsLoading && scheduled.length > 0 && (
                  <div className="flex flex-col gap-4">
                    <p className="m-0 text-xs font-semibold uppercase tracking-widest text-greyscale-blue-400 font-brockmann">
                      Upcoming
                    </p>
                    {scheduled.map((entry) => {
                      const specId =
                        entry.draft_type === 'spec-draft' && entry.theme ? entry.theme : null;
                      const specMeta = specId ? specDraftData.get(specId) : undefined;
                      const withinHour = entry.scheduled_at
                        ? new Date(entry.scheduled_at).getTime() - Date.now() <= ONE_HOUR_MS
                        : false;
                      const isOpening = openingDraftId === entry.id;
                      // Admin within 1hr: "Open Draft Room". Admin otherwise: "Edit".
                      const adminLabel = withinHour
                        ? (isOpening ? 'Opening…' : 'Open Draft Room')
                        : 'Edit';
                      const adminHandler = withinHour
                        ? () => handleOpenDraftRoom(entry)
                        : () => navigate(`/league/${leagueId}/settings?tab=schedule&edit=${entry.id}`);
                      return (
                        <LeagueDraftCard
                          key={entry.id}
                          entry={entry}
                          headline={upcomingScheduledHeadline(entry, specMeta)}
                          specInfo={entry.draft_type === 'spec-draft' ? specMeta : undefined}
                          participantCount={0}
                          categoriesCount={entry.categories?.length ?? 0}
                          displayDate={entry.scheduled_at ? new Date(entry.scheduled_at) : null}
                          isScheduled
                          isComplete={false}
                          isMultiplayer={!!entry.is_multiplayer}
                          canEditSchedule={!!isAdmin}
                          viewLabel={isAdmin ? adminLabel : 'View Details'}
                          viewDisabled={isAdmin && isOpening}
                          onView={isAdmin ? adminHandler : () => handleScheduledDraftClick(entry)}
                          onDetails={!isAdmin ? () => handleScheduledDraftClick(entry) : undefined}
                        />
                      );
                    })}
                  </div>
                )}

                {!draftsLoading && active.length > 0 && (
                  <div className="flex flex-col gap-4">
                    <p className="m-0 text-xs font-semibold uppercase tracking-widest text-greyscale-blue-400 font-brockmann">
                      In progress
                    </p>
                    {active.map(entry => {
                      const id = entry.draft_id ?? '';
                      const m = draftPickData?.metrics[id];
                      const participants = draftPickData?.participants ?? [];
                      const placement =
                        user && m
                          ? draftPlacementRank(user.id, participants, id, m.byParticipantName)
                          : null;
                      // League members are pre-joined into draft_participants when the
                      // admin opens the draft room — never send them through the
                      // invite-code join flow. Always navigate directly to /draft/:id.
                      // Their draft_participants row starts as 'invited' until they
                      // open the draft for the first time (load_draft_unified flips it
                      // to 'joined'), so "Continue Draft" is misleading the first time
                      // — show "Join Draft" until this viewer has actually shown up.
                      const viewerParticipant = user
                        ? participants.find(p => p.draft_id === id && p.user_id === user.id)
                        : undefined;
                      const viewerHasJoined = viewerParticipant?.status === 'joined';
                      return (
                        <LeagueDraftCard
                          key={entry.id}
                          entry={entry}
                          specInfo={entry.draft?.theme === 'spec-draft' ? specDraftData.get(entry.draft.option ?? '') : undefined}
                          participantCount={m?.participantCount ?? 0}
                          categoriesCount={entry.draft?.categories?.length ?? entry.categories?.length ?? 0}
                          displayDate={entry.draft?.created_at ? new Date(entry.draft.created_at) : null}
                          isScheduled={false}
                          isComplete={false}
                          // Prefer the live drafts.is_multiplayer when the secondary join
                          // succeeded; fall back to league_drafts.is_multiplayer (always
                          // readable by members via is_league_member RLS) so the badge
                          // doesn't flip to "Local" just because the drafts-table fetch
                          // was blocked (e.g. member not yet in draft_participants).
                          // start_league_scheduled_draft always keeps these two in sync.
                          isMultiplayer={entry.draft ? !!entry.draft.is_multiplayer : !!entry.is_multiplayer}
                          placementRank={placement}
                          viewLabel={showPublicView ? 'In progress' : viewerHasJoined ? 'Continue Draft' : 'Join Draft'}
                          viewDisabled={showPublicView}
                          onView={() => handleViewLeagueDraft(entry)}
                          onDelete={isAdmin ? () => setEntryToDelete(entry) : undefined}
                        />
                      );
                    })}
                  </div>
                )}

                {!draftsLoading && completed.length > 0 && (
                  <div className="flex flex-col gap-4">
                    <p className="m-0 text-xs font-semibold uppercase tracking-widest text-greyscale-blue-400 font-brockmann">
                      Completed
                    </p>
                    {completed.map(entry => {
                      const id = entry.draft_id!;
                      const m = draftPickData?.metrics[id];
                      const participants = draftPickData?.participants ?? [];
                      // Once the draft counts, its place and number come from the database (the Final Scores page's own
                      // order). While it waits, neither is shown. A draft too old to have a par keeps its plain placement.
                      const result = myResults.get(id);
                      const waiting = result ? waitingLabel(result.state) : null;
                      const placement = result?.counted
                        ? result.finish
                        : waiting
                          ? null
                          : user && m
                            ? draftPlacementRank(user.id, participants, id, m.byParticipantName)
                            : null;
                      return (
                        <LeagueDraftCard
                          key={entry.id}
                          entry={entry}
                          specInfo={entry.draft?.theme === 'spec-draft' ? specDraftData.get(entry.draft.option ?? '') : undefined}
                          participantCount={m?.participantCount ?? 0}
                          categoriesCount={entry.draft?.categories?.length ?? entry.categories?.length ?? 0}
                          displayDate={entry.draft?.created_at ? new Date(entry.draft.created_at) : null}
                          isScheduled={false}
                          isComplete
                          // See "In progress" card above: fall back to league_drafts.is_multiplayer
                          // when the secondary drafts-table join didn't return a row.
                          isMultiplayer={entry.draft ? !!entry.draft.is_multiplayer : !!entry.is_multiplayer}
                          placementRank={placement}
                          draftNumber={result?.counted ? result.draft_number : null}
                          waiting={waiting}
                          viewLabel="View Draft"
                          onView={() => handleViewLeagueDraft(entry)}
                          onDelete={isAdmin ? () => setEntryToDelete(entry) : undefined}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {mainTab === 'messages' && (
            <div className="w-full max-w-[768px] self-center">
              <LeagueMessageBoard leagueId={leagueId!} isAdmin={isAdmin} canReport={isPublic} layout="dashboard" />
            </div>
          )}

        </div>
      </div>

      {joinPrompt}

      {/* Leave a league that has just gone public */}
      <AlertDialog open={confirmLeave} onOpenChange={(open) => { if (!leaving) setConfirmLeave(open); }}>
        <AlertDialogContent className="font-brockmann bg-[#0E0E0F] border border-[#49474B]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-greyscale-blue-100">Leave this league?</AlertDialogTitle>
            <AlertDialogDescription className="text-greyscale-blue-400">
              You will no longer appear in its standings. Because the league is public you can ask to join again later
              with the Request to Join button.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="rounded-[2px] border-[#49474B] bg-transparent text-greyscale-blue-300 hover:bg-[#1D1D1F] hover:text-greyscale-blue-100"
              disabled={leaving}
            >
              Stay
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); void handleLeaveLeague(); }}
              disabled={leaving}
              className="rounded-[2px] bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
            >
              {leaving ? 'Leaving…' : 'Leave league'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Scheduled draft detail modal (>1 hour before draft) */}
      <ScheduledDraftDetailModal
        entry={detailModalEntry}
        specName={
          detailModalEntry?.draft_type === 'spec-draft' && detailModalEntry.theme
            ? specDraftData.get(detailModalEntry.theme)?.name
            : undefined
        }
        isAdmin={isAdmin}
        leagueId={leagueId ?? ''}
        open={!!detailModalEntry}
        onClose={() => setDetailModalEntry(null)}
        onEditSettings={() => {
          setDetailModalEntry(null);
          navigate(`/league/${leagueId}/settings`);
        }}
      />

      {/* Delete draft confirmation (admin only) */}
      <AlertDialog open={!!entryToDelete} onOpenChange={(open) => { if (!open) setEntryToDelete(null); }}>
        <AlertDialogContent className="font-brockmann bg-[#0E0E0F] border border-[#49474B]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-greyscale-blue-100">Remove from league history?</AlertDialogTitle>
            <AlertDialogDescription className="text-greyscale-blue-400">
              This removes the draft entry from this league's history. The draft itself is not deleted — it will still be accessible via its direct link. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="rounded-[2px] border-[#49474B] bg-transparent text-greyscale-blue-300 hover:bg-[#1D1D1F] hover:text-greyscale-blue-100"
              disabled={deleting}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              disabled={deleting}
              className="rounded-[2px] bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
            >
              {deleting ? 'Removing…' : 'Remove'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

export default LeaguePage;
