import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { Trophy, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMyLeagueRequests, usePublicLeagues, type MyLeagueRequest, type PublicLeagueCard } from '@/hooks/useLeagues';
import { useRequestToJoinLeague } from '@/hooks/useRequestToJoinLeague';
import { cn } from '@/lib/utils';

/** How long the grey placeholder cards wait for a slow database before giving way to the empty state. */
const PATIENCE_MS = 6000;

/** As many 340px+ columns as fit, the same grid the open games use. */
const GRID = 'grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))]';

interface LeagueTileProps {
  league: PublicLeagueCard;
  busy: boolean;
  /** The signed-in person's own request to this league, if any. */
  myRequest?: MyLeagueRequest;
  onJoin: (league: PublicLeagueCard) => void;
}

/** One public league: its name (opens the league), members, drafts played, and the Request to Join button. */
function LeagueTile({ league, busy, myRequest, onJoin }: LeagueTileProps) {
  // The name shrinks just enough to keep its longest word on one line.
  const longestWord = league.name.split(/\s+/).reduce((max, word) => Math.max(max, word.length), 1);
  const full = league.is_full && !league.is_member;
  const waiting = !league.is_member && myRequest?.status === 'pending';
  const declined = !league.is_member && myRequest?.status === 'declined';
  const label = league.is_member
    ? 'Open League'
    : full
      ? 'League Full'
      : waiting
        ? 'Request Sent'
        : declined
          ? 'Not Accepted'
          : busy
            ? 'Sending…'
            : 'Request to Join';

  return (
    <li className="flex w-full flex-col gap-6 rounded-xl border border-[#49474B] bg-[#1D1D1F] p-6">
      <div className="flex flex-col gap-[18px]">
        <div className="min-w-0 [container-type:inline-size]">
          <h3
            style={{ '--longest-word': longestWord } as CSSProperties}
            className="m-0 break-words font-brockmann font-bold leading-[1.125] tracking-[0.04em] text-[#FAFEFF] [text-wrap:balance] text-[length:clamp(18px,calc(100cqw/(var(--longest-word)*0.66)),28px)]"
          >
            <Link to={`/league/${league.league_id}`} className="text-inherit no-underline hover:underline">
              {league.name}
            </Link>
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 font-brockmann text-xs leading-4 tracking-[0.36px]">
          <span className="inline-flex items-center gap-1.5 text-[#FCFFFF]">
            <Users size={15} aria-hidden />
            <span aria-label={`${league.member_count} of ${league.member_cap} members`}>
              {league.member_count}/{league.member_cap} members
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[#BCB2FF]">
            <Trophy size={13} aria-hidden />
            {league.drafts_played} {league.drafts_played === 1 ? 'draft' : 'drafts'} played
          </span>
          {league.last_draft_at && (
            <span className="text-[#BDC3C2]">Last draft {format(new Date(league.last_draft_at), 'MMM d')}</span>
          )}
        </div>
      </div>

      <Button
        onClick={() => onJoin(league)}
        disabled={busy || full || waiting || declined}
        className="mt-auto h-12 w-full rounded-[2px] bg-[#7142FF] px-[18px] py-3 font-brockmann text-base font-semibold tracking-[0.32px] text-[#FCFFFF] hover:bg-[#5e32e0]"
      >
        {label}
      </Button>
    </li>
  );
}

interface PublicLeaguesSectionProps {
  /** Where the empty state's button goes (the same as the page's "Go To Create League"). */
  onCreate: () => void;
  className?: string;
}

/**
 * "Public leagues" on the /league page: leagues anyone signed in can ask to join. Loads after the page, in the browser only
 * (never in the build-time prerender, so the page Google reads stays the marketing text).
 */
export function PublicLeaguesSection({ onCreate, className }: PublicLeaguesSectionProps) {
  const navigate = useNavigate();
  const { leagues } = usePublicLeagues();
  const [gaveUp, setGaveUp] = useState(false);
  const { requests: myRequests, reload: reloadMyRequests } = useMyLeagueRequests();
  // After asking, the card says "Request Sent" (the list of my requests is read again).
  const onRequested = useCallback(() => { void reloadMyRequests(); }, [reloadMyRequests]);
  const { request, busyId, prompt } = useRequestToJoinLeague('/league', onRequested);

  useEffect(() => {
    const id = setTimeout(() => setGaveUp(true), PATIENCE_MS);
    return () => clearTimeout(id);
  }, []);

  // The build-time prerender drives a headless browser (webdriver): leave the list out of the snapshot.
  if (typeof navigator !== 'undefined' && navigator.webdriver) return null;

  const shown = leagues ?? (gaveUp ? [] : null);

  const open = (league: PublicLeagueCard) => {
    if (league.is_member) navigate(`/league/${league.league_id}`);
    else request(league.league_id);
  };

  return (
    <section aria-labelledby="public-leagues-heading" className={cn('flex flex-col gap-4 font-brockmann', className)}>
      <div className="flex flex-col gap-1">
        <h2 id="public-leagues-heading" className="m-0 font-brockmann text-xl font-semibold text-greyscale-blue-50">
          Public leagues
        </h2>
        <p className="m-0 font-brockmann text-sm text-greyscale-blue-300">
          Anyone signed in can ask to join, and the league admin lets people in. Members show by their public name and photo; emails never show.
        </p>
      </div>

      {shown === null ? (
        <div className={cn('grid gap-4', GRID)} aria-busy="true" aria-label="Loading public leagues">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[178px] animate-pulse rounded-xl border border-[#49474B] bg-[#1D1D1F]" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="flex flex-col gap-4 rounded-xl border border-[#49474B] bg-[#1D1D1F] p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1">
            <p className="m-0 font-brockmann text-base font-semibold text-greyscale-blue-100">No public leagues yet</p>
            <p className="m-0 max-w-[560px] font-brockmann text-sm text-greyscale-blue-300">
              Start one: create a league and choose Public when it asks who can join.
            </p>
          </div>
          <Button
            onClick={onCreate}
            className="h-12 rounded-[2px] bg-[#FFD60A] px-[18px] font-brockmann text-base font-semibold tracking-[0.32px] text-[#2B2D2D] hover:bg-[#e6c109]"
          >
            Start a league
          </Button>
        </div>
      ) : (
        <ul className={cn('m-0 grid list-none gap-4 p-0', GRID)}>
          {shown.map((league) => (
            <LeagueTile
              key={league.league_id}
              league={league}
              busy={busyId === league.league_id}
              myRequest={myRequests[league.league_id]}
              onJoin={open}
            />
          ))}
        </ul>
      )}
      {prompt}
    </section>
  );
}
