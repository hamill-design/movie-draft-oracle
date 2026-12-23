-- ============================================================
-- LEAGUE SCORING (Phase 2): the three league views learn WHY a draft has not counted
-- ============================================================
-- Changes only the three new views made by 20261217110000_league_scoring_foundation.sql (no tables, no data, no functions,
-- and the old F1 standings views are not touched). Safe to run twice.
--
-- Why: a league draft made before there were 100 earlier drafts can never have a par. Without this the screens would call it
-- "scoring" for ever. league_draft_results gains a "state" column, and "scoring_count" now counts only drafts that are
-- really still waiting (for a score or for voting to close).
-- ============================================================

DROP VIEW IF EXISTS public.league_par_standings;
DROP VIEW IF EXISTS public.league_season_par_standings;
DROP VIEW IF EXISTS public.league_draft_results;

-- One row per league draft per member who played it: "counted" once the draft has its results, "scoring" until then.
CREATE VIEW public.league_draft_results AS
SELECT
  ld.league_id,
  ld.id                                                     AS league_draft_id,
  d.id                                                      AS draft_id,
  lm.user_id,
  CASE WHEN l.visibility = 'public' THEN COALESCE(p.public_name, 'Member') ELSE p.name END AS display_name,
  CASE WHEN l.visibility = 'public' AND p.public_name IS NULL THEN NULL ELSE p.avatar_url END AS photo_url,
  COALESCE(ld.scheduled_at, d.created_at)                   AS draft_date,
  EXTRACT(YEAR    FROM COALESCE(ld.scheduled_at, d.created_at))::int AS season_year,
  EXTRACT(QUARTER FROM COALESCE(ld.scheduled_at, d.created_at))::int AS season_quarter,
  (r.draft_id IS NOT NULL)                                  AS counted,
  -- counted | queued | waiting_scores | waiting_votes | no_history (too early ever to have a par) | empty
  CASE WHEN r.draft_id IS NOT NULL THEN 'counted' ELSE COALESCE(s.state, 'queued') END AS state,
  r.movies_counted,
  r.final_score,
  r.draft_par,
  r.draft_number,
  r.finish,
  r.players_at_table
FROM public.league_drafts ld
JOIN public.leagues l          ON l.id = ld.league_id
JOIN public.drafts d           ON d.id = ld.draft_id AND COALESCE(d.is_complete, false)
JOIN public.draft_participants dpart
                               ON dpart.draft_id = d.id AND dpart.user_id IS NOT NULL AND NOT COALESCE(dpart.is_ai, false)
JOIN public.league_members lm  ON lm.league_id = ld.league_id AND lm.user_id = dpart.user_id
JOIN public.profiles p         ON p.id = lm.user_id
LEFT JOIN public.draft_player_results r
                               ON r.draft_id = d.id AND r.player_name = dpart.participant_name
LEFT JOIN public.draft_stamp_status s ON s.draft_id = d.id
WHERE ld.draft_id IS NOT NULL
  AND (l.visibility = 'public' OR public.is_league_member(ld.league_id));

-- All-time standing: the average of the draft numbers, weighted by the movies in each draft.
CREATE VIEW public.league_par_standings AS
WITH agg AS (
  SELECT x.league_id, x.user_id,
         count(*) FILTER (WHERE x.counted)                                   AS draft_count,
         count(*) FILTER (WHERE x.state IN ('queued', 'waiting_scores', 'waiting_votes')) AS scoring_count,
         COALESCE(sum(x.movies_counted) FILTER (WHERE x.counted), 0)::int    AS movies_counted,
         sum(x.draft_number * x.movies_counted) FILTER (WHERE x.counted)
           / NULLIF(sum(x.movies_counted) FILTER (WHERE x.counted), 0)       AS league_number,
         count(*) FILTER (WHERE x.counted AND x.finish = 1)                  AS wins
  FROM public.league_draft_results x
  GROUP BY x.league_id, x.user_id
)
SELECT
  lm.league_id,
  lm.user_id,
  CASE WHEN l.visibility = 'public' THEN COALESCE(p.public_name, 'Member') ELSE p.name END AS display_name,
  CASE WHEN l.visibility = 'public' AND p.public_name IS NULL THEN NULL ELSE p.avatar_url END AS photo_url,
  COALESCE(a.draft_count, 0)     AS draft_count,
  COALESCE(a.scoring_count, 0)   AS scoring_count,
  COALESCE(a.movies_counted, 0)  AS movies_counted,
  round(a.league_number, 2)      AS league_number,
  COALESCE(a.wins, 0)            AS wins,
  (COALESCE(a.movies_counted, 0) < public._par_const('league_min_picks')) AS provisional,
  ROW_NUMBER() OVER (
    PARTITION BY lm.league_id
    ORDER BY
      (COALESCE(a.movies_counted, 0) >= public._par_const('league_min_picks')) DESC,
      a.league_number DESC NULLS LAST,
      COALESCE(a.movies_counted, 0) DESC,
      COALESCE(a.wins, 0) DESC,
      lm.user_id
  ) AS rank
FROM public.league_members lm
JOIN public.leagues  l ON l.id = lm.league_id
JOIN public.profiles p ON p.id = lm.user_id
LEFT JOIN agg a ON a.league_id = lm.league_id AND a.user_id = lm.user_id
WHERE l.visibility = 'public' OR public.is_league_member(lm.league_id);

-- The same, by quarter (the quarter of the draft's scheduled date, or of the day it was created).
CREATE VIEW public.league_season_par_standings AS
WITH agg AS (
  SELECT x.league_id, x.user_id, x.season_year, x.season_quarter,
         count(*) FILTER (WHERE x.counted)                                   AS draft_count,
         count(*) FILTER (WHERE x.state IN ('queued', 'waiting_scores', 'waiting_votes')) AS scoring_count,
         COALESCE(sum(x.movies_counted) FILTER (WHERE x.counted), 0)::int    AS movies_counted,
         sum(x.draft_number * x.movies_counted) FILTER (WHERE x.counted)
           / NULLIF(sum(x.movies_counted) FILTER (WHERE x.counted), 0)       AS league_number,
         count(*) FILTER (WHERE x.counted AND x.finish = 1)                  AS wins
  FROM public.league_draft_results x
  GROUP BY x.league_id, x.user_id, x.season_year, x.season_quarter
)
SELECT
  a.league_id,
  a.season_year,
  a.season_quarter,
  a.user_id,
  CASE WHEN l.visibility = 'public' THEN COALESCE(p.public_name, 'Member') ELSE p.name END AS display_name,
  CASE WHEN l.visibility = 'public' AND p.public_name IS NULL THEN NULL ELSE p.avatar_url END AS photo_url,
  a.draft_count,
  a.scoring_count,
  a.movies_counted,
  round(a.league_number, 2)      AS league_number,
  a.wins,
  (a.movies_counted < public._par_const('league_min_picks')) AS provisional,
  ROW_NUMBER() OVER (
    PARTITION BY a.league_id, a.season_year, a.season_quarter
    ORDER BY
      (a.movies_counted >= public._par_const('league_min_picks')) DESC,
      a.league_number DESC NULLS LAST,
      a.movies_counted DESC,
      a.wins DESC,
      a.user_id
  ) AS rank
FROM agg a
JOIN public.leagues  l ON l.id = a.league_id
JOIN public.profiles p ON p.id = a.user_id
WHERE l.visibility = 'public' OR public.is_league_member(a.league_id);

GRANT SELECT ON public.league_draft_results, public.league_par_standings, public.league_season_par_standings
  TO authenticated, anon;
