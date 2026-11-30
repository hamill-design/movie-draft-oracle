-- ============================================================
-- A DRAFT NEVER STALLS ON A BOT, AND A STARTED DRAFT CAN BE LEFT
--
-- THE PROBLEM (a player wrote in: "a bot is still thinking and I can't start a new draft")
--   1. A bot's turn that the referee could not resolve (no movie found: the pool ran dry, or the movie data was
--      unavailable) was retried every minute with the same lookup, forever. Nobody could move the draft on.
--   2. Once a public draft has started there was no way out of it. Leave only worked in the lobby, and the Quick Play
--      button deliberately sends you back to any Quick Play draft you are still in. So a frozen draft trapped you.
--
-- THE RULES
--   1. A turn never stays stuck. referee_rescue_stalled() runs in the minute sweep (and can run on its own schedule,
--      see the end of this file). A turn that has been overdue for 2 minutes has had two normal attempts, so the
--      database makes the pick itself with NO movie service: it takes a film that was drafted before (a year draft's
--      own year first, then the same year / actor, then the nearest year, then the most drafted), applies it exactly
--      the way the referee does, and the draft carries on as if the bot had simply picked. It then keeps going through
--      any bot / Away / left turns that follow (they only have 3 to 5 second clocks) and stops at the first real player
--      who is here, who gets a full clock as usual. Nothing is closed and nobody is told.
--   2. A player can leave a started draft (leave_started_draft). Their seat stays (picks are keyed to it) but is played
--      for them on the short Away clock, and Quick Play / Quick Join / "my tables" stop counting that draft.
--      If they were the LAST real player, the room is deleted: a room of bots alone has nobody to play for, and
--      everything attached to it (picks, seats, results, invites) goes with it.
--   3. A room with a real player in it is never closed or deleted by anything. If everyone just closes the tab, the
--      Away seats and bots are played to the end (rule 1 makes sure that cannot stall), so it finishes as a normal draft.
--   4. Cancelled rooms are deleted after 7 days by the minute sweep (they used to stay forever).
--
-- SMALL CHANGES TO EXISTING FUNCTIONS
--   referee_set_turn_deadline   A player who left always gets the 5-second Away clock.
--   return_to_draft             Does nothing for a player who left (opening the page must not give them a full clock).
--   quick_start, quick_join, my_public_tables   Skip drafts the player left.
--   referee_sweep_quick_match   Same as before, plus the rescue and the 7-day cleanup (the answer gains 'rescued',
--                               'rescue_failed' and 'deleted' counts).
--   get_my_draft_state(draft)   New, tiny read for the draft screen: is it running, did I join, did I leave.
--
-- RESCUES ARE LOGGED in public_play_events (kind 'rescue', 'rescue_off_year' when a year draft had to take a film from
-- another year, 'rescue_none' when there was nothing to pick, 'rescue_error'; user_id is all zeros because it is the
-- server, not a player). How often it fires is how often the normal path is failing:
--   select kind, count(*) from public_play_events where kind like 'rescue%' group by 1;
--
-- WHEN THE HISTORY IS THIN
--   The rescue only uses films that were picked in earlier drafts. A brand-new year or actor nobody has drafted yet
--   falls back to the nearest year / the most-drafted films overall. Only a database with almost no drafts at all can
--   run out (then it logs 'rescue_none' and tries again next minute; the draft is not closed).
--
-- Each replaced function below is the latest version of that function with the change described, and nothing else.
-- No data is changed; one column is added. Safe to run twice.
-- Run after 20261124150000_ready_up.sql.
-- ============================================================

-- ── Who left on purpose ──────────────────────────────────────

ALTER TABLE public.draft_participants ADD COLUMN IF NOT EXISTS left_at timestamptz;

-- ── The turn clock ───────────────────────────────────────────
-- As in 20261104120000_referee_foundation.sql, plus: a player who left is on the Away clock whatever their strike
-- count says.

CREATE OR REPLACE FUNCTION public.referee_set_turn_deadline()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_ai   boolean := false;
  v_is_away boolean := false;
