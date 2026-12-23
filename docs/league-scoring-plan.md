# League scoring: par-based plus/minus (plan)

Status (2026-12-17, second pass): scoped in chat on 2026-12-16 and 2026-12-17, nothing built yet. Decided with the user: F1 points
are replaced; the league score is par-based and averaged; it is shown as a signed plus/minus number (not a 100-based rating,
because no one scores near 100); **par comes from our own database for now** (the user: "let's keep our initial database pars for
now"), with a better weight than this plan's first draft (10, was 20); a draft's own picks never count; and the results are built
so they can feed **public leaderboards soon** (section 8), counting only public games and public-league drafts. The movies-first
par (par from the quality of the movies on offer, section 5) is the upgrade for pools with little history, and it is **built before
the public leaderboards open** (decided 2026-12-17), not in the first version. The leaderboard scope is decided (public games and
public-league drafts only, 2026-12-17); the other defaults in section 12 stand unless the user vetoes them. The `/league` overview
page copy is rewritten for this scoring (7.1), uncommitted and held back until the scoring ships.

**Decided (2026-12-17):** the league number never contradicts the Final Scores page. A draft's number is the page's final score (movie
average plus any vote points) minus the draft's par, so the winner on the page always has the best number in that draft (the user:
"Yes, count votes"). Sections 2, 3, 4.3, 6 and 10 are written that way; the evidence is in 14.6.

## 1. The decision

The old way (F1 points: 10/7/5/3/2/1 for finishing 1st to 6th in each draft, added up) is **replaced**. Each draft now adds a
**par-based result** to the league, and the league standing is the **average** of those results. A draft's result is its **final score
as the Final Scores page shows it** (movie average plus any vote points) minus the draft's par, so the league can never disagree
with who won the draft.

Why: finish-based points depend on who else was at the table (beating one friend = beating five), reward whoever plays the most,
and ignore that some pools are easier than others (a Spielberg draft scores higher than a Nic Cage draft for everybody). Leagues
may also lose seasons, and may soon feed public leaderboards, so the standing has to make sense over a whole history, not one
quarter, and has to be comparable between groups that never played each other.

## 2. What a player sees (plain English)

- Every movie you pick has a **par**: the bar for that category in that kind of draft, learned from how earlier players scored
  there (a Spielberg Action slot has a higher bar than a Nic Cage one).
- Your **draft number** is your **final score** (the number on the Final Scores page: the average of your movie scores plus any vote
  points) minus the draft's **par** (the average of the par for each category in that draft; the same for everyone at the table).
  **0 is exactly par.** +8 means 8 points above par; -3 means 3 below. A single draft usually lands within about 5 or 6 points of
  par either way (section 14.1), and a league average settles closer to 0 as drafts add up.
- Each draft gets a number (the draft card just shows "+12"). The league standing is the average of your draft numbers, weighted by
  the movies in each draft, so a 7-movie draft counts more than a 3-movie draft. That is the "difficulty over number of movies"
  idea, with no separate weighting to explain.
- **No "vs par" label on the screens.** Standings, draft cards and the chart show only the signed number (+5.7). The Leagues page
  ("Scoring & standings") is where par and the number are explained, in plain words.
- Wins and drafts played stay on the row as side stats ("6 drafts, 2 wins"). The winner of a draft (best final score on the page)
  always has the best number in that draft, but a win itself does not add points: the standing is the average of the numbers.
- Fairness in one line: a pool that is easy for everyone (a Spielberg draft) has a higher bar once it has some history, so it
  cannot be farmed for points. The first draft or two in a brand-new pool are the exception: until the movies-first par (section 5)
  is built, they start from a flat bar, which is why public boards only count a pool once it has history (section 8).

Worked example (made-up numbers, for illustration only). A 3-movie draft, par per pick 72 / 66 / 60 (average 66), scores 80 / 64 / 71
(final score 71.7). The draft is 71.7 - 66 = **+5.7**. A second draft of 5 movies comes out at -2.0. League standing =
(3 x 5.7 + 5 x -2.0) / 8 = **+0.9**. The bigger draft counted for more, and no pool is "worth" more than another. If the first draft
had public votes, your vote points minus the table average of 5 are added (6 vote points: +6.7).

## 3. The numbers

```
final score   = average of the player's pick scores + vote points        (exactly what the Final Scores page shows)
draft par     = average of the par of each category in the draft + vote par    (the same for every player in the draft)
draft number  = final score - draft par
league number = average of the draft numbers, weighted by the movies counted in each draft
pick excess   = the pick's score - the pick's par    (stored per pick: the movie part of the draft number, used by leaderboards)
```

Vote points are 0 to 10 by rank in the votes (top vote-getter 10, last 0, ties share) and average exactly 5 across the table, so
the vote par is 5 for a draft that has votes and 0 for one that has none; that keeps a draft with votes centred on zero. Because
the par and the vote par are the same for everyone at the table, **the draft number is the final score moved by a constant**: the
player with the best final score on the page always has the best draft number, including when votes decide it (14.6).

Differences, not ratios, on purpose: they add up cleanly, subtract cleanly (for "moved up 2 places after this draft"), and a hard
pool is not rewarded for having a small par. Shown with one decimal and an explicit sign (+5.7, -2.3, +0.0). Scores are 0 to 100,
so an easy pool limits how far above par anyone can get; accepted. The movie score itself is unchanged by this plan
(`src/utils/scoreCalculator.ts`: 80% critic and audience ratings, 20% box-office return, +6 for an Oscar win or +3 for a
nomination, -5 for a box-office flop).

## 4. How par is made (version 1: database pars)

```
par = g + category effect + pool effect + pool-by-category correction
```

Everything is learned from **human picks with a real score in finished drafts created before this one**. A draft's own picks and
later drafts never count, and every player in a draft gets the same par for the same category. "Pool" means the exact choice:
one actor, one year, one spec draft.

