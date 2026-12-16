import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import {
  ArrowLeft,
  Crown,
  Mail,
  Search,
  UserMinus,
  Send,
  X,
  CalendarDays,
  Clock,
  Pencil,
  Check,
  Trash2,
  Monitor,
  Wifi,
  UserPlus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Form } from '@/components/ui/form';
import { useForm } from 'react-hook-form';
import EnhancedCategoriesForm from '@/components/EnhancedCategoriesForm';
import { type DraftSetupForm } from '@/hooks/useDraftForm';
import { useDraftCategories } from '@/hooks/useDraftCategories';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  useLeague,
  useLeagueDrafts,
  useLeagueMembers,
  useLeagueActions,
  useLeagueJoinRequests,
  type LeagueJoinRequest,
} from '@/hooks/useLeagues';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { MOVIE_DRAFTER_PURPLE_SHELL } from '@/lib/pageGradients';
import { format, formatDistanceToNow } from 'date-fns';
import { cn } from '@/lib/utils';
import { usePeopleSearch } from '@/hooks/usePeopleSearch';
import { ActorPortrait } from '@/components/ActorPortrait';
import { HeaderIcon3 } from '@/components/HeaderIcon3';
import { LeagueVisibilityCard } from '@/components/league/LeagueVisibilityCard';
import { PersonIcon, CalendarIcon, MultiPersonIcon } from '@/components/icons';
import {
  fetchPublicSpecDraftSummaries,
  type PublicSpecDraftSummary,
} from '@/services/publicSpecDrafts';

// ─────────────────────────────────────────────────────────────────────────────

const TAB_IDS = ['general', 'schedule', 'invite', 'requests'] as const;
type TabId = (typeof TAB_IDS)[number];

const NAV_ITEMS: { id: TabId; label: string }[] = [
  { id: 'general', label: 'General Information' },
  { id: 'schedule', label: 'Schedule Draft' },
  { id: 'invite', label: 'Invite Members' },
];

/** Only a public league has join requests. */
const REQUESTS_NAV_ITEM: { id: TabId; label: string } = { id: 'requests', label: 'Join Requests' };

type ScheduleSlice = 'filmography' | 'year' | 'alternate';

/** A draft in a public league is hand-picked: 2 to 6 players, the admin included. */
const PUBLIC_DRAFT_MIN_PLAYERS = 2;
const PUBLIC_DRAFT_MAX_PLAYERS = 6;

/** What the database shows for a member of a public league who has not chosen a public name yet. */
const NO_PUBLIC_NAME = 'Member';

function sectionShellProps() {
  return {
    className: 'rounded-card p-4 text-greyscale-blue-100 md:p-6',
    style: { background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' } as React.CSSProperties,
  };
}

const inputDark =
  'bg-[#252528] border border-[#49474B] text-greyscale-blue-50 placeholder:text-greyscale-blue-400 focus-visible:ring-purple-400/40';

/** Dark field + light native date-picker control icon */
const inputDateDark = cn(inputDark, 'date-input-icon-light');

const draftFieldOutline = { outline: '1px solid #666469', outlineOffset: '-1px' } as const;

// Temporarily hidden: letting league admins search all Movie Drafter
// profiles by display name to invite them feels like a privacy/security
// risk for now. The feature stays in the code (just not rendered) so it's
// easy to bring back later. NOTE: handleUserSearch reads the profiles table
// directly, and the table is now private (you can only read your own row), so
// it would find nobody. To bring this back, add a purpose-built search function
// first (names and avatars only, league admins only); do not reopen the table.
const SHOW_INVITE_BY_DISPLAY_NAME = false;

const draftInputClass =
  'rounded-[2px] bg-greyscale-purp-850 text-greyscale-blue-100 placeholder:text-greyscale-blue-500 border-0 focus:border-0 focus-visible:ring-0 font-brockmann font-medium text-sm leading-5';

const draftSelectTriggerClass = cn(
  draftInputClass,
  'h-auto px-4 py-3 focus:ring-0 focus:ring-offset-0 w-full',
);

const getInitials = (name: string | null | undefined) =>
  !name ? '?' : name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);

function personSubtitle(p: {
  known_for_department?: string | null;
  known_for?: { title?: string; name?: string }[];
}) {
  const dept = p.known_for_department ?? 'Film';
  const titles = (p.known_for ?? [])
    .slice(0, 3)
    .map((m) => m?.title ?? m?.name)
    .filter(Boolean)
    .join(', ');
  return titles ? `${dept} • Known for ${titles}` : dept;
}

function NavButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'self-stretch px-3 py-1.5 flex justify-start items-center border-l-2 text-left whitespace-nowrap',
        active ? 'border-purple-300' : 'border-transparent',
      )}
      style={{ fontFamily: 'Brockmann', fontWeight: 600 }}
    >
      <span
        className={cn(
          'text-base leading-6 tracking-[0.32px]',
          active ? 'text-purple-300' : 'text-greyscale-blue-100',
        )}
      >
        {label}
      </span>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

