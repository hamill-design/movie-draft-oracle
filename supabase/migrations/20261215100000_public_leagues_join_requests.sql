-- Public leagues: joining is by REQUEST, not one tap (docs/public-leagues-plan.md, decision 2026-12-15).
--
-- A visitor taps "Request to join". The league admin sees the request (bell notice + a Requests list in the league
-- settings) and approves or declines it. Nobody gets into a public league without the admin saying yes, except by an
-- invite the admin sent (invites are unchanged).
--
--   1. notifications: two new types, 'league_join_request' (to the admin) and 'league_request_approved' (to the person)
--   2. league_join_requests: one row per person per league. No direct web access, functions only (like league_bans).
--   3. Cleaning up: a request disappears when the person becomes a member any other way, is blocked, or the league
--      goes private. The admin's unread notice always shows the real number waiting.
--   4. Functions (all for signed-in people):
--        request_to_join_public_league(league)           ask to join (same checks as the old one-tap join)
--        cancel_league_join_request(league)              take the request back
--        list_my_league_requests()                       my pending requests, and declined ones I cannot repeat yet
--        list_league_join_requests(league)               ADMIN ONLY: who is waiting (public name + photo, never email)
--        approve_league_join_request(league, user)       ADMIN ONLY: let them in (50-member cap still applies)
--        decline_league_join_request(league, user, block) ADMIN ONLY: say no, optionally block them for good
--   5. get_public_league also says whether YOU have asked, and (admin only) how many are waiting.
--   6. join_public_league (the one-tap join) is removed.
--
-- Safe to run more than once. Apply by pasting into the Supabase SQL editor (never `db push`).


-- 1. Notification types ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%draft_invite%'
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'draft_invite', 'league_invite', 'upcoming_draft', 'your_turn',
    'table_starts_soon', 'time_to_start', 'schedule_changed', 'you_are_host',
    'table_cancelled', 'removed_from_table', 'match_found', 'results_ready',
    'player_report', 'league_join_request', 'league_request_approved'
  )) NOT VALID;