| Part | What it is | Free votes (K) |
| --- | --- | --- |
| g | the average score of all those picks (about 72 today) | none |
| category effect | how much this category (Comedy, Academy Award, 90's, ...) beats or trails g, across the whole site | 20 |
| pool effect | how much this pool beats or trails g plus the category effects, across the categories it has been drafted in | **10** |
| pool-by-category correction | how much this category inside this pool beats or trails what the three parts above predict | 10 |

### 4.1 The weight, in plain English ("free votes")

Each part is the average of K pretend picks (which score exactly what the parts before it predict) mixed in with the real picks.
With K = 10, a pool with 10 real picks is trusted 50%, 20 picks 67%, 40 picks 80%, 100 picks 91%. A pool with no picks gets no
pool effect at all. The same arithmetic applies to the category-inside-pool step.

The first draft of this plan used 20 for the pool step, a cautious guess that was never measured. The back-test (section 14.2)
says the typical miss is nearly flat from 1 to 12 and 20 is the worst of the sensible values, so the number is chosen on safety:

| Pool weight | Typical miss, score points | If one draft of 10 picks scores 15 above normal, the next draft's bar moves by |
| --- | --- | --- |
| 1 | 11.38 | 13.6 |
| 5 | 11.40 | 10.0 |
| **10** | **11.42** | **7.5** |
| 20 (first draft of this plan) | 11.46 | 5.0 |

10 keeps almost all the accuracy (0.05 behind the best) and stops one unusual draft from moving a pool's bar much, which matters
once ranks are public. 5 would be 0.02 more accurate and let that draft move the bar a third further. It is one constant
(`PAR_POOL_VOTES`); changing it later re-stamps in one go. The two other weights were also tested (at pool weight 5): pool-by-category
10 is the best (3 gives 11.45, 5 gives 11.41, 10 gives 11.40, 20 gives 11.41, 40 gives 11.44) and the site-wide category weight barely matters
(keep 20).

### 4.2 Which picks count

Human picks with a real score, in finished drafts anywhere on the site (private, public, Quick Play, local pass-and-play). Bot
picks are left out: they score lower and much more erratically than people (69.9 average and a wider spread, against 72.0 for
humans), and the standings compare people, not bots. Guests' picks count toward par; guests are never in standings or boards.

### 4.3 Frozen, stored and explainable

When a draft is finished and has a scored pick, its par is worked out **once** and stored with every part visible, in
`draft_category_pars` (one row per draft and category: par, g, category effect, pool effect, correction, the number of earlier
picks and drafts it rested on, version). Each pick's result is stored in `pick_results` (account, score, par, excess, version,
flags for leaderboards, section 8), and each player's draft in `draft_player_results` (account, movies counted, movie average, par
average, vote points, vote par, draft number, finish on the page). Par never moves afterwards, and a draft's number is frozen the
moment the draft counts (6), so a finished draft's number, "moved up 2 places" and a public rank
stay true forever. The stored parts also answer "where does this number come from".

Order is by draft creation time. The backfill replays history in that order, so old drafts are judged only against what came
before them, exactly as the back-test did. Drafts from before the site had about 100 earlier drafts are left unstamped
(`PAR_MIN_HISTORY_DRAFTS`).

### 4.4 Pools with no history

A pool with no earlier drafts gets no pool effect and no correction: par = g + category effect. Fallbacks in order: pool parts if
the pool has earlier drafts; g + category effect; g alone. A brand-new pool therefore knows nothing about its own difficulty (the
first Matt Damon draft: par 72.0, players got 79.5, so +7.5 that was really the pool being easy). Leagues accept that; public
boards do not count such drafts (section 8.3), and the movies-first par (section 5) is the fix, built before the boards open
(Phase 5).

### 4.5 Watch items

- **Average level.** Months with 100 or more human picks sit between 70.6 and 74.3. After the November 2026 data change (Rotten
  Tomatoes no longer comes back from the ratings service) the average is 71.7 against 72.1 before: no visible shift. If the monthly
  average moves by more than 2 points, limit g and the category effects to a rolling window.
- **Re-scoring.** A pick's score can change when its movie is re-enriched. Stamped results never change; later drafts use the
  scores as they are when they are stamped.

## 5. The upgrade: movies-first par (version 2, Phase 5, not built)

Par from the movies themselves: the average estimated score of the five best movies the pool offers in the category (TMDB rating
standing in for the critic scores, documentaries and obscure or unreleased titles left out), plus one site-wide adjustment per
category. It uses no picks from the pool, so a brand-new pool has a bar on day one, one hot draft cannot move it, and the bar is
the same yardstick for every group. On actor drafts it was as accurate as the database recipe (11.20 against 11.29 typical miss,
both learned from earlier drafts only; section 14.4).

Plan (decided 2026-12-17, "Yes, move it ahead"): it is built **before the public leaderboards open** (Phase 5, then the boards in
Phase 6), so new themes already have a fair bar when ranks go public. It is not part of the first version (Phases 1 to 4), where a
new theme starts from the site-wide bar (4.4). It becomes the **cold-start par** for pools with fewer than 3 earlier drafts (stamped
`par_source = 'movies'`, `par_version = 2`); possibly blend it with the database par later. It applies to **new** stamps only:
drafts already stamped with the flat fallback keep it (and stay off the boards, 8.3), and a full re-stamp, if ever chosen, is
announced on the boards. Before it is built: test year and spec drafts (only actor drafts are tested), pass the vote count through
`fetch-movies` (additive, deployed by hand), and add a server job that reuses
`supabase/functions/_shared/refereePick.ts` (`loadBasePool`, `getEligibleCategories`) plus a copy of the score formula kept honest
by a Node test. Spec-draft movies carry no ratings in our database, so those need a TMDB lookup, once per movie.

## 6. Rules for edge cases

