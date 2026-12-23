import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePublicLeagues, type PublicLeagueCard } from '@/hooks/useLeagues';
import { cn } from '@/lib/utils';

/** How long the grey placeholder rows wait for a slow database before giving way to the empty state. */
const PATIENCE_MS = 6000;

/** The same row card as "My Leagues" on the Profile page: dark item fill, a thin solid outline, 8px corners. */
const ROW =
  'relative flex w-full items-center gap-4 rounded-lg bg-[var(--UI-Primary,#1D1D1F)] px-[18px] py-4 text-left outline outline-1 outline-offset-[-1px] outline-[#49474B] transition-colors hover:outline-[#5c5a5e]';

/**
 * One public league: its name, members and drafts played, and an arrow. The whole row opens the league. Someone who isn't in
 * it also sees "Learn more"; asking to join happens on the league's own page.
 */
function LeagueRow({ league }: { league: PublicLeagueCard }) {
  return (
    <li className={ROW}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="m-0 font-brockmann text-lg font-medium leading-[26px] text-greyscale-blue-100">
          {/* The name's link stretches over the whole row, like the Profile page rows. */}
          <Link to={`/league/${league.league_id}`} className="text-inherit no-underline after:absolute after:inset-0">
            {league.name}
          </Link>
        </h3>
        <p className="m-0 font-brockmann text-[14px] leading-5 text-[#BDC3C2]">
          <strong className="font-bold">{league.member_count}</strong> {league.member_count === 1 ? 'member' : 'members'} |{' '}
          <strong className="font-bold">{league.drafts_played}</strong> {league.drafts_played === 1 ? 'draft' : 'drafts'}
        </p>
      </div>
      {/* Not a second control: clicks here fall through to the row's link. */}
      <div className="pointer-events-none flex shrink-0 items-center gap-2" aria-hidden>
        {!league.is_member && (
          <span className="whitespace-nowrap font-brockmann text-[14px] leading-5 text-[#BDC3C2]">Learn more</span>
        )}
        <span className="flex items-center justify-center p-3 text-greyscale-blue-100">
          <ChevronRight className="size-6 shrink-0" strokeWidth={2} />
        </span>
      </div>
    </li>
  );
}

interface PublicLeaguesSectionProps {
  /** Where the empty state's button goes (the same as the page's "Create Your Own League"). */
  onCreate: () => void;
  className?: string;
}

/**
 * "Join A Public League" on the /league page: leagues anyone signed in can ask to join. Loads after the page, in the browser
 * only (never in the build-time prerender, so the page Google reads stays the marketing text).
 */
export function PublicLeaguesSection({ onCreate, className }: PublicLeaguesSectionProps) {
  const { leagues } = usePublicLeagues();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setGaveUp(true), PATIENCE_MS);
    return () => clearTimeout(id);
  }, []);

  // The build-time prerender drives a headless browser (webdriver): leave the list out of the snapshot.
  if (typeof navigator !== 'undefined' && navigator.webdriver) return null;

  const shown = leagues ?? (gaveUp ? [] : null);

  return (
    <section aria-labelledby="public-leagues-heading" className={cn('flex w-full flex-col gap-4 font-brockmann', className)}>
      <div className="flex flex-col items-center gap-1 text-center">
        <h2
          id="public-leagues-heading"
          className="m-0 font-brockmann text-[24px] font-bold leading-8 tracking-[0.96px] text-[#FCFFFF]"
        >
          Join A Public League
        </h2>
        <p className="m-0 max-w-[560px] font-brockmann text-[14px] leading-5 text-[#BDC3C2]">
          Anyone signed in can ask to join, and the league admin lets people in. Members show by their public name and photo; emails never show.
        </p>
      </div>

      {shown === null ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading public leagues">
          {[0, 1, 2].map((i) => (
            <div key={i} className={cn(ROW, 'h-20 animate-pulse')} />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="flex flex-col gap-4 rounded-lg bg-[var(--UI-Primary,#1D1D1F)] p-6 outline outline-1 outline-offset-[-1px] outline-[#49474B] sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1">
            <p className="m-0 font-brockmann text-[18px] font-medium leading-[26px] text-[#FCFFFF]">No public leagues yet</p>
            <p className="m-0 max-w-[560px] font-brockmann text-[14px] leading-5 text-[#BDC3C2]">
              Start one: create a league and choose Public when it asks who can join.
            </p>
          </div>
          <Button
            onClick={onCreate}
            className="h-12 shrink-0 rounded-[4px] bg-[#FFD60A] px-[18px] font-brockmann text-base font-semibold tracking-[0.32px] text-[#2B2D2D] hover:bg-[#e6c109]"
          >
            Start a league
          </Button>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {shown.map((league) => (
            <LeagueRow key={league.league_id} league={league} />
          ))}
        </ul>
      )}
    </section>
  );
}
