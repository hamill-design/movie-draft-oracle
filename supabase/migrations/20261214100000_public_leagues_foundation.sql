-- ============================================================
-- PUBLIC LEAGUES, STEP 1 OF 3: THE FOUNDATION (see docs/public-leagues-plan.md)
--
-- WHAT THIS DOES
--   Lets a league's admin make their league PUBLIC, so strangers can find it, read it and join it with one tap.
--   Every league stays PRIVATE until its admin flips the switch. This step only ADDS things; the two steps after it
--   (20261214110000 and 20261214120000) change what strangers can see and what members can do in a public league.
--   Run all three, in order, before the screens that use them go live. Safe to run twice.
--
--   1. leagues.visibility ('private' by default), leagues.member_cap (50) and leagues.made_public_at.
--   2. A guard so those three columns (and a public league's NAME) can only be changed through the functions below.
--      Without it, an admin could flip their own league through the normal table update and skip the name filter.
--   3. league_bans: who was removed and blocked from a public league. No direct access, functions only.
--   4. A read rule so anyone, signed out too, can read a PUBLIC league's row.
--   5. A cap: a public league cannot grow past its member_cap by any route (open join or an invite).
--   6. The functions:
--        set_league_visibility(league, 'private' | 'public')   admin only; name filter; needs a public name; rate limited
--        join_public_league(league)                             the one-tap join (same checks as public play)
--        remove_and_block_league_member(league, user)           admin only; removes and blocks from rejoining
--        get_public_league(league)                              the header numbers, safe for signed-out visitors
--        list_public_leagues(limit)                             the "Public leagues" cards, safe for signed-out visitors
--        get_public_league_drafts(league)                       upcoming and finished drafts for people who are not members
--
-- NEEDS: the public play migrations (20261105100000: public names, _assert_public_play, _rate_limit, _name_problem).
-- Reporting a league needs no new function: the screen calls the existing report_player() against the admin.
-- ============================================================


-- 1. The new columns -----------------------------------------------------------------------------------------------

ALTER TABLE public.leagues
  ADD COLUMN IF NOT EXISTS visibility     text        NOT NULL DEFAULT 'private',
  ADD COLUMN IF NOT EXISTS member_cap     integer     NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS made_public_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leagues_visibility_check' AND conrelid = 'public.leagues'::regclass) THEN
    ALTER TABLE public.leagues ADD CONSTRAINT leagues_visibility_check CHECK (visibility IN ('private', 'public'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leagues_member_cap_check' AND conrelid = 'public.leagues'::regclass) THEN
    ALTER TABLE public.leagues ADD CONSTRAINT leagues_member_cap_check CHECK (member_cap BETWEEN 2 AND 500);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_leagues_public ON public.leagues (made_public_at DESC) WHERE visibility = 'public';


-- 2. Small helpers -------------------------------------------------------------------------------------------------

-- Is this league public? Safe for everyone to ask (a public league is public).
CREATE OR REPLACE FUNCTION public._league_is_public(p_league uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT COALESCE((SELECT l.visibility = 'public' FROM public.leagues l WHERE l.id = p_league), false);
$function$;

-- Is the caller this league's admin? A function (not a lookup on the leagues table) so the row-level rules that use it
-- cannot loop back through the leagues rules: those already look at league_invites.
CREATE OR REPLACE FUNCTION public._is_league_admin(p_league uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.leagues l WHERE l.id = p_league AND l.admin_id = auth.uid());
$function$;

-- The league-name word filter, for the guard below (the real filter, _name_problem, is closed to signed-in users
-- because it can be asked about anyone's email; this one only ever asks about the caller).
CREATE OR REPLACE FUNCTION public._league_name_problem(p_name text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT public._name_problem(p_name, auth.uid());
$function$;


-- 3. The guard: who may change visibility, the cap, made_public_at, and a public league's name -----------------------
--
-- It is a SECURITY INVOKER trigger on purpose. Its test is "who is running this statement":
--   * a signed-in or signed-out visitor going through the table (current_user = authenticated / anon)  -> checked
--   * the functions below, the SQL Editor and the service role (any other current_user)                 -> allowed
CREATE OR REPLACE FUNCTION public._guard_league_public_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $function$
DECLARE
  v_problem text;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- A new league is always private with the normal cap; making it public is a separate, checked step.
    NEW.visibility := 'private';
    NEW.member_cap := 50;
    NEW.made_public_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.visibility IS DISTINCT FROM OLD.visibility
     OR NEW.member_cap IS DISTINCT FROM OLD.member_cap
     OR NEW.made_public_at IS DISTINCT FROM OLD.made_public_at THEN
    RAISE EXCEPTION 'Use the league settings to change who can join this league';
  END IF;

  -- Renaming a PUBLIC league goes through the same word filter as making it public.
  IF NEW.visibility = 'public' AND NEW.name IS DISTINCT FROM OLD.name THEN
    v_problem := public._league_name_problem(NEW.name);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION 'Choose a different league name. %', v_problem;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_league_public_columns ON public.leagues;
CREATE TRIGGER trg_guard_league_public_columns
  BEFORE INSERT OR UPDATE ON public.leagues
  FOR EACH ROW EXECUTE FUNCTION public._guard_league_public_columns();


-- 4. Who was removed and blocked ------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.league_bans (
  league_id  uuid NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  banned_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, user_id)
);
-- RLS on with no rules, and no table access for the web roles: only the functions here (and the service role) read it.
ALTER TABLE public.league_bans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.league_bans FROM PUBLIC, anon, authenticated;


-- 5. Anyone can read a PUBLIC league's row --------------------------------------------------------------------------

DROP POLICY IF EXISTS "Anyone can view public leagues" ON public.leagues;
CREATE POLICY "Anyone can view public leagues"
  ON public.leagues
  FOR SELECT
  TO anon, authenticated
  USING (visibility = 'public');


-- 6. The cap: a public league never grows past member_cap, however someone gets in (open join OR an invite) ---------
--
-- Private leagues have no cap (as today). Someone who is already a member and accepts another invite is not
-- "joining" again, so they pass.
CREATE OR REPLACE FUNCTION public._enforce_league_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_visibility text;
  v_cap        integer;
  v_count      integer;
BEGIN
  -- Lock the league row so two people joining at the same moment cannot both take the last place.
  SELECT l.visibility, l.member_cap INTO v_visibility, v_cap
  FROM public.leagues l
  WHERE l.id = NEW.league_id
  FOR UPDATE;

  IF v_visibility = 'public' THEN
    IF EXISTS (SELECT 1 FROM public.league_members m WHERE m.league_id = NEW.league_id AND m.user_id = NEW.user_id) THEN
      RETURN NEW;
    END IF;
    SELECT count(*) INTO v_count FROM public.league_members m WHERE m.league_id = NEW.league_id;
    IF v_count >= v_cap THEN
      RAISE EXCEPTION 'This league is full';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_league_cap ON public.league_members;
CREATE TRIGGER trg_enforce_league_cap
  BEFORE INSERT ON public.league_members
  FOR EACH ROW EXECUTE FUNCTION public._enforce_league_cap();


-- 7. Making a league public or private ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_league_visibility(p_league uuid, p_visibility text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_league  public.leagues%ROWTYPE;
  v_problem text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first';
  END IF;
  IF p_visibility IS NULL OR p_visibility NOT IN ('private', 'public') THEN
    RAISE EXCEPTION 'Choose private or public';
  END IF;

  SELECT * INTO v_league FROM public.leagues WHERE id = p_league FOR UPDATE;
  IF NOT FOUND OR v_league.admin_id <> v_uid THEN
    RAISE EXCEPTION 'Only the league admin can change who can join this league';
  END IF;

  IF v_league.visibility <> p_visibility THEN
    IF p_visibility = 'public' THEN
      -- Signed in, public play open, not suspended, and the admin has chosen a public name.
      PERFORM public._assert_public_play(true);
      v_problem := public._name_problem(v_league.name, v_uid);
      IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION 'Rename the league before making it public. %', v_problem;
      END IF;
    END IF;

    PERFORM public._rate_limit(v_uid, 'league_visibility', 5, interval '1 hour',
      'You have changed this a lot. Please try again in an hour.');

    UPDATE public.leagues
    SET visibility = p_visibility,
        made_public_at = CASE WHEN p_visibility = 'public' THEN now() ELSE NULL END,
        updated_at = now()
    WHERE id = p_league;
  END IF;

  RETURN (
    SELECT jsonb_build_object(
      'visibility', l.visibility,
      'made_public_at', l.made_public_at,
      'member_count', (SELECT count(*) FROM public.league_members m WHERE m.league_id = l.id),
      'member_cap', l.member_cap
    )
    FROM public.leagues l WHERE l.id = p_league
  );
END;
$function$;


-- 8. Joining a public league with one tap ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.join_public_league(p_league uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid    uuid;
  v_league public.leagues%ROWTYPE;
  v_count  integer;
BEGIN
  -- Signed in, public play open, not suspended, and a public name chosen.
  v_uid := public._assert_public_play(true);

  -- A private league and a league that does not exist look the same from outside.
  SELECT * INTO v_league FROM public.leagues WHERE id = p_league AND visibility = 'public' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This league is not open to new members';
  END IF;

  IF EXISTS (SELECT 1 FROM public.league_members m WHERE m.league_id = p_league AND m.user_id = v_uid) THEN
    RETURN jsonb_build_object('league_id', p_league, 'joined', false, 'already_member', true);
  END IF;

  IF EXISTS (SELECT 1 FROM public.league_bans b WHERE b.league_id = p_league AND b.user_id = v_uid) THEN
    RAISE EXCEPTION 'You cannot join this league';
  END IF;

  SELECT count(*) INTO v_count FROM public.league_members m WHERE m.league_id = p_league;
  IF v_count >= v_league.member_cap THEN
    RAISE EXCEPTION 'This league is full';
  END IF;

  PERFORM public._rate_limit(v_uid, 'league_join', 10, interval '1 day',
    'You have joined a lot of leagues today. Please try again tomorrow.');

  INSERT INTO public.league_members (league_id, user_id, role) VALUES (p_league, v_uid, 'member');

  RETURN jsonb_build_object('league_id', p_league, 'joined', true, 'already_member', false);
END;
$function$;


-- 9. Removing someone and blocking them from coming back ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.remove_and_block_league_member(p_league uuid, p_user uuid)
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
    RAISE EXCEPTION 'Only the league admin can remove and block people';
  END IF;
  IF p_user IS NULL OR p_user = v_uid THEN
    RAISE EXCEPTION 'You cannot remove yourself';
  END IF;

  INSERT INTO public.league_bans (league_id, user_id, banned_by)
  VALUES (p_league, p_user, v_uid)
  ON CONFLICT (league_id, user_id) DO NOTHING;

  DELETE FROM public.league_members WHERE league_id = p_league AND user_id = p_user;
END;
$function$;


-- 10. What strangers can see: the header numbers --------------------------------------------------------------------
-- Returns NULL for a league that is private or does not exist. No emails, no member ids.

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
    'blocked_me', EXISTS (SELECT 1 FROM public.league_bans b WHERE b.league_id = l.id AND b.user_id = auth.uid())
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


-- 11. What strangers can see: the list of public leagues ------------------------------------------------------------
-- Busy leagues first (most recent finished draft, then most members), full leagues last.

CREATE OR REPLACE FUNCTION public.list_public_leagues(p_limit integer DEFAULT 24)
RETURNS TABLE (
  league_id     uuid,
  name          text,
  member_count  integer,
  member_cap    integer,
  drafts_played integer,
  last_draft_at timestamptz,
  is_full       boolean,
  is_member     boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT l.id,
         l.name,
         mc.n,
         l.member_cap,
         COALESCE(dc.played, 0),
         dc.last_at,
         mc.n >= l.member_cap,
         EXISTS (SELECT 1 FROM public.league_members m WHERE m.league_id = l.id AND m.user_id = auth.uid())
  FROM public.leagues l
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS n FROM public.league_members m WHERE m.league_id = l.id
  ) mc
  CROSS JOIN LATERAL (
    SELECT count(*)::integer AS played, max(d.created_at) AS last_at
    FROM public.league_drafts ld
    JOIN public.drafts d ON d.id = ld.draft_id AND d.is_complete IS TRUE
    WHERE ld.league_id = l.id
  ) dc
  WHERE l.visibility = 'public'
  ORDER BY (mc.n >= l.member_cap), dc.last_at DESC NULLS LAST, mc.n DESC, l.made_public_at DESC NULLS LAST
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 24), 100));
$function$;


-- 12. What strangers can see: a public league's drafts --------------------------------------------------------------
-- The draft id is only handed out once the draft is finished (finished drafts are public anyway). The admin's note is
-- not returned. Upcoming first, then in progress, then finished (newest first).

CREATE OR REPLACE FUNCTION public.get_public_league_drafts(p_league uuid)
RETURNS TABLE (
  entry_id     uuid,
  draft_id     uuid,
  status       text,
  draft_type   text,
  theme        text,
  draft_title  text,
  scheduled_at timestamptz,
  added_at     timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT ld.id,
         CASE WHEN d.is_complete IS TRUE THEN d.id END,
         CASE WHEN ld.draft_id IS NULL THEN 'scheduled'
              WHEN d.is_complete IS TRUE THEN 'completed'
              ELSE 'in_progress' END,
         ld.draft_type,
         ld.theme,
         CASE WHEN d.is_complete IS TRUE THEN d.title END,
         ld.scheduled_at,
         ld.added_at
  FROM public.league_drafts ld
  LEFT JOIN public.drafts d ON d.id = ld.draft_id
  WHERE ld.league_id = p_league
    AND public._league_is_public(p_league)
  ORDER BY CASE WHEN ld.draft_id IS NULL THEN 0 WHEN d.is_complete IS TRUE THEN 2 ELSE 1 END,
           COALESCE(ld.scheduled_at, ld.added_at) DESC
  LIMIT 100;
$function$;


-- 13. Who can call what ---------------------------------------------------------------------------------------------

-- Internal pieces: nobody on the web calls these directly.
REVOKE ALL ON FUNCTION public._guard_league_public_columns() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._enforce_league_cap()          FROM PUBLIC, anon, authenticated;

-- Used by the row-level rules and the guard, which run as the caller.
REVOKE ALL ON FUNCTION public._league_is_public(uuid)      FROM PUBLIC;
REVOKE ALL ON FUNCTION public._is_league_admin(uuid)       FROM PUBLIC;
REVOKE ALL ON FUNCTION public._league_name_problem(text)   FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._league_is_public(uuid)    TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._is_league_admin(uuid)     TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._league_name_problem(text) TO authenticated, service_role;

-- Signed-in people only.
REVOKE ALL ON FUNCTION public.set_league_visibility(uuid, text)            FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_public_league(uuid)                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_and_block_league_member(uuid, uuid)   FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_league_visibility(uuid, text)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.join_public_league(uuid)                   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_and_block_league_member(uuid, uuid) TO authenticated, service_role;

-- Safe for signed-out visitors (they only ever return public leagues, no emails and no member ids).
REVOKE ALL ON FUNCTION public.get_public_league(uuid)         FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_public_leagues(integer)    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_league_drafts(uuid)  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_league(uuid)         TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_public_leagues(integer)    TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_league_drafts(uuid)  TO anon, authenticated, service_role;