| Case | Rule |
| --- | --- |
| Draft not complete yet | A draft counts for everyone only once every pick in it (bots' picks too, so the places cannot change later) is scored and, if the draft has voting, voting has closed. One exception, found on the real data (2026-12-17): a film the scoring job has already looked at and found NOTHING for (saved score 0, or its 6 tries used up) stops holding the draft up once the draft's last pick is 7 days old, and is left out of the average, exactly as the Final Scores page leaves it out (such a film is not a counted movie); until then it shows as "scoring". This is what keeps the number from ever disagreeing with the Final Scores order. 225 human picks in 58 finished drafts have no score today, because the scheduled job only scores picks from the last 6 hours and older ones wait for someone to open Final Scores. Phase 1 makes the job also score unscored picks in league drafts of any age. (Today's standings quietly count those picks as 0.) |
| Pick scored exactly 0 | Today 0 means "no data found" (enrichment retries it), so it is treated as not scored. |
| Bot players | Not league members, never in standings or boards, never in par. |
| Guests | Their picks count toward par; they are never in standings or boards (no account). |
| Local pass-and-play drafts | Count toward par; the players have no accounts, so they are never in standings or boards. |
| Fewer than 20 counted movies | Shown with a "Provisional" tag and sorted below players with 20 or more (constant `LEAGUE_MIN_PICKS`, roughly the first 3 to 4 drafts). Counted in movies because the noise depends on how many movies you picked, not how many drafts. If everyone is provisional, they sort by number as normal. |
| Sort order | 20+ counted movies first, then the number (highest first), then movies counted, then wins. |
| Wins | Finishing 1st by the final score on the Final Scores page (movie average plus vote points) among everyone at the table, bots included (ties share). Today's league views rank by the raw movie total and ignore votes, so this changes. |
| Pick order advantage | Not corrected. The first picker in a snake draft has an edge; with random order it averages out over drafts. |
| First draft in a new pool | par = g + category effect (4.4). Counts in a league like any draft; does not count on public boards. |
| Category with no earlier picks anywhere | No category effect: par = g plus whatever the pool says. |
| Draft finished but no pick scored yet | No par yet; it is worked out when the first pick is scored. |
| Draft with votes | The vote points on the Final Scores page are part of the final score, so they count in the draft number. Same formula as `FinalScores.tsx` (`teamScoresWithVotes`): counted over everyone at the table, bots included; they average 5, so the vote par is 5. A draft with no votes has none of this. |
| Voting still open | The draft waits ("scoring") until voting closes, as the Final Scores page does. For open-ended public voting (no end time) the draft counts 7 days after it finished, with the votes it has by then; later votes still show on the page but not in the league number (default, awaiting a veto). |
| Votes and public boards | Boards use the movie part only (8.5): votes are public, so anyone with the link could vote, and they are easy to farm. |

## 7. Where it shows (everything that uses F1 points today)

| Place | Today | After |
| --- | --- | --- |
| `LeaguePage.tsx` StandingRow | big number = F1 points, subline "N drafts, X movie score" | big number = the signed average (+5.7), subline "N drafts, W wins"; no "vs par" wording |
| `LeagueDraftCard.tsx` | "10 pts" for the finish | "+12", plus the finish ("1st place"); no "vs par" wording |
| `LeagueStandingsChart.tsx` | running total of points, label "League pts" | running average after each draft, y-axis around 0, a solid light line at 0 (no dashes); no "vs par" wording in the label |
| `leagueDraftMetrics.ts` (web and `mobile/lib`) | `f1PositionPoints`, `draftLeaguePointsByUserId`, `tieRanksForStandings`, `computeLeagueRankDelta` | per-draft results from the database; rank change recomputed by taking the draft's picks out of the average |
| `LeagueHub.tsx` "Scoring & standings" (the `/league` overview page) | explains 10/7/5/3/2/1; page description says "Earn league points every draft" | **Rewritten 2026-12-17, uncommitted:** the one place that explains par and the plus/minus number (final score, par, plus/minus, a worked example from a REAL draft (user request 2026-12-17): the five-player Matt Damon draft of 2026-12-08 (`fc439b56`), final scores 82.19/80.94/79.66/75.75/68.47 against par 77.45 giving +4.7/+3.5/+2.2/-1.7/-9.0, player names changed, "How par is set", "Your league standing" including votes and when a draft counts), re-worded the same day around final scores ("Yes, count votes"); the page description now says "Score every draft against par". See 7.1 for what the copy promises |
| `FAQ.tsx` line 78 ("What is a Movie Drafter league?") | "awards league points by finishing position (10 for 1st, 7 for 2nd, ...)" | one sentence on par and the plus/minus standing; not changed yet (also still says "invite-only", which public leagues made stale) |
| "league points" wording in the league setup screens: `LeagueSetupSection.tsx` (user-facing lines 173, 283, 287), `Profile.tsx` (user-facing line 1082) | "can earn league points", "Won't earn league points", "don't earn league points" | "count in the league standings"; there are no league points any more. Not changed yet; the mobile equivalents are checked in Phase 3 |
| `mobile/app/league/[leagueId].tsx`, `mobile/components/league/*`, `mobile/hooks/useLeagues.ts` | same F1 logic | same changes, mirrored |
| DB views `league_standings`, `league_season_standings` | F1 points in SQL | new views (section 10) |

The quarterly standings view stays for now and uses the **same per-draft results with a date filter**. Removing seasons later means
removing the filter, not redoing the maths.

### 7.1 What the overview page copy promises (keep it true)

The `/league` page copy was written from this plan on 2026-12-17 and states the rules below as fact, so a change to any of them
means a change to the page. It lives in `src/pages/LeagueHub.tsx` (the example numbers are made up and computed in code). The
example is a whole draft, not one player's picks, and uses real scores (user request 2026-12-17). The user asked for the original
Matt Damon draft (2025-07-27, `6a320b99`), but it had only two players (final scores 82.64 and 76.30) and, being the first Damon
draft, would show the flat site-wide par of 72.0; none of the Damon drafts with four seats is all-human (one person plus three
bots). So the page uses the all-human five-player Damon draft of 2026-12-08 (`fc439b56`, no votes, all picks scored), names
changed. Its par is the v1 recipe worked out on 2026-12-17 from the 398 earlier finished drafts (4,274 human scored picks): site
average 72.09; category pars Drama/Romance 79.05, Action/Adventure 79.32, Comedy 67.56, Academy Award 85.00, Wild Card 76.33
(category effects plus Damon drafts running +5.39 above the site, from 94 earlier Damon picks); par for the draft = their average,
77.45. The constants are in `LeagueHub.tsx` (`EXAMPLE_CATEGORY_PARS`, `EXAMPLE_PLAYERS`); re-check them if the recipe or weights
change, and compare against what the Phase 1 backfill really stamps for that draft.

- Par comes from how earlier players scored in the same category of the same kind of draft; never from the draft you are in; locked
  once a draft is scored (4.3). A draft type nobody has played yet starts from the site-wide par for each category (4.4): this
  sentence changes when the movies-first par (section 5) ships (Phase 5, before the public boards).
- The draft number is your final score (the page's number, vote points included) minus par; zero is par; the winner on the page
  always has the best number in the draft. The league standing is the average of your draft numbers, bigger drafts counting for
  more, so playing more drafts cannot pad it (section 3).
- Wins and drafts played are side stats and do not add points (6). A draft counts once every pick is scored and any voting has
  closed. Under 20 counted movies a player is marked Provisional and listed below players with 20 or more, "usually three or four
  drafts" (6).
- Examples named on the page: Academy Award picks usually score higher than Comedies (79.5 against 66.7 on 2026-12-16) and a Steven
  Spielberg draft scores higher than most (81.0 against a site average of 72.0). Re-check both when the data changes a lot (14.1).
- Not on the page on purpose: public leaderboards (section 8), because they are not built and have a launch gate.
- **Layout (2026-12-17):** the page was rebuilt to the Figma design "Movie Draft Dark" (node 5051:79978): two columns on wide screens
  (hero, Create Your Own League button and the "Join A Public League" rows on the left; one dark info card on the right with the
  League Standings graphic, the scoring copy and seasons), one column below 1280px. The design still carried the OLD F1 scoring
  text, so the new par-based copy and the Damon example were kept inside the new layout. Public league rows show the name,
  members and drafts and an arrow, and the whole row opens the league; people who aren't in it also see "Learn more" (2026-12-22,
  user's call: asking to join happens on the league's own page, not from this list). The privacy sentence under the heading ("emails never show") was kept although the design omits it.
- **Hold the page back until the scoring ships.** The league pages on Staging and `main` still show F1 points, so pushing this copy
  early would explain a score the standings do not use. It goes out with Phase 2 on Staging and with Phase 4 on `main`.

## 8. Public leaderboards (design constraints; built in Phase 6, after the scoring and the movies-first par)

The user wants this scoring used for public leaderboards soon. These are the things the scoring has to get right now, so a
leaderboard is a view on top of it and not a rework. Evidence for every number is in section 14.3.

**8.1 One stored result per pick, with the account stamped at the time.** Today only 47% of human picks can be linked to a
signed-in account by name (9% to guests; 44% have no participant row, 2,121 of those 2,165 in 161 drafts that have several player
names but no participant rows for them, which looks like local pass-and-play drafts where only the host has an account). Recent
drafts are about 90% linked. `pick_results` therefore stores `user_id` from
`draft_participants` when the result is stamped, and for older solo drafts the draft's owner only when the draft has exactly one
human name. Pass-and-play drafts never feed an account board.

**8.2 Which drafts count (decided 2026-12-17: public only).** Public games (`drafts.is_public`) and drafts in public leagues. Never
private drafts or private leagues, so nothing private ends up on a public page, and friends cannot farm a private draft. Humans
with accounts only. Private drafts still help set par (as aggregate numbers that cannot be traced to a person); they just never
appear on a board. Whether a draft is public is read each time the board is refreshed, not frozen, so a draft that is made
private disappears from the board at the next refresh (the seasoned flag, 8.3, is the frozen one). Names come from the public
name that public leagues already use (`public_leagues_identity`), never from
`participant_name` (24 email-looking names existed on 2026-12-14), and never an email. This has the same launch gate as public
leagues: the profile lockdown step, which my notes say is not live yet.

**8.3 Only seasoned pools count.** A draft counts for a public board only if its pool already had at least 3 finished drafts
when the draft was stamped (`pick_results.seasoned`, frozen). A brand-new pool has no pool effect in its par, so an easy new
pool would be scored against a flat bar and could be farmed once ranks are public. So far nothing like that shows up (brand-new
pools average -0.2 against par, 0.4 standard error, against +0.1 to +0.2 for pools with 3 to 10 earlier drafts), but nobody had a
reason to try. Cost today: only 36% of picks come from pools with 3 or more earlier drafts. This rule is applied to boards only;
requiring it inside par makes par worse (typical miss 11.40 to 11.61) and blocks 34% of picks from the pool effect. The
movies-first par (section 5) is built before the boards open (Phase 5), so at launch this rule is expected to loosen: a draft whose
par comes from the movies could count too, once the year and special-draft tests show it holds up there. Drafts stamped with the
flat fallback never count.

**8.4 Who is ranked.** Under 20 counted movies: not shown. 20 to 39: shown as Provisional below the line. 40 and up: ranked. The
basis is how much of the gap between players is skill: a single pick swings about 11 points, the real spread between players is
about 3.6, so at 20 counted movies about two thirds of the differences between players is skill, at 40 four fifths, at 80 nine
tenths (rough, from 39 accounts). League standings keep the friendlier 20.

**8.5 What it shows.** Rank, public name, plus/minus, counted movies, drafts, wins as a side stat. All-time and the last 90 days.
Wins and total score are not what ranks it. Boards use the movie part of each draft number only (pick excess against par), never vote
points: votes are public and easy to farm.

**8.6 Stable numbers.** Par is frozen and versioned. The movies-first par (version 2) ships before the boards open, so they start on
a settled method. After that, a method change applies to new stamps; a re-stamp is announced on the board ("Scoring updated") and
the old stamps are kept.

**8.7 Serving it.** A small aggregated table refreshed after stamping and readable by anyone signed out, with public names and
numbers only (no account ids), so visitors never hit the pick tables.

**8.8 The population today (read this before promising a date).** Accounts with at least 20 attributed picks: 20 anywhere
(including test accounts), 8 counting only seasoned pools, 1 counting only public games, 0 counting both. So a global board
restricted to public play, which is the decided scope, would be nearly empty today. Public leagues' own standings come with Phase 4 and work from day one.
The global board needs more public play first (suggested start: about 30 qualifying accounts), or a beta label. Plan for it now,
do not wait for it.

## 9. What already exists (reuse)

- Version 1 is SQL plus the scheduled scoring job: no new server code.
- `supabase/functions/_shared/refereePick.ts` already has `getEligibleCategories`, `loadBasePool` (people, year, spec-draft pools)
  and `qualityScore`, with Node tests in `supabase/tests/refereePick.test.mjs`. Version 2 reuses them.
- `enrich-movie-data` must **never** be used to score pool movies: it writes to every pick of that movie in every draft.
- Edge functions are deployed by hand (`npx supabase functions deploy <name> --use-api`), and live SQL is pasted by the user.
- The old league views and `league_drafts.draft_id` stay; league results are a join from `pick_results` to `league_drafts`.

## 10. Build plan

**Important: production and Staging share ONE Supabase project.** The live website on `main` still has the old F1 code, so the
database change must be **additive**: new tables and new views; the old views stay untouched until the website on `main` is
updated, then a later clean-up migration drops them. Phase 1 changes nothing anyone can see, apart from old league drafts with
unscored picks finally getting their real scores (which can nudge the old standings), so it is also the shadow run.

- **Phase 0, data check: done 2026-12-16**, plus the weight, leaderboard and drift checks of 2026-12-17 (section 14).
- **Phase 1, database (user pastes the SQL). BUILT 2026-12-17; LIVE and checked 2026-12-22.** One migration,
  `supabase/migrations/20261217110000_league_scoring_foundation.sql`, tests in `supabase/tests/leagueScoring.test.mjs` (31 tests),
  paste files in `supabase/checks/`: `league_scoring_1_before.sql` (read-only check before), the migration, `league_scoring_2_backfill.sql`, `league_scoring_3_after.sql` (read-only check after).
  - Five tables, all closed to the web (RLS on, no policies, no grants but the service role): `pick_results` (one row per recorded
    human pick: score, account, par, excess, seasoned), `draft_category_pars` (the four parts of each category par),
    `draft_player_results` (one row per player at the table once a draft counts: final score, draft par, draft number, finish),
    `draft_stamp_status` (the work list) and `pick_score_retries`.
  - The page score is a faithful SQL port of `calculateDetailedScore` (`_page_pick_score`), checked against the real
    `scoreCalculator.ts` on 5,000 random movies. The old SQL `calculate_new_movie_score` is deliberately NOT used: it treats a 0
    box office as a flop where the page treats it as missing, which is a likely cause of the 16-in-1,299 stored-vs-page differences.
  - `stamp_draft_results(draft)`: records the scored human picks, works out the draft's par once (100 earlier drafts needed), stamps
    it on the picks, and writes the players' results when the draft counts. `stamp_pending_draft_results(limit)` finds finished
    drafts and works through the due ones **oldest first** (par is built from earlier drafts, so the backfill replays history in
    order). A draft counts when **every pick at the table, bots too, has a page score** (stricter than "every human pick": a bot's
    unscored pick could still change the places) and any voting has closed; open-ended public voting counts 7 days after the last
    pick. Frozen once stamped.
  - **No edge function to deploy:** a pg_cron job (`league-results-stamp`, every 2 minutes, 10 drafts a time) runs the work list;
    the backfill is the same function called by hand.
  - `referee_list_unscored_picks` is replaced (same name and columns): last-6-hours picks as before, plus unscored picks in league
    drafts of any age, each film at most once per 3 hours and at most 6 times, so a film with no ratings is not retried for ever.
  - Views `league_draft_results`, `league_par_standings` (all-time) and `league_season_par_standings` (per quarter), with the same
    privacy rules as the public-leagues views (a private league is for its members; a public league shows public names only).
    The old `league_standings` / `league_season_standings` are untouched.
  - Constants in one place, `_par_const(name)`: category 20, pool 10, pool-by-category 10, 100 earlier drafts, seasoned = 3 drafts,
    league minimum 20 movies, 7 days of open voting, par version 1.
  - Tests cover: the page score against the real calculator, which picks are recorded, account stamping, the par against an
    independent copy of the recipe, a draft's own picks and later drafts excluded, frozen stamps, 60 random drafts with bots,
    votes and ties against a copy of the Final Scores page maths, when a draft counts, oldest-first replay, the league standing
    (weighted by movies, provisional below 20), privacy of the views, closed tables, old views untouched, re-running the migration,
    and the retry cap on old league picks. Each rule was also broken on purpose to prove a test notices.
  - **Live notes (2026-12-17):** the migration and the first backfill batches ran live. 3 of the first ~250 drafts failed with
    "value out of range: underflow": a film with a tiny budget in the data (about $1) and a real revenue gives an astronomical
    return, and Postgres `exp()` errors where JavaScript gives 0. Fixed in `_page_pick_score` (the exponent is cut off at 700) and
    the parity test now includes tiny budgets. Because a skipped draft leaves a hole in every later par, the fix is followed by
    `supabase/checks/league_scoring_reset.sql` (empties the four result tables) and a fresh backfill in order.
  - **Live result (after-check, 2026-12-22):** every structure and permission line passed, no errors. 532 finished drafts: 344
    counted (1,181 player results), 100 too early to have a par, 41 empty, 47 waiting on pick scores (no league draft older than
    8 days among them). Replay check: typical miss 11.48 over 3,006 picks in 340 drafts (back-test 11.42; 11.42 exactly right after
    the backfill). The 2026-12-08 Matt Damon draft: par 77.47, the five final scores exactly as on the Final Scores page, and
    unchanged five days later (the stamp is frozen). 48.7% of recorded picks link to an account (old drafts have no seat records).
- **Phase 2, website on Staging. BUILT 2026-12-22, not committed or pushed.** Standings from `league_par_standings` /
  `league_season_par_standings`, place and number per draft from `league_draft_results` (chips "Scoring" and "Voting open"), the chart
  shows each player's standing after each draft around a zero (par) line, and all the copy (overview page, FAQ, setup screens). Shared
  maths in `src/lib/leagueScore.ts`. No "rank change": no screen ever showed one, so the unused code was removed. One views-only
  migration, `20261222100000_league_scoring_views_state.sql` (adds `state`; drafts too old to have a par no longer count as
  "scoring"), still to be pasted live.
- **Phase 3, phone app. BUILT 2026-12-22, not committed.** Same screens in `mobile/` (shared maths in `mobile/lib/leagueScore.ts`),
  checked in the simulator with sample data. Reaches players with the next app release.
- Testing: [league-scoring-test-checklist.md](league-scoring-test-checklist.md).
- **Phase 4, rollout to `main`** (cherry-pick via a temp worktree, as always), then drop the old views and the dead F1 code. Public
  leagues' standings are public from here.
- **Phase 5, movies-first cold-start par (section 5).** Decided 2026-12-17 to come before the boards. The year and special-draft
  tests first (section 11, check 6), then the vote count through `fetch-movies`, the server job and the copy of the score formula,
  then the new stamps for pools with fewer than 3 earlier drafts.
- **Phase 6, public leaderboards (section 8).** The aggregated table and page, web first, then the phone app, once the launch
  gate, the population (8.8) and Phase 5 are there.

## 11. Checks before the numbers are locked

1. **Replay check.** The SQL replay must reproduce the browser numbers in 14.2 (typical miss, weight curve) on the same data.
2. **Shadow read.** After Phase 1, compare old and new standings for the real leagues on Staging and read a few by eye. Nothing is
   user-visible yet.
3. **Attribution check.** On new online drafts at least 95% of human picks get an account id, as measured by
   `pick_results.user_id`.
4. **Drift watch.** Monthly average of human picks (4.5).
5. **Weight again when the data doubles.** The curve is flat today, so this is a sanity check, not a decision.
6. **Movies-first tests (before Phase 5 is built).** Re-run the actor-draft test (14.4) on year and special drafts, learned from
   earlier drafts only. Use the movies-first par for a theme type only where it is about as accurate as the database recipe; a
   type where it is not keeps the site-wide fallback and stays seasoned-only on the boards.

## 12. Decisions

Decided by the user:
1. Replace F1 points; the league score is par-based and averaged (2026-12-16).
2. Shown as **plus/minus points**, a signed number only (no 100-based rating, no "vs par" label on screens; the Leagues page
   explains it) (2026-12-16).
3. A draft's own picks never count toward its own par (2026-12-17).
4. **Keep our database pars for now, with a better weight** (2026-12-17). The movies-first par is the upgrade for new themes (7).
5. The scoring should be usable for **public leaderboards soon** (2026-12-17).
6. **Public boards count only public games and public-league drafts, never private ones** (8.2) (2026-12-17: "Yes, public
   only"). The cost, known and accepted: a global board is nearly empty today (8.8).
7. **Build the movies-first par before the public leaderboards open** (Phase 5, then the boards in Phase 6), not in the first
   version (2026-12-17: "Yes, move it ahead"). Until then a new theme starts from the site-wide bar (4.4, 5).
8. **The league number follows the Final Scores page, vote points included** (2026-12-17: "Yes, count votes"). A draft's number is
   its final score minus the draft's par, so the winner on the page always has the best number (3, 14.6). Public boards use the
   movie part only (8.5).
9. **Keep category pars** (2026-12-17: "Keep category pars"). The draft's par is the average of its category pars, not one
   par per theme, even though the theme-only version tested as accurate (14.7).
10. **Par stays at the true average** (2026-12-17: "Yes, leave it"): no fixed downward shift to show more plus numbers; about
    half of players show a minus (14.8).

Recommended defaults, unless the user vetoes:
11. Pool weight **10** (was 20; the first-pass recommendation was 5), pool-by-category 10, category 20.
12. **Par frozen** on each pick once stamped (alternative: always live, which moves finished drafts and public ranks); a draft's
    number is frozen the moment the draft counts.
13. **Provisional until 20 counted movies** in leagues; public boards rank from 40 (8.4).
14. Only **seasoned pools** (3 or more earlier drafts) count for public boards (8.3); expected to loosen at launch once the
    movies-first par is live.
15. Wins stay as a side stat. Quarterly seasons stay for now.
16. A draft with open-ended public voting counts **7 days after it finished** (6); a draft waits for its voting to close, as the
    Final Scores page does.

## 13. Not now

- A recency view ("last 10 drafts"): easy later as another filter.
- Showing the plus/minus number on every Final Scores page for non-league drafts: the stamped par makes this nearly free, but it is
  a separate product decision.
- A pool-difficulty label on the draft setup screen (the stored pool parts could feed it).
- Counting each earlier draft once (instead of each pick) when judging how far to trust a pool: a possible refinement if the
  weight proves touchy.
- Real critic scores for the best candidates in a pool (a read-only enrichment, no writes to picks) if the version 2 estimate
  proves too noisy.
- A per-account limit on creating leagues or drafts to blunt farming: only if boards show abuse.

## 14. Evidence

### 14.1 Live data check (Phase 0, 2026-12-16)

- 449 finished drafts. 4,898 human picks with a real score: average **72.0**, spread (standard deviation) **12.5** per pick.
- Bots: 2,456 picks, average 69.9, spread 15.6. 225 human picks (58 drafts) have no score yet; 28 (18 drafts) scored exactly 0.
- Themes barely differ: year 72.0, people 73.0, spec-draft 70.1. So no theme step.
- Categories differ a lot and have plenty of data: Academy Award 79.5, Blockbuster 74.3, Drama/Romance 73.4, Wild Card 72.8,
  Action/Adventure 69.2, Sci-Fi/Fantasy 68.6, Sequel 68.2, Comedy 66.7 (the big ones have 300 to 530 picks each). Tiny categories
  (under 20 picks) fall back to the overall figure.
- Exact choices are where difficulty lives. Among the 25 busiest: Steven Spielberg 81.0, year 2017 80.0, Leonardo DiCaprio 78.5,
  Matt Damon 78.0 at the top; two spec drafts at 53.5 and 66.4 at the bottom, a gap of about 27 points.
- Noise (estimate): after par takes out category and choice, a single pick still swings about 11 points either way. At about 5
  movies per player a draft average is good to roughly plus or minus 5, and 20 movies to roughly plus or minus 2.5.

### 14.2 The database recipe, back-tested (2026-12-17)

All 456 finished drafts with scored human picks, in creation order. For every draft after the first 150 (306 drafts, 2,816 picks)
each pick was guessed using only the drafts before it, then compared with its real score. "Typical miss" is the root-mean-square
error in score points, so big misses count extra. It was a throwaway calculation in the browser (re-run on 2026-12-17 and it
reproduced the earlier numbers); Phase 1 redoes it in SQL.

| Way of guessing a pick's score | Typical miss |
| --- | --- |
| Site average only | 12.67 |
| Site average + site-wide category | 12.17 |
| Pool only (site average + pool, no categories) | 11.98 |
| Pool first, then categories from that pool's own picks only | 11.62 |
| Site, then category, then pool (weight 5) | 11.50 |
| **Same, plus pool-by-category correction (weights 5, 10, 20)** | **11.40** |
| Same with the pool weight at 10 (version 1) | 11.42 |

Pool weight (blend recipe): 0.5 gives 11.374, 1 gives 11.376, 2 gives 11.381, 3 gives 11.387, 5 gives 11.398, 7 gives 11.408, 10
gives 11.422, 12 gives 11.430, 15 gives 11.441, 20 gives 11.457, 40 gives 11.507. In the additive recipe without the correction,
weight 20 gives 11.574.

**Requiring history inside par makes it worse.** If the pool effect only applies once the pool has N earlier drafts: N=2 gives
11.53 (21% of picks blocked), N=3 gives 11.61 (34%), N=5 gives 11.76 (47%), N=8 gives 11.88 (60%). So seasoning is a board rule
(8.3), not a par rule.

**By pool type** (typical miss: flat / category only / version 1 at weight 5): people 12.63 / 12.14 / 11.44 (858 picks), year
12.02 / 11.51 / 11.40 (1,216), spec-draft 13.73 / 13.22 / 11.35 (742). The pool step matters most for spec drafts and least for
years, and the database recipe holds up on all three types.

**Brand-new pools** (mean pick minus par by how many drafts the pool already had): 0 earlier drafts -0.2 (1,008 picks, standard
error 0.4); 1: -0.1; 2: -0.1; 3 to 5: +0.1; 6 to 10: +0.2; 11 or more: -1.7 (284 picks, 0.7). By type, brand-new pools average
-0.5 for people, +0.4 for year, -3.8 for spec drafts (only 36 picks).

**Average level over time.** Monthly average of human picks in months with 100 or more picks: 70.6 to 74.3, no trend. Before November 2026: 72.1 (3,625 picks);
November and December 2026: 71.7 (1,309 picks).

**A draft's own picks.** Letting a draft's own picks count toward its own par made the typical draft result about a quarter
smaller, and made par depend on which picks were scored when the stamp ran. Hence "earlier drafts only".

### 14.3 What a leaderboard would look like on today's data (2026-12-17)

- **Who the picks belong to.** Of 4,934 human picks with a real score: 2,327 (47%) match a signed-in account by participant name,
  442 (9%) a guest, 2,165 (44%) have no participant row (2,121 in 161 drafts with several player names but no participant rows,
  which looks like local pass-and-play; 44 in 10 solo drafts). Unmatched share by month: 2026-04 56%, 2026-07 96%, 2026-08 61%, 2026-11 10%, 2026-12 13%.
- **Which picks.** 786 (16%) are in public drafts (56 public finished drafts in all). 1,780 (36%) are in pools with 3 or more earlier drafts.
- **Accounts with at least N attributed picks** (any draft / public drafts only / seasoned pools only / both): 10 picks: 42 / 4 /
  17 / 0. 20 picks: 20 / 1 / 8 / 0. 30 picks: 15 / 1 / 6 / 0. 50 picks: 10 / 0 / 0 / 0. These include test accounts.
- **How much of a ranking is luck** (picks from draft 100 on, 202 accounts, 39 with 10 or more picks): a single pick's excess has
  a spread of 11.1; the real spread between accounts is about 3.6 (the observed spread of account averages is 4.4). Share of the
  differences between players that is skill: 10 counted movies 50%, 20 67%, 40 80%, 80 89%. Picks needed for 50%, 70%, 80%: 10,
  23, 40. Rough, because few accounts have many picks.
- **First-draft exposure** (pool step only): if one draft of n picks scores 15 above normal, the next draft's bar moves by
  15 x n / (n + K). For n = 10: K=1 13.6, K=5 10.0, K=10 7.5, K=20 5.0.

### 14.4 The movies-first test (2026-12-17)

**Which actor.** Without the finished "people" drafts that the signed-in dev account created or joined (64 of 216), Matt Damon and
Steven Spielberg tie at 9 drafts each. Damon had already been examined, so Spielberg was the deep dive. Other accounts or guest
sessions the user may have used cannot be identified, so they are still in.

**Method (browser only, nothing written or saved).** Each actor's whole filmography from `fetch-movies` (read only): movies in the
filmography, of which tagged documentary: Spielberg 272 (137), Scorsese 349 (222), De Niro 216 (81), Damon 143 (43), DiCaprio
129 (65), Nicholson 125 (49), Cruise 98 (34), Stone 58 (6), Day-Lewis 31 (8). An estimated score for each (the app's score formula
with the critic score = -13.6 + 1.14 x (TMDB rating x 10), fitted on 338 movies with real scores: correlation 0.86, typical error
5.2, no bias), the app's category rules, par = best five + a site-wide adjustment per category with 20 imaginary picks.
Documentaries are left out of the bar (two Spielberg documentaries with TMDB averages of 10 and 9.5 were estimated at 98 and 95).

**Result.** 45 drafts, 581 human picks with a real score, nine actors. Typical miss in score points:

| Way of setting par | All 581 picks (category numbers learned from every other draft; the database recipe from earlier drafts only, so this column favors the movies recipe) | Later 421 picks, everything learned from earlier drafts only (fair comparison) |
| --- | --- | --- |
| One number for everything | 12.65 | 12.69 |
| Site-wide category only | 12.18 | 12.14 |
| Database recipe: our own past drafts for the pool | 11.20 | 11.29 |
| Movies only, one adjustment for everything | 11.73 | not run |
| Best five movies + a site-wide adjustment per category | 10.85 | 11.20 |

Best three to best twelve and 5 or 20 imaginary picks keep the last row between 10.8 and 11.1. The average of every eligible movie
is worse (11.5). Read it as: at least as good as our own data, not clearly better, and it needs none of the pool's picks. The
settings were chosen after looking at the same data, so the first column is optimistic.

**Spielberg draft of 15 June** (3 human players, 8 categories, 24 picks). Par from the movies / database recipe: Action 83.7 /
80.7, Sci-Fi/Fantasy 82.5 / 77.5, Horror/Thriller 69.3 / 78.0, Comedy 76.7 / 71.1, Drama/Romance 80.5 / 83.5, Academy Award 84.9 /
87.6, Blockbuster 83.6 / 84.5, Wild Card 80.0 / 77.7. The players' averages against par: -2.7, -0.2, -3.2 (database recipe: -2.6,
-0.1, -3.1). Same order, same size: the two recipes differ category by category, not in this draft's totals.

**Damon Comedy** (the user's example): par from the movies 65.6, database recipe 67.8, the 9 comedy picks averaged 61.2. The
best-five list contained "A Statement", a 2026 title with no budget or revenue and a TMDB average of 8.0 (a handful of votes),
estimated at 78. Dropping every movie with no budget and no revenue lowers his best-five average from 73.9 to 71.4, so his Comedy
par to about 63, and moves accuracy by less than 0.1. The real fix is a vote-count floor (default to test: 100 votes and already
released, the rule the referee's `qualityScore` already uses for trusting a rating).

### 14.5 Where each constant comes from

| Constant | Value | Source |
| --- | --- | --- |
| g (site average) | about 72 | average of the human picks with a real score before each draft (72.0 over the 449 drafts of 2026-12-16) |
| Pool weight `PAR_POOL_VOTES` | 10 | 14.2: the curve is flat from 1 to 12; 10 chosen for safety (4.1) |
| Pool-by-category weight | 10 | best of 3, 5, 10, 20, 40 (14.2) |
| Category weight | 20 | barely matters (5, 20 and 60 gave 11.404, 11.398, 11.401 in an earlier run) |
| `PAR_MIN_HISTORY_DRAFTS` | 100 | enough picks for a stable g and category effects; the back-test used 150 only to judge |
| `LEAGUE_MIN_PICKS` | 20 | noise estimate (14.1) and reliability 67% at 20 (14.3) |
| Public board ranked from | 40 counted movies | reliability 80% at 40 (14.3) |
| Seasoned pool | 3 earlier drafts | a judgement call; 36% of picks qualify today (14.3). Not tuned |
| Movies-first estimate | critic = -13.6 + 1.14 x (TMDB rating x 10); best five; 20 imaginary picks | 14.4 |

### 14.6 The Final Scores page against the league number (2026-12-17)

The worry: a player could have the better league number and still finish second on the Final Scores page. Checked read-only on the 497
finished drafts, in the browser.

- **What the page calls the final score** (`FinalScores.tsx`, `teamScoresWithVotes`): the average of a player's pick scores **plus vote
  points**: 0 to 10 by rank in the public votes (top vote-getter 10, last 0, ties share; nothing is added when no votes exist). The
  page's order and winner come from that sum. The league views today (`league_standings`) rank by the raw movie total
  (`SUM(calculated_score)`) and ignore votes, so today's F1 points already can disagree with the page when votes exist.
- **Inside a draft the par cannot reorder anyone** when every human has the same categories and every pick is scored: the bar is the
  same for all, so the number is the final score moved by a constant. True for 223 of the 289 drafts with two or more human players,
  and 110 of the 129 online multiplayer drafts (the kind leagues use).
- **Where it can differ.** (a) A pick with no score yet: 17 of the 129 online drafts (the old total counts it as 0, an average skips
  it). (b) Players with different category sets: 2 online drafts. In those 19 online drafts, 9 would have come out in a different order
  (8 with an unscored pick, 1 with mismatched categories), measured with a site-wide category par as a stand-in. (c) Vote points: only
  16 of 497 drafts have any votes, but there the votes changed the winner in 8 and the order of the human players in 6 (gaps between
  players' averages are often 4 to 10 points; a vote bonus is up to 10).
- **The page recomputes scores; the database keeps the stored ones.** `FinalScores.tsx` re-runs `calculateDetailedScore` on each
  pick's raw numbers every time, while the league views and this plan's par read the stored `calculated_score`. Checked on 1,299
  player-drafts where every pick is scored and has raw data: 16 differ (7 by more than 1 point, the largest 2.5), about 1.2%. The
  stored score was written when the pick was enriched and the calculator or the raw numbers have changed since. For those drafts a
  close finish could still flip between the page and the league. Fix (Phase 1): when a draft counts, its picks are re-scored with
  the same calculator the page uses (the scheduled scoring job is a server function, so it can), and the stored score is updated
  before the draft is stamped.
- **Fix that guarantees agreement:** the draft result is the final score minus the draft's par, where the par is the average of the
  draft's category pars (the same for every player); a draft counts only once every human pick in it is scored. Decided 2026-12-17
  ("Yes, count votes"): vote points are part of the final score the league number follows. Votes are public (anyone with the link
  can vote, voting can be open-ended), so public leaderboards use the movie part only (8.5).

### 14.7 One par per theme instead of category pars (asked 2026-12-17, back-tested; DECIDED: keep category pars)

The user's idea: the draft's par is just the theme's overall par (what that actor, year or spec draft usually scores), not the
average of per-category pars, because an actor can skew high in some genres. Read-only back-test on 366 finished drafts from the
101st on (every draft judged only against earlier drafts; human players with every pick scored; the number compared is a draft's
average player score against its par):

| Draft par | Typical miss at draft level |
| --- | --- |
| Full recipe (site category + theme + theme-by-category) | 5.36 |
| Theme total only (site average + theme's average, weight 10) | 5.44 (5.39 at weight 3, 5.41 at 6; flat) |
| Theme + site category mix, no theme-by-category | 5.39 |
| Site category only | 6.66 |
| Flat site average | 6.78 |

- The theme is what carries the accuracy; categories add almost nothing once the theme is known (themes with 10+ earlier picks:
  5.05 full against 5.06 theme only).
- The genre skew is real but small: the theme-by-category correction trims a single pick's miss by about 0.1 to 0.2 points out of
  roughly 11, and nothing at draft level.
- Where theme-only loses: the one draft in five whose category mix moves the bar most (typical gap 2.4 points; the mix alone can
  move a draft's bar from -4.0 to +7.5): miss 6.94 against 6.58 with the mix adjustment. Within a draft nothing changes, because
  everyone at the table has the same categories and the same bar.
- A brand-new theme falls back to the site average (72.1) instead of site average plus category effects: 6.78 against 6.66, tiny.
- Real example, 2026-12-08 Damon draft: par 77.64 (94 earlier Damon picks in 7 drafts, average 78.2, pulled toward the site
  average of 72.1 by the weight) against 77.45 from category pars; plus/minus +4.5/+3.3/+2.0/-1.9/-9.2.
- If adopted: one par per draft (`draft_pars` instead of `draft_category_pars`), every pick in the draft carries that par, the
  movies-first par (section 5) becomes a theme-level estimate (re-test it), the page example shows one par and where it comes from.
- **Decision (2026-12-17): "Keep category pars".** The draft's par stays the average of its category pars (section 4), so the
  tables, the movies-first par and the `/league` page example (par 77.45, five category pars) stay as written. The theme-only par
  was within noise on average and is not needed; it stays on record as a simpler fallback if the category pars prove hard to explain
  or maintain.

### 14.8 Do the pars run high? Share of players below par (asked 2026-12-17)

Same back-test as 14.7 with the full recipe (category pars kept): 683 human player-drafts, every pick scored, each judged only
against earlier drafts. A player-draft's number is their average pick score minus the par of their picks.

- Overall: **49% of players land below par**, mean -0.37, **median +0.2**. So the par is not set high for the typical player. The
  mean sits under the median because the bad end is longer: the worst 10% are at -9.3 or below, the best 10% at +7.1 or above.
- Online multiplayer (what leagues use): 48% below, median +0.3. Local pass-and-play: 50% below.
- It wobbles by month with who played (March -3.8, October +3.9, December -0.2; some months have 25 to 60 player-drafts). Early
  2026 ran about 1 point high (mean -0.99, 52% below), the second half is neutral (-0.06, 48% below).
- Shared bar means whole tables swing together: of 186 drafts with two or more human players, 38 (20%) had every player below par,
  winner included, and 40 (22%) had every player above; 108 were mixed. A negative number for the winner is a table that
  drafted badly, not a par that is too high.
- **Decision (2026-12-17): "Yes, leave it".** Par stays at the true average, so about half of players show a minus and "zero is
  exactly par" stays true on the page. The option below is on record only.
- Option, not adopted: lowering every par by a fixed amount would show more players in plus numbers (1 point: 58% positive,
  2 points: 66%, 3 points: 71%) without changing any order. It would make "0" mean "a little below the typical player", which the
  page copy ("zero is exactly par") would have to say.
