-- ============================================================
-- READY UP: on a live draft only the players who press Ready are kept
--
-- WHY
--   With lobbies that stay open until someone joins (20261124120000), a lobby can hold people who wandered off long
--   ago. The host should only start with players who are still interested.
--
-- WHAT CHANGES (live drafts only: a pick clock of 2 minutes or less, which includes every Quick Play lobby)
--   - Every player except the host sees a Ready button in the lobby (and a Leave Game button). Pressing Ready
--     shows a green ring on their avatar; they can take it back with Not Ready.
--   - When the host presses Start, the players who are NOT ready are removed from the lobby (they are told:
--     "You weren't ready ... the draft started without you") and their seats fill with bots. The host counts as
--     ready. The draft starts at once: the old 15-second "are you here?" check is no longer used.
--   - Once the draft has started, the players who were kept simply stay in it, as before: a player who is away
--     is auto-picked for and can come back, and their seat and session are kept.
--
-- WHAT DOES NOT CHANGE
--   Slow drafts (hours per pick) never ask anyone to ready up: people join those to play later. A host on their own
--   starts at once, as before.
--
-- WHAT THIS RUN CHANGES IN THE DATABASE
--   - new function set_my_ready(table, ready): signed-in players, only while the table is forming
--   - start_public_table() replaced (see above)
--   - _do_start() replaced with the same code, except the notice to players who were left out now reads
--     "You weren't ready" instead of "You missed the ready check"
-- Nothing is deleted from the database by running this. Safe to run twice. Run after 20261124140000_kick_player.sql.
--
-- ORDER MATTERS: put the website code with the Ready and Leave Game buttons live FIRST, then run this. The old lobby
-- screen has no Ready button, so with these rules everyone except the host would be left out when the host pressed
-- Start. (Code first only means the Ready button shows an error for a few minutes.)
-- ============================================================