-- 2. Who has asked ---------------------------------------------------------------------------------------------------
-- status 'pending': waiting for the admin. status 'declined': the admin said no; the row stays for 7 days so the same
-- person cannot ask again straight away (the admin's notices would otherwise be a way to pester them).

CREATE TABLE IF NOT EXISTS public.league_join_requests (
  league_id  uuid NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  PRIMARY KEY (league_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_league_join_requests_pending
  ON public.league_join_requests (league_id, created_at) WHERE status = 'pending';

-- RLS on with no rules, and no table access for the web roles: only the functions here (and the service role) use it.
ALTER TABLE public.league_join_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.league_join_requests FROM PUBLIC, anon, authenticated;


-- 3. The admin's notice, kept honest ----------------------------------------------------------------------------------
-- One UNREAD notice per league, showing how many are waiting. A new request makes one if there is none unread;
-- answering requests only updates it (or removes it when nobody is waiting), so it never pops back as "new".
-- A problem with the notice must never block the request or the answer itself.

CREATE OR REPLACE FUNCTION public._sync_join_request_notice(p_league uuid, p_notify_new boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_admin uuid;
  v_name  text;
  v_n     integer;
  v_who   text;
  v_id    uuid;
  v_title text;
  v_body  text;
BEGIN
  BEGIN
    SELECT l.admin_id, l.name INTO v_admin, v_name FROM public.leagues l WHERE l.id = p_league;
    IF v_admin IS NULL THEN
      RETURN;
    END IF;

    SELECT count(*)::integer INTO v_n
    FROM public.league_join_requests r WHERE r.league_id = p_league AND r.status = 'pending';

    IF v_n = 0 THEN
      DELETE FROM public.notifications n
      WHERE n.user_id = v_admin AND n.type = 'league_join_request' AND n.reference_id = p_league AND NOT n.is_read;
      RETURN;
    END IF;

    SELECT p.public_name INTO v_who
    FROM public.league_join_requests r JOIN public.profiles p ON p.id = r.user_id
    WHERE r.league_id = p_league AND r.status = 'pending'
    ORDER BY r.created_at DESC LIMIT 1;

    v_title := CASE WHEN v_n = 1 THEN 'New request to join ' || v_name ELSE v_n || ' requests to join ' || v_name END;
    v_body  := CASE WHEN v_n = 1 THEN COALESCE(v_who, 'Someone') || ' wants to join'
                    ELSE COALESCE(v_who, 'Someone') || ' and ' || (v_n - 1) || ' more are waiting' END;

    SELECT n.id INTO v_id
    FROM public.notifications n
    WHERE n.user_id = v_admin AND n.type = 'league_join_request' AND n.reference_id = p_league AND NOT n.is_read
    LIMIT 1;

    IF v_id IS NOT NULL THEN
      UPDATE public.notifications
      SET title = v_title, body = v_body, metadata = jsonb_build_object('pending', v_n)
      WHERE id = v_id;
    ELSIF p_notify_new THEN
      INSERT INTO public.notifications (user_id, type, title, body, link, reference_id, metadata)
      VALUES (v_admin, 'league_join_request', v_title, v_body,
              '/league/' || p_league::text || '/settings?tab=requests', p_league, jsonb_build_object('pending', v_n));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END;
$function$;

-- A request ends when the person becomes a member (an invite, or an approval).
CREATE OR REPLACE FUNCTION public._clear_join_request_on_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.league_join_requests r WHERE r.league_id = NEW.league_id AND r.user_id = NEW.user_id) THEN
    DELETE FROM public.league_join_requests WHERE league_id = NEW.league_id AND user_id = NEW.user_id;
    PERFORM public._sync_join_request_notice(NEW.league_id, false);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_clear_join_request_on_member ON public.league_members;
CREATE TRIGGER trg_clear_join_request_on_member
  AFTER INSERT ON public.league_members
  FOR EACH ROW EXECUTE FUNCTION public._clear_join_request_on_member();

-- A blocked person's request goes away (a block is final).
CREATE OR REPLACE FUNCTION public._clear_join_request_on_ban()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  DELETE FROM public.league_join_requests WHERE league_id = NEW.league_id AND user_id = NEW.user_id;
  PERFORM public._sync_join_request_notice(NEW.league_id, false);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_clear_join_request_on_ban ON public.league_bans;
CREATE TRIGGER trg_clear_join_request_on_ban
  AFTER INSERT ON public.league_bans
  FOR EACH ROW EXECUTE FUNCTION public._clear_join_request_on_ban();

-- A league that goes private takes nobody new: waiting requests are dropped.
CREATE OR REPLACE FUNCTION public._clear_join_requests_on_private()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  DELETE FROM public.league_join_requests WHERE league_id = NEW.id;
  PERFORM public._sync_join_request_notice(NEW.id, false);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_clear_join_requests_on_private ON public.leagues;
CREATE TRIGGER trg_clear_join_requests_on_private
  AFTER UPDATE OF visibility ON public.leagues
  FOR EACH ROW
  WHEN (OLD.visibility IS DISTINCT FROM NEW.visibility AND NEW.visibility = 'private')
  EXECUTE FUNCTION public._clear_join_requests_on_private();


-- 4a. Asking to join -------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.request_to_join_public_league(p_league uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid     uuid;
  v_league  public.leagues%ROWTYPE;
  v_req     public.league_join_requests%ROWTYPE;
  v_count   integer;
BEGIN
  -- Signed in, public play open, not suspended, and a public name chosen.
  v_uid := public._assert_public_play(true);

  -- A private league and a league that does not exist look the same from outside.
  SELECT * INTO v_league FROM public.leagues WHERE id = p_league AND visibility = 'public' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This league is not open to new members';
  END IF;

  IF EXISTS (SELECT 1 FROM public.league_members m WHERE m.league_id = p_league AND m.user_id = v_uid) THEN
    RETURN jsonb_build_object('league_id', p_league, 'status', 'already_member');
  END IF;

  IF EXISTS (SELECT 1 FROM public.league_bans b WHERE b.league_id = p_league AND b.user_id = v_uid) THEN
    RAISE EXCEPTION 'You cannot join this league';
  END IF;

  SELECT count(*) INTO v_count FROM public.league_members m WHERE m.league_id = p_league;
  IF v_count >= v_league.member_cap THEN
    RAISE EXCEPTION 'This league is full';
  END IF;

  SELECT * INTO v_req FROM public.league_join_requests r WHERE r.league_id = p_league AND r.user_id = v_uid;
  IF FOUND THEN
    IF v_req.status = 'pending' THEN
      -- Asking twice is harmless: nothing changes, nothing is counted.
      RETURN jsonb_build_object('league_id', p_league, 'status', 'pending');
    END IF;
    IF v_req.decided_at > now() - interval '7 days' THEN
      RAISE EXCEPTION 'Your last request was not accepted. You can ask again on %.',
        to_char(v_req.decided_at + interval '7 days', 'Mon DD');
    END IF;
  END IF;

  -- One league's admin cannot be buried by a crowd of accounts.
  SELECT count(*) INTO v_count FROM public.league_join_requests r WHERE r.league_id = p_league AND r.status = 'pending';
  IF v_count >= 100 THEN
    RAISE EXCEPTION 'This league has a lot of requests waiting. Please try again later.';
  END IF;

  PERFORM public._rate_limit(v_uid, 'league_join_request', 10, interval '1 day',
    'You have asked to join a lot of leagues today. Please try again tomorrow.');

  INSERT INTO public.league_join_requests (league_id, user_id, status, created_at, decided_at)
  VALUES (p_league, v_uid, 'pending', now(), NULL)
  ON CONFLICT (league_id, user_id)
  DO UPDATE SET status = 'pending', created_at = now(), decided_at = NULL;

  PERFORM public._sync_join_request_notice(p_league, true);

  RETURN jsonb_build_object('league_id', p_league, 'status', 'pending');
END;
$function$;


-- 4b. Taking a request back ------------------------------------------------------------------------------------------
-- Only a request that is still waiting can be taken back (a declined one must stay, or the 7 days would mean nothing).

CREATE OR REPLACE FUNCTION public.cancel_league_join_request(p_league uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first';
  END IF;

  DELETE FROM public.league_join_requests r
  WHERE r.league_id = p_league AND r.user_id = v_uid AND r.status = 'pending';

  PERFORM public._sync_join_request_notice(p_league, false);
END;
$function$;


-- 4c. My own requests ------------------------------------------------------------------------------------------------
-- Waiting ones, and declined ones that still block asking again (retry_at says when asking opens up).

CREATE OR REPLACE FUNCTION public.list_my_league_requests()
RETURNS TABLE (
  league_id uuid,
  status    text,
  retry_at  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT r.league_id,
         r.status,
         CASE WHEN r.status = 'declined' THEN r.decided_at + interval '7 days' END
  FROM public.league_join_requests r
  WHERE r.user_id = auth.uid()
    AND (r.status = 'pending' OR r.decided_at > now() - interval '7 days');
$function$;


-- 4d. The admin's list ------------------------------------------------------------------------------------------------
-- Public name and photo only. Oldest request first.

CREATE OR REPLACE FUNCTION public.list_league_join_requests(p_league uuid)
RETURNS TABLE (
  user_id      uuid,
  public_name  text,
  avatar_url   text,
  requested_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.leagues l WHERE l.id = p_league AND l.admin_id = v_uid) THEN
    RAISE EXCEPTION 'Only the league admin can see join requests';
  END IF;

  RETURN QUERY
  SELECT r.user_id, COALESCE(p.public_name, 'Player'), p.avatar_url, r.created_at
  FROM public.league_join_requests r
  JOIN public.profiles p ON p.id = r.user_id
  WHERE r.league_id = p_league AND r.status = 'pending'
  ORDER BY r.created_at ASC
  LIMIT 200;
END;
$function$;


-- 4e. Approving -------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.approve_league_join_request(p_league uuid, p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_league  public.leagues%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first';
  END IF;

  SELECT * INTO v_league FROM public.leagues WHERE id = p_league FOR UPDATE;
  IF NOT FOUND OR v_league.admin_id <> v_uid THEN
    RAISE EXCEPTION 'Only the league admin can answer join requests';
  END IF;
  IF v_league.visibility <> 'public' THEN
    RAISE EXCEPTION 'This league is private, so it is not taking requests';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.league_join_requests r
                 WHERE r.league_id = p_league AND r.user_id = p_user AND r.status = 'pending') THEN
    RAISE EXCEPTION 'That request is no longer there';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user;
  IF v_profile.is_banned AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
    RAISE EXCEPTION 'This person cannot join public leagues right now';
  END IF;

  -- The cap is enforced by the league_members trigger ("This league is full"); the new member then clears the request.
  INSERT INTO public.league_members (league_id, user_id, role) VALUES (p_league, p_user, 'member');

  BEGIN
    INSERT INTO public.notifications (user_id, type, title, body, link, reference_id)
    VALUES (p_user, 'league_request_approved', 'You''re in', v_league.name || ' accepted your request to join',
            '/league/' || p_league::text, p_league);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object('league_id', p_league, 'user_id', p_user, 'approved', true);
END;
$function$;


-- 4f. Declining -------------------------------------------------------------------------------------------------------
-- p_block = true also blocks them from this league for good (same list as "Remove and block").

CREATE OR REPLACE FUNCTION public.decline_league_join_request(p_league uuid, p_user uuid, p_block boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_admin uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first';
  END IF;

  SELECT l.admin_id INTO v_admin FROM public.leagues l WHERE l.id = p_league;
  IF v_admin IS NULL OR v_admin <> v_uid THEN
    RAISE EXCEPTION 'Only the league admin can answer join requests';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.league_join_requests r
                 WHERE r.league_id = p_league AND r.user_id = p_user AND r.status = 'pending') THEN
    RAISE EXCEPTION 'That request is no longer there';
  END IF;

  IF COALESCE(p_block, false) THEN
    -- The block clears the request (trigger) and refreshes the admin's notice.
    INSERT INTO public.league_bans (league_id, user_id, banned_by)
    VALUES (p_league, p_user, v_uid)
    ON CONFLICT (league_id, user_id) DO NOTHING;
    DELETE FROM public.league_join_requests WHERE league_id = p_league AND user_id = p_user;
  ELSE
    UPDATE public.league_join_requests
    SET status = 'declined', decided_at = now()
    WHERE league_id = p_league AND user_id = p_user;
  END IF;

  PERFORM public._sync_join_request_notice(p_league, false);
END;
$function$;


-- 5. What a visitor sees: have I asked? What the admin sees: how many are waiting --------------------------------------
-- Same as before plus three fields: my_request ('pending' | 'declined' | null), my_request_retry_at (when a declined
-- person may ask again) and pending_requests (a number for the league admin, null for everyone else).

CREATE OR REPLACE FUNCTION public.get_public_league(p_league uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT jsonb_build_object(
    'id', l.id,
    'name', l.name,
    'member_count', mc.n,
    'member_cap', l.member_cap,
    'is_full', mc.n >= l.member_cap,
    'drafts_played', COALESCE(dc.played, 0),
    'upcoming_drafts', COALESCE(dc.upcoming, 0),
    'admin_name', ap.public_name,
    'created_at', l.created_at,
    'made_public_at', l.made_public_at,
    'is_member', EXISTS (SELECT 1 FROM public.league_members m WHERE m.league_id = l.id AND m.user_id = auth.uid()),
    'blocked_me', EXISTS (SELECT 1 FROM public.league_bans b WHERE b.league_id = l.id AND b.user_id = auth.uid()),
    'my_request', (
      SELECT r.status FROM public.league_join_requests r
      WHERE r.league_id = l.id AND r.user_id = auth.uid()
        AND (r.status = 'pending' OR r.decided_at > now() - interval '7 days')
    ),
    'my_request_retry_at', (
      SELECT r.decided_at + interval '7 days' FROM public.league_join_requests r
      WHERE r.league_id = l.id AND r.user_id = auth.uid()
        AND r.status = 'declined' AND r.decided_at > now() - interval '7 days'
    ),
    'pending_requests', CASE WHEN l.admin_id = auth.uid() THEN (
      SELECT count(*)::integer FROM public.league_join_requests r WHERE r.league_id = l.id AND r.status = 'pending'
    ) END
  )
  FROM public.leagues l
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS n FROM public.league_members m WHERE m.league_id = l.id
  ) mc
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE d.is_complete IS TRUE)::integer AS played,
           count(*) FILTER (WHERE ld.draft_id IS NULL)::integer   AS upcoming
    FROM public.league_drafts ld
    LEFT JOIN public.drafts d ON d.id = ld.draft_id
    WHERE ld.league_id = l.id
  ) dc
  LEFT JOIN public.profiles ap ON ap.id = l.admin_id
  WHERE l.id = p_league AND l.visibility = 'public';
$function$;


-- 6. The one-tap join is gone ------------------------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.join_public_league(uuid);


-- 7. Who can call what --------------------------------------------------------------------------------------------------

-- Internal pieces: nobody on the web calls these directly.
REVOKE ALL ON FUNCTION public._sync_join_request_notice(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._clear_join_request_on_member()          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._clear_join_request_on_ban()             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._clear_join_requests_on_private()        FROM PUBLIC, anon, authenticated;

-- Signed-in people only.
REVOKE ALL ON FUNCTION public.request_to_join_public_league(uuid)                 FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_league_join_request(uuid)                    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_my_league_requests()                           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_league_join_requests(uuid)                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_league_join_request(uuid, uuid)             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.decline_league_join_request(uuid, uuid, boolean)    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_to_join_public_league(uuid)              TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_league_join_request(uuid)                 TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_my_league_requests()                        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_league_join_requests(uuid)                  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_league_join_request(uuid, uuid)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decline_league_join_request(uuid, uuid, boolean) TO authenticated, service_role;

-- Still safe for signed-out visitors (it only returns public leagues; the new fields are empty when signed out).
REVOKE ALL ON FUNCTION public.get_public_league(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_league(uuid) TO anon, authenticated, service_role;