BEGIN
  IF COALESCE(NEW.is_complete, false) OR NEW.current_turn_participant_id IS NULL THEN
    NEW.current_turn_deadline_at := NULL;
    NEW.referee_claim_until := NULL;
    RETURN NEW;
  END IF;

  -- Same turn as before (e.g. only the claim marker changed): keep the deadline.
  IF OLD.referee_enabled
     AND NOT COALESCE(OLD.is_complete, false)
     AND OLD.current_pick_number IS NOT DISTINCT FROM NEW.current_pick_number
     AND OLD.current_turn_participant_id IS NOT DISTINCT FROM NEW.current_turn_participant_id THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(dp.is_ai, false), (COALESCE(dp.is_away, false) OR dp.left_at IS NOT NULL)
    INTO v_is_ai, v_is_away
  FROM public.draft_participants dp
  WHERE dp.draft_id = NEW.id
    AND COALESCE(dp.user_id, dp.guest_participant_id, dp.id) = NEW.current_turn_participant_id
  LIMIT 1;

  NEW.referee_claim_until := NULL;

  IF v_is_ai THEN
    NEW.current_turn_deadline_at := clock_timestamp() + interval '3 seconds';
  ELSIF v_is_away THEN
    NEW.current_turn_deadline_at := clock_timestamp() + interval '5 seconds';
  ELSIF NEW.pick_clock_seconds IS NOT NULL THEN
    NEW.current_turn_deadline_at := clock_timestamp() + make_interval(secs => NEW.pick_clock_seconds);
  ELSE
    NEW.current_turn_deadline_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

-- ── Leaving a draft that has started ─────────────────────────

