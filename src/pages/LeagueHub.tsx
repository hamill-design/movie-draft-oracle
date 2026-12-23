import { useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { socialShareImageMetaNodes } from '@/components/seo/SocialShareImageMeta';
import { breadcrumbListNode, graphJsonLd, webPageNode } from '@/components/seo/jsonLd';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { useAuth } from '@/contexts/AuthContext';
import { PublicLeaguesSection } from '@/components/league/PublicLeaguesSection';
import { MOVIE_DRAFTER_PURPLE_SHELL } from '@/lib/pageGradients';
import { LeagueStandingsGraphic } from '@/components/league/LeagueStandingsGraphic';
import leagueTrophy from '@/assets/illustrations/illus/league-trophy-3d.png';

const SITE = 'https://moviedrafter.com';

/** Text styles of the info card in the Movie Draft Dark design: 14px with a tight 16px line, bold headings, 15px between blocks. */
const HEADING = 'm-0 mb-[15px] font-brockmann text-[14px] font-bold leading-4 text-[#FCFFFF]';
const BODY = 'm-0 mb-[15px] font-brockmann text-[14px] leading-4 text-[#FCFFFF]';
const LIST = 'm-0 mb-[15px] list-disc pl-5 font-brockmann text-[14px] leading-4 text-[#FCFFFF] [&>li:not(:last-child)]:mb-[6px]';

/**
 * The worked example on this page uses the real scores of a five-player Matt Damon draft (Dec 2026), with the player
 * names changed. Par is what the database-pars recipe in docs/league-scoring-plan.md gives for that draft from the
 * drafts finished before it (worked out 2026-12-17): the site average of 72.09, plus each category's usual gap, plus
 * Matt Damon drafts running about 5.4 above the site. Re-check these numbers if the recipe changes.
 */
const EXAMPLE_CATEGORY_PARS = [
  { category: 'Drama/Romance', par: 79.05 },
  { category: 'Action/Adventure', par: 79.32 },
  { category: 'Comedy', par: 67.56 },
  { category: 'Academy Award', par: 85 },
  { category: 'Wild Card', par: 76.33 },
] as const;

/** The players in the worked example, in finishing order (best final score first). No votes in this draft. */
const EXAMPLE_PLAYERS = [
  { name: 'Alex', finalScore: 82.19 },
  { name: 'Sam', finalScore: 80.94 },
  { name: 'Jordan', finalScore: 79.66 },
  { name: 'Riley', finalScore: 75.75 },
  { name: 'Casey', finalScore: 68.47 },
] as const;

/** A signed number as the standings show it (+6, −3, +2.0), with a true minus sign so it lines up with the plus. */
const signed = (n: number, decimals = 0) => {
  const digits = Math.abs(n).toFixed(decimals);
  if (n > 0) return `+${digits}`;
  if (n < 0) return `−${digits}`;
  return digits;
};

/**
 * One real draft, worked through: the draft's par is the average par of its categories and is the same for every
 * player, so each player's number is their final score (as the Final Scores page shows it) minus that par.
 */
function ScoringExample() {
  const par = EXAMPLE_CATEGORY_PARS.reduce((sum, c) => sum + c.par, 0) / EXAMPLE_CATEGORY_PARS.length;
  const rows = EXAMPLE_PLAYERS.map((player, index) => ({
    ...player,
    place: index + 1,
    plusMinus: player.finalScore - par,
  }));

  return (
    <div className="mb-[15px] flex flex-col gap-5 rounded-[8px] border border-solid border-[#393C3C] bg-[#1D1D1F] p-4 text-greyscale-blue-100 sm:p-6">
      <table className="w-full min-w-0 table-fixed border-collapse text-sm tabular-nums">
        <caption className="pb-3 text-left text-sm text-greyscale-blue-300">
          Example: a five-player Matt Damon draft (names changed)
        </caption>
        <thead>
          <tr className="text-xs text-greyscale-blue-300">
            <th scope="col" className="pb-2 pr-2 text-left font-medium sm:pr-3">Player</th>
            <th scope="col" className="w-[82px] pb-2 px-2 text-right font-medium sm:w-[88px] sm:px-3">Final score</th>
            <th scope="col" className="hidden w-[64px] pb-2 px-2 text-right font-medium sm:table-cell sm:px-3">Par</th>
            <th scope="col" className="w-[76px] pb-2 pl-2 text-right font-medium sm:w-[96px] sm:pl-3">Plus/minus</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className="border-t border-[#393C3C]">
              <th scope="row" className="py-2.5 pr-2 text-left font-normal text-greyscale-blue-100 sm:pr-3">
                <span className="mr-2 text-greyscale-blue-300">{row.place}</span>
                {row.name}
              </th>
              <td className="py-2.5 px-2 text-right sm:px-3">{row.finalScore.toFixed(2)}</td>
              <td className="hidden py-2.5 px-2 text-right sm:table-cell sm:px-3">{par.toFixed(2)}</td>
              <td className="py-2.5 pl-2 text-right font-bold text-[#907AFF] sm:pl-3">
                {signed(row.plusMinus, 1)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-col gap-4 border-t border-[#393C3C] pt-4 sm:flex-row sm:items-start sm:gap-8">
        <div className="sm:w-[210px] sm:shrink-0">
          <p className="m-0 text-xs text-greyscale-blue-300">Par for this draft</p>
          <p className="m-0 text-[32px] font-bold leading-9 tracking-wide tabular-nums text-greyscale-blue-50">
            {par.toFixed(2)}
          </p>
          <p className="m-0 text-xs text-greyscale-blue-300">
            the average of its five category pars, the same for every player
          </p>
        </div>
        <ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-1 p-0 text-xs tabular-nums text-greyscale-blue-100 sm:max-w-[260px]">
          {EXAMPLE_CATEGORY_PARS.map((c) => (
            <li key={c.category} className="flex justify-between gap-3">
              <span>{c.category}</span>
              <span>{c.par.toFixed(2)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const LeagueHub = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const pageTitle = 'Movie Drafter Leagues – Fantasy Movie League With Friends';
  const pageDesc =
    'Start a free fantasy movie league with friends. Score every draft against par, climb the all-time standings, and compete in automatic quarterly seasons.';

  const crumbs = [
    { name: 'Home', path: '/' },
    { name: 'Leagues', path: '/league' },
  ];

  // Signed-in players go straight to the create form; signed-out players go
  // through auth first and land on /league/create right after.
  const handleGoToCreateLeague = () => {
    if (user) {
      navigate('/league/create');
    } else {
      navigate(`/auth?returnTo=${encodeURIComponent('/league/create')}`);
    }
  };

  return (
    <>
      <Helmet>
        <title>{pageTitle}</title>
        <meta name="description" content={pageDesc} />
        <link rel="canonical" href={`${SITE}/league`} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={pageDesc} />
        <meta property="og:url" content={`${SITE}/league`} />
        {socialShareImageMetaNodes()}
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={pageDesc} />
        <script type="application/ld+json">
          {JSON.stringify(
            graphJsonLd(
              webPageNode({
                path: '/league',
                name: 'Movie Drafter Leagues',
                description: pageDesc,
              }),
              breadcrumbListNode(crumbs)
            )
          )}
        </script>
      </Helmet>

      <div className="min-h-screen w-full font-brockmann" style={{ background: MOVIE_DRAFTER_PURPLE_SHELL }}>
        <Breadcrumbs items={crumbs} />
        <div className="w-full px-4 pb-12 pt-5 sm:px-6">
          <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-6 xl:flex-row xl:items-start">
            <div className="mx-auto flex w-full max-w-[688px] flex-col items-center gap-8 py-6 sm:p-6 xl:mx-0 xl:min-w-0 xl:max-w-none xl:flex-1">
              <header className="flex w-full flex-col items-center gap-4">
                <div className="flex w-full flex-col items-center gap-6 text-center sm:flex-row sm:gap-8 sm:text-left">
                  <div className="relative h-[224px] w-[217px] shrink-0 overflow-hidden">
                    <img
                      src={leagueTrophy}
                      alt=""
                      decoding="async"
                      className="absolute left-[-32.46%] top-[-25%] block h-[150%] w-[155.47%] max-w-none"
                    />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-4">
                    <h1 className="m-0 font-chaney text-[48px] font-normal leading-[48px] text-[#FCFFFF]">LEAGUES</h1>
                    <p className="m-0 font-brockmann text-[18px] font-semibold leading-6 text-[#FCFFFF]">
                      Take your movie competitions to the next level. Compete with friends across multiple
                      drafts. You&apos;ll be the league admin and can invite members after setup.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleGoToCreateLeague}
                  className="inline-flex items-center justify-center whitespace-nowrap rounded-[4px] bg-[#FFD60A] px-[18px] py-3 text-center font-brockmann text-base font-semibold leading-6 tracking-[0.32px] text-[#2B2D2D] transition-colors hover:bg-[#e6c109]"
                >
                  Create Your Own League
                </button>
              </header>

              <PublicLeaguesSection onCreate={handleGoToCreateLeague} />
            </div>

            <div className="mx-auto flex w-full max-w-[688px] flex-col items-center gap-6 rounded-[8px] border border-solid border-[#393C3C] bg-[#0E0E0F] p-4 sm:p-6 xl:mx-0 xl:min-w-0 xl:max-w-none xl:flex-1">
              <section aria-labelledby="what-heading" className="w-full max-w-[880px]">
                <h2 id="what-heading" className={HEADING}>
                  What is a Movie Drafter League?
                </h2>
                <p className={`${BODY} !mb-0`}>
                  A one-off draft ends when the picks are locked in. A league is different — it&apos;s a standing
                  group that runs as many drafts as it wants over time, with every result rolling up into shared
                  standings. Same friends, running competition, bragging rights that actually accumulate.
                </p>
              </section>

              <section aria-labelledby="scoring-heading" className="flex w-full max-w-[880px] flex-col">
                <div className="mb-[15px] flex flex-col items-start gap-5 sm:flex-row">
                  <LeagueStandingsGraphic />
                  <div className="min-w-0 flex-1">
                    <h2 id="scoring-heading" className={HEADING}>
                      Scoring & standings
                    </h2>
                    <p className={BODY}>
                      Every league draft ends with a <strong>final score</strong>, the same number the Final Scores
                      page shows. It&apos;s measured against <strong>par</strong>: the score a draft like yours is
                      expected to earn, based on how earlier players did in the same categories of the same kind
                      of draft.
                    </p>
                    <p className={`${BODY} !mb-0`}>
                      Your <strong>plus/minus</strong> is your final score minus par. Zero is exactly par. Plus means
                      you beat it, and minus means you fell short. Everyone at the table is measured against the
                      same par, so whoever tops the Final Scores page always has the best plus/minus.
                    </p>
                  </div>
                </div>

                <h3 className={HEADING}>How par is set</h3>
                <ul className={LIST}>
                  <li>
                    Par comes from earlier drafts only, never the draft you&apos;re in, so nobody can raise or
                    lower their own bar.
                  </li>
                  <li>
                    It depends on the draft and the category. Academy Award picks usually score higher than
                    Comedies, and a Steven Spielberg draft scores higher than most, so those slots carry a
                    higher par. A draft nobody has played yet starts from the site-wide par for each category.
                  </li>
                  <li>Par is locked in once a draft is scored, so a finished draft&apos;s number never changes.</li>
                </ul>

                <ScoringExample />

                <h3 className={HEADING}>Your league standing</h3>
                <p className={BODY}>
                  Your standing is the average of your draft plus/minus numbers, and a bigger draft counts for
                  more, so a seven-movie draft moves your standing more than a three-movie one. It&apos;s an
                  average, not a running total, so playing more drafts can&apos;t pad it.
                </p>
                <ul className={`${LIST} !mb-0`}>
                  <li>
                    A draft counts once every pick has a score and any voting has closed. A movie with no ratings
                    anywhere is left out after a week, just as on the Final Scores page. Votes count: if a
                    draft is open for votes, the vote points on the Final Scores page are part of your final
                    score. A middle-of-the-pack vote result is treated as par, so votes only move your number
                    when you do better or worse than that.
                  </li>
                  <li>
                    Wins and drafts played show beside your name as extra stats. A win doesn&apos;t add points by
                    itself: the winner always has the best number in that draft, but your standing is the
                    average of your numbers.
                  </li>
                  <li>
                    Until you&apos;ve picked 20 movies in a league, you&apos;re marked <strong>Provisional</strong> and
                    listed below players who have. A handful of picks can swing an average a lot, and 20 movies
                    is usually three or four drafts.
                  </li>
                </ul>
              </section>

              <section aria-labelledby="seasons-heading" className="w-full max-w-[880px]">
                <h2 id="seasons-heading" className={HEADING}>
                  Seasons: quarterly, automatic
                </h2>
                <p className={BODY}>
                  Every league now runs on the same <strong>universal season system</strong>: the calendar year
                  split into four quarters:
                </p>
                <ul className={LIST}>
                  <li>Q1 (January–March)</li>
                  <li>Q2 (April–June)</li>
                  <li>Q3 (July–September)</li>
                  <li>Q4 (October–December)</li>
                </ul>
                <p className={BODY}>
                  There&apos;s nothing to set up. A draft&apos;s season is simply whichever quarter it&apos;s scheduled or
                  played in, so standings sort themselves automatically — flip between the current quarter and
                  all-time on your league page whenever you want.
                </p>

                <h2 id="drafts-heading" className={HEADING}>
                  Running drafts in a league
                </h2>
                <p className={BODY}>
                  A league admin can schedule a draft ahead of time — pick a date, time, and draft type (by
                  filmmaker, by year, a special draft, or classic) — and members join in when the room opens.
                  Standings and the season view update within minutes of a draft being scored.
                </p>

                <h2 id="roles-heading" className={HEADING}>
                  Roles & invites
                </h2>
                <p className={`${BODY} !mb-0`}>
                  Whoever creates the league is its <strong>admin</strong> — they can schedule drafts, rename the
                  league, and manage members. Leagues are invite-only by default: the admin invites people by
                  email, and they join with one click from the invite. An admin can also make a league{' '}
                  <strong>public</strong>, so anyone signed in can find it and ask to join; the admin approves each
                  request.
                </p>
              </section>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default LeagueHub;