-- ── A player says they are ready (or not) ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_my_ready(p_draft_id uuid, p_ready boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   uuid := auth.uid();
  d       public.drafts%ROWTYPE;
  v_row   uuid;
  v_ready boolean := COALESCE(p_ready, true);
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;

  SELECT * INTO d FROM public.drafts WHERE id = p_draft_id FOR UPDATE;
  IF NOT FOUND OR d.lobby_visibility <> 'public' THEN RAISE EXCEPTION 'Table not found'; END IF;
  IF public._table_status(d) <> 'forming' THEN RAISE EXCEPTION 'The draft has already started'; END IF;

  SELECT dp.id INTO v_row FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft_id AND dp.user_id = v_uid AND NOT COALESCE(dp.is_ai, false);
  IF v_row IS NULL THEN RAISE EXCEPTION 'You are not at this table'; END IF;

  PERFORM public._rate_limit(v_uid, 'ready', 60, interval '10 minutes',
    'You are changing that very quickly. Please wait a moment.', p_draft_id);

  UPDATE public.draft_participants
  SET ready_at = CASE WHEN v_ready THEN COALESCE(ready_at, now()) ELSE NULL END
  WHERE id = v_row;

  RETURN jsonb_build_object('ready', v_ready);
END;
$$;

REVOKE ALL ON FUNCTION public.set_my_ready(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_my_ready(uuid, boolean) TO authenticated, service_role;

-- ── Starting: on a live draft only the ready players are kept ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.start_public_table(p_draft_id uuid, p_fill_bots boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d          public.drafts%ROWTYPE := public._assert_host(p_draft_id);
  v_others   integer;
BEGIN
  IF public._table_status(d) <> 'forming' THEN
    RAISE EXCEPTION 'The table has already started or was cancelled';
  END IF;

  SELECT count(*) INTO v_others FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft_id AND dp.user_id IS NOT NULL AND NOT COALESCE(dp.is_ai, false) AND dp.user_id <> auth.uid();

  -- A slow draft, or a host on their own: nobody is waiting on anybody, so it starts as it is.
  IF NOT public._is_live_clock(d) OR v_others = 0 THEN
    RETURN public._do_start(p_draft_id, true, false);
  END IF;

  -- A live draft with other people: only the players who pressed Ready are kept. The host is always ready.
  UPDATE public.draft_participants dp
  SET ready_at = COALESCE(dp.ready_at, now())
  WHERE dp.draft_id = p_draft_id AND dp.user_id = auth.uid();

  RETURN public._do_start(p_draft_id, true, true);
END;
$$;

-- ── The start itself: as before, but the notice to players who were left out says what happened ─
CREATE OR REPLACE FUNCTION public._do_start(p_draft uuid, p_fill_bots boolean, p_drop_unready boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d            public.drafts%ROWTYPE;
  v_removed    uuid[] := ARRAY[]::uuid[];
  v_uid        uuid;
  v_humans     integer;
  v_total      integer;
  v_need       integer := 0;
  v_actor      uuid;
  v_prev_owner uuid;
  v_prev_claim text;
BEGIN
  SELECT * INTO d FROM public.drafts WHERE id = p_draft FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Table not found'; END IF;
  IF public._table_status(d) <> 'forming' THEN
    RETURN jsonb_build_object('status', public._table_status(d));
  END IF;

  -- Seats held for invited friends who never took them are released first (so bots can fill them), and anyone
  -- with an account is told the draft began without them.
  FOR v_uid IN
    SELECT pr.id FROM public.draft_participants dp
    JOIN public.profiles pr ON lower(pr.email) = lower(dp.invited_email)
    WHERE dp.draft_id = p_draft AND dp.user_id IS NULL AND NOT COALESCE(dp.is_ai, false) AND dp.invited_email IS NOT NULL
  LOOP
    PERFORM public._notify(v_uid, 'removed_from_table', 'The draft started',
      d.title || ': it began before you took your seat.', '/play', p_draft, '{}'::jsonb);
  END LOOP;
  DELETE FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft AND dp.user_id IS NULL AND NOT COALESCE(dp.is_ai, false) AND dp.invited_email IS NOT NULL;

  IF p_drop_unready THEN
    SELECT COALESCE(array_agg(dp.user_id), ARRAY[]::uuid[]) INTO v_removed
    FROM public.draft_participants dp
    WHERE dp.draft_id = p_draft AND dp.user_id IS NOT NULL AND NOT COALESCE(dp.is_ai, false) AND dp.ready_at IS NULL;

    DELETE FROM public.draft_participants dp
    WHERE dp.draft_id = p_draft AND dp.user_id IS NOT NULL AND NOT COALESCE(dp.is_ai, false) AND dp.ready_at IS NULL;

    FOREACH v_uid IN ARRAY v_removed LOOP
      PERFORM public._notify(v_uid, 'removed_from_table', 'You weren''t ready',
        d.title || ': the draft started without you.', '/play', p_draft, '{}'::jsonb);
    END LOOP;
  END IF;

  SELECT count(*) INTO v_humans FROM public.draft_participants
  WHERE draft_id = p_draft AND user_id IS NOT NULL AND NOT COALESCE(is_ai, false);
  IF v_humans = 0 THEN
    UPDATE public.drafts SET cancelled_at = now(), cancel_reason = 'everyone_left', ready_check_expires_at = NULL WHERE id = p_draft;
    RETURN jsonb_build_object('status', 'cancelled');
  END IF;

  SELECT count(*) INTO v_total FROM public.draft_participants WHERE draft_id = p_draft;
  IF p_fill_bots OR v_humans = 1 THEN
    v_need := GREATEST(d.table_size - v_total, 0);
    IF v_humans = 1 AND v_total + v_need < 2 THEN v_need := 2 - v_total; END IF;
    PERFORM public._add_bots(p_draft, v_need);
  END IF;

  IF v_total + v_need < 2 THEN
    RAISE EXCEPTION 'A draft needs at least 2 players. Fill the empty seats with bots to start.';
  END IF;

  -- A game only counts toward rankings with 2+ real players.
  UPDATE public.drafts
  SET rated = (d.rated AND v_humans >= 2), ready_check_expires_at = NULL
  WHERE id = p_draft;

  -- Build the turn order with the live start function, acting as the host (or first human).
  SELECT dp.user_id INTO v_actor FROM public.draft_participants dp
  WHERE dp.draft_id = p_draft AND dp.is_host AND dp.user_id IS NOT NULL LIMIT 1;
  IF v_actor IS NULL THEN
    SELECT dp.user_id INTO v_actor FROM public.draft_participants dp
    WHERE dp.draft_id = p_draft AND dp.user_id IS NOT NULL AND NOT COALESCE(dp.is_ai, false)
    ORDER BY dp.joined_at NULLS LAST LIMIT 1;
  END IF;

  v_prev_claim := current_setting('request.jwt.claim.sub', true);
  v_prev_owner := d.user_id;
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  IF d.user_id IS DISTINCT FROM v_actor THEN
    UPDATE public.drafts SET user_id = v_actor WHERE id = p_draft;
  END IF;

  PERFORM public.start_multiplayer_draft_unified(p_draft, NULL::uuid);

  IF d.user_id IS DISTINCT FROM v_actor THEN
    UPDATE public.drafts SET user_id = v_prev_owner WHERE id = p_draft;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_prev_claim, ''), true);

  RETURN jsonb_build_object(
    'status', 'started',
    'humans', v_humans,
    'bots_added', v_need,
    'rated', (d.rated AND v_humans >= 2),
    'removed', to_jsonb(v_removed)
  );
END;
$$;