CREATE OR REPLACE FUNCTION public.leave_started_draft(p_draft_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  d        public.drafts%ROWTYPE;
  v_row    public.draft_participants%ROWTYPE;
  v_status text;
  v_here   integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;

  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND OR d.lobby_visibility <> 'public' THEN RAISE EXCEPTION 'Draft not found'; END IF;

  SELECT * INTO v_row FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft_id AND dp.user_id = v_uid AND NOT COALESCE(dp.is_ai, false)
  LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not in this draft'; END IF;

  v_status := public._table_status(d);
  IF v_status = 'forming' THEN
    RAISE EXCEPTION 'This draft has not started yet. Use Leave in the lobby.';
  END IF;
  -- Already finished or closed: nothing left to leave.
  IF v_status <> 'active' THEN
    RETURN jsonb_build_object('left', false, 'status', v_status);
  END IF;
  -- Pressed twice: still left.
  IF v_row.left_at IS NOT NULL THEN
    RETURN jsonb_build_object('left', true, 'already', true, 'status', v_status);
  END IF;

  -- The seat stays (the picks and the turn order point at it); it is just played for them from now on.
  UPDATE public.draft_participants
  SET left_at = now(),
      is_away = true,
      consecutive_auto_picks = GREATEST(consecutive_auto_picks, 2)
  WHERE id = v_row.id;

  SELECT count(*)::integer INTO v_here
  FROM public.draft_participants p
  WHERE p.draft_id = p_draft_id AND p.user_id IS NOT NULL AND NOT COALESCE(p.is_ai, false) AND p.left_at IS NULL;

  -- Nobody real is left: there is nobody to play for, so the room is not kept. Its picks, seats and the rest go with it.
  IF v_here = 0 THEN
    DELETE FROM public.drafts WHERE id = p_draft_id;
    RETURN jsonb_build_object('left', true, 'status', 'deleted', 'room_deleted', true);
  END IF;

  -- If it is their turn right now, don't make the others wait out a full clock for someone who has gone.
  -- (Never lengthens a deadline, and leaves a turn alone while the referee is already making that pick.)
  IF d.referee_enabled
     AND d.current_turn_participant_id = COALESCE(v_row.user_id, v_row.guest_participant_id, v_row.id)
     AND (d.referee_claim_until IS NULL OR d.referee_claim_until <= clock_timestamp()) THEN
    UPDATE public.drafts
    SET current_turn_deadline_at = LEAST(
          COALESCE(current_turn_deadline_at, clock_timestamp() + interval '5 seconds'),
          clock_timestamp() + interval '5 seconds')
    WHERE id = p_draft_id;
  END IF;

  RETURN jsonb_build_object('left', true, 'status', 'active');
END;
$$;

-- ── What the draft screen needs to know ──────────────────────

CREATE OR REPLACE FUNCTION public.get_my_draft_state(p_draft_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  d     public.drafts%ROWTYPE;
  v_row public.draft_participants%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id;
  IF NOT FOUND OR d.lobby_visibility <> 'public' THEN RETURN NULL; END IF;

  SELECT * INTO v_row FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft_id AND dp.user_id = v_uid AND NOT COALESCE(dp.is_ai, false)
  LIMIT 1;

  RETURN jsonb_build_object(
    'status', public._table_status(d),
    'i_joined', FOUND,
    'i_left', COALESCE(v_row.left_at IS NOT NULL, false)
  );
END;
$$;

-- ── The rescue: a pick that cannot fail ─────────────────────

-- One line per rescue in public_play_events (see the header). The row has no foreign key, so it outlives a deleted room.
CREATE OR REPLACE FUNCTION public._log_rescue(p_draft uuid, p_kind text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.public_play_events (user_id, kind, draft_id)
  VALUES ('00000000-0000-0000-0000-000000000000', p_kind, p_draft);
$$;

-- Choose a film and a category from the films drafted before (never one already in this draft, never one in
-- p_exclude). Best first: a year draft's own year, then this same game (same year or actor), then the nearest year,
-- then the most often drafted, then luck. It goes in a Wild Card slot if one is open (the one category any film
-- belongs in), otherwise the first open slot. Returns no row only if nothing is left.
CREATE OR REPLACE FUNCTION public._rescue_choose(
  p_draft uuid, p_theme text, p_option text, p_open text[], p_exclude integer[]
)
RETURNS TABLE(
  pick_movie_id integer, pick_title text, pick_year integer, pick_genre text,
  pick_poster text, pick_category text, pick_off_year boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH target AS (
    SELECT CASE WHEN p_theme = 'year' AND p_option ~ '^[0-9]{4}$' THEN p_option::integer END AS yr
  ),
  hist AS (
    SELECT pk.movie_id AS mid,
           (array_agg(pk.movie_title ORDER BY pk.created_at DESC))[1] AS title,
           (array_agg(pk.movie_year  ORDER BY pk.created_at DESC) FILTER (WHERE pk.movie_year IS NOT NULL))[1] AS yr,
           (array_agg(pk.movie_genre ORDER BY pk.created_at DESC)
              FILTER (WHERE pk.movie_genre IS NOT NULL AND pk.movie_genre <> 'Unknown'))[1] AS genre,
           (array_agg(pk.poster_path ORDER BY pk.created_at DESC) FILTER (WHERE pk.poster_path IS NOT NULL))[1] AS poster,
           count(*) AS uses,
           bool_or(d2.theme = p_theme AND d2.option IS NOT DISTINCT FROM p_option) AS same_game
    FROM public.draft_picks pk
    JOIN public.drafts d2 ON d2.id = pk.draft_id
    WHERE pk.draft_id <> p_draft
      AND pk.movie_id <> ALL (p_exclude)
      AND pk.movie_title IS NOT NULL AND btrim(pk.movie_title) <> ''
    GROUP BY pk.movie_id
  ),
  ranked AS (
    SELECT h.*,
           COALESCE(t.yr IS NULL OR h.yr = t.yr, false) AS year_ok,
           CASE WHEN t.yr IS NULL THEN 0 ELSE abs(COALESCE(h.yr, 0) - t.yr) END AS dist
    FROM hist h CROSS JOIN target t
    ORDER BY COALESCE(t.yr IS NULL OR h.yr = t.yr, false) DESC, h.same_game DESC,
             CASE WHEN t.yr IS NULL THEN 0 ELSE abs(COALESCE(h.yr, 0) - t.yr) END, h.uses DESC
    LIMIT 400
  )
  SELECT r.mid, r.title, COALESCE(r.yr, extract(year FROM now())::integer), COALESCE(r.genre, 'Unknown'),
         r.poster, c.category, NOT r.year_ok
  FROM ranked r
  CROSS JOIN unnest(p_open) WITH ORDINALITY AS c(category, ord)
  ORDER BY r.year_ok DESC, r.same_game DESC, r.dist, r.uses DESC, (c.category = 'Wild Card') DESC, c.ord, random()
  LIMIT 1;
$$;

-- Resolve ONE turn from history. 'picked' (done), 'no_candidates' (nothing left to choose from), 'busy' (the normal
-- referee is working on it right now) or 'resolved' (someone else got there first).
CREATE OR REPLACE FUNCTION public._rescue_one_turn(p_draft uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claim   jsonb;
  v_open    text[];
  v_exclude integer[];
  v_pick    record;
  v_applied jsonb;
  v_attempt integer;
BEGIN
  -- The same atomic claim the referee uses: if it is working on this turn right now, leave it be.
  v_claim := public.referee_claim_turn(p_draft);
  IF NOT COALESCE((v_claim ->> 'claimed')::boolean, false) THEN RETURN 'busy'; END IF;

  v_exclude := ARRAY(SELECT (jsonb_array_elements_text(COALESCE(v_claim -> 'picked_movie_ids', '[]'::jsonb)))::integer);
  v_open := ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_claim -> 'open_categories', '[]'::jsonb)));
  IF COALESCE(cardinality(v_open), 0) = 0 THEN
    v_open := ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_claim #> '{draft,categories}', '[]'::jsonb)));
  END IF;

  FOR v_attempt IN 1..3 LOOP
    SELECT * INTO v_pick
    FROM public._rescue_choose(p_draft, v_claim #>> '{draft,theme}', v_claim #>> '{draft,option}', v_open, v_exclude);

    IF NOT FOUND THEN
      PERFORM public._log_rescue(p_draft, 'rescue_none');
      -- Nothing to pick with: give the turn back, so the normal referee can still try (it may have recovered).
      UPDATE public.drafts SET referee_claim_until = NULL WHERE id = p_draft;
      RETURN 'no_candidates';
    END IF;

    -- Stored exactly as the referee stores its own picks (strikes, next turn, completion, deadline).
    v_applied := public.referee_apply_pick(
      p_draft, (v_claim ->> 'pick_number')::integer,
      v_pick.pick_movie_id, v_pick.pick_title, v_pick.pick_year, v_pick.pick_genre, v_pick.pick_category, v_pick.pick_poster);

    IF COALESCE((v_applied ->> 'applied')::boolean, false) THEN
      PERFORM public._log_rescue(p_draft, CASE WHEN v_pick.pick_off_year THEN 'rescue_off_year' ELSE 'rescue' END);
      RETURN 'picked';
    ELSIF v_applied ->> 'reason' = 'duplicate_movie' THEN
      v_exclude := v_exclude || v_pick.pick_movie_id;   -- someone has it already: choose again
    ELSE
      RETURN 'resolved';   -- the turn was resolved by someone else in the meantime
    END IF;
  END LOOP;
  RETURN 'resolved';
END;
$$;

-- Turns that the normal referee has not been able to resolve for p_after: make the pick from history, then keep
-- going while the next turns belong to bots or Away players (their clocks are 3 to 5 seconds, so there is no reason
-- to make them wait while the normal path is broken). It stops at the first real player who is here, who gets a full
-- clock as usual.
CREATE OR REPLACE FUNCTION public.referee_rescue_stalled(p_after interval DEFAULT interval '2 minutes')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r        record;
  v_out    text;
  v_auto   boolean;
  i        integer;
  n_picked integer := 0;
  n_failed integer := 0;
BEGIN
  FOR r IN
    SELECT x.id FROM public.drafts x
    WHERE x.lobby_visibility = 'public' AND x.referee_enabled
      AND x.cancelled_at IS NULL AND NOT COALESCE(x.is_complete, false)
      AND x.turn_order IS NOT NULL AND jsonb_typeof(x.turn_order) = 'array' AND jsonb_array_length(x.turn_order) > 0
      AND x.current_turn_deadline_at IS NOT NULL
      AND x.current_turn_deadline_at < clock_timestamp() - p_after
    ORDER BY x.current_turn_deadline_at
    LIMIT 20
  LOOP
    BEGIN   -- one draft going wrong must not stop the others
      v_out := public._rescue_one_turn(r.id);
      IF v_out = 'no_candidates' THEN n_failed := n_failed + 1; END IF;

      IF v_out = 'picked' THEN
        n_picked := n_picked + 1;
        FOR i IN 1..12 LOOP
          -- Whose turn is it now? Carry on only if it is a bot or someone who is away or has left.
          SELECT (COALESCE(p.is_ai, false) OR COALESCE(p.is_away, false) OR p.left_at IS NOT NULL) INTO v_auto
          FROM public.drafts d
          JOIN public.draft_participants p
            ON p.draft_id = d.id AND COALESCE(p.user_id, p.guest_participant_id, p.id) = d.current_turn_participant_id
          WHERE d.id = r.id AND NOT COALESCE(d.is_complete, false) AND d.cancelled_at IS NULL;
          EXIT WHEN NOT COALESCE(v_auto, false);

          UPDATE public.drafts SET current_turn_deadline_at = clock_timestamp() - interval '1 second' WHERE id = r.id;
          v_out := public._rescue_one_turn(r.id);
          IF v_out = 'picked' THEN
            n_picked := n_picked + 1;
          ELSE
            IF v_out = 'no_candidates' THEN n_failed := n_failed + 1; END IF;
            EXIT;
          END IF;
        END LOOP;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      n_failed := n_failed + 1;
      PERFORM public._log_rescue(r.id, 'rescue_error');
    END;
  END LOOP;

  RETURN jsonb_build_object('rescued', n_picked, 'failed', n_failed);
END;
$$;

-- ── Housekeeping: cancelled rooms do not pile up ─────────────
-- A public room that was cancelled (the host cancelled, nobody came, ...) is deleted after p_after. Rooms that are
-- running, waiting for players, or finished are never touched.

CREATE OR REPLACE FUNCTION public._delete_old_cancelled_drafts(p_after interval DEFAULT interval '7 days')
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n integer;
BEGIN
  WITH old AS (
    SELECT x.id FROM public.drafts x
    WHERE x.lobby_visibility = 'public' AND x.cancelled_at IS NOT NULL AND x.cancelled_at < now() - p_after
    ORDER BY x.cancelled_at
    LIMIT 200
    FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.drafts d USING old WHERE d.id = old.id RETURNING 1
  )
  SELECT count(*)::integer INTO n FROM gone;
  RETURN n;
END;
$$;

-- ── The minute sweep for Quick Play ──────────────────────────
-- As in 20261124120000_open_lobbies_stay_open.sql, plus the rescue and the 7-day cleanup after the lobby work.

CREATE OR REPLACE FUNCTION public.referee_sweep_quick_match()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d           public.drafts%ROWTYPE;
  n_started   integer := 0;
  n_cancelled integer := 0;
  n_handoffs  integer := 0;
  n_rescue    jsonb;
  n_deleted   integer := 0;
BEGIN
  FOR d IN
    SELECT * FROM public.drafts x
    WHERE x.match_source = 'quick' AND x.lobby_visibility = 'public'
      AND x.cancelled_at IS NULL AND NOT COALESCE(x.is_complete, false)
      AND (x.turn_order IS NULL OR jsonb_typeof(x.turn_order) <> 'array' OR jsonb_array_length(x.turn_order) = 0)
    ORDER BY x.created_at
    LIMIT 200
    FOR UPDATE SKIP LOCKED
  LOOP
    -- A ready check that ran out: start without the people who didn't answer.
    IF d.ready_check_expires_at IS NOT NULL THEN
      IF d.ready_check_expires_at <= now() THEN
        PERFORM public._do_start(d.id, true, true);
        n_started := n_started + 1;
      END IF;
      CONTINUE;
    END IF;

    -- The host has gone (and someone else is here): the next player takes over.
    IF d.created_at < now() - interval '60 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM public.draft_participants h
         WHERE h.draft_id = d.id AND h.is_host AND h.last_seen_at > now() - interval '60 seconds'
       )
       AND EXISTS (
         SELECT 1 FROM public.draft_participants o
         WHERE o.draft_id = d.id AND NOT o.is_host AND o.user_id IS NOT NULL AND NOT COALESCE(o.is_ai, false)
           AND o.last_seen_at > now() - interval '60 seconds'
       ) THEN
      IF public._handoff_host(d.id, 'host_away') IS NOT NULL THEN
        n_handoffs := n_handoffs + 1;
      END IF;
    END IF;

    -- (No timer closes an empty lobby any more: it waits for the next player.)
  END LOOP;

  -- Any public draft (not only Quick Play) whose turn the normal referee could not resolve for 2 minutes: make the pick
  -- from history so the draft carries on. Then delete rooms that were cancelled over a week ago.
  n_rescue := public.referee_rescue_stalled();
  n_deleted := public._delete_old_cancelled_drafts();

  -- ready_checks stays in the answer (always 0) so the scheduled job that reads it keeps working.
  RETURN jsonb_build_object('started', n_started, 'ready_checks', 0, 'cancelled', n_cancelled, 'handoffs', n_handoffs,
    'rescued', COALESCE((n_rescue ->> 'rescued')::integer, 0), 'rescue_failed', COALESCE((n_rescue ->> 'failed')::integer, 0),
    'deleted', n_deleted);
END;
$$;

-- ── Someone who left is not "in" the draft any more ──────────

-- As in 20261114100000_one_draft_hosting.sql: a player already in a Quick Play draft that hasn't finished is taken
-- back to it, unless they left it.
CREATE OR REPLACE FUNCTION public.quick_start()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := public._assert_public_play(true);
  d       public.drafts%ROWTYPE;
  v_draft uuid;
  v_entry public.quick_match_pool%ROWTYPE;
BEGIN
  -- One at a time with the other Quick Play functions.
  PERFORM pg_advisory_xact_lock(hashtext('quick_match'));

  -- Already in a Quick Match that hasn't finished? Take them back to it.
  SELECT x.* INTO d
  FROM public.drafts x
  JOIN public.draft_participants dp ON dp.draft_id = x.id AND dp.user_id = v_uid AND dp.left_at IS NULL
  WHERE x.match_source = 'quick' AND x.lobby_visibility = 'public'
    AND public._table_status(x) IN ('forming', 'active')
  LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('draft_id', d.id, 'status', public._table_status(d), 'already_in', true);
  END IF;

  IF (SELECT count(*) FROM public.public_play_events e
      WHERE e.user_id = v_uid AND e.kind = 'leave' AND e.created_at > now() - interval '10 minutes') >= 5 THEN
    RAISE EXCEPTION 'You''ve left several matches recently. Please wait a few minutes.';
  END IF;
  PERFORM public._rate_limit(v_uid, 'quick_start', 8, interval '1 hour', 'You''ve started a lot of quick games. Please wait a bit.');

  v_entry := public._pick_pool_entry(v_uid);   -- never comes back empty-handed
  INSERT INTO public.drafts (
    user_id, title, theme, option, categories, participants, is_multiplayer, invite_code,
    lobby_visibility, match_source, table_size, pick_clock_seconds, referee_enabled, rated,
    quick_pool_id, fill_deadline_at, auto_start, fill_bots
  ) VALUES (
    v_uid, v_entry.label, v_entry.theme, v_entry.option, COALESCE(public._quick_categories(v_entry.kind), v_entry.categories),
    ARRAY[]::text[], true, public.generate_invite_code(),
    'public', 'quick', 4, 90, true, true,
    v_entry.id, now() + interval '40 seconds', true, true
  ) RETURNING id INTO v_draft;

  PERFORM public._quick_seat(v_draft, v_uid, true);

  RETURN jsonb_build_object('draft_id', v_draft, 'status', 'forming', 'created', true, 'joined', 1, 'already_in', false);
END;
$$;

-- As in 20261124140000_kick_player.sql, with the same "unless they left it" rule.
CREATE OR REPLACE FUNCTION public.quick_join()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := public._assert_public_play(true);
  d       public.drafts%ROWTYPE;
  c       public.drafts%ROWTYPE;
  v_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('quick_match'));

  -- Already in a Quick Match that hasn't finished? Take them back to it.
  SELECT x.* INTO d
  FROM public.drafts x
  JOIN public.draft_participants dp ON dp.draft_id = x.id AND dp.user_id = v_uid AND dp.left_at IS NULL
  WHERE x.match_source = 'quick' AND x.lobby_visibility = 'public'
    AND public._table_status(x) IN ('forming', 'active')
  LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('found', true, 'draft_id', d.id, 'match_source', d.match_source,
                              'status', public._table_status(d), 'already_in', true);
  END IF;

  IF (SELECT count(*) FROM public.public_play_events e
      WHERE e.user_id = v_uid AND e.kind = 'leave' AND e.created_at > now() - interval '10 minutes') >= 5 THEN
    RAISE EXCEPTION 'You''ve left several games recently. Please wait a few minutes.';
  END IF;

  FOR d IN
    SELECT x.* FROM public.drafts x
    WHERE x.lobby_visibility = 'public' AND x.match_source IN ('quick', 'open')
      AND x.cancelled_at IS NULL AND NOT COALESCE(x.is_complete, false)
      AND (x.turn_order IS NULL OR jsonb_typeof(x.turn_order) <> 'array' OR jsonb_array_length(x.turn_order) = 0)
      AND (x.ready_check_expires_at IS NULL OR x.ready_check_expires_at <= now())
      AND x.pick_clock_seconds IS NOT NULL AND x.pick_clock_seconds <= 120
      AND (x.scheduled_start_at IS NULL OR x.scheduled_start_at <= now() + interval '15 minutes')
      AND (SELECT count(*) FROM public.draft_participants p WHERE p.draft_id = x.id) < x.table_size
      AND NOT EXISTS (SELECT 1 FROM public.draft_participants p WHERE p.draft_id = x.id AND p.user_id = v_uid)
      AND NOT EXISTS (SELECT 1 FROM public.draft_kicks k WHERE k.draft_id = x.id AND k.user_id = v_uid)
    ORDER BY (SELECT count(*) FROM public.draft_participants p WHERE p.draft_id = x.id) DESC, random()
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.draft_participants p
      WHERE p.draft_id = d.id AND p.user_id IS NOT NULL AND public._blocked_between(v_uid, p.user_id)
    ) THEN
      CONTINUE;
    END IF;

    -- Take the game's lock, then look again: someone may have filled or started it a moment ago.
    SELECT * INTO c FROM public.drafts WHERE id = d.id FOR UPDATE;
    IF c.cancelled_at IS NOT NULL
       OR public._table_status(c) <> 'forming'
       OR (c.ready_check_expires_at IS NOT NULL AND c.ready_check_expires_at > now())
       OR (SELECT count(*) FROM public.draft_participants p WHERE p.draft_id = c.id) >= c.table_size THEN
      CONTINUE;
    END IF;

    IF c.match_source = 'quick' THEN
      PERFORM public._rate_limit(v_uid, 'join', 20, interval '1 hour', 'You''re joining games very quickly. Please wait a bit.');
      v_count := public._quick_seat(c.id, v_uid, false);
    ELSE
      -- A game a player hosts: the normal join (it applies its own limits and checks).
      PERFORM public.join_public_table(c.id);
      SELECT count(*)::integer INTO v_count FROM public.draft_participants WHERE draft_id = c.id;
    END IF;

    RETURN jsonb_build_object('found', true, 'draft_id', c.id, 'match_source', c.match_source,
                              'status', 'forming', 'joined', v_count, 'already_in', false);
  END LOOP;

  RETURN jsonb_build_object('found', false);
