-- ============================================================
-- PUBLIC LEAGUES, STEP 2 OF 3: WHO STRANGERS SEE, AND HOW (see docs/public-leagues-plan.md)
--
-- THE ONE STEP THAT CHANGES WHAT THE LIVE SITE DOES. Read this before pasting it.
--
-- WHAT THIS DOES
--   1. Rebuilds the two standings views (league_standings, league_season_standings) with the SAME columns, so the
--      production site, which shares this database, keeps working. The differences:
--        * In a PUBLIC league, a member shows by their public name (and photo). A member with no public name shows
--          as "Member" with no photo. Never the profile name, never an email.
--        * A league's rows are only returned for a PUBLIC league, or a league the caller belongs to.
--          THIS CLOSES AN EXISTING LEAK: until now these views listed every league's member ids, real names and
--          photos to anyone, signed-out visitors included, private leagues too.
--   2. get_league_profiles(league): in a public league it returns public names and NO email, to everyone, members
--      included. For a private league it is exactly as before (league mates see name, photo and email).
--   3. league_invites: in a public league, ordinary members can no longer read the pending invites (which contain the
--      invited people's EMAIL ADDRESSES). Only the admin, the person who sent an invite, and the invited person can.
--      Private leagues are untouched. This is a "restrictive" rule, so it holds whatever the existing rules are called.
--
-- Run AFTER 20261214100000_public_leagues_foundation.sql. Safe to run twice.
-- ============================================================


-- 1. Standings: all-time -------------------------------------------------------------------------------------------

DROP VIEW IF EXISTS public.league_standings;

CREATE VIEW public.league_standings AS
WITH draft_scores AS (
  SELECT
    ld.league_id,
    ld.id               AS league_draft_id,
    dpart.user_id,
    COALESCE(SUM(dp.calculated_score), 0) AS raw_score
  FROM public.league_drafts ld
  JOIN public.drafts d
    ON  d.id          = ld.draft_id
    AND d.is_complete = TRUE              -- only completed drafts
  JOIN public.draft_participants dpart
    ON dpart.draft_id = ld.draft_id
  LEFT JOIN public.draft_picks dp
    ON  dp.draft_id    = ld.draft_id
    AND dp.player_name = dpart.participant_name
  WHERE ld.draft_id IS NOT NULL
  GROUP BY ld.league_id, ld.id, dpart.user_id
),
draft_ranks AS (
  SELECT *,
    RANK() OVER (
      PARTITION BY league_draft_id
      ORDER BY raw_score DESC
    ) AS finish_rank
  FROM draft_scores
),
draft_points AS (
  SELECT *,
    CASE finish_rank
      WHEN 1 THEN 10
      WHEN 2 THEN 7
      WHEN 3 THEN 5
      WHEN 4 THEN 3
      WHEN 5 THEN 2
      ELSE        1
    END AS position_points
  FROM draft_ranks
)
SELECT
  lm.league_id,
  lm.user_id,
  CASE WHEN l.visibility = 'public' THEN COALESCE(p.public_name, 'Member') ELSE p.name END AS display_name,
  CASE WHEN l.visibility = 'public' AND p.public_name IS NULL THEN NULL ELSE p.avatar_url END AS photo_url,
  COUNT(DISTINCT dp2.league_draft_id)                    AS draft_count,
  COALESCE(SUM(dp2.position_points), 0)::integer        AS total_score,
  COALESCE(SUM(dp2.raw_score),       0)                 AS raw_score,
  ROW_NUMBER() OVER (
    PARTITION BY lm.league_id
    ORDER BY
      COALESCE(SUM(dp2.position_points), 0) DESC,
      COALESCE(SUM(dp2.raw_score),       0) DESC
  ) AS rank
FROM public.league_members lm
JOIN  public.leagues  l ON l.id = lm.league_id
JOIN  public.profiles p ON p.id = lm.user_id
LEFT JOIN draft_points dp2
  ON  dp2.league_id = lm.league_id
  AND dp2.user_id   = lm.user_id
WHERE l.visibility = 'public' OR public.is_league_member(lm.league_id)
GROUP BY lm.league_id, lm.user_id, l.visibility, p.name, p.public_name, p.avatar_url;


-- 2. Standings: by quarter -----------------------------------------------------------------------------------------

DROP VIEW IF EXISTS public.league_season_standings;

CREATE VIEW public.league_season_standings AS
WITH draft_scores AS (
  SELECT
    ld.league_id,
    EXTRACT(YEAR    FROM COALESCE(ld.scheduled_at, d.created_at))::int AS season_year,
    EXTRACT(QUARTER FROM COALESCE(ld.scheduled_at, d.created_at))::int AS season_quarter,
    ld.id               AS league_draft_id,
    dpart.user_id,
    COALESCE(SUM(dp.calculated_score), 0) AS raw_score
  FROM public.league_drafts ld
  JOIN public.drafts d
    ON  d.id          = ld.draft_id
    AND d.is_complete = TRUE              -- only completed drafts
  JOIN public.draft_participants dpart
    ON dpart.draft_id = ld.draft_id
  LEFT JOIN public.draft_picks dp
    ON  dp.draft_id    = ld.draft_id
    AND dp.player_name = dpart.participant_name
  WHERE ld.draft_id IS NOT NULL
  GROUP BY ld.league_id, season_year, season_quarter, ld.id, dpart.user_id
),
draft_ranks AS (
  SELECT *,
    RANK() OVER (
      PARTITION BY league_draft_id
      ORDER BY raw_score DESC
    ) AS finish_rank
  FROM draft_scores
),
draft_points AS (
  SELECT *,
    CASE finish_rank
      WHEN 1 THEN 10
      WHEN 2 THEN 7
      WHEN 3 THEN 5
      WHEN 4 THEN 3
      WHEN 5 THEN 2
      ELSE        1
    END AS position_points
  FROM draft_ranks
)
SELECT
  lm.league_id,
  dp2.season_year,
  dp2.season_quarter,
  lm.user_id,
  CASE WHEN l.visibility = 'public' THEN COALESCE(p.public_name, 'Member') ELSE p.name END AS display_name,
  CASE WHEN l.visibility = 'public' AND p.public_name IS NULL THEN NULL ELSE p.avatar_url END AS photo_url,
  COUNT(DISTINCT dp2.league_draft_id)                    AS draft_count,
  COALESCE(SUM(dp2.position_points), 0)::integer        AS total_score,
  COALESCE(SUM(dp2.raw_score),       0)                 AS raw_score,
  ROW_NUMBER() OVER (
    PARTITION BY lm.league_id, dp2.season_year, dp2.season_quarter
    ORDER BY
      COALESCE(SUM(dp2.position_points), 0) DESC,
      COALESCE(SUM(dp2.raw_score),       0) DESC
  ) AS rank
FROM public.league_members lm
JOIN  public.leagues  l ON l.id = lm.league_id
JOIN  public.profiles p ON p.id = lm.user_id
JOIN  draft_points dp2
  ON  dp2.league_id = lm.league_id
  AND dp2.user_id   = lm.user_id
WHERE l.visibility = 'public' OR public.is_league_member(lm.league_id)
GROUP BY lm.league_id, dp2.season_year, dp2.season_quarter, lm.user_id, l.visibility, p.name, p.public_name, p.avatar_url;

GRANT SELECT ON public.league_standings        TO authenticated, anon;
GRANT SELECT ON public.league_season_standings TO authenticated, anon;


-- 3. People in a league ----------------------------------------------------------------------------------------------
-- Same columns and same callers as before (signed-in people only). A PUBLIC league: public names, no emails, ever.

CREATE OR REPLACE FUNCTION public.get_league_profiles(p_league_id uuid)
RETURNS TABLE (user_id uuid, name text, avatar_url text, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT p.id,
         CASE WHEN pub.is_public THEN COALESCE(p.public_name, 'Member') ELSE p.name END,
         CASE WHEN pub.is_public AND p.public_name IS NULL THEN NULL ELSE p.avatar_url END,
         -- Only current members' emails, and only in a private league. Someone who has left is a name and a picture
         -- on their old messages.
         CASE WHEN pub.is_public THEN NULL
              WHEN m.user_id IS NOT NULL THEN p.email END
  FROM (SELECT public._league_is_public(p_league_id) AS is_public) pub
  CROSS JOIN public.profiles p
  LEFT JOIN public.league_members m
         ON m.user_id = p.id AND m.league_id = p_league_id
  WHERE auth.uid() IS NOT NULL
    AND (pub.is_public OR public.is_league_member(p_league_id))
    AND (
      m.user_id IS NOT NULL
      OR (
        public.is_league_member(p_league_id)
        AND EXISTS (
          SELECT 1 FROM public.league_messages lm
          WHERE lm.league_id = p_league_id AND lm.user_id = p.id
        )
      )
    );
$function$;

REVOKE ALL ON FUNCTION public.get_league_profiles(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_league_profiles(uuid) TO authenticated, service_role;


-- 4. Invites in a public league are not for every member to read ----------------------------------------------------
-- (They hold the email address of everyone who was invited.)
-- The admin test is a function on purpose: a plain lookup on the leagues table here would loop with the existing
-- "Invited users can preview the league" rule on leagues, which itself looks at league_invites.

DROP POLICY IF EXISTS "Public league invites are for the admin and those involved" ON public.league_invites;
CREATE POLICY "Public league invites are for the admin and those involved"
  ON public.league_invites
  AS RESTRICTIVE
  FOR SELECT
  TO anon, authenticated
  USING (
    NOT public._league_is_public(league_id)
    OR invited_by = auth.uid()
    OR invited_user_id = auth.uid()
    OR invited_email = (SELECT p.email FROM public.profiles p WHERE p.id = auth.uid())
    OR public._is_league_admin(league_id)
  );
