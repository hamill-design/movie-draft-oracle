-- ============================================================
-- REMOVE PLAYERS WHO LEFT A LOBBY (until the draft starts)
--
-- THE PROBLEM
--   A player joins a public lobby (Quick Play or an open game), then closes the tab or walks away, and rarely comes
--   back. Their seat and portrait stayed in the lobby for as long as the lobby lived, so strangers landed in lobbies
--   full of people who were gone.
--
-- THE RULE
--   While a public lobby is still forming, anyone who has been away longer than the allowance is removed, exactly as
--   if they had pressed Leave:
--     - a LIVE lobby (pick clock of 2 minutes or less, which includes every Quick Play lobby): 5 minutes;
--     - a SLOW lobby (hours per pick, where people join to play later): 24 hours.
--   "Away" means the lobby page is not open and showing: the tab is closed, the phone is locked, or they switched to
--   another tab. Flicking to another tab for a minute costs nothing; walking away does.
--   Once the draft has started nobody is removed by this (the draft's own away/auto-pick rules take over).
--
-- WHAT HAPPENS TO THE REST OF THE LOBBY
--   - If the host is the one who left, the host role passes to a player who is still here first.
--   - If EVERYONE in the lobby has left, the lobby is cancelled (the same as the last person pressing Leave), so it
--     does not sit on the homepage as an empty game. The next Quick Play simply opens a fresh one.
--   - Bots and held seats (a friend the host invited by email who has not arrived yet) are never removed.
--   - Games with a start time are left alone: their own rules (reminders, host no-show) already cover them.
--   - A removed player is NOT blocked from that lobby: they can sit down again whenever they come back.
--   - No notification is sent. (A removed player whose tab is still open sees "You were removed" in the lobby.)
--
-- HOW IT KNOWS WHEN SOMEONE LEFT
--   Today the page checks in every 15 seconds, and a hidden or closed page clears that check-in (the green dot goes
--   out). Clearing throws the time away, so this adds one column, away_since: the moment the page was cleared.
--   A player has been away since: their last check-in, if the page just went quiet without clearing (a dead phone);
--   otherwise the moment it was cleared; or, if they never opened the lobby at all, the moment they joined.
--
-- WHAT THIS RUN CHANGES IN THE DATABASE
--   - new column draft_participants.away_since (nothing is ever read from it by the website)
--   - clear_draft_presence() replaced with the same function, plus stamping away_since
--   - new function lobby_checkin(table): the lobby page calls it while it is showing, so that a player who is looking
--     at the lobby can never look "away" (a page that came back from another tab does not always register itself)
--   - new function _lobby_idle_grace(table): the two allowances above, in one place
--   - new function referee_prune_lobbies(): does the removing; run once a minute by a scheduled job this file creates
--     ('referee-prune-lobbies'; to stop it: select cron.unschedule('referee-prune-lobbies');)
-- It replaces NO lobby function (start, join, leave, sweeps), so it does not depend on which of the recent lobby
-- migrations are live. Safe to run twice. Run after 20261124140000_kick_player.sql (any time after that works).
--
-- ORDER: put the website code live first (it makes the lobby page call lobby_checkin), then run this. With the old
-- website, a player who flicked to another tab and back could look "away" for a while, and be removed after 5 minutes
-- of that while still looking at the page.
--
-- TO CHECK HOW OFTEN IT HAPPENS:  select count(*) from public.public_play_events where kind = 'idle_removed';
-- ============================================================

ALTER TABLE public.draft_participants ADD COLUMN IF NOT EXISTS away_since timestamptz;

-- ── The page was closed or hidden: forget the check-in, but remember WHEN ─────────────────────────
-- As in 20260623120000_draft_participant_presence.sql, plus away_since. Clearing twice in a row keeps the first time.
CREATE OR REPLACE FUNCTION public.clear_draft_presence(
  p_draft_id uuid,
  p_participant_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.can_access_draft(p_draft_id, p_participant_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  UPDATE public.draft_participants dp
  SET away_since = CASE WHEN dp.last_seen_at IS NULL AND dp.away_since IS NOT NULL THEN dp.away_since ELSE now() END,
      last_seen_at = NULL
  WHERE dp.draft_id = p_draft_id
    AND COALESCE(dp.is_ai, false) = false
    AND (
      (auth.uid() IS NOT NULL AND dp.user_id = auth.uid())
      OR dp.guest_participant_id = p_participant_id
    );
END;
$$;

-- ── "I'm looking at the lobby" ──────────────────────────────────────────────────────────────────
-- Called by the lobby page every 20 seconds while it is showing. It only does anything for a seated player of a
-- public lobby that has not started, and only if their last check-in is missing or more than 20 seconds old.
CREATE OR REPLACE FUNCTION public.lobby_checkin(p_draft_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;

  UPDATE public.draft_participants dp
  SET last_seen_at = now()
  FROM public.drafts d
  WHERE dp.draft_id = p_draft_id AND d.id = dp.draft_id
    AND dp.user_id = auth.uid() AND NOT COALESCE(dp.is_ai, false)
    AND d.lobby_visibility = 'public' AND d.cancelled_at IS NULL AND NOT COALESCE(d.is_complete, false)
    AND (d.turn_order IS NULL OR jsonb_typeof(d.turn_order) <> 'array' OR jsonb_array_length(d.turn_order) = 0)
    AND (dp.last_seen_at IS NULL OR dp.last_seen_at < now() - interval '20 seconds');
END;
$$;

-- ── How long a player may be away before the lobby lets their seat go ───────────────────────────
CREATE OR REPLACE FUNCTION public._lobby_idle_grace(d public.drafts)
RETURNS interval
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN d.pick_clock_seconds IS NOT NULL AND d.pick_clock_seconds <= 120
              THEN interval '5 minutes' ELSE interval '24 hours' END;
$$;

-- ── The minute job ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.referee_prune_lobbies()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d            public.drafts%ROWTYPE;
  v_grace      interval;
  v_ghosts     uuid[];
  v_humans     integer;
  v_host_gone  boolean;
  v_n          integer;
  n_removed    integer := 0;
  n_lobbies    integer := 0;
  n_cancelled  integer := 0;
  n_handoffs   integer := 0;
BEGIN
  FOR d IN
    SELECT * FROM public.drafts x
    WHERE x.lobby_visibility = 'public'
      AND x.cancelled_at IS NULL AND NOT COALESCE(x.is_complete, false)
      AND (x.turn_order IS NULL OR jsonb_typeof(x.turn_order) <> 'array' OR jsonb_array_length(x.turn_order) = 0)
      AND x.scheduled_start_at IS NULL            -- a game with a start time keeps its own rules
      AND x.ready_check_expires_at IS NULL        -- not while the draft is starting
    ORDER BY x.created_at
    LIMIT 200
    FOR UPDATE SKIP LOCKED
  LOOP
    v_grace := public._lobby_idle_grace(d);

    -- Real, seated players only: not bots, not a seat held for someone who has not arrived.
    SELECT
      COALESCE(array_agg(dp.id) FILTER (WHERE
        CASE WHEN dp.last_seen_at IS NULL THEN COALESCE(dp.away_since, dp.joined_at, dp.created_at)
             ELSE dp.last_seen_at END < now() - v_grace), ARRAY[]::uuid[]),
      count(*)::integer,
      COALESCE(bool_or(dp.is_host) FILTER (WHERE
        CASE WHEN dp.last_seen_at IS NULL THEN COALESCE(dp.away_since, dp.joined_at, dp.created_at)
             ELSE dp.last_seen_at END < now() - v_grace), false)
    INTO v_ghosts, v_humans, v_host_gone
    FROM public.draft_participants dp
    WHERE dp.draft_id = d.id AND dp.user_id IS NOT NULL
      AND NOT COALESCE(dp.is_ai, false) AND dp.status IS DISTINCT FROM 'invited';

    IF cardinality(v_ghosts) = 0 THEN CONTINUE; END IF;
    n_lobbies := n_lobbies + 1;

    IF cardinality(v_ghosts) >= v_humans THEN
      -- Nobody is here any more: the same as the last person pressing Leave.
      WITH gone AS (DELETE FROM public.draft_participants WHERE id = ANY(v_ghosts) RETURNING user_id)
      INSERT INTO public.public_play_events (user_id, kind, draft_id)
      SELECT g.user_id, 'idle_removed', d.id FROM gone g;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      n_removed := n_removed + v_n;
      UPDATE public.drafts SET cancelled_at = now(), cancel_reason = 'everyone_left' WHERE id = d.id;
      n_cancelled := n_cancelled + 1;
    ELSE
      -- Someone is still here. Everyone who left goes, except the host (if the host left too) until the role has
      -- passed to a player who is here.
      WITH gone AS (DELETE FROM public.draft_participants WHERE id = ANY(v_ghosts) AND NOT is_host RETURNING user_id)
      INSERT INTO public.public_play_events (user_id, kind, draft_id)
      SELECT g.user_id, 'idle_removed', d.id FROM gone g;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      n_removed := n_removed + v_n;

      IF v_host_gone AND public._handoff_host(d.id, 'host_away') IS NOT NULL THEN
        n_handoffs := n_handoffs + 1;
        WITH gone AS (DELETE FROM public.draft_participants WHERE id = ANY(v_ghosts) AND NOT is_host RETURNING user_id)
        INSERT INTO public.public_play_events (user_id, kind, draft_id)
        SELECT g.user_id, 'idle_removed', d.id FROM gone g;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        n_removed := n_removed + v_n;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('removed', n_removed, 'lobbies', n_lobbies, 'cancelled', n_cancelled, 'handoffs', n_handoffs);
END;
$$;

REVOKE ALL ON FUNCTION public.lobby_checkin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lobby_checkin(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public._lobby_idle_grace(public.drafts) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._lobby_idle_grace(public.drafts) TO service_role;
REVOKE ALL ON FUNCTION public.referee_prune_lobbies() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.referee_prune_lobbies() TO service_role;

-- ── Run it every minute ─────────────────────────────────────────────────────────────────────────
-- Uses pg_cron, which the referee's minute sweep already relies on. If pg_cron is not there (the test database) or
-- the call is refused, this is skipped with a notice and the job can be scheduled by hand:
--   select cron.schedule('referee-prune-lobbies', '* * * * *', $$select public.referee_prune_lobbies()$$);
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.schedule('referee-prune-lobbies', '* * * * *', 'select public.referee_prune_lobbies()');
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Could not schedule referee-prune-lobbies (%). Schedule it by hand, see the comment above.', SQLERRM;
END
$cron$;