const LeagueSettings = () => {
  const { leagueId } = useParams<{ leagueId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();

  const rawTab = searchParams.get('tab') ?? 'general';
  const activeTab: TabId = TAB_IDS.includes(rawTab as TabId) ? (rawTab as TabId) : 'general';

  const setTab = useCallback(
    (id: TabId) => {
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          p.set('tab', id);
          return p;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const { league, loading: leagueLoading, refetch: refetchLeague } = useLeague(leagueId);
  const { members, loading: membersLoading, refetch: refetchMembers } = useLeagueMembers(leagueId);
  const { drafts, refetch: refetchDrafts } = useLeagueDrafts(leagueId);
  const {
    updateLeagueName,
    scheduleDraft,
    updateScheduledDraft,
    removeScheduledDraft,
    removeMember,
    removeAndBlockMember,
    inviteByUsername,
    approveJoinRequest,
    declineJoinRequest,
  } = useLeagueActions();

  const [adminProfile, setAdminProfile] = useState<{ name: string | null; email: string | null }>({
    name: null,
    email: null,
  });

  // ── General ──
  const [newName, setNewName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [editingLeagueName, setEditingLeagueName] = useState(false);

  // ── Schedule draft ──
  const [schedDatePart, setSchedDatePart] = useState('');
  const [schedTimePart, setSchedTimePart] = useState('');
  const [schedNotes, setSchedNotes] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [scheduleSlice, setScheduleSlice] = useState<ScheduleSlice>('filmography');
  const [schedIsMultiplayer, setSchedIsMultiplayer] = useState(false);
  const [altDraftType, setAltDraftType] = useState<'classic' | 'spec-draft'>('classic');
  const [yearThemeInput, setYearThemeInput] = useState('');
  const [personSearch, setPersonSearch] = useState('');
  const { people: personResults, loading: peopleSearching } = usePeopleSearch(personSearch);
  type PersonRow = NonNullable<(typeof personResults)[0]>;
  const [selectedPerson, setSelectedPerson] = useState<PersonRow | null>(null);
  const [specSummaries, setSpecSummaries] = useState<PublicSpecDraftSummary[]>([]);
  const scheduleCategoryForm = useForm<DraftSetupForm>({
    defaultValues: { participants: [], categories: [] },
  });
  const [specDraftId, setSpecDraftId] = useState('');
  // Player selection: UUIDs of members included in this draft (empty = all)
  const [schedPlayerIds, setSchedPlayerIds] = useState<string[]>([]);
  // Edit mode: non-null when editing an existing scheduled entry
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  // Entry pending deletion confirmation
  const [entryToDelete, setEntryToDelete] = useState<string | null>(null);

  useEffect(() => {
    if (scheduleSlice === 'alternate' && altDraftType === 'spec-draft' && specSummaries.length === 0) {
      fetchPublicSpecDraftSummaries().then(setSpecSummaries);
    }
  }, [scheduleSlice, altDraftType, specSummaries.length]);

  useEffect(() => {
    if (scheduleSlice === 'alternate') {
      scheduleCategoryForm.reset({ participants: [], categories: [] });
    }
  }, [scheduleSlice, scheduleCategoryForm]);

  useEffect(() => {
    setSelectedPerson(null);
    setPersonSearch('');
    scheduleCategoryForm.reset({ participants: [], categories: [] });
  }, [scheduleSlice, scheduleCategoryForm]);

  // ── Invite ──
  const [emailInput, setEmailInput] = useState('');
  const [emailList, setEmailList] = useState<string[]>([]);
  const [sendingEmails, setSendingEmails] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [searchResults, setSearchResults] = useState<{ id: string; display_name: string | null; photo_url: string | null }[]>([]);
  const [searching, setSearching] = useState(false);
  const [sendingInvite, setSendingInvite] = useState<string | null>(null);
  const [memberToRemove, setMemberToRemove] = useState<string | null>(null);

  useEffect(() => {
    if (league) setNewName(league.name);
  }, [league]);

  // The admin is a member, so their name and email come from the member list (which is loaded through
  // get_league_profiles) rather than from a separate read of their profile.
  useEffect(() => {
    const adminRow = members.find((m) => m.user_id === league?.admin_id);
    if (adminRow?.profile) {
      setAdminProfile({ name: adminRow.profile.name, email: adminRow.profile.email });
    }
  }, [members, league?.admin_id]);

  useEffect(() => {
    if (!leagueLoading && league && league.admin_id !== user?.id) {
      navigate(`/league/${leagueId}`);
    }
  }, [league, leagueLoading, user, leagueId, navigate]);

  const isPublicLeague = league?.visibility === 'public';

  // Join requests (public leagues only): who is waiting, and the answer being sent for one of them.
  const { requests: joinRequests, loading: joinRequestsLoading, reload: reloadJoinRequests } =
    useLeagueJoinRequests(leagueId, isPublicLeague);
  const [answeringRequest, setAnsweringRequest] = useState<string | null>(null);
  const [requestToBlock, setRequestToBlock] = useState<LeagueJoinRequest | null>(null);
  // Kept apart from requestToBlock so the box still names the person while it fades out.
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const leagueIsFull = members.length >= (league?.member_cap ?? 50);

  // A link to the Join Requests tab of a league that is not public (any more) lands on General.
  useEffect(() => {
    if (league && !isPublicLeague && activeTab === 'requests') setTab('general');
  }, [league, isPublicLeague, activeTab, setTab]);

  const answerRequest = async (r: LeagueJoinRequest, answer: 'approve' | 'decline' | 'block') => {
    setAnsweringRequest(r.user_id);
    const result =
      answer === 'approve'
        ? await approveJoinRequest(leagueId!, r.user_id)
        : await declineJoinRequest(leagueId!, r.user_id, answer === 'block');
    setAnsweringRequest(null);
    setBlockDialogOpen(false);
    if (result.ok) {
      toast({
        title:
          answer === 'approve' ? `${r.public_name} is now a member.`
          : answer === 'block' ? `${r.public_name} was declined and blocked.`
          : `${r.public_name} was declined.`,
      });
      refetchMembers();
    } else {
      toast({ title: "Couldn't answer this request", description: result.error, variant: 'destructive' });
    }
    // Read the list again either way: someone may have taken their request back in the meantime.
    reloadJoinRequests();
  };

  /** Who is ticked by default: everyone in a private league; only the admin in a public one (2 to 6 are hand-picked). */
  const defaultPlayerIds = useCallback(
    () => (isPublicLeague ? [league!.admin_id] : members.map((m) => m.user_id)),
    [isPublicLeague, league, members],
  );

  // Public league drafts are always played online (a local draft can't score points for strangers).
  useEffect(() => {
    if (isPublicLeague) setSchedIsMultiplayer(true);
  }, [isPublicLeague]);

  // When members load (and we're NOT already in edit mode), set the default player selection
  useEffect(() => {
    if (!membersLoading && members.length > 0 && !editingEntryId) {
      setSchedPlayerIds(defaultPlayerIds());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membersLoading, members.length, editingEntryId, isPublicLeague]);

  // Detect ?edit=<entryId> in the URL and pre-populate the scheduling form
  useEffect(() => {
    const editId = searchParams.get('edit');
    if (!editId || drafts.length === 0 || membersLoading) return;
    const entry = drafts.find((d) => d.id === editId && !d.draft_id);
    if (!entry) return;

    setEditingEntryId(editId);
    setTab('schedule');

    // Date / time
    if (entry.scheduled_at) {
      const dt = new Date(entry.scheduled_at);
      setSchedDatePart(dt.toISOString().slice(0, 10));
      // format HH:mm in local time
      const hh = String(dt.getHours()).padStart(2, '0');
      const mm = String(dt.getMinutes()).padStart(2, '0');
      setSchedTimePart(`${hh}:${mm}`);
    }

    // Multiplayer
    setSchedIsMultiplayer(isPublicLeague ? true : !!entry.is_multiplayer);

    // Notes
    setSchedNotes(entry.notes ?? '');

    // Draft type / theme
    const t = entry.draft_type;
    if (t === 'filmography' || t === 'people') {
      setScheduleSlice('filmography');
      // Reconstruct a minimal PersonRow so the UI shows the selection
      if (entry.theme) {
        setSelectedPerson({ id: -1, name: entry.theme, profile_path: null, known_for_department: null, known_for: [] } as any);
      }
    } else if (t === 'year') {
      setScheduleSlice('year');
      setYearThemeInput(entry.theme ?? '');
    } else if (t === 'spec-draft') {
      setScheduleSlice('alternate');
      setAltDraftType('spec-draft');
      setSpecDraftId(entry.theme ?? '');
    } else {
      setScheduleSlice('alternate');
      setAltDraftType('classic');
    }

    // Categories
    if (entry.categories?.length) {
      scheduleCategoryForm.reset({ participants: [], categories: entry.categories });
    }

    // Player selection: use saved player_ids or fall back to all members
    if (entry.player_ids?.length) {
      setSchedPlayerIds(entry.player_ids);
    } else {
      setSchedPlayerIds(defaultPlayerIds());
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get('edit'), drafts.length, membersLoading]);

  const scheduleTheme =
    scheduleSlice === 'year' ? 'year' : scheduleSlice === 'filmography' ? 'people' : null;
  const scheduleCategories = useDraftCategories(scheduleTheme);
  const scheduleSelectedOption =
    scheduleSlice === 'filmography'
      ? selectedPerson?.name ?? ''
      : scheduleSlice === 'year'
        ? yearThemeInput.trim()
        : '';
  const selectedCategoriesList = scheduleCategoryForm.watch('categories') ?? [];
  const schedulePlayerCount = Math.max(schedPlayerIds.length || members.length, 2);
  const showScheduleCategories =
    scheduleSlice !== 'alternate'
    && scheduleCategories.length > 0
    && (scheduleSlice === 'year' || !!selectedPerson);

  const draftCountTotal = drafts.length;
  const scheduledEntries = useMemo(
    () => drafts.filter((d) => !d.draft_id && !!d.scheduled_at),
    [drafts],
  );

  // Must be defined before any early returns (Rules of Hooks)
  const resetScheduleForm = useCallback(() => {
    setSchedDatePart('');
    setSchedTimePart('');
    setSchedNotes('');
    setSchedIsMultiplayer(isPublicLeague);
    setScheduleSlice('filmography');
    setYearThemeInput('');
    setSelectedPerson(null);
    setSpecDraftId('');
    scheduleCategoryForm.reset({ participants: [], categories: [] });
    setSchedPlayerIds(defaultPlayerIds());
    setEditingEntryId(null);
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.delete('edit');
      return p;
    }, { replace: true });
  }, [defaultPlayerIds, isPublicLeague, scheduleCategoryForm, setSearchParams]);

  if (leagueLoading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-4 font-brockmann text-greyscale-blue-100"
        style={{ background: MOVIE_DRAFTER_PURPLE_SHELL }}
      >
        <p className="text-sm text-[#FCFFFF]">Loading…</p>
      </div>
    );
  }

  if (!league) return null;

  // ── Handlers: General ─────────────────────────────────────────────────────

  const handleSaveName = async () => {
    if (!newName.trim() || newName.trim() === league.name) return;
    setSavingName(true);
    const ok = await updateLeagueName(leagueId!, newName.trim());
    setSavingName(false);
    if (ok) {
      toast({ title: 'League renamed.' });
      setEditingLeagueName(false);
      refetchLeague();
    } else toast({ title: 'Could not rename league.', variant: 'destructive' });
  };


  const handleScheduleDraft = async () => {
    if (!schedDatePart || !schedTimePart) {
      toast({ title: 'Pick a date and time.', variant: 'destructive' });
      return;
    }
    const scheduledAt = new Date(`${schedDatePart}T${schedTimePart}`);
    if (Number.isNaN(scheduledAt.getTime())) {
      toast({ title: 'Invalid date or time.', variant: 'destructive' });
      return;
    }

    let draftType: string = 'filmography';
    let themeValue: string | undefined;
    let categoriesOut: string[] | undefined;

    if (scheduleSlice === 'filmography') {
      if (!selectedPerson) {
        toast({ title: 'Select a filmmaker.', variant: 'destructive' });
        return;
      }
      draftType = 'filmography';
      themeValue = selectedPerson.name;
      categoriesOut = selectedCategoriesList.length ? selectedCategoriesList : undefined;
    } else if (scheduleSlice === 'year') {
      const y = yearThemeInput.trim();
      if (!y) {
        toast({ title: 'Enter a year or era for the draft.', variant: 'destructive' });
        return;
      }
      draftType = 'year';
      themeValue = y;
      categoriesOut = selectedCategoriesList.length ? selectedCategoriesList : undefined;
    } else {
      draftType = altDraftType;
      if (altDraftType === 'spec-draft') {
        if (!specDraftId) {
          toast({ title: 'Choose a special draft.', variant: 'destructive' });
          return;
        }
        themeValue = specDraftId;
      }
      categoriesOut = undefined;
    }

    // Determine player_ids: empty means "all members" (never in a public league: 2 to 6 are hand-picked, admin included)
    let playerIdsOut: string[];
    if (isPublicLeague) {
      playerIdsOut = Array.from(new Set([league.admin_id, ...schedPlayerIds]));
      if (playerIdsOut.length < PUBLIC_DRAFT_MIN_PLAYERS || playerIdsOut.length > PUBLIC_DRAFT_MAX_PLAYERS) {
        toast({
          title: `Pick ${PUBLIC_DRAFT_MIN_PLAYERS} to ${PUBLIC_DRAFT_MAX_PLAYERS} players.`,
          description: 'That includes you.',
          variant: 'destructive',
        });
        return;
      }
    } else {
      const allSelected = schedPlayerIds.length === members.length;
      playerIdsOut = allSelected ? [] : schedPlayerIds;
    }

    setScheduling(true);

    let ok: boolean;
    if (editingEntryId) {
      ok = await updateScheduledDraft(editingEntryId, {
        scheduled_at: scheduledAt.toISOString(),
        draft_type: draftType,
        theme: themeValue ?? null,
        categories: categoriesOut ?? [],
        notes: schedNotes.trim() || null,
        is_multiplayer: isPublicLeague ? true : schedIsMultiplayer,
        player_ids: playerIdsOut,
      });
    } else {
      ok = await scheduleDraft(
        leagueId!,
        scheduledAt.toISOString(),
        draftType,
        schedNotes.trim() || undefined,
        themeValue,
        categoriesOut,
        isPublicLeague ? true : schedIsMultiplayer,
        playerIdsOut,
      );
    }

    setScheduling(false);
    if (ok) {
      toast({ title: editingEntryId ? 'Draft updated.' : 'Draft scheduled.' });
      resetScheduleForm();
      refetchDrafts();
    } else {
      toast({ title: editingEntryId ? 'Could not update draft.' : 'Could not schedule draft.', variant: 'destructive' });
    }
  };

  const handleDeleteScheduledEntry = async () => {
    if (!entryToDelete) return;
    const ok = await removeScheduledDraft(entryToDelete);
    setEntryToDelete(null);
    if (ok) {
      // If we were editing this entry, reset the form
      if (editingEntryId === entryToDelete) resetScheduleForm();
      refetchDrafts();
      toast({ title: 'Scheduled draft removed.' });
    } else {
      toast({ title: 'Could not remove scheduled draft.', variant: 'destructive' });
    }
  };

  const handleAddEmail = () => {
    const email = emailInput.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || !emailRegex.test(email) || emailList.includes(email)) return;
    setEmailList((prev) => [...prev, email]);
    setEmailInput('');
  };

  const handleSendEmailInvites = async () => {
    if (!emailList.length) return;
    setSendingEmails(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-league-invitations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token}`,
          },
          body: JSON.stringify({
            leagueId: leagueId!,
            leagueName: league.name,
            adminName: user?.user_metadata?.full_name ?? user?.email ?? 'Your friend',
            emails: emailList,
          }),
        },
      );
      const result = await res.json();
      if (result.success) {
        const { sent, alreadyMember } = result.summary;
        toast({
          title: `${sent} invite${sent !== 1 ? 's' : ''} sent.`,
          description: alreadyMember > 0
            ? `${alreadyMember} ${alreadyMember !== 1 ? 'people are' : 'person is'} already in this league.`
            : undefined,
        });
        setEmailList([]);
      } else throw new Error(result.error);
    } catch (err) {
      toast({ title: 'Failed to send invites.', description: String(err), variant: 'destructive' });
    }
    setSendingEmails(false);
  };

  const handleUserSearch = async (query: string) => {
    setUserSearch(query);
    if (query.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    const memberIds = members.map((m) => m.user_id);
    const { data } = await supabase
      .from('profiles')
      .select('id, name, avatar_url')
      .ilike('name', `%${query.trim()}%`)
      .not('id', 'in', `(${[...memberIds, user!.id].join(',')})`)
      .limit(8);
    setSearchResults(
      (data ?? []).map((r: { id: string; name: string | null; avatar_url: string | null }) => ({
        id: r.id,
        display_name: r.name,
        photo_url: r.avatar_url,
      })),
    );
    setSearching(false);
  };

  const handleInviteUser = async (targetId: string) => {
    setSendingInvite(targetId);
    const ok = await inviteByUsername(leagueId!, targetId);
    setSendingInvite(null);
    if (ok) {
      toast({ title: 'Invite sent.' });
      setSearchResults((prev) => prev.filter((r) => r.id !== targetId));
    } else toast({ title: 'Could not send invite.', variant: 'destructive' });
  };

  const handleRemoveMember = async () => {
    if (!memberToRemove) return;
    if (isPublicLeague) {
      const result = await removeAndBlockMember(leagueId!, memberToRemove);
      setMemberToRemove(null);
      if (result.ok) {
        refetchMembers();
        toast({ title: 'Member removed and blocked.' });
      } else {
        toast({ title: 'Could not remove member.', description: result.error, variant: 'destructive' });
      }
      return;
    }
    const ok = await removeMember(leagueId!, memberToRemove);
    setMemberToRemove(null);
    if (ok) {
      refetchMembers();
      toast({ title: 'Member removed.' });
    } else toast({ title: 'Could not remove member.', variant: 'destructive' });
  };

  const shell = sectionShellProps();

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <>
      <Helmet>
        <meta name="robots" content="noindex, nofollow" />
        <title>{league.name} Settings — Movie Drafter</title>
      </Helmet>

      <div
        className="min-h-screen px-3 py-6 font-brockmann text-greyscale-blue-100 md:p-6"
        style={{
          background: 'linear-gradient(140deg, #100029 16%, #160038 50%, #100029 83%)',
        }}
      >
        <div className="mx-auto w-full max-w-[1400px]">
          <Button
            variant="ghost"
            onClick={() => navigate(`/league/${leagueId}`)}
            className="-ml-1 mb-4 text-greyscale-blue-100 hover:bg-white/10 hover:text-white md:-ml-2"
          >
            <ArrowLeft className="h-4 w-4 mr-2 shrink-0" />
            Back to League
          </Button>

          <h1 className="text-greyscale-blue-100 text-2xl font-brockmann font-bold leading-8 tracking-wide m-0 mb-6 md:mb-8">
            League Settings
          </h1>

          <div className="flex flex-col items-start gap-6 lg:flex-row lg:gap-8">
            <nav className="w-full lg:w-[206px] flex flex-col gap-4 shrink-0">
              <div className="flex flex-col gap-1">
                {(isPublicLeague ? [...NAV_ITEMS, REQUESTS_NAV_ITEM] : NAV_ITEMS).map((item) => (
                  <NavButton
                    key={item.id}
                    label={item.id === 'requests' && joinRequests.length > 0 ? `${item.label} (${joinRequests.length})` : item.label}
                    active={activeTab === item.id}
                    onClick={() => setTab(item.id)}
                  />
                ))}
              </div>
            </nav>

            <div className="w-full min-w-0 flex-1 space-y-6 md:space-y-8">
              {activeTab === 'general' && (
                <section {...shell}>
                  <h2 className="text-xl font-bold text-greyscale-blue-50 font-brockmann tracking-tight m-0 mb-8">
                    General Information
                  </h2>

                  <div className="space-y-0 divide-y divide-white/10">
                    <div className="flex items-start justify-between gap-4 py-5 first:pt-0">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-purple-300 font-semibold uppercase tracking-wide m-0 mb-1">
                          Name
                        </p>
                        {editingLeagueName ? (
                          <Input
                            value={newName}
                            onChange={(e) => setNewName(e.target.value)}
                            maxLength={60}
                            className={cn('mt-1 max-w-md', inputDark)}
                            onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
                          />
                        ) : (
                          <p className="text-lg text-greyscale-blue-50 m-0 truncate">{league.name}</p>
                        )}
                      </div>
                      {editingLeagueName ? (
                        <div className="flex gap-2 shrink-0">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-purple-200 hover:text-white"
                            onClick={() => {
                              setEditingLeagueName(false);
                              setNewName(league.name);
                            }}
                          >
                            Cancel
                          </Button>
                          <Button size="sm" onClick={handleSaveName} disabled={savingName || !newName.trim()}>
                            {savingName ? 'Saving…' : (<><Check className="w-4 h-4 mr-1" /> Save</>)}
                          </Button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label="Edit league name"
                          className="p-2 rounded text-greyscale-blue-400 hover:text-purple-300 hover:bg-white/10"
                          onClick={() => setEditingLeagueName(true)}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="py-5">
                      <p className="text-sm text-purple-300 font-semibold uppercase tracking-wide m-0 mb-1">
                        Admin
                      </p>
                      <p className="text-lg text-greyscale-blue-50 m-0 truncate">
                        {adminProfile.email ?? adminProfile.name ?? '—'}
                      </p>
                    </div>

                    <div className="py-5">
                      <p className="text-sm text-purple-300 font-semibold uppercase tracking-wide m-0 mb-1">
                        Total drafts
                      </p>
                      <p className="text-lg text-greyscale-blue-50 m-0">
                        {draftCountTotal}
                      </p>
                    </div>

                    <div className="py-5">
                      <LeagueVisibilityCard league={league} memberCount={members.length} onChanged={refetchLeague} />
                    </div>
                  </div>
                </section>
              )}

              {activeTab === 'schedule' && (
                <>
                {/* ── Existing scheduled drafts ─────────────────────────── */}
                {scheduledEntries.length > 0 && (
                  <section
                    className="flex w-full flex-col gap-4 rounded-card px-3 pb-6 pt-5 text-greyscale-blue-100 md:px-6"
                    style={{ background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' }}
                  >
                    <HeaderIcon3
                      title="Scheduled Drafts"
                      icon={<CalendarDays className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                    />
                    <div className="flex flex-col gap-3">
                      {scheduledEntries.map((entry) => {
                        const dt = entry.scheduled_at ? new Date(entry.scheduled_at) : null;
                        const isEditing = editingEntryId === entry.id;
                        const playerCount = entry.player_ids?.length || members.length;
                        return (
                          <div
                            key={entry.id}
                            className="flex flex-wrap items-center gap-3 rounded-[6px] px-4 py-3"
                            style={{
                              background: isEditing ? 'rgba(113, 66, 255, 0.12)' : '#1A1A1D',
                              outline: isEditing ? '1px solid #7142FF' : '1px solid #2E2C32',
                              outlineOffset: '-1px',
                            }}
                          >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="truncate text-sm font-semibold text-greyscale-blue-100 font-brockmann">
                                {entry.draft_type === 'spec-draft'
                                  ? 'Special Draft'
                                  : entry.theme?.trim() || entry.draft_type || 'Draft'}
                              </span>
                              <div className="flex flex-wrap items-center gap-3">
                                {dt && (
                                  <span className="text-xs text-[#907AFF] font-brockmann">
                                    {format(dt, "MMM d 'at' h:mm a")}
                                  </span>
                                )}
                                <span className="text-xs text-greyscale-blue-400 font-brockmann">
                                  {playerCount} {playerCount === 1 ? 'player' : 'players'}
                                </span>
                                <span
                                  className="text-[10px] font-medium px-2 py-0.5 rounded-full font-brockmann"
                                  style={
                                    entry.is_multiplayer
                                      ? { background: 'rgba(20,84,96,0.5)', color: '#B2FFEA', outline: '0.5px solid #B2FFEA', outlineOffset: '-0.5px' }
                                      : { background: 'rgba(88,40,120,0.5)', color: '#EDEBFF', outline: '0.5px solid #EDEBFF', outlineOffset: '-0.5px' }
                                  }
                                >
                                  {entry.is_multiplayer ? 'Multiplayer' : 'Local'}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditing) {
                                    resetScheduleForm();
                                  } else {
                                    setSearchParams((prev) => {
                                      const p = new URLSearchParams(prev);
                                      p.set('tab', 'schedule');
                                      p.set('edit', entry.id);
                                      return p;
                                    }, { replace: true });
                                  }
                                }}
                                className="flex items-center gap-1.5 rounded-[4px] px-3 py-1.5 text-xs font-medium text-greyscale-blue-200 transition-colors hover:bg-white/10 font-brockmann"
                                style={{ outline: '1px solid #49474B', outlineOffset: '-1px' }}
                              >
                                <Pencil className="w-3 h-3" />
                                {isEditing ? 'Cancel' : 'Edit'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEntryToDelete(entry.id)}
                                className="flex items-center gap-1.5 rounded-[4px] px-3 py-1.5 text-xs font-medium text-red-400 transition-colors hover:bg-red-500/10 font-brockmann"
                                style={{ outline: '1px solid rgba(239,68,68,0.3)', outlineOffset: '-1px' }}
                              >
                                <Trash2 className="w-3 h-3" />
                                Delete
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                <section
                  className="flex w-full flex-col gap-6 rounded-card px-3 pb-8 pt-6 text-greyscale-blue-100 md:px-6"
                  style={{ background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' }}
                >
                  <div className="flex flex-col gap-8 w-full">
                    <div className="flex flex-col gap-[18px]">
                      <HeaderIcon3
                        title={editingEntryId ? 'Edit Scheduled Draft' : 'Schedule a Draft'}
                        icon={<CalendarDays className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                      />
                      <div className="flex flex-col lg:flex-row gap-4 items-start w-full">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full lg:flex-1 lg:min-w-0">
                          <div className="flex flex-col gap-[9px] pt-[3px] min-w-0">
                            <Label className="text-[#BDC3C2] text-sm font-medium leading-5 font-brockmann m-0 flex items-center gap-2">
                              <CalendarDays className="w-4 h-4 text-[#907AFF] shrink-0" aria-hidden />
                              Date
                            </Label>
                            <Input
                              type="date"
                              value={schedDatePart}
                              onChange={(e) => setSchedDatePart(e.target.value)}
                              className={cn(draftInputClass, 'date-input-icon-light px-4 py-3 min-h-12')}
                              style={draftFieldOutline}
                            />
                          </div>
                          <div className="flex flex-col gap-[9px] pt-[3px] min-w-0">
                            <Label className="text-[#BDC3C2] text-sm font-medium leading-5 font-brockmann m-0 flex items-center gap-2">
                              <Clock className="w-4 h-4 text-[#907AFF] shrink-0" aria-hidden />
                              Time
                            </Label>
                            <Input
                              type="time"
                              value={schedTimePart}
                              onChange={(e) => setSchedTimePart(e.target.value)}
                              className={cn(draftInputClass, 'date-input-icon-light px-4 py-3 min-h-12')}
                              style={draftFieldOutline}
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col gap-4">
                      <div className="flex flex-col items-center gap-2">
                        <h3 className="text-greyscale-blue-100 text-2xl font-bold leading-8 tracking-[0.96px] font-brockmann text-center m-0">
                          Choose The Draft Theme
                        </h3>
                      </div>
                      <div className="flex flex-col sm:flex-row items-stretch gap-4 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setScheduleSlice('filmography')}
                          className={cn(
                            'flex-1 h-20 min-h-[80px] w-full min-w-[min(100%,294px)] px-4 sm:px-9 py-2 rounded-[6px] flex justify-center items-center gap-4 text-lg font-medium transition-colors font-brockmann',
                            scheduleSlice === 'filmography'
                              ? 'bg-brand-primary text-greyscale-blue-100'
                              : 'bg-greyscale-purp-850 hover:bg-greyscale-purp-800 active:bg-purple-800 text-greyscale-blue-100',
                          )}
                          style={
                            scheduleSlice !== 'filmography'
                              ? { outline: '1px solid #49474B', outlineOffset: '-1px' }
                              : undefined
                          }
                        >
                          <PersonIcon className="w-6 h-6 shrink-0" />
                          <span>Draft by Filmography</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setScheduleSlice('year')}
                          className={cn(
                            'flex-1 h-20 min-h-[80px] w-full min-w-[min(100%,294px)] px-4 sm:px-9 py-2 rounded-[6px] flex justify-center items-center gap-4 text-lg font-medium transition-colors font-brockmann',
                            scheduleSlice === 'year'
                              ? 'bg-brand-primary text-greyscale-blue-100'
                              : 'bg-greyscale-purp-850 hover:bg-greyscale-purp-800 active:bg-purple-800 text-greyscale-blue-100',
                          )}
                          style={
                            scheduleSlice !== 'year'
                              ? { outline: '1px solid #49474B', outlineOffset: '-1px' }
                              : undefined
                          }
                        >
                          <CalendarIcon className="w-6 h-6 shrink-0" />
                          <span>Draft by Year</span>
                        </button>
                      </div>
                      <details className="text-sm text-purple-300/90">
                        <summary className="cursor-pointer select-none font-medium text-purple-200 hover:text-white">
                          Classic or special draft instead
                        </summary>
                        <div className="mt-4 space-y-3 pl-2 border-l-2 border-purple-500/30">
                          <div className="flex flex-wrap gap-3 items-center">
                            <Label className="text-greyscale-blue-300 text-xs whitespace-nowrap m-0">Type</Label>
                            <Select
                              value={altDraftType}
                              onValueChange={(v) => setAltDraftType(v as 'classic' | 'spec-draft')}
                            >
                              <SelectTrigger className={cn(draftSelectTriggerClass, 'max-w-[220px]')} style={draftFieldOutline}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent className="bg-greyscale-purp-850 border-[#49474B] text-greyscale-blue-100">
                                <SelectItem value="classic">Classic draft</SelectItem>
                                <SelectItem value="spec-draft">Special draft</SelectItem>
                              </SelectContent>
                            </Select>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="border-purple-500/40"
                              onClick={() => setScheduleSlice('alternate')}
                            >
                              Use this type
                            </Button>
                          </div>
                          {scheduleSlice === 'alternate' && altDraftType === 'spec-draft' && (
                            <div className="space-y-2 max-w-lg">
                              <Label className="text-[#BDC3C2] text-sm font-medium font-brockmann m-0">
                                Special draft pool
                              </Label>
                              <Select value={specDraftId} onValueChange={setSpecDraftId}>
                                <SelectTrigger className={draftSelectTriggerClass} style={draftFieldOutline}>
                                  <SelectValue placeholder="Select a published special draft…" />
                                </SelectTrigger>
                                <SelectContent className="bg-greyscale-purp-850 border-[#49474B] text-greyscale-blue-100">
                                  {(specSummaries.length ? specSummaries : []).map((row) => (
                                    <SelectItem key={row.id} value={row.id}>
                                      {row.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <p className="text-xs text-greyscale-blue-400 m-0">
                                Members will start this draft from the special-draft setup flow linked to your schedule.
                              </p>
                            </div>
                          )}
                          {scheduleSlice === 'alternate' && altDraftType === 'classic' && (
                            <p className="text-xs text-greyscale-blue-400 m-0 max-w-lg">
                              Classic drafts use the standard picker without a fixed filmmaker or era theme.
                            </p>
                          )}
                        </div>
                      </details>
                    </div>

                    {scheduleSlice === 'filmography' && (
                      <div className="flex flex-col gap-6">
                        <div className="flex flex-col gap-3">
                          <HeaderIcon3
                            title="Search for a Person"
                            icon={<PersonIcon className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                          />
                          <div className="relative w-full">
                            <Search
                              className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDC3C2] pointer-events-none"
                              aria-hidden
                            />
                            <Input
                              value={personSearch}
                              onChange={(e) => setPersonSearch(e.target.value)}
                              placeholder="Search for actors, directors..."
                              className={cn(draftInputClass, 'pl-12 pr-4 py-3')}
                              style={draftFieldOutline}
                            />
                          </div>
                        </div>
                        {(peopleSearching || personSearch.trim().length >= 2) && (
                          <div className="max-h-64 overflow-y-auto flex flex-col gap-2">
                            {peopleSearching && (
                              <p className="text-sm text-greyscale-blue-500 m-0 font-brockmann">Searching…</p>
                            )}
                            {personSearch.trim().length >= 2 && !peopleSearching && personResults.length === 0 && (
                              <p className="text-sm text-greyscale-blue-500 m-0 font-brockmann">No people found</p>
                            )}
                            {personSearch.trim().length >= 2
                              && personResults.map((person) => {
                                const isSelected = selectedPerson?.id === person.id;
                                return (
                                  <button
                                    key={person.id}
                                    type="button"
                                    onClick={() => {
                                      setSelectedPerson(person as PersonRow);
                                      setPersonSearch('');
                                    }}
                                    className={cn(
                                      'w-full py-4 px-4 pr-6 rounded cursor-pointer transition-colors flex items-start gap-4 text-left',
                                      'bg-greyscale-purp-850 hover:bg-greyscale-purp-800 active:bg-purple-800 text-greyscale-blue-100',
                                    )}
                                    style={
                                      isSelected
                                        ? { outline: '2px solid #7142FF', outlineOffset: '-1px' }
                                        : { outline: '1px solid #49474B', outlineOffset: '-1px' }
                                    }
                                  >
                                    <div className="w-12 h-12 overflow-hidden rounded-full flex justify-center items-start shrink-0">
                                      <ActorPortrait
                                        profilePath={person.profile_path}
                                        name={person.name}
                                        size="md"
                                      />
                                    </div>
                                    <div className="flex-1 pb-0.5 flex flex-col justify-start items-start gap-0.5 min-w-0">
                                      <span className="text-greyscale-blue-100 text-base font-semibold leading-6 tracking-[0.32px] font-brockmann">
                                        {person.name}
                                      </span>
                                      <span className="text-greyscale-blue-100/75 text-sm font-normal leading-5 font-brockmann line-clamp-2">
                                        {personSubtitle(person)}
                                      </span>
                                    </div>
                                  </button>
                                );
                              })}
                          </div>
                        )}
                        {personSearch.trim().length > 0 && personSearch.trim().length < 2 && (
                          <p className="text-xs text-greyscale-blue-500 m-0 font-brockmann">
                            Type at least 2 letters to search TMDB credits.
                          </p>
                        )}
                        {selectedPerson && (
                          <div className="flex flex-col items-center gap-1.5">
                            <span className="text-greyscale-blue-100 text-sm font-medium leading-5 font-brockmann">
                              You&apos;ve Selected
                            </span>
                            <span className="text-purple-300 text-2xl font-bold leading-8 tracking-[0.96px] font-brockmann text-center">
                              {selectedPerson.name}
                            </span>
                            <button
                              type="button"
                              className="text-xs text-purple-300 hover:text-white underline font-brockmann mt-1"
                              onClick={() => setSelectedPerson(null)}
                            >
                              Clear selection
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {scheduleSlice === 'year' && (
                      <div className="flex flex-col gap-4">
                        <HeaderIcon3
                          title="Select the year of films you'll draft"
                          icon={<CalendarIcon className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                        />
                        <Input
                          value={yearThemeInput}
                          onChange={(e) => setYearThemeInput(e.target.value)}
                          placeholder="e.g. 1999 / 1960's / Silent era"
                          className={cn(draftInputClass, 'px-4 py-3')}
                          style={draftFieldOutline}
                          maxLength={120}
                        />
                      </div>
                    )}

                    {showScheduleCategories && (
                      <Form {...scheduleCategoryForm}>
                        <EnhancedCategoriesForm
                          form={scheduleCategoryForm}
                          categories={scheduleCategories}
                          theme={scheduleTheme!}
                          playerCount={schedulePlayerCount}
                          selectedOption={scheduleSelectedOption}
                          draftMode="multiplayer"
                        />
                      </Form>
                    )}

                    <div className="flex flex-col gap-3">
                      <Label className="text-[#BDC3C2] text-sm font-medium leading-5 font-brockmann m-0">
                        Draft Format
                      </Label>
                      {!isPublicLeague && (
                        <div className="flex gap-3">
                          <button
                            type="button"
                            onClick={() => setSchedIsMultiplayer(false)}
                            className={cn(
                              'flex-1 py-3 px-4 rounded-[6px] flex items-center justify-center gap-2 text-sm font-medium transition-colors font-brockmann',
                              !schedIsMultiplayer
                                ? 'bg-brand-primary text-greyscale-blue-100'
                                : 'bg-greyscale-purp-850 hover:bg-greyscale-purp-800 text-greyscale-blue-100',
                            )}
                            style={schedIsMultiplayer ? { outline: '1px solid #49474B', outlineOffset: '-1px' } : undefined}
                          >
                            <Monitor className="w-4 h-4 shrink-0" aria-hidden />
                            Local
                          </button>
                          <button
                            type="button"
                            onClick={() => setSchedIsMultiplayer(true)}
                            className={cn(
                              'flex-1 py-3 px-4 rounded-[6px] flex items-center justify-center gap-2 text-sm font-medium transition-colors font-brockmann',
                              schedIsMultiplayer
                                ? 'bg-brand-primary text-greyscale-blue-100'
                                : 'bg-greyscale-purp-850 hover:bg-greyscale-purp-800 text-greyscale-blue-100',
                            )}
                            style={!schedIsMultiplayer ? { outline: '1px solid #49474B', outlineOffset: '-1px' } : undefined}
                          >
                            <Wifi className="w-4 h-4 shrink-0" aria-hidden />
                            Multiplayer
                          </button>
                        </div>
                      )}
                      <p className="text-xs text-greyscale-blue-500 m-0">
                        {isPublicLeague
                          ? 'Drafts in a public league are played online: each player joins from their own device.'
                          : schedIsMultiplayer
                            ? 'Each player joins from their own device using an invite code.'
                            : 'Everyone plays together on the same screen in the same room.'}
                      </p>
                    </div>

                    {/* ── Player selection ─────────────────────────── */}
                    {members.length > 0 && (
                      <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between">
                          <Label className="text-[#BDC3C2] text-sm font-medium leading-5 font-brockmann m-0">
                            Players in this draft
                          </Label>
                          {!isPublicLeague && (
                            <button
                              type="button"
                              className="text-xs font-medium text-purple-300 hover:text-white font-brockmann"
                              onClick={() => {
                                if (schedPlayerIds.length === members.length) {
                                  setSchedPlayerIds([]);
                                } else {
                                  setSchedPlayerIds(members.map((m) => m.user_id));
                                }
                              }}
                            >
                              {schedPlayerIds.length === members.length ? 'Deselect all' : 'Select all'}
                            </button>
                          )}
                        </div>
                        <p className="text-xs text-greyscale-blue-500 m-0 font-brockmann">
                          {isPublicLeague
                            ? `Pick ${PUBLIC_DRAFT_MIN_PLAYERS} to ${PUBLIC_DRAFT_MAX_PLAYERS} players, you included (${schedPlayerIds.length} picked). Only members with a public name can play.`
                            : schedPlayerIds.length === members.length
                              ? 'All league members are in this draft.'
                              : `${schedPlayerIds.length} of ${members.length} members selected.`}
                        </p>
                        <div className="flex flex-col gap-2">
                          {membersLoading ? (
                            <p className="text-xs text-[#FCFFFF] font-brockmann">Loading members…</p>
                          ) : (
                            members.map((member) => {
                              const name = member.profile?.name ?? member.profile?.email ?? 'Player';
                              const selected = schedPlayerIds.includes(member.user_id);
                              // Public leagues: the admin is always in, and a member needs a public name to be seated.
                              const isAdminRow = isPublicLeague && member.user_id === league.admin_id;
                              const noPublicName = isPublicLeague && !isAdminRow && name === NO_PUBLIC_NAME;
                              const locked = isAdminRow || noPublicName;
                              return (
                                <button
                                  key={member.user_id}
                                  type="button"
                                  disabled={locked}
                                  onClick={() => {
                                    if (isPublicLeague && !selected && schedPlayerIds.length >= PUBLIC_DRAFT_MAX_PLAYERS) {
                                      toast({ title: `A draft has at most ${PUBLIC_DRAFT_MAX_PLAYERS} players.`, variant: 'destructive' });
                                      return;
                                    }
                                    setSchedPlayerIds((prev) =>
                                      selected
                                        ? prev.filter((id) => id !== member.user_id)
                                        : [...prev, member.user_id],
                                    );
                                  }}
                                  className={cn(
                                    'flex items-center gap-3 rounded-[6px] px-3 py-2.5 text-left transition-colors font-brockmann disabled:cursor-not-allowed',
                                    noPublicName && 'opacity-50',
                                    selected
                                      ? 'bg-[#7142FF]/20'
                                      : 'bg-[#1A1A1D] hover:bg-[#252528]',
                                  )}
                                  style={{
                                    outline: selected ? '1px solid #7142FF' : '1px solid #2E2C32',
                                    outlineOffset: '-1px',
                                  }}
                                >
                                  {/* Checkbox indicator */}
                                  <div
                                    className={cn(
                                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] border',
                                      selected
                                        ? 'border-[#7142FF] bg-[#7142FF]'
                                        : 'border-[#49474B] bg-transparent',
                                    )}
                                  >
                                    {selected && <Check className="w-3 h-3 text-white" />}
                                  </div>
                                  {/* Avatar initial */}
                                  <div
                                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-greyscale-blue-100"
                                    style={{ background: member.role === 'admin' ? '#7142FF' : '#3B2050' }}
                                  >
                                    {name.charAt(0).toUpperCase()}
                                  </div>
                                  <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate text-sm font-medium text-greyscale-blue-100">
                                      {name}
                                    </span>
                                    {member.role === 'admin' && (
                                      <span className="text-[10px] text-[#907AFF]">Admin</span>
                                    )}
                                    {noPublicName && (
                                      <span className="text-[10px] text-greyscale-blue-400">Needs a public name first</span>
                                    )}
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-col gap-[9px] pt-[3px]">
                      <Label className="text-[#BDC3C2] text-sm font-medium leading-5 font-brockmann m-0">
                        Notes <span className="font-normal text-greyscale-blue-500">Optional</span>
                      </Label>
                      <Textarea
                        value={schedNotes}
                        onChange={(e) => setSchedNotes(e.target.value)}
                        placeholder="Anything your league should know…"
                        className={cn(draftInputClass, 'resize-none min-h-[88px] px-4 py-3')}
                        style={draftFieldOutline}
                        maxLength={400}
                      />
                    </div>

                  </div>
                </section>

                <div className="flex items-center justify-center gap-3 flex-wrap">
                  {editingEntryId && (
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      className="border-white/20 bg-transparent text-greyscale-blue-200 hover:bg-white/10 hover:text-greyscale-blue-100 font-brockmann font-medium px-6 py-3 text-base rounded-[2px] min-h-12"
                      onClick={resetScheduleForm}
                    >
                      Cancel
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="lg"
                    className="bg-yellow-500 hover:bg-yellow-300 text-greyscale-blue-800 font-brockmann font-semibold px-6 py-3 text-base rounded-[2px] tracking-wide min-h-12"
                    onClick={handleScheduleDraft}
                    disabled={
                      scheduling
                      || !schedDatePart
                      || !schedTimePart
                      || schedPlayerIds.length === 0
                      || (isPublicLeague && schedPlayerIds.length < PUBLIC_DRAFT_MIN_PLAYERS)
                      || (scheduleSlice === 'filmography' && !selectedPerson)
                      || (scheduleSlice === 'year' && !yearThemeInput.trim())
                      || (scheduleSlice === 'alternate'
                        && altDraftType === 'spec-draft'
                        && !specDraftId)
                    }
                  >
                    <CalendarDays className="w-5 h-5 mr-2" />
                    {scheduling
                      ? (editingEntryId ? 'Updating…' : 'Scheduling…')
                      : (editingEntryId ? 'Update Draft' : 'Schedule Draft')}
                  </Button>
                </div>
                </>
              )}

              {activeTab === 'invite' && (
                <>
                  <section
                    className="flex w-full flex-col gap-6 rounded-card px-3 pb-8 pt-6 text-greyscale-blue-100 md:px-6"
                    style={{ background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' }}
                  >
                    <div className="flex flex-col gap-6">
                      <HeaderIcon3
                        title="Invite Members"
                        icon={<Mail className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                      />
                      <div className="p-4 bg-teal-900 rounded flex flex-col" style={{ outline: '1px solid #B2FFEA', outlineOffset: '-1px' }}>
                        <p className="self-stretch flex flex-col text-teal-200 text-sm font-medium leading-5 font-brockmann m-0">
                          <span className="font-bold">Email invites:</span> Add addresses below, then send a batch. Invitees receive a league link — they&apos;ll join after signing in or creating an account.
                        </p>
                      </div>
                      {isPublicLeague && (
                        <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">
                          This league is public, so anyone signed in can also find it on the Leagues page and ask to
                          join (you approve each request in Join Requests). An invite skips the request.
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <Input
                          type="email"
                          placeholder="Enter email address of players you want to add"
                          value={emailInput}
                          onChange={(e) => setEmailInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddEmail();
                            }
                          }}
                          className={cn(draftInputClass, 'min-h-12 flex-1 min-w-[200px] px-4 py-3')}
                          style={draftFieldOutline}
                        />
                        <button
                          type="button"
                          onClick={handleAddEmail}
                          disabled={!emailInput.trim()}
                          className="inline-flex shrink-0 items-center justify-center rounded-[2px] bg-[#7142FF] px-4 py-2 text-sm font-medium leading-5 text-greyscale-blue-100 transition-colors hover:bg-[#6338e0] font-brockmann disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap min-h-12"
                        >
                          Add
                        </button>
                      </div>

                      <div className="flex flex-col gap-3">
                        <p className="m-0 text-base font-normal leading-6 text-greyscale-blue-300 font-brockmann">
                          Participants ({emailList.length}):
                        </p>
                        {emailList.length === 0 ? (
                          <p className="text-sm text-greyscale-blue-500 m-0 font-brockmann">No addresses queued yet.</p>
                        ) : (
                          <>
                            <div className="flex flex-wrap gap-2">
                              {emailList.map((email) => (
                                <span
                                  key={email}
                                  title={email}
                                  className="inline-flex items-center gap-2 rounded bg-[#7142FF] py-2 pl-4 pr-2.5"
                                >
                                  <Mail className="size-4 shrink-0 text-greyscale-blue-100 max-md:hidden" aria-hidden />
                                  <span className="text-sm font-medium leading-5 text-greyscale-blue-100 break-all font-brockmann">
                                    {email}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setEmailList((prev) => prev.filter((e) => e !== email))}
                                    className="inline-flex items-center justify-center rounded-md p-1 text-greyscale-blue-100 hover:bg-white/10"
                                    aria-label={`Remove ${email}`}
                                  >
                                    <X className="size-4" strokeWidth={2} />
                                  </button>
                                </span>
                              ))}
                            </div>
                            <button
                              type="button"
                              disabled={sendingEmails}
                              onClick={handleSendEmailInvites}
                              className="inline-flex w-fit items-center justify-center gap-2 rounded-[2px] bg-[#7142FF] px-4 py-2 text-sm font-medium leading-5 text-greyscale-blue-100 transition-colors hover:bg-[#6338e0] font-brockmann disabled:pointer-events-none disabled:opacity-50"
                            >
                              <Send className="w-4 h-4" />
                              {sendingEmails
                                ? 'Sending…'
                                : `Send ${emailList.length} invite${emailList.length !== 1 ? 's' : ''}`}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </section>

                  {SHOW_INVITE_BY_DISPLAY_NAME && (
                  <section
                    className="flex w-full flex-col gap-6 rounded-card px-3 pb-8 pt-6 text-greyscale-blue-100 md:px-6"
                    style={{ background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' }}
                  >
                    <div className="flex flex-col gap-4">
                      <HeaderIcon3
                        title="Invite by Display Name"
                        icon={<Search className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                      />
                      <p className="text-sm text-greyscale-blue-400 m-0 leading-relaxed font-brockmann">
                        Search Movie Drafter profiles. Existing members won&apos;t appear.
                      </p>
                      <div className="relative w-full max-w-lg">
                        <Search
                          className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[#BDC3C2] pointer-events-none"
                          aria-hidden
                        />
                        <Input
                          placeholder="Search profiles…"
                          value={userSearch}
                          onChange={(e) => handleUserSearch(e.target.value)}
                          className={cn(draftInputClass, 'pl-12 pr-4 py-3 min-h-12')}
                          style={draftFieldOutline}
                        />
                      </div>
                      {searching && (
                        <p className="text-sm text-greyscale-blue-500 m-0 font-brockmann">Searching…</p>
                      )}
                      {!searching && userSearch.length >= 2 && searchResults.length === 0 && (
                        <p className="text-sm text-greyscale-blue-500 m-0 font-brockmann">No users found.</p>
                      )}
                      {userSearch.trim().length > 0 && userSearch.trim().length < 2 && (
                        <p className="text-xs text-greyscale-blue-500 m-0 font-brockmann">
                          Type at least 2 letters to search.
                        </p>
                      )}
                      <div className="flex flex-col gap-2 max-w-lg">
                        {searchResults.map((result) => (
                          <div
                            key={result.id}
                            className="flex items-center gap-3 rounded-[6px] px-3 py-2.5 font-brockmann"
                            style={{ background: '#1A1A1D', outline: '1px solid #2E2C32', outlineOffset: '-1px' }}
                          >
                            <div
                              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-greyscale-blue-100"
                              style={{ background: '#3B2050' }}
                            >
                              {result.photo_url ? (
                                <img
                                  src={result.photo_url}
                                  alt=""
                                  className="h-full w-full rounded-full object-cover"
                                />
                              ) : (
                                getInitials(result.display_name)
                              )}
                            </div>
                            <p className="text-sm flex-1 truncate m-0 text-greyscale-blue-100 font-medium">
                              {result.display_name ?? 'Unknown'}
                            </p>
                            <button
                              type="button"
                              onClick={() => handleInviteUser(result.id)}
                              disabled={sendingInvite === result.id}
                              className="inline-flex shrink-0 items-center justify-center rounded-[2px] bg-[#7142FF] px-3 py-1.5 text-xs font-medium text-greyscale-blue-100 transition-colors hover:bg-[#6338e0] font-brockmann disabled:pointer-events-none disabled:opacity-50"
                            >
                              {sendingInvite === result.id ? 'Sending…' : 'Invite'}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </section>
                  )}

                  <section
                    className="flex w-full flex-col gap-6 rounded-card px-3 pb-8 pt-6 text-greyscale-blue-100 md:px-6"
                    style={{ background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' }}
                  >
                    <HeaderIcon3
                      title="Current Members"
                      icon={<MultiPersonIcon className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                    />
                    {membersLoading ? (
                      <p className="text-sm text-[#FCFFFF] m-0 font-brockmann">Loading…</p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {members.map((member) => {
                          const name = member.profile?.name ?? member.profile?.email ?? 'Unknown';
                          return (
                            <div
                              key={member.id}
                              className="flex items-center gap-3 rounded-[6px] px-3 py-2.5 font-brockmann"
                              style={{ background: '#1A1A1D', outline: '1px solid #2E2C32', outlineOffset: '-1px' }}
                            >
                              <div
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-greyscale-blue-100 overflow-hidden"
                                style={{ background: member.role === 'admin' ? '#7142FF' : '#3B2050' }}
                              >
                                {member.profile?.avatar_url ? (
                                  <img
                                    src={member.profile.avatar_url}
                                    alt=""
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  name.charAt(0).toUpperCase()
                                )}
                              </div>
                              <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-sm font-medium text-greyscale-blue-100">
                                  {name}
                                </span>
                                {member.role === 'admin' && (
                                  <span className="inline-flex items-center gap-1 text-[10px] text-[#907AFF]">
                                    <Crown className="w-3 h-3" /> Admin
                                  </span>
                                )}
                              </div>
                              {member.role !== 'admin' && (
                                <button
                                  type="button"
                                  onClick={() => setMemberToRemove(member.user_id)}
                                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] px-3 py-1.5 text-xs font-medium text-red-400 transition-colors hover:bg-red-500/10 font-brockmann"
                                  style={{ outline: '1px solid rgba(239,68,68,0.3)', outlineOffset: '-1px' }}
                                >
                                  <UserMinus className="w-3 h-3" />
                                  {isPublicLeague ? 'Remove and block' : 'Remove'}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </>
              )}
              {activeTab === 'requests' && isPublicLeague && (
                <section
                  className="flex w-full flex-col gap-6 rounded-card px-3 pb-8 pt-6 text-greyscale-blue-100 md:px-6"
                  style={{ background: '#0E0E0F', boxShadow: 'var(--shadow-card-glow)' }}
                >
                  <HeaderIcon3
                    title="Join Requests"
                    icon={<UserPlus className="w-5 h-5 text-[#907AFF]" aria-hidden />}
                  />
                  <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">
                    People ask to join from the Leagues page or from your league page. Nobody gets in until you approve
                    them. {members.length} of {league?.member_cap ?? 50} places are taken.
                  </p>
                  {leagueIsFull && joinRequests.length > 0 && (
                    <p role="status" className="m-0 rounded bg-[#160038] p-4 font-brockmann text-sm text-greyscale-blue-100" style={{ outline: '1px solid #907AFF', outlineOffset: '-1px' }}>
                      This league is full. Remove someone to make room before you approve more requests.
                    </p>
                  )}

                  {joinRequestsLoading ? (
                    <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">Loading requests…</p>
                  ) : joinRequests.length === 0 ? (
                    <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">No requests waiting right now.</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {joinRequests.map((r) => {
                        const busy = answeringRequest === r.user_id;
                        return (
                          <li
                            key={r.user_id}
                            className="flex flex-col gap-3 rounded-[6px] px-3 py-3 font-brockmann sm:flex-row sm:items-center"
                            style={{ background: '#1A1A1D', outline: '1px solid #2E2C32', outlineOffset: '-1px' }}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <div
                                className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-semibold text-greyscale-blue-100"
                                style={{ background: '#3B2050' }}
                              >
                                {r.avatar_url ? (
                                  <img src={r.avatar_url} alt="" className="h-full w-full object-cover" />
                                ) : (
                                  r.public_name.charAt(0).toUpperCase()
                                )}
                              </div>
                              <div className="flex min-w-0 flex-col">
                                <span className="truncate text-sm font-medium text-greyscale-blue-100">{r.public_name}</span>
                                <span className="text-xs text-greyscale-blue-300">
                                  Asked {formatDistanceToNow(new Date(r.requested_at), { addSuffix: true })}
                                </span>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                disabled={answeringRequest !== null || leagueIsFull}
                                onClick={() => void answerRequest(r, 'approve')}
                                className="h-9 rounded-[2px] bg-[#7142FF] px-4 font-brockmann text-sm font-semibold text-[#FCFFFF] hover:bg-[#5e32e0]"
                              >
                                {busy ? 'Working…' : 'Approve'}
                              </Button>
                              <button
                                type="button"
                                disabled={answeringRequest !== null}
                                onClick={() => void answerRequest(r, 'decline')}
                                className="inline-flex h-9 items-center rounded-[2px] bg-[#1D1D1F] px-4 text-sm font-medium text-greyscale-blue-100 outline outline-1 -outline-offset-1 outline-[#666469] transition-colors hover:bg-[#252528] disabled:opacity-50"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                disabled={answeringRequest !== null}
                                onClick={() => { setRequestToBlock(r); setBlockDialogOpen(true); }}
                                className="inline-flex h-9 items-center gap-1.5 rounded-[4px] px-3 text-xs font-medium text-red-400 transition-colors hover:bg-red-500/10 disabled:opacity-50"
                                style={{ outline: '1px solid rgba(239,68,68,0.3)', outlineOffset: '-1px' }}
                              >
                                <UserMinus className="w-3 h-3" aria-hidden />
                                Decline and block
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
      </div>

      <AlertDialog open={blockDialogOpen} onOpenChange={(o) => !o && answeringRequest === null && setBlockDialogOpen(false)}>
        <AlertDialogContent className="bg-[#161618] border-[#49474B] text-greyscale-blue-50">
          <AlertDialogHeader>
            <AlertDialogTitle>Decline and block {requestToBlock?.public_name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Their request is removed and they can never ask to join this league again. You can still invite them later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => requestToBlock && void answerRequest(requestToBlock, 'block')}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Decline and block
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!memberToRemove} onOpenChange={(o) => !o && setMemberToRemove(null)}>
        <AlertDialogContent className="bg-[#161618] border-[#49474B] text-greyscale-blue-50">
          <AlertDialogHeader>
            <AlertDialogTitle>{isPublicLeague ? 'Remove and block member?' : 'Remove member?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {isPublicLeague
                ? "They will lose their place in this league and can't ask to join again. You can still invite them later."
                : 'They will lose access to this league and its standings history.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemoveMember}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isPublicLeague ? 'Remove and block' : 'Remove'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!entryToDelete} onOpenChange={(o) => !o && setEntryToDelete(null)}>
        <AlertDialogContent className="bg-[#161618] border-[#49474B] text-greyscale-blue-50">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove scheduled draft?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the scheduled draft entry. Members will lose their upcoming-draft notification.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteScheduledEntry}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

export default LeagueSettings;
