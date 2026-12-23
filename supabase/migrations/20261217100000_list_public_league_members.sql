-- ============================================================
-- PUBLIC LEAGUES: LET A VISITOR SEE WHO IS IN THE LEAGUE
--
-- The phone app's league page for someone who is NOT in a public league now has two tabs: Drafts and Members
-- (no Messages). A visitor cannot read the member list directly (the league_members table is members-only),
-- so this adds one question they can ask: "who is in this public league?".
--
-- What it can and can't do:
--   * Public leagues only. A private league answers with nothing.
--   * Public name and picture only (a person with no public name shows as "Member" with no picture, the same
--     rule get_league_profiles uses). Never an email, never a user id.
--   * The admin is listed first, then everyone else in the order they joined. At most 200 people.
--   * Signed-out visitors may ask, like get_public_league and the standings views.
--
-- Safe to run more than once. Nothing existing changes.
-- ============================================================

CREATE OR REPLACE FUNCTION public.list_public_league_members(p_league uuid)
RETURNS TABLE (
  public_name text,
  avatar_url  text,
  is_admin    boolean,
  joined_at   timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT COALESCE(p.public_name, 'Member'),
         CASE WHEN p.public_name IS NULL THEN NULL ELSE p.avatar_url END,
         (l.admin_id = m.user_id),
         m.joined_at
  FROM public.leagues l
  JOIN public.league_members m ON m.league_id = l.id
  JOIN public.profiles p       ON p.id = m.user_id
  WHERE l.id = p_league
    AND l.visibility = 'public'
  ORDER BY (l.admin_id = m.user_id) DESC, m.joined_at ASC
  LIMIT 200;
$function$;

REVOKE ALL ON FUNCTION public.list_public_league_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_league_members(uuid) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
