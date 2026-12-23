-- ============================================================
-- LEAGUE SCORING, PHASE 1 OF 6: THE DATABASE (see docs/league-scoring-plan.md)
--
-- League standings stop being F1 points (10/7/5/3/2/1 for finishing 1st to 6th) and become a par-based plus/minus:
--
--   draft number  = the draft's final score (exactly what the Final Scores page shows: the average of the player's pick
--                   scores plus any vote points) minus the draft's par
--   league number = the average of a player's draft numbers, weighted by the movies in each draft
--
-- A draft's par comes from how EARLIER drafts scored: the site-wide average, plus how the category usually scores, plus how
-- this actor / year / special draft usually scores, plus a correction for that category inside that pool. Each part is
-- trusted more the more picks it rests on (20, 10 and 10 "free votes"). It is worked out ONCE, when the draft is finished
-- and has a scored pick, and then never changes.
--
-- WHAT THIS ADDS (nothing existing is changed, so the live website keeps working exactly as it does today)
--   Tables (closed to the web; read through the views below):
--     pick_results          one row per human pick with a real score: score, par, pick excess, the account behind it
--     draft_category_pars   one row per draft and category: the par and every part of it (so it can be explained)
--     draft_player_results  one row per player per draft once the draft COUNTS: final score, par, draft number, finish
--     draft_stamp_status    the work list: where each finished draft is (queued, waiting for scores, counted, ...)
--     pick_score_retries    so a pick that can never be scored is not retried every minute for ever
--   Functions (service role only): stamp_draft_results(draft), stamp_pending_draft_results(limit)
--   Views (what the website will read in Phase 2; same privacy rules as today's standings views):
--     league_draft_results, league_par_standings, league_season_par_standings
--   Changed: referee_list_unscored_picks() now also lists unscored picks in LEAGUE drafts of any age (before: only picks
--     from the last 6 hours), so old league drafts finally get their scores. Same name, same columns, same caller.
--   A pg_cron job that works through the work list every 2 minutes (skipped with a notice when pg_cron is not there).
--
-- WHAT A DRAFT NEEDS TO COUNT: every pick in it has a score (the page's own calculation, from the saved ratings), and, if the
-- draft has voting, voting has closed (a draft with open-ended public voting counts 7 days after it finished).
-- Until then it simply shows as "scoring". Drafts from before the site had 100 finished drafts of history are left without a
-- par (they are still used as history for everything after them).
--
-- SAFE TO RUN TWICE. The old standings views (league_standings, league_season_standings) are NOT touched.
-- Run AFTER 20261214110000_public_leagues_identity.sql (the views need leagues.visibility and profiles.public_name).
-- ============================================================


-- 1. The constants, in one place --------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._par_const(p_name text)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v numeric;
BEGIN
  v := CASE p_name
    WHEN 'category_votes'       THEN 20   -- free votes for the site-wide category effect
    WHEN 'pool_votes'           THEN 10   -- free votes for the pool effect (this actor / year / special draft)
    WHEN 'pool_category_votes'  THEN 10   -- free votes for the category-inside-pool correction
    WHEN 'min_history_drafts'   THEN 100  -- earlier drafts needed before a draft gets a par at all
    WHEN 'seasoned_pool_drafts' THEN 3    -- earlier drafts in a pool before it counts as "seasoned" (public boards)
    WHEN 'league_min_picks'     THEN 20   -- counted movies before a league player stops being Provisional
    WHEN 'open_voting_days'     THEN 7    -- days after finishing that a draft with open-ended public voting counts
    WHEN 'give_up_days'         THEN 7    -- days after the last pick before a film the job found NOTHING for stops holding a draft up
    WHEN 'par_version'          THEN 1
    ELSE NULL
  END;
  IF v IS NULL THEN RAISE EXCEPTION 'unknown scoring constant %', p_name; END IF;
  RETURN v;
END;
$$;


-- 2. A pick's score, exactly as the Final Scores page works it out ------------------------------------------------------
-- The page re-runs calculateDetailedScore (src/utils/scoreCalculator.ts) on the saved ratings every time, and skips a pick
-- that has none of budget / Rotten Tomatoes / IMDb / Metacritic. This is that calculation, line for line (a Node test
-- compares the two on thousands of inputs), so the league number cannot disagree with the page. The stored
-- draft_picks.calculated_score can be a little different (16 of 1,299 player-drafts when this was checked).
-- NULL means "the page would not score this pick". Doubles, like JavaScript.

CREATE OR REPLACE FUNCTION public._page_pick_score(
  p_budget double precision,
  p_revenue double precision,
  p_rt_critics double precision,
  p_metacritic double precision,
  p_imdb double precision,
  p_oscar text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_box          double precision := 0;
  v_flop         boolean := false;
  v_rt           double precision := COALESCE(p_rt_critics, 0);
  v_meta         double precision := COALESCE(p_metacritic, 0);
  v_imdb         double precision := 0;
  v_critics_raw  double precision := 0;
  v_critics      double precision := 0;
  v_aud          double precision := 0;
  v_critical     double precision := 0;
  v_average      double precision := 0;
  v_oscar        double precision := 0;
  v_final        double precision;
  v_profit       double precision;
  v_roi          double precision;
BEGIN
  -- The page only scores a pick that has something to score from.
  IF COALESCE(p_budget, 0) = 0 AND v_rt = 0 AND COALESCE(p_imdb, 0) = 0 AND v_meta = 0 THEN
    RETURN NULL;
  END IF;

  -- Box office: linear to 60 points at a 2x return, then diminishing to 100.
  IF COALESCE(p_budget, 0) <> 0 AND COALESCE(p_revenue, 0) <> 0 AND p_budget > 0 THEN
    v_profit := p_revenue - p_budget;
    IF v_profit <= 0 THEN
      v_box := 0;
      v_flop := true;
    ELSE
      v_roi := (v_profit / p_budget) * 100;
      IF v_roi <= 100 THEN
        v_box := 60 * (v_roi / 100);
      ELSE
        -- exp() of a hugely negative number is an ERROR in Postgres (underflow) where JavaScript gives 0: a film with a
        -- $1 budget in the data and millions in revenue. Past about -700 the answer is 0 either way.
        v_box := 60 + 40 * (1 - CASE WHEN (v_roi - 100) / 200 > 700 THEN 0 ELSE exp(-(v_roi - 100) / 200) END);
      END IF;
    END IF;
  END IF;

  IF COALESCE(p_imdb, 0) <> 0 THEN
    v_imdb := (p_imdb / 10) * 100;
  END IF;

  -- Critics (Rotten Tomatoes + Metacritic, pulled down when they disagree)
  IF v_rt <> 0 AND v_meta <> 0 THEN
    v_critics_raw := (v_rt + v_meta) / 2;
    v_critics := v_critics_raw * GREATEST(0, 1 - (abs(v_rt - v_meta) / 200));
  ELSIF v_rt <> 0 THEN
    v_critics_raw := v_rt;
    v_critics := v_rt;
  ELSIF v_meta <> 0 THEN
    v_critics_raw := v_meta;
    v_critics := v_meta;
  END IF;

  -- Audience (IMDb only)
  IF v_imdb <> 0 THEN
    v_aud := v_imdb;
  END IF;

  -- Critics against audience
  IF v_critics_raw > 0 AND v_aud > 0 THEN
    v_critical := ((v_critics * 0.5) + (v_aud * 0.5)) * GREATEST(0, 1 - (abs(v_critics_raw - v_aud) / 200));
  ELSIF v_critics > 0 THEN
    v_critical := v_critics;
  ELSIF v_aud > 0 THEN
    v_critical := v_aud;
  END IF;

  -- 20% box office, 80% critical score
  IF v_box > 0 AND v_critical > 0 THEN
    v_average := (v_box * 0.20) + (v_critical * 0.80);
  ELSIF v_box > 0 THEN
    v_average := v_box;
  ELSIF v_critical > 0 THEN
    v_average := v_critical;
  END IF;

  IF p_oscar = 'winner' THEN
    v_oscar := 6;
  ELSIF p_oscar = 'nominee' THEN
    v_oscar := 3;
  END IF;

  v_final := v_average + v_oscar - CASE WHEN v_flop THEN 5 ELSE 0 END;

  -- Math.round(x * 100) / 100
  RETURN (floor(v_final * 100 + 0.5) / 100)::numeric;
END;
$$;


-- 3. Small helpers -------------------------------------------------------------------------------------------------------

-- "Which pool is this draft in": one actor, one year, one special draft.
CREATE OR REPLACE FUNCTION public._pool_key(p_theme text, p_option text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(btrim(COALESCE(p_theme, ''))) || '|' || lower(btrim(COALESCE(p_option, '')));
$$;

-- Which account is behind a player's name in a draft (NULL for bots, guests, and pass-and-play seats).
--   * a signed-in, non-bot participant with that name -> that account
--   * a name that belongs to a guest or a bot seat -> nobody
--   * a draft with no seats at all (an old solo draft) and exactly one human name -> the draft's owner
CREATE OR REPLACE FUNCTION public._draft_player_account(p_draft uuid, p_player text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user   uuid;
  v_names  integer;
  v_owner  uuid;
BEGIN
  SELECT dp.user_id INTO v_user
  FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft AND dp.participant_name = p_player
    AND dp.user_id IS NOT NULL AND NOT COALESCE(dp.is_ai, false)
  LIMIT 1;
  IF v_user IS NOT NULL THEN RETURN v_user; END IF;

  IF EXISTS (SELECT 1 FROM public.draft_participants dp WHERE dp.draft_id = p_draft) THEN
    RETURN NULL;
  END IF;

  SELECT count(DISTINCT pk.player_name) INTO v_names
  FROM public.draft_picks pk
  WHERE pk.draft_id = p_draft AND pk.pick_source IS DISTINCT FROM 'bot';
  IF v_names <> 1 THEN RETURN NULL; END IF;

  SELECT d.user_id INTO v_owner FROM public.drafts d WHERE d.id = p_draft;
  RETURN v_owner;
END;
$$;


-- 4. The tables ----------------------------------------------------------------------------------------------------------

-- One row per human pick with a real score, in a finished draft. The par columns are filled once the draft has a par.
-- "Human" = not a bot seat and not a bot's pick. Guests and pass-and-play players count (for par); they just have no account.
CREATE TABLE IF NOT EXISTS public.pick_results (
  pick_id          uuid PRIMARY KEY REFERENCES public.draft_picks(id) ON DELETE CASCADE,
  draft_id         uuid NOT NULL REFERENCES public.drafts(id) ON DELETE CASCADE,
  draft_created_at timestamptz NOT NULL,
  pool_key         text NOT NULL,
  category         text NOT NULL,
  user_id          uuid,
  score            numeric NOT NULL,
  par              numeric,
  excess           numeric,
  par_version      integer,
  seasoned         boolean,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pick_results_history ON public.pick_results (draft_created_at, draft_id);
CREATE INDEX IF NOT EXISTS idx_pick_results_draft   ON public.pick_results (draft_id);
CREATE INDEX IF NOT EXISTS idx_pick_results_pool    ON public.pick_results (pool_key);
CREATE INDEX IF NOT EXISTS idx_pick_results_user    ON public.pick_results (user_id) WHERE user_id IS NOT NULL;

-- A draft's par for each of its categories, with every part visible (so "where does this number come from" has an answer).
CREATE TABLE IF NOT EXISTS public.draft_category_pars (
  draft_id            uuid NOT NULL REFERENCES public.drafts(id) ON DELETE CASCADE,
  category            text NOT NULL,
  par                 numeric NOT NULL,
  site_average        numeric NOT NULL,
  category_effect     numeric NOT NULL,
  pool_effect         numeric NOT NULL,
  correction          numeric NOT NULL,
  category_picks      integer NOT NULL,
  pool_picks          integer NOT NULL,
  pool_category_picks integer NOT NULL,
  pool_drafts         integer NOT NULL,
  history_drafts      integer NOT NULL,
  par_source          text NOT NULL DEFAULT 'database',
  par_version         integer NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, category)
);

-- One row per player (bots included, they are at the table) once the draft counts.
CREATE TABLE IF NOT EXISTS public.draft_player_results (
  draft_id         uuid NOT NULL REFERENCES public.drafts(id) ON DELETE CASCADE,
  player_name      text NOT NULL,
  is_bot           boolean NOT NULL DEFAULT false,
  user_id          uuid,
  movies_counted   integer NOT NULL,
  movie_average    numeric NOT NULL,
  vote_count       integer NOT NULL DEFAULT 0,
  vote_points      numeric NOT NULL DEFAULT 0,
  final_score      numeric NOT NULL,          -- what the Final Scores page shows (movie average + vote points)
  category_par     numeric NOT NULL,          -- average of the draft's category pars
  vote_par         numeric NOT NULL DEFAULT 0, -- 5 when the draft has votes, else 0
  draft_par        numeric NOT NULL,          -- category_par + vote_par
  movie_number     numeric NOT NULL,          -- movie_average - category_par (the movie part; leaderboards use this)
  draft_number     numeric NOT NULL,          -- final_score - draft_par (the league number's building block)
  finish           integer NOT NULL,          -- place on the Final Scores page (ties share)
  players_at_table integer NOT NULL,
  par_version      integer NOT NULL DEFAULT 1,
  counted_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, player_name)
);
CREATE INDEX IF NOT EXISTS idx_draft_player_results_user ON public.draft_player_results (user_id) WHERE user_id IS NOT NULL;

-- The work list.
CREATE TABLE IF NOT EXISTS public.draft_stamp_status (
  draft_id        uuid PRIMARY KEY REFERENCES public.drafts(id) ON DELETE CASCADE,
  state           text NOT NULL DEFAULT 'queued'
                  CHECK (state IN ('queued', 'waiting_scores', 'waiting_votes', 'no_history', 'counted', 'empty')),
  note            text,
  recorded_picks  integer NOT NULL DEFAULT 0,
  last_checked_at timestamptz,
  next_check_at   timestamptz,   -- NULL = finished with, never look again
  counted_at      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_draft_stamp_status_due ON public.draft_stamp_status (next_check_at) WHERE next_check_at IS NOT NULL;

-- So a pick that can never be scored (no ratings exist for the film) is not tried every minute for ever.
CREATE TABLE IF NOT EXISTS public.pick_score_retries (
  movie_id       integer PRIMARY KEY,
  tries          integer NOT NULL DEFAULT 0,
  last_listed_at timestamptz NOT NULL DEFAULT now()
);

-- Closed to the web: no policies, and no grants to the web roles. Read through the views and the service role.
ALTER TABLE public.pick_results         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_category_pars  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_player_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_stamp_status   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pick_score_retries   ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pick_results, public.draft_category_pars, public.draft_player_results,
              public.draft_stamp_status, public.pick_score_retries FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.pick_results, public.draft_category_pars, public.draft_player_results,
             public.draft_stamp_status, public.pick_score_retries TO service_role;


-- 5. Stamping one draft --------------------------------------------------------------------------------------------------
-- Safe to call any number of times: it only ever adds what is missing, and never changes a stamp that exists.
--   A. record every scored human pick of the (finished) draft
--   B. work out the draft's par, once, from the picks of drafts created before it (needs 100 earlier drafts)
--   C. put the par on the picks
--   D. when every pick has a score and any voting has closed, write the players' results

CREATE OR REPLACE FUNCTION public.stamp_draft_results(p_draft uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d              public.drafts%ROWTYPE;
  v_pool         text;
  v_created      timestamptz;
  v_min_hist     integer := public._par_const('min_history_drafts')::integer;
  v_has_par      boolean;
  v_history      integer;
  v_recorded     integer;
  v_new          integer := 0;
  v_state        text;
  v_note         text;
  v_next         timestamptz;
  v_finished     timestamptz;
  v_total        integer;
  v_unscored     integer;
  v_voting       boolean;
  v_vote_ends    timestamptz;
  v_open         boolean;
  v_cat_par      numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('stamp_draft_results:' || p_draft::text, 0));

  SELECT * INTO d FROM public.drafts WHERE id = p_draft;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  IF NOT COALESCE(d.is_complete, false) THEN RETURN jsonb_build_object('state', 'not_complete'); END IF;

  v_pool := public._pool_key(d.theme, d.option);
  v_created := COALESCE(d.created_at, 'epoch'::timestamptz);

  SELECT count(*), max(pk.created_at) INTO v_total, v_finished FROM public.draft_picks pk WHERE pk.draft_id = d.id;
  IF v_total = 0 THEN
    v_state := 'empty'; v_next := NULL;
  ELSE
    -- A. Record the scored human picks (the page's own score; bots and bot-made picks are left out).
    INSERT INTO public.pick_results (pick_id, draft_id, draft_created_at, pool_key, category, user_id, score)
    SELECT pk.id, d.id, v_created, v_pool, pk.category, public._draft_player_account(d.id, pk.player_name), sc.score
    FROM public.draft_picks pk
    CROSS JOIN LATERAL (
      SELECT public._page_pick_score(pk.movie_budget, pk.movie_revenue, pk.rt_critics_score, pk.metacritic_score,
                                     pk.imdb_rating, pk.oscar_status) AS score
    ) sc
    WHERE pk.draft_id = d.id
      AND sc.score IS NOT NULL AND sc.score <> 0
      AND pk.pick_source IS DISTINCT FROM 'bot'
      AND NOT EXISTS (
        SELECT 1 FROM public.draft_participants dp
        WHERE dp.draft_id = d.id AND dp.participant_name = pk.player_name AND COALESCE(dp.is_ai, false)
      )
    ON CONFLICT (pick_id) DO NOTHING;
    GET DIAGNOSTICS v_new = ROW_COUNT;

    SELECT count(*) INTO v_recorded FROM public.pick_results pr WHERE pr.draft_id = d.id;

    -- B. The par, once.
    SELECT EXISTS (SELECT 1 FROM public.draft_category_pars cp WHERE cp.draft_id = d.id) INTO v_has_par;
    IF NOT v_has_par AND v_recorded > 0 THEN
      SELECT count(DISTINCT pr.draft_id) INTO v_history
      FROM public.pick_results pr
      WHERE (pr.draft_created_at, pr.draft_id) < (v_created, d.id);

      IF v_history >= v_min_hist THEN
        INSERT INTO public.draft_category_pars
          (draft_id, category, par, site_average, category_effect, pool_effect, correction,
           category_picks, pool_picks, pool_category_picks, pool_drafts, history_drafts, par_source, par_version)
        WITH cats AS (
          SELECT DISTINCT x.c AS category
          FROM (
            SELECT unnest(d.categories) AS c
            UNION ALL
            SELECT pk.category FROM public.draft_picks pk WHERE pk.draft_id = d.id
          ) x
          WHERE x.c IS NOT NULL
        ),
        hist AS (
          SELECT pr.pool_key, pr.category, pr.draft_id, pr.score::double precision AS score
          FROM public.pick_results pr
          WHERE (pr.draft_created_at, pr.draft_id) < (v_created, d.id)
        ),
        site AS (SELECT avg(h.score) AS g FROM hist h),
        cat AS (
          SELECT h.category, count(*) AS n,
                 sum(h.score - s.g) / (count(*) + public._par_const('category_votes')::double precision) AS eff
          FROM hist h CROSS JOIN site s
          GROUP BY h.category
        ),
        pool AS (
          SELECT count(*) AS n, count(DISTINCT h.draft_id) AS drafts,
                 COALESCE(sum(h.score - s.g - COALESCE(c.eff, 0)), 0)
                   / (count(*) + public._par_const('pool_votes')::double precision) AS eff
          FROM hist h CROSS JOIN site s LEFT JOIN cat c ON c.category = h.category
          WHERE h.pool_key = v_pool
        ),
        poolcat AS (
          SELECT h.category, count(*) AS n,
                 sum(h.score - s.g - COALESCE(c.eff, 0) - pl.eff)
                   / (count(*) + public._par_const('pool_category_votes')::double precision) AS corr
          FROM hist h CROSS JOIN site s CROSS JOIN pool pl LEFT JOIN cat c ON c.category = h.category
          WHERE h.pool_key = v_pool
          GROUP BY h.category
        )
        SELECT d.id, cats.category,
               round((s.g + COALESCE(c.eff, 0) + pl.eff + COALESCE(pc.corr, 0))::numeric, 4),
               round(s.g::numeric, 4),
               round(COALESCE(c.eff, 0)::numeric, 4),
               round(pl.eff::numeric, 4),
               round(COALESCE(pc.corr, 0)::numeric, 4),
               COALESCE(c.n, 0)::integer, pl.n::integer, COALESCE(pc.n, 0)::integer, pl.drafts::integer, v_history,
               'database', public._par_const('par_version')::integer
        FROM cats
        CROSS JOIN site s
        CROSS JOIN pool pl
        LEFT JOIN cat c ON c.category = cats.category
        LEFT JOIN poolcat pc ON pc.category = cats.category
        ON CONFLICT (draft_id, category) DO NOTHING;
        v_has_par := true;
      ELSE
        v_state := 'no_history';
        v_note := 'only ' || v_history || ' earlier drafts, ' || v_min_hist || ' needed';
        v_next := NULL;
      END IF;
    END IF;

    -- C. Put the par on the picks (only on picks that have none yet: a stamp is never changed).
    IF v_has_par THEN
      UPDATE public.pick_results pr
      SET par = cp.par,
          excess = round(pr.score - cp.par, 4),
          par_version = cp.par_version,
          seasoned = cp.pool_drafts >= public._par_const('seasoned_pool_drafts')::integer
      FROM public.draft_category_pars cp
      WHERE pr.draft_id = d.id AND cp.draft_id = d.id AND cp.category = pr.category AND pr.par IS NULL;
    END IF;

    -- D. The players' results, once every pick has a score and any voting has closed.
    IF v_has_par THEN
      IF EXISTS (SELECT 1 FROM public.draft_player_results r WHERE r.draft_id = d.id) THEN
        v_state := 'counted'; v_next := NULL;
      ELSE
        -- A pick without a score holds the draft up. The exception: a film the scoring job has already looked at and found
        -- nothing for (it saved a score of 0, or used up its tries), once the draft's last pick is a week old. The Final Scores
        -- page leaves such a film out of the average too, so leaving it out here keeps the two the same. A film nobody has
        -- looked at yet (no saved score at all) still holds the draft up: the page would score it the moment someone opens it.
        SELECT count(*) INTO v_unscored
        FROM public.draft_picks pk
        LEFT JOIN public.pick_score_retries rt ON rt.movie_id = pk.movie_id
        WHERE pk.draft_id = d.id
          AND COALESCE(public._page_pick_score(pk.movie_budget, pk.movie_revenue, pk.rt_critics_score,
                                               pk.metacritic_score, pk.imdb_rating, pk.oscar_status), 0) = 0
          AND NOT (v_finished < now() - (public._par_const('give_up_days')::integer || ' days')::interval
                   AND (pk.calculated_score IS NOT NULL OR COALESCE(rt.tries, 0) >= 6));

        v_voting := d.voting_ends_at IS NOT NULL OR COALESCE(d.allow_public_voting, false);
        IF d.voting_ends_at IS NOT NULL THEN
          v_vote_ends := d.voting_ends_at;
        ELSE
          v_vote_ends := v_finished + (public._par_const('open_voting_days')::integer || ' days')::interval;
        END IF;
        v_open := v_voting AND now() < v_vote_ends;

        IF v_unscored > 0 THEN
          v_state := 'waiting_scores';
          v_note := v_unscored || ' picks have no score yet';
          v_next := now() + CASE
            WHEN v_finished > now() - interval '1 hour' THEN interval '2 minutes'
            WHEN v_finished > now() - interval '2 days' THEN interval '30 minutes'
            ELSE interval '1 day' END;
        ELSIF v_open THEN
          v_state := 'waiting_votes';
          v_note := 'voting open until ' || v_vote_ends::text;
          v_next := GREATEST(v_vote_ends + interval '30 seconds', now() + interval '2 minutes');
        ELSE
          -- The draft's par is the average of the par of each category slot in the draft.
          SELECT avg(cp.par) INTO v_cat_par
          FROM unnest(d.categories) AS slot(cat)
          JOIN public.draft_category_pars cp ON cp.draft_id = d.id AND cp.category = slot.cat;
          IF v_cat_par IS NULL OR (SELECT count(*) FROM unnest(d.categories) s(cat)
                                   WHERE NOT EXISTS (SELECT 1 FROM public.draft_category_pars cp
                                                     WHERE cp.draft_id = d.id AND cp.category = s.cat)) > 0 THEN
            SELECT avg(cp.par) INTO v_cat_par FROM public.draft_category_pars cp WHERE cp.draft_id = d.id;
          END IF;

          WITH picks AS (
            SELECT pk.player_name,
                   public._page_pick_score(pk.movie_budget, pk.movie_revenue, pk.rt_critics_score,
                                           pk.metacritic_score, pk.imdb_rating, pk.oscar_status) AS score
            FROM public.draft_picks pk WHERE pk.draft_id = d.id
          ),
          teams AS (
            SELECT p.player_name, count(p.score)::integer AS movies, COALESCE(avg(p.score), 0) AS movie_avg
            FROM picks p GROUP BY p.player_name
          ),
          vote_counts AS (
            SELECT COALESCE(v.voted_player_name, vp.participant_name) AS player_name, count(*)::integer AS c
            FROM public.draft_votes v
            LEFT JOIN public.draft_participants vp ON vp.id = v.voted_participant_id
            WHERE v.draft_id = d.id
            GROUP BY 1
          ),
          tv AS (
            SELECT t.player_name, t.movies, t.movie_avg,
                   CASE WHEN v_voting THEN COALESCE(vc.c, 0) ELSE 0 END AS votes
            FROM teams t LEFT JOIN vote_counts vc ON vc.player_name = t.player_name
          ),
          tot AS (SELECT count(*)::integer AS n, COALESCE(sum(votes), 0)::integer AS total_votes FROM tv),
          ranked AS (
            SELECT tv.*,
                   1 + (SELECT count(*) FROM tv o WHERE o.votes > tv.votes) AS vrank,
                   (SELECT count(*) FROM tv o WHERE o.votes = tv.votes) AS vsize
            FROM tv
          ),
          scored AS (
            SELECT r.player_name, r.movies, r.movie_avg, r.votes, tot.n, tot.total_votes,
                   CASE WHEN v_voting AND tot.total_votes > 0 AND tot.n > 1 THEN
                     (floor(((2.0 * tot.n - r.vrank - (r.vrank + r.vsize - 1)) / (2.0 * (tot.n - 1)) * 10.0) * 100 + 0.5) / 100)::numeric
                   ELSE 0::numeric END AS vote_points
            FROM ranked r CROSS JOIN tot
          ),
          fin AS (
            SELECT s.*, (s.movie_avg + s.vote_points) AS combined,
                   rank() OVER (ORDER BY (s.movie_avg + s.vote_points) DESC)::integer AS finish
            FROM scored s
          )
          INSERT INTO public.draft_player_results
            (draft_id, player_name, is_bot, user_id, movies_counted, movie_average, vote_count, vote_points, final_score,
             category_par, vote_par, draft_par, movie_number, draft_number, finish, players_at_table, par_version)
          SELECT d.id, f.player_name,
                 EXISTS (SELECT 1 FROM public.draft_participants dp
                         WHERE dp.draft_id = d.id AND dp.participant_name = f.player_name AND COALESCE(dp.is_ai, false)),
                 public._draft_player_account(d.id, f.player_name),
                 f.movies,
                 round(f.movie_avg, 4),
                 f.votes,
                 f.vote_points,
                 round(f.combined, 4),
                 round(v_cat_par, 4),
                 CASE WHEN f.total_votes > 0 AND f.n > 1 AND v_voting THEN 5 ELSE 0 END,
                 round(v_cat_par, 4) + CASE WHEN f.total_votes > 0 AND f.n > 1 AND v_voting THEN 5 ELSE 0 END,
                 round(f.movie_avg - v_cat_par, 4),
                 round(f.combined - v_cat_par - CASE WHEN f.total_votes > 0 AND f.n > 1 AND v_voting THEN 5 ELSE 0 END, 4),
                 f.finish,
                 f.n,
                 public._par_const('par_version')::integer
          FROM fin f
          ON CONFLICT (draft_id, player_name) DO NOTHING;

          v_state := 'counted'; v_next := NULL;
        END IF;
      END IF;
    ELSIF v_state IS NULL THEN
      -- No par yet and not for a lack of history: nothing is scored yet. Look again soon.
      v_state := 'waiting_scores';
      v_note := 'no pick has a score yet';
      v_next := now() + CASE
        WHEN v_finished > now() - interval '1 hour' THEN interval '2 minutes'
        WHEN v_finished > now() - interval '2 days' THEN interval '30 minutes'
        ELSE interval '1 day' END;
    END IF;
  END IF;

  INSERT INTO public.draft_stamp_status AS s (draft_id, state, note, recorded_picks, last_checked_at, next_check_at, counted_at)
  VALUES (d.id, v_state, v_note, COALESCE(v_recorded, 0), now(), v_next, CASE WHEN v_state = 'counted' THEN now() END)
  ON CONFLICT (draft_id) DO UPDATE
    SET state = EXCLUDED.state, note = EXCLUDED.note, recorded_picks = EXCLUDED.recorded_picks,
        last_checked_at = EXCLUDED.last_checked_at, next_check_at = EXCLUDED.next_check_at,
        counted_at = COALESCE(s.counted_at, EXCLUDED.counted_at);

  RETURN jsonb_build_object('state', v_state, 'recorded', COALESCE(v_recorded, 0), 'new_picks', v_new, 'note', v_note);
END;
$$;


-- 6. The work list: discover finished drafts, then stamp the ones that are due, oldest first -------------------------------
-- Oldest first matters: a draft's par is built from the drafts created before it, so the backfill replays history in order.

CREATE OR REPLACE FUNCTION public.stamp_pending_draft_results(p_limit integer DEFAULT 10)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit     integer := GREATEST(1, LEAST(COALESCE(p_limit, 10), 200));
  r           record;
  v_done      integer := 0;
  v_failed    integer := 0;
  v_due       integer;
  v_unknown   integer;
BEGIN
  INSERT INTO public.draft_stamp_status (draft_id, state, next_check_at)
  SELECT d.id, 'queued', now()
  FROM public.drafts d
  WHERE COALESCE(d.is_complete, false)
    AND NOT EXISTS (SELECT 1 FROM public.draft_stamp_status s WHERE s.draft_id = d.id)
  ORDER BY d.created_at, d.id
  LIMIT v_limit * 5
  ON CONFLICT (draft_id) DO NOTHING;

  FOR r IN
    SELECT s.draft_id
    FROM public.draft_stamp_status s
    JOIN public.drafts d ON d.id = s.draft_id
    WHERE s.next_check_at IS NOT NULL AND s.next_check_at <= now()
    ORDER BY d.created_at, d.id
    LIMIT v_limit
  LOOP
    BEGIN
      PERFORM public.stamp_draft_results(r.draft_id);
      v_done := v_done + 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      UPDATE public.draft_stamp_status
      SET note = left('error: ' || SQLERRM, 300), last_checked_at = now(), next_check_at = now() + interval '1 hour'
      WHERE draft_id = r.draft_id;
    END;
  END LOOP;

  SELECT count(*) INTO v_due FROM public.draft_stamp_status s WHERE s.next_check_at IS NOT NULL AND s.next_check_at <= now();
  SELECT count(*) INTO v_unknown FROM public.drafts d
  WHERE COALESCE(d.is_complete, false) AND NOT EXISTS (SELECT 1 FROM public.draft_stamp_status s WHERE s.draft_id = d.id);

  RETURN jsonb_build_object('processed', v_done, 'failed', v_failed, 'due_now', v_due, 'not_yet_listed', v_unknown);
END;
$$;

REVOKE ALL ON FUNCTION public.stamp_draft_results(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stamp_pending_draft_results(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._draft_player_account(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stamp_draft_results(uuid), public.stamp_pending_draft_results(integer),
                          public._draft_player_account(uuid, text) TO service_role;


-- 7. Old league drafts get their scores too --------------------------------------------------------------------------------
-- Before: only picks made in the last 6 hours were listed for scoring, so a league draft whose picks missed their score
-- waited until somebody opened its Final Scores page. Now unscored picks in LEAGUE drafts are listed at any age, but a film is
-- offered at most once every 3 hours and at most 6 times (a film with no ratings anywhere must not be retried for ever).
-- Same name, same columns, same caller (the minute job).

CREATE OR REPLACE FUNCTION public.referee_list_unscored_picks(p_limit integer DEFAULT 12)
RETURNS TABLE(movie_id integer, movie_title text, movie_year integer)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH lim AS (SELECT GREATEST(1, LEAST(COALESCE(p_limit, 12), 50)) AS n),
  recent AS (
    SELECT pk.movie_id AS mid,
           (array_agg(pk.movie_title ORDER BY pk.created_at DESC))[1] AS title,
           (array_agg(pk.movie_year  ORDER BY pk.created_at DESC))[1] AS yr,
           max(pk.created_at) AS newest
    FROM public.draft_picks pk
    WHERE pk.calculated_score IS NULL
      AND pk.created_at > now() - interval '6 hours'
    GROUP BY pk.movie_id
    ORDER BY max(pk.created_at) DESC
    LIMIT (SELECT n FROM lim)
  ),
  older AS (
    SELECT pk.movie_id AS mid,
           (array_agg(pk.movie_title ORDER BY pk.created_at DESC))[1] AS title,
           (array_agg(pk.movie_year  ORDER BY pk.created_at DESC))[1] AS yr,
           max(pk.created_at) AS newest
    FROM public.draft_picks pk
    JOIN public.league_drafts ld ON ld.draft_id = pk.draft_id
    WHERE pk.calculated_score IS NULL
      AND pk.created_at <= now() - interval '6 hours'
      AND pk.movie_id NOT IN (SELECT rr.mid FROM recent rr)
      AND NOT EXISTS (
        SELECT 1 FROM public.pick_score_retries t
        WHERE t.movie_id = pk.movie_id AND (t.tries >= 6 OR t.last_listed_at > now() - interval '3 hours')
      )
    GROUP BY pk.movie_id
    ORDER BY max(pk.created_at) DESC
    LIMIT GREATEST(0, (SELECT n FROM lim) - (SELECT count(*) FROM recent))
  ),
  noted AS (
    INSERT INTO public.pick_score_retries AS t (movie_id, tries, last_listed_at)
    SELECT o.mid, 1, now() FROM older o
    ON CONFLICT (movie_id) DO UPDATE SET tries = t.tries + 1, last_listed_at = now()
    RETURNING 1
  )
  SELECT rc.mid, rc.title, rc.yr FROM recent rc
  UNION ALL
  SELECT o.mid, o.title, o.yr FROM older o;
$$;

REVOKE ALL ON FUNCTION public.referee_list_unscored_picks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.referee_list_unscored_picks(integer) TO service_role;


-- 8. The views the website will read (Phase 2) -------------------------------------------------------------------------------
-- Same rules as today's standings views: a league's rows are only returned for a PUBLIC league or one the caller belongs to;
-- in a public league a member shows by their public name and photo ("Member", no photo, when they have none), in a private
-- league by their profile name. Never an email. Only league members appear.

-- One row per league draft per member who played it: "counted" once the draft has its results, "scoring" until then.
DROP VIEW IF EXISTS public.league_par_standings;
DROP VIEW IF EXISTS public.league_season_par_standings;
DROP VIEW IF EXISTS public.league_draft_results;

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
WHERE ld.draft_id IS NOT NULL
  AND (l.visibility = 'public' OR public.is_league_member(ld.league_id));

-- All-time standing: the average of the draft numbers, weighted by the movies in each draft.
CREATE VIEW public.league_par_standings AS
WITH agg AS (
  SELECT x.league_id, x.user_id,
         count(*) FILTER (WHERE x.counted)                                   AS draft_count,
         count(*) FILTER (WHERE NOT x.counted)                               AS scoring_count,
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
         count(*) FILTER (WHERE NOT x.counted)                               AS scoring_count,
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


-- 9. Work through the list every 2 minutes ---------------------------------------------------------------------------------
-- Uses pg_cron, which the referee's minute sweep already relies on. If pg_cron is not there (the test database) or the call
-- is refused, this is skipped with a notice and the job can be scheduled by hand:
--   select cron.schedule('league-results-stamp', '*/2 * * * *', $$select public.stamp_pending_draft_results(10)$$);
-- To stop it: select cron.unschedule('league-results-stamp');
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.schedule('league-results-stamp', '*/2 * * * *', 'select public.stamp_pending_draft_results(10)');
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Could not schedule league-results-stamp (%). Schedule it by hand, see the comment above.', SQLERRM;
END
$cron$;
