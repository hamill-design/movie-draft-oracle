-- ============================================================
-- PUBLIC LEAGUES, STEP 3 OF 3: DRAFTS AND CHAT (see docs/public-leagues-plan.md)
--
-- WHAT THIS DOES (private leagues behave EXACTLY as before; every rule below only applies to a PUBLIC league)
--   1. start_league_scheduled_draft, version 9. In a public league:
--        * the admin must have hand-picked the players ("everyone" is not allowed), 2 to 6 of them including the admin;
--        * the draft must be an online one (a local draft cannot score league points for strangers);
--        * everyone seated needs a public name, and they are seated under it: in draft_participants AND in the
--          drafts.participants list, which anyone can read once a draft is finished. Never a profile name or an email.
--      Names are set in a second step after seating, so they hold even if the name trigger on draft_participants
--      overwrites them (the version in the repo's migrations does; the live one was changed outside the migrations).
--   2. Members can no longer add their own draft to a public league (only the admin can). Private leagues unchanged.
--   3. Nobody can post chat messages in a public league. Reading old messages stays members-only.
--
-- 2 and 3 are "restrictive" rules: they are added on top of whatever rules exist, so they hold whatever those are called.
-- Run AFTER 20261214100000 and 20261214110000. Safe to run twice.
-- ============================================================


-- 1. Starting a scheduled league draft ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.start_league_scheduled_draft(p_entry_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_entry             public.league_drafts%ROWTYPE;
  v_draft_id          UUID;
  v_admin_name        TEXT;
  v_categories        TEXT[];
  v_participant_names TEXT[];
  v_drafts_theme      TEXT;
  v_title             TEXT;
  v_public            BOOLEAN;
  v_seats             INTEGER;
  v_without_name      INTEGER;
BEGIN
  -- 1. Load the league_drafts row
  SELECT * INTO v_entry
  FROM public.league_drafts
  WHERE id = p_entry_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'League draft entry not found: %', p_entry_id;
  END IF;

  -- 2. Caller must be league admin
  IF NOT EXISTS (
    SELECT 1 FROM public.league_members
    WHERE league_id = v_entry.league_id
      AND user_id    = auth.uid()
      AND role       = 'admin'
  ) THEN
    RAISE EXCEPTION 'Only a league admin can start a scheduled draft';
  END IF;

  -- 3. Draft must not already be open
  IF v_entry.draft_id IS NOT NULL THEN
    RETURN v_entry.draft_id;
  END IF;

  -- 3b. A PUBLIC league has stricter rules (strangers are in it).
  v_public := public._league_is_public(v_entry.league_id);
  IF v_public THEN
    IF v_entry.player_ids IS NULL OR cardinality(v_entry.player_ids) = 0 THEN
      RAISE EXCEPTION 'In a public league, pick the 2 to 6 players for each draft';
    END IF;
    IF NOT v_entry.is_multiplayer THEN
      RAISE EXCEPTION 'Drafts in a public league are played online';
    END IF;

    -- The admin plus the picked members who are really in the league.
    SELECT count(*), count(*) FILTER (WHERE p.public_name IS NULL)
    INTO v_seats, v_without_name
    FROM public.league_members lm
    LEFT JOIN public.profiles p ON p.id = lm.user_id
    WHERE lm.league_id = v_entry.league_id
      AND (lm.user_id = auth.uid() OR lm.user_id = ANY(v_entry.player_ids));

    IF v_seats < 2 OR v_seats > 6 THEN
      RAISE EXCEPTION 'A draft in a public league needs 2 to 6 players (this one has %)', v_seats;
    END IF;
    IF v_without_name > 0 THEN
      RAISE EXCEPTION 'Everyone in the draft needs a public name first (% of the players have not chosen one yet)', v_without_name;
    END IF;
  END IF;

  -- 4. Resolve admin display name (a public league seats everyone under their public name)
  SELECT COALESCE(p.name, au.email, 'Admin') INTO v_admin_name
  FROM auth.users au
  LEFT JOIN public.profiles p ON p.id = au.id
  WHERE au.id = auth.uid();

  IF v_public THEN
    SELECT p.public_name INTO v_admin_name FROM public.profiles p WHERE p.id = auth.uid();
  END IF;

  -- 5. Build categories
  v_categories := COALESCE(v_entry.categories, ARRAY[]::TEXT[]);

  -- 5a. Normalize draft_type into the theme values LeagueDraftCard (and the
  --     rest of the draft UI) understand: 'people' | 'year' | 'spec-draft'.
  v_drafts_theme := CASE v_entry.draft_type
    WHEN 'filmography' THEN 'people'
    WHEN 'people'      THEN 'people'
    WHEN 'year'        THEN 'year'
    WHEN 'spec-draft'  THEN 'spec-draft'
    ELSE 'people'
  END;

  -- 5b. Title: admin's note, else the scheduled draft's specific theme value
  --     (actor name / year / spec-draft id), else a generic fallback.
  v_title := COALESCE(NULLIF(v_entry.notes, ''), NULLIF(v_entry.theme, ''), 'League Draft');

  -- 5c. Build the participant name list for drafts.participants (NOT NULL).
  --     Same membership rule as the draft_participants inserts below: the
  --     admin, plus either the specifically-selected members (player_ids)
  --     or every league member if none were selected.
  SELECT array_agg(
           CASE WHEN v_public THEN p.public_name ELSE COALESCE(p.name, 'Player') END
           ORDER BY lm.joined_at
         )
  INTO v_participant_names
  FROM public.league_members lm
  LEFT JOIN public.profiles p ON p.id = lm.user_id
  WHERE lm.league_id = v_entry.league_id
    AND (
      lm.user_id = auth.uid()
      OR v_entry.player_ids IS NULL
      OR cardinality(v_entry.player_ids) = 0
      OR lm.user_id = ANY(v_entry.player_ids)
    );

  v_participant_names := COALESCE(v_participant_names, ARRAY[v_admin_name]);

  IF v_entry.is_multiplayer THEN
    -- ── Multiplayer path ──────────────────────────────────────────────────────
    -- 5d. Create the draft row
    INSERT INTO public.drafts (
      user_id, title, theme, option, categories, participants,
      is_multiplayer, created_at
    )
    VALUES (
      auth.uid(),
      v_title,
      v_drafts_theme,
      COALESCE(v_entry.theme, ''),
      v_categories,
      v_participant_names,
      TRUE,
      now()
    )
    RETURNING id INTO v_draft_id;

    -- 5e. Pre-join admin as host — admin is here right now, so 'joined'.
    INSERT INTO public.draft_participants (
      draft_id, user_id, participant_name, status, is_host, is_ai, joined_at
    ) VALUES (
      v_draft_id, auth.uid(), v_admin_name, 'joined', TRUE, FALSE, now()
    );

    -- 5f. Pre-join all selected non-admin members as 'invited' — they can
    --     already navigate straight to /draft/:id (can_access_draft only
    --     checks that a draft_participants row with their user_id exists,
    --     not its status), and load_draft_unified flips them to 'joined'
    --     the first time they actually open the draft.
    --     FIX: use cardinality() instead of array_length() — cardinality returns 0
    --     for empty arrays, whereas array_length returns NULL, which breaks = 0 checks.
    INSERT INTO public.draft_participants (
      draft_id, user_id, participant_name, status, is_host, is_ai, joined_at
    )
    SELECT
      v_draft_id,
      lm.user_id,
      CASE WHEN v_public THEN p.public_name ELSE COALESCE(p.name, 'Player') END,
      'invited',
      FALSE,
      FALSE,
      now()
    FROM public.league_members lm
    LEFT JOIN public.profiles p ON p.id = lm.user_id
    WHERE lm.league_id = v_entry.league_id
      AND lm.user_id  != auth.uid()
      AND (
        -- No specific selection (null or empty array) → invite everyone
        (v_entry.player_ids IS NULL OR cardinality(v_entry.player_ids) = 0)
        OR
        -- Specific selection → only invite listed members
        lm.user_id = ANY(v_entry.player_ids)
      );

    -- 5g. PUBLIC league: set every seat's name to the public name AFTER seating. The name trigger on
    --     draft_participants may have replaced it with the profile name or email during the inserts above. Two steps
    --     (park every name, then set the final one) so two names can never collide on the way.
    IF v_public THEN
      UPDATE public.draft_participants dp
      SET participant_name = 'seat-' || dp.id::text
      WHERE dp.draft_id = v_draft_id AND dp.user_id IS NOT NULL;

      UPDATE public.draft_participants dp
      SET participant_name = p.public_name
      FROM public.profiles p
      WHERE dp.draft_id = v_draft_id AND dp.user_id = p.id;
    END IF;

  ELSE
    -- ── Local / single-player path ────────────────────────────────────────────
    INSERT INTO public.drafts (
      user_id, title, theme, option, categories, participants,
      is_multiplayer, created_at
    )
    VALUES (
      auth.uid(),
      v_title,
      v_drafts_theme,
      COALESCE(v_entry.theme, ''),
      v_categories,
      v_participant_names,
      FALSE,
      now()
    )
    RETURNING id INTO v_draft_id;
  END IF;

  -- 6. Link draft back to the league_drafts row
  UPDATE public.league_drafts
  SET draft_id = v_draft_id
  WHERE id = p_entry_id;

  RETURN v_draft_id;
END;
$$;


-- 2. Only the admin adds or changes drafts in a public league -------------------------------------------------------
-- (Without this a member could attach any draft they own and farm league points. Admin rules are unchanged.)

DROP POLICY IF EXISTS "Only the admin adds drafts to a public league" ON public.league_drafts;
CREATE POLICY "Only the admin adds drafts to a public league"
  ON public.league_drafts
  AS RESTRICTIVE
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    NOT public._league_is_public(league_id)
    OR public._is_league_admin(league_id)
  );

DROP POLICY IF EXISTS "Only the admin changes drafts in a public league" ON public.league_drafts;
CREATE POLICY "Only the admin changes drafts in a public league"
  ON public.league_drafts
  AS RESTRICTIVE
  FOR UPDATE
  TO anon, authenticated
  USING (
    NOT public._league_is_public(league_id)
    OR public._is_league_admin(league_id)
  )
  WITH CHECK (
    NOT public._league_is_public(league_id)
    OR public._is_league_admin(league_id)
  );


-- 3. No chat in a public league --------------------------------------------------------------------------------------

DROP POLICY IF EXISTS "Public leagues have no member chat" ON public.league_messages;
CREATE POLICY "Public leagues have no member chat"
  ON public.league_messages
  AS RESTRICTIVE
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (NOT public._league_is_public(league_id));
