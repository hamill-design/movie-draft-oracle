-- ============================================================
-- Message board in public leagues, for members only, with reporting.
--
-- Until now chat was switched off in public leagues (20261214120000). This turns it on and adds what chat with
-- strangers needs:
--   1. Only people in the league can read or post. Written as "restrictive" rules, so no other rule can widen it.
--   2. Nobody can edit a message (there is no edit button, and editing could move a message into another league).
--   3. In a public league: a suspended player cannot post, and nobody can post more than 20 messages in 10 minutes.
--   4. A member can report a message. It lands on the existing admin Player reports page with the message text.
--   5. Warn or Ban on a message report also removes the message. Dismiss keeps it.
--
-- Needs the public play and public leagues migrations (all live). Safe to run twice.
-- ============================================================

-- 1 + 2. Who can read, post and edit ---------------------------------------------------------------------------------

DROP POLICY IF EXISTS "Public leagues have no member chat" ON public.league_messages;

DROP POLICY IF EXISTS "Only members read league messages" ON public.league_messages;
CREATE POLICY "Only members read league messages"
  ON public.league_messages
  AS RESTRICTIVE
  FOR SELECT
  TO anon, authenticated
  USING (public.is_league_member(league_id));

DROP POLICY IF EXISTS "Only members post league messages" ON public.league_messages;
CREATE POLICY "Only members post league messages"
  ON public.league_messages
  AS RESTRICTIVE
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_league_member(league_id));

DROP POLICY IF EXISTS "League messages cannot be edited" ON public.league_messages;
CREATE POLICY "League messages cannot be edited"
  ON public.league_messages
  AS RESTRICTIVE
  FOR UPDATE
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


-- 3. Checks on every new message --------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._check_league_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN NEW; END IF;  -- the server itself

  IF NEW.parent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.league_messages p WHERE p.id = NEW.parent_id AND p.league_id = NEW.league_id
  ) THEN
    RAISE EXCEPTION 'That post is not there anymore';
  END IF;

  NEW.created_at := now();
  NEW.updated_at := now();

  -- Someone outside the league is turned away by the rules above; nothing to count for them.
  IF public._league_is_public(NEW.league_id) AND public.is_league_member(NEW.league_id) THEN
    IF EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = v_uid AND p.is_banned AND (p.banned_until IS NULL OR p.banned_until > now())
    ) THEN
      RAISE EXCEPTION 'You cannot post while your account is suspended';
    END IF;
    PERFORM public._rate_limit(v_uid, 'league_message', 20, interval '10 minutes',
      'You are posting very quickly. Please wait a few minutes.');
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._check_league_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_check_league_message ON public.league_messages;
CREATE TRIGGER trg_check_league_message
  BEFORE INSERT ON public.league_messages
  FOR EACH ROW EXECUTE FUNCTION public._check_league_message();


-- 4. Reporting a message ----------------------------------------------------------------------------------------------

ALTER TABLE public.player_reports ADD COLUMN IF NOT EXISTS message_id uuid;  -- no link: the report outlives it

CREATE OR REPLACE FUNCTION public.report_league_message(p_message uuid, p_reason text, p_details text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_uid    uuid := auth.uid();
  v_msg    public.league_messages%ROWTYPE;
  v_league text;
  v_note   text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;

  SELECT * INTO v_msg FROM public.league_messages WHERE id = p_message;
  -- A message you may not see and one that does not exist get the same answer.
  IF v_msg.id IS NULL OR NOT public.is_league_member(v_msg.league_id) THEN
    RAISE EXCEPTION 'That message is not there anymore';
  END IF;
  IF v_msg.user_id = v_uid THEN RAISE EXCEPTION 'You cannot report yourself'; END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('abusive_name', 'harassment', 'spam', 'other') THEN
    RAISE EXCEPTION 'Choose a reason for the report';
  END IF;

  IF EXISTS (SELECT 1 FROM public.player_reports r WHERE r.reporter_id = v_uid AND r.message_id = p_message) THEN
    RETURN;  -- already reported
  END IF;

  PERFORM public._rate_limit(v_uid, 'report', 10, interval '1 day',
    'You have sent a lot of reports today. Please try again tomorrow.');

  SELECT l.name INTO v_league FROM public.leagues l WHERE l.id = v_msg.league_id;
  v_note := NULLIF(left(btrim(COALESCE(p_details, '')), 150), '');
  v_note := CASE WHEN v_note IS NULL THEN '' ELSE ' (Reporter added: ' || v_note || ')' END;

  -- The text is copied into the report (which holds 500 characters), so it survives the message being deleted.
  INSERT INTO public.player_reports (reporter_id, reported_id, reason, details, message_id)
  VALUES (
    v_uid,
    v_msg.user_id,
    p_reason,
    left('Message in ' || COALESCE(v_league, 'a league') || ': ' || v_msg.content, 500 - length(v_note)) || v_note,
    p_message
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.report_league_message(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_league_message(uuid, text, text) TO authenticated, service_role;


-- 5. Acting on a report removes the message ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._remove_reported_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF NEW.message_id IS NOT NULL AND NEW.status IN ('warned', 'banned') THEN
    DELETE FROM public.league_messages WHERE id = NEW.message_id;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._remove_reported_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_remove_reported_message ON public.player_reports;
CREATE TRIGGER trg_remove_reported_message
  AFTER UPDATE OF status ON public.player_reports
  FOR EACH ROW EXECUTE FUNCTION public._remove_reported_message();

SELECT 'Public league message board is on. Only members can read or post.' AS result;