END;
$$;

-- As in 20261105110000_public_tables.sql, without drafts the player left.
CREATE OR REPLACE FUNCTION public.my_public_tables()
RETURNS TABLE(draft_id uuid, title text, status text, speed text, scheduled_start_at timestamptz, i_am_host boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d.id, d.title, public._table_status(d),
         CASE WHEN d.pick_clock_seconds <= 120 THEN 'live' ELSE 'slow' END,
         d.scheduled_start_at, dp.is_host
  FROM public.draft_participants dp
  JOIN public.drafts d ON d.id = dp.draft_id
  WHERE dp.user_id = auth.uid()
    AND dp.left_at IS NULL
    AND d.lobby_visibility = 'public'
    AND public._table_status(d) IN ('forming', 'active')
  ORDER BY d.created_at DESC
  LIMIT 20;
$$;

-- ── Coming back to a draft you left ──────────────────────────
-- As in 20261120100000_return_to_draft.sql, except a player who left on purpose is left alone: opening the page to
-- watch must not hand them a full pick clock and hold everyone up again.

CREATE OR REPLACE FUNCTION public.return_to_draft(
  p_draft_id uuid,
  p_participant_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft    public.drafts%ROWTYPE;
  v_part     public.draft_participants%ROWTYPE;
  v_now      timestamptz := clock_timestamp();
  v_deadline timestamptz;
  v_extended boolean := false;
BEGIN
  IF NOT public.can_access_draft(p_draft_id, p_participant_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  -- Lock the draft first, as the referee functions do, then look at the player.
  SELECT * INTO v_draft FROM public.drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('cleared', false, 'extended', false);
  END IF;

  SELECT dp.* INTO v_part
  FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft_id
    AND NOT COALESCE(dp.is_ai, false)
    AND (
      (auth.uid() IS NOT NULL AND dp.user_id = auth.uid())
      OR dp.guest_participant_id = p_participant_id
    )
  LIMIT 1;

  IF NOT FOUND OR v_part.left_at IS NOT NULL
     OR NOT (COALESCE(v_part.is_away, false) OR COALESCE(v_part.consecutive_auto_picks, 0) <> 0) THEN
    RETURN jsonb_build_object('cleared', false, 'extended', false);
  END IF;

  UPDATE public.draft_participants
  SET is_away = false,
      consecutive_auto_picks = 0
  WHERE id = v_part.id;

  -- Their turn right now (on the short Away clock): give them a full turn, unless the referee already took the pick.
  IF v_draft.referee_enabled
     AND NOT COALESCE(v_draft.is_complete, false)
     AND v_draft.pick_clock_seconds IS NOT NULL
     AND v_draft.current_turn_participant_id = COALESCE(v_part.user_id, v_part.guest_participant_id, v_part.id)
     AND (v_draft.referee_claim_until IS NULL OR v_draft.referee_claim_until <= v_now) THEN
    v_deadline := v_now + make_interval(secs => v_draft.pick_clock_seconds);
    IF v_draft.current_turn_deadline_at IS NULL OR v_deadline > v_draft.current_turn_deadline_at THEN
      -- Same turn, so the deadline trigger leaves this value alone.
      UPDATE public.drafts SET current_turn_deadline_at = v_deadline WHERE id = p_draft_id;
      v_extended := true;
    END IF;
  END IF;

  RETURN jsonb_build_object('cleared', true, 'extended', v_extended);
END;
$$;

-- ── Who may call what ────────────────────────────────────────

REVOKE ALL ON FUNCTION public.leave_started_draft(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_started_draft(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_my_draft_state(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_draft_state(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.referee_rescue_stalled(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.referee_rescue_stalled(interval) TO service_role;
REVOKE ALL ON FUNCTION public._rescue_one_turn(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._rescue_one_turn(uuid) TO service_role;
REVOKE ALL ON FUNCTION public._rescue_choose(uuid, text, text, text[], integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._rescue_choose(uuid, text, text, text[], integer[]) TO service_role;
REVOKE ALL ON FUNCTION public._log_rescue(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._log_rescue(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public._delete_old_cancelled_drafts(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._delete_old_cancelled_drafts(interval) TO service_role;
REVOKE ALL ON FUNCTION public.referee_sweep_quick_match() FROM PUBLIC, anon, authenticated;

-- ── OPTIONAL, recommended: a second, independent minute job ──
-- The rescue already runs inside the minute sweep, but that sweep is started by the referee-tick edge function. If that
-- function itself is broken (a bad deploy, a missing key), nothing inside it runs. This job calls the database
-- directly, so a frozen draft is rescued even then. Run it once in the SQL editor (needs pg_cron, which the sweep
-- already uses); to stop it: select cron.unschedule('referee-rescue');
--
--   select cron.schedule('referee-rescue', '* * * * *', $$select public.referee_rescue_stalled()$$);

NOTIFY pgrst, 'reload schema';
