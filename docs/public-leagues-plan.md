# Movie Drafter — Public Leagues Plan

> Living document. Started 2026-12-14. Status: **Phase 1 (database) is LIVE (2026-12-15, post-check matched).
> Phase 2 (website) is built, browser-checked on mocked data, and pushed to Staging 2026-12-15 (commit 6159b4c). The Staging test script (Phase 4) has not been run. Phases 3 and 4 not started.**
> Check boxes off as we go. Items marked **[OPEN]** are small calls with a recommended default in brackets.
> Companion docs: [public-matchmaking-plan.md](public-matchmaking-plan.md) (public play, which this reuses),
> [profile-email-lockdown.md](profile-email-lockdown.md) (must be live first, see Phase 0).

## 1. The goal

Today every league is private: only members can see it, and you get in by invite. This plan lets a league's
admin make their league **public**, so strangers can find it, look at it, and ask to join it with one tap. The admin approves each request (changed 2026-12-15, see section 13).

"Public" has three possible levels. **v1 is levels 1 and 2:**

| Level | What it means | In v1? |
|---|---|---|
| 1. Viewable | Anyone, signed in or not, can open the league page and read standings and drafts. | Yes |
| 2. Joinable | The league is listed in a "Public leagues" browser, and any signed-in player taps Request to Join; the admin approves. | Yes |
| 3. Played | League drafts have open seats that members sign up for. | No (see section 12) |

## 2. Decisions made so far

| Decision | Choice | Date |
|---|---|---|
| Who makes a league public | **Each league's admin chooses**, per league. No site-owner gating. Default for every league is **Private**; every existing league stays private when this ships. A site-curated "Featured league" idea is a later add-on. | 2026-12-14 |
| Scope of v1 | **Levels 1 and 2**: viewable plus joinable. | 2026-12-14 |
| How joining works | **By request: one tap to ask, the admin approves or declines.** Needs an account and a public name (the same rules as public play). Removed or blocked people cannot ask again. Replaces the first decision ("open join, one tap, no approval", 2026-12-14); see section 13. | 2026-12-15 |
| Size | **50 members per public league.** Stored as a number on the league so it can change without a new migration. | 2026-12-14 |
| What strangers see | **Public name and avatar only. Never an email.** Decided on the server, not by the screen. | 2026-12-14 |
| Drafts in a public league | **Only the admin can add or schedule drafts**, and must **hand-pick 2 to 6 players** each time. "Everyone" is not allowed. | 2026-12-14 |
| Chat | **On for members only (changed 2026-12-23).** Members of a public league can read and post; nobody outside can. Members can report a message; Warn or Ban on the report removes it. Public leagues: 20 posts per 10 minutes, suspended players cannot post. No edit, no Block button yet. SQL: `20261223100000_public_league_chat.sql`. | 2026-12-23 |
| Google | **Not indexed**, not in the sitemap (the league page already says `noindex`). Revisit after launch. | 2026-12-14 |
| Going public, then back | Private to Public asks the admin to confirm (members' names and photos become visible). Public to Private hides the league again; nobody is removed. | 2026-12-14 |
| Flipping a league that already has members | **A member with no public name shows as "Member" with a plain avatar** until they open the site (which claims their name from settings, as public play already does). **Members who were in the league before it went public see a "This league is now public" banner on the league page and can leave.** Only 4 of 41 members have a public name today, so "Member" is the common case right after a flip. | 2026-12-14 |

## 3. How leagues work today (what's reused, what's in the way)

Facts checked in the code on 2026-12-14.

- **Private by design.** Only members can read a league, its members, chat and drafts. Joining is through
  `accept_league_invite` / `accept_league_invite_by_token` (meant to be the only way in; the migration that limits
  `league_members` inserts to the league's creator, `20261123140000`, is written but not confirmed live, see Phase 0).
- **`/league` is a marketing page only** ([LeagueHub.tsx](../src/pages/LeagueHub.tsx)). There is no list of leagues.
- **League mates see each other's real name and email** through `get_league_profiles()`
  (`20261123130000_profile_read_functions.sql`; whether the lockdown migrations are live is unchecked, see Phase 0).
  The draft setup adds league mates by email, so this is on purpose. Fine for friends; not for strangers.
- **The standings views are readable by signed-out visitors** (`league_standings`, `league_season_standings`,
  granted to `anon`). They list every league's member ids, real names and avatars, **private leagues included**.
  Public/private has to draw this line anyway, so this plan fixes the leak as a side effect.
- **A scheduled league draft with no hand-picked players seats every member**
  (`start_league_scheduled_draft`, latest `20260611150000`). Nothing caps it. Drafts are built for 2 to 6 players.
- **Any member can attach their own draft to the league** (`league_drafts` rule "Draft owner can add their draft to
  a league they belong to"). With strangers inside, that is a way to farm standings points.
- **Names on drafts come from the profile**, not the public name (`set_participant_name_from_profile` in the
  migrations uses `COALESCE(name, email)`). If that is still how the live database behaves, a member with no profile
  name would show their **email** as their player name, and finished drafts are publicly viewable. Public leagues
  must not allow that (checked in Phase 0).
- **Admin hand-off:** when the admin leaves, the oldest member becomes admin (`trigger_promote_on_admin_leave`).
  In a public league that can be a stranger. Accepted for v1.
- **Mobile** has its own league screens and a copy of the league hook, kept identical to the web one by a test
  ([mobile/hooks/useLeagues.ts](../mobile/hooks/useLeagues.ts), `mobile/app/leagues.tsx`, `mobile/app/league/*`).

**Reused from public play (no new building):** public names and the name filter (`_name_problem`,
`blocked_name_terms`), the "can this person use public play" check (`_assert_public_play`: sign-in, ban, name),
rate limits (`_rate_limit`), reports and the admin reports page (`report_player`, `/admin/reports`), the sign-in
prompt that returns people to what they clicked (`SignInPrompt`), and the open-games card look (`OpenGamesList`).

## 4. The rules, in plain English

1. A league has a **visibility**: Private (default) or Public. Only its admin can change it.
2. Making a league public requires its name to pass the same word filter as player names, and the admin to have a
   public name.
3. **Anyone** (signed out too) can open a public league and read its header, standings and drafts. They cannot see
   chat, member emails, or any private league. Ordinary members of a public league cannot read its pending invites
   either (those hold the invited people's email addresses): only the admin, the sender and the invited person can.
4. **Joining:** a signed-in player with a public name, not banned from public play, not removed from this league,
   while the league is under 50, taps Request to Join; the admin approves and then they are a member. Rate limited.
5. **Names:** in a public league everyone appears by public name and avatar. A member who has no public name shows
   as "Member". Emails are never returned for a public league, to anyone, including other members.
6. **Drafts:** only the admin schedules or attaches drafts. Each needs 2 to 6 hand-picked members (admin included),
   must be an **online** draft (a local one cannot score points for strangers), and everyone picked needs a public
   name. Their names on the draft are public names. The screen should only offer members who have one.
7. **Chat:** members of a public league have the Messages tab; visitors do not, and the database refuses them (changed 2026-12-23, see the decision table).
8. **Removing a member** in a public league also blocks them from asking to join again. The admin can still
   invite anyone: an invite the admin sends to someone they blocked works, and the block stays on record.
9. **Reporting:** the database still supports it (`report_player` against the league's admin, league name in the details), but the
   **Report button was removed from the league page on 2026-12-16** at the user's request. For now there is no in-league way to report a public league.
10. **Private leagues are untouched**, except that signed-out visitors can no longer read their standings.

## 5. Screens to design

Follow [design-rules.md](design-rules.md): Brockmann on every string including loading screens, no emoji, no dashed
outlines, designed dropdowns only, plain text over lucide icons.

| # | Screen | What changes |
|---|---|---|
| 1 | **Create League** ([LeagueCreate.tsx](../src/pages/LeagueCreate.tsx)) | New "Who can join?" choice, **Private / Public**, in the same style as "Open to the public" in draft setup (`OpenGameChoice`). Public shows one line: "Anyone signed in can find it and ask to join. You approve each request. Names and photos show, emails never do." |
| 2 | **League Settings, General tab** ([LeagueSettings.tsx](../src/pages/LeagueSettings.tsx)) | The same switch, a confirmation when going Private to Public, and "12 of 50 members" under it. |
| 3 | **League Settings, members list** | On a public league **Remove** becomes "Remove and block". |
| 4 | **`/league` hub** ([LeagueHub.tsx](../src/pages/LeagueHub.tsx)) | New **Public leagues** section under the intro: cards in the open-games tile style (name, members, drafts played, **Request to Join**). States: loading, empty ("No public leagues yet. Start one."), full, already a member ("Open"), request sent, not accepted, signed out (the button opens the sign-in prompt and returns here). |
| 5 | **League page, non-member** ([LeaguePage.tsx](../src/pages/LeaguePage.tsx)) | Read-only. Header, a **Request to Join** button (becomes "Request Sent" with a Cancel link), tabs **Standings** and **Drafts** only, no admin buttons. Signed out: the sign-in prompt. The Report menu was removed 2026-12-16. |
| 6 | **League page, member of a public league** | A "Public" tag by the name, **Messages tab shown** (members only, since 2026-12-23). Members who joined before the league went public also see a banner: "This league is now public. Your name and photo are visible to everyone. Emails never are." with a **Leave league** button and a dismiss. Dismissal is remembered on that device. The admin and anyone who joined after the flip don't see it. |
| 7 | **Schedule a draft** (settings, Schedule tab) | In a public league the player picker is required (2 to 6) and "all members" is gone. |
| 8 | **Draft setup, "Part of a league"** | For a public league the league is not selectable by members, with the note "Only the league admin can add drafts to a public league." |

The hub list loads after the page (it is not in the prerendered HTML), so the marketing text stays what Google sees.

## 6. Data changes (plain English, then names)

**Migration A: `20261214100000_public_leagues_foundation.sql`** (adds things; changes no existing behaviour)
- `leagues.visibility` (`private` default, `public`), `leagues.member_cap` (default 50) and `leagues.made_public_at`
  (set when the league goes public, cleared when it goes private; the banner shows to members whose `joined_at` is earlier).
- **A guard on the leagues table.** The admin can already update their own league row, so without it they could flip
  `visibility` or the cap through a plain table update and skip the name filter. The guard refuses that for the web
  roles (the functions below, the SQL Editor and the service role are allowed), makes a league created through the
  table always start private with the normal cap, and runs the name filter when a **public** league is renamed.
- `league_bans` table (who was removed and blocked from which league). No access for the web roles, functions only.
- A read rule so **public** league rows can be read by anyone.
- **The cap is a trigger on `league_members`**, not a change to `accept_league_invite*` (those two are not rewritten,
  so nothing live can be reverted by pasting this). It stops a public league growing past `member_cap` by any route,
  lets someone who is already a member re-accept an invite, and leaves private leagues uncapped.
- `set_league_visibility(league, visibility)`: admin only, name filter, public play open and not suspended, admin
  needs a public name, 5 changes an hour. Setting what it already is changes nothing and costs nothing.
- ~~`join_public_league(league)`~~ (the one-tap join, built first) is **removed** by the join-requests migration; see section 13 for
  `request_to_join_public_league` and the admin's answers.
- `remove_and_block_league_member(league, user)`: admin only, not yourself; removes and records the block.
- `get_public_league(league)`: header numbers for anyone (name, members, cap, drafts played, upcoming, admin's public
  name, am I a member, am I blocked). `null` for a private or missing league.
- `list_public_leagues(limit)`: the browser cards, order = not full first, most recent finished draft, most members.
  Safe fields only, callable signed out.
- `get_public_league_drafts(league)`: upcoming, in progress and finished drafts for non-members. The draft id is only
  handed out once the draft is finished; the admin's note is never returned.
- Small helpers: `_league_is_public`, `_is_league_admin` (a function so the rules that use it cannot loop through the
  leagues rules), `_league_name_problem`.
- Reporting a league needs no new function: the screen calls the existing `report_player` with the admin as the person
  reported (reason `abusive_name` or `other`, league name in the details). Tested.

**Migration B: `20261214110000_public_leagues_identity.sql`** (the one that touches live behaviour)
- Rebuild `league_standings` and `league_season_standings` with the **same columns** (so the production site, which
  shares this database, keeps working; a test checks the column lists) but:
  - name = public name for public leagues (fallback "Member", and no photo for those members), profile name for private ones;
  - rows only for **public leagues, or leagues the caller belongs to**. This closes the signed-out listing of private leagues.
- `get_league_profiles`: for a public league return the public name and **no email**, for everyone, members included.
  Private leagues are exactly as before.
- **`league_invites`: a new "restrictive" read rule** so ordinary members of a public league cannot read pending invites
  (they hold email addresses). Found while writing this: the existing rule lets every member read them.

**Migration C: `20261214120000_public_leagues_drafts_chat.sql`**
- `start_league_scheduled_draft` v9: for a public league, refuse unless 2 to 6 hand-picked members (admin included) are
  given, the draft is online, and everyone has a public name; seat them under their **public names** in both
  `draft_participants.participant_name` and the `drafts.participants` list. Names are set again in a second step after
  seating, so they hold with either version of the name trigger (repo or live). Private leagues behave exactly as
  before (a test runs the same scenario on the old and the new function and compares).
- `league_drafts`: a restrictive rule so only the admin can add or change drafts in a public league (members can still
  attach their own in a private league).
- `league_messages`: a restrictive rule so nobody can post in a public league (reading stays members-only).

The three "restrictive" rules (invites, drafts, chat) are added on top of whatever rules exist, so they hold whatever
the live rules are called. That matters because the live policy list has not been checked by name (the repo shows no
UPDATE rule on `league_drafts`, yet the app updates scheduled drafts, so the live list differs from the migrations).

All three are written so they can be pasted into the SQL Editor in order, safe to run twice. Existing leagues
stay private: nothing in them changes until an admin flips the switch.

## 7. Build phases

Sizes are relative: S small, M medium, L large.

### Phase 0: Checks before building (S)
Read-only. Paste this in the Supabase SQL Editor and send me the result. (My attempt to run it from here was blocked,
so none of this is checked yet.)

```sql
select
  (select count(*) from public.leagues)                                         as leagues,
  (select count(*) from public.league_members)                                  as members,
  (select coalesce(max(c),0) from (select count(*) c from public.league_members group by league_id) x) as biggest_league,
  (select count(*) from pg_proc where proname in ('get_league_profiles','get_draft_people','get_my_league_inviters')) as lockdown_functions,
  (select string_agg(policyname, ' | ') from pg_policies where schemaname='public' and tablename='profiles' and cmd='SELECT') as profile_select_rules,
  (select string_agg(policyname, ' | ') from pg_policies where schemaname='public' and tablename='league_members' and cmd='INSERT') as member_insert_rules;
```

**Results, read 2026-12-14 (pasted by Robert):** 23 leagues, 41 members, biggest league 8, 3 lockdown functions,
profile read rules "Users can view their own profile" + "Authenticated users can view any profile", league member
insert rule "League creators can add themselves as first member".

- [~] **Email lockdown: steps 1 and 2 are live, step 3 is NOT.** The three safe functions exist (step 1) and the
  creator-only league insert rule is in place (step 2). But "Authenticated users can view any profile" is still on the
  profiles table, so every signed-in user can still read every profile row, emails included (this is true today for
  public play too). **Step 3 (`20261123150000_profiles_read_own_row_only.sql`) is a launch gate for public leagues**:
  my "never an email" promise is only as strong as that table. Code check on 2026-12-14: `main` already reads other
  people's profiles only through the safe functions (league hooks, draft room), and its remaining direct reads of
  `profiles` are the person's own row, the switched-off display-name search in `LeagueSettings.tsx`, and edge
  functions (service key). So step 3 only waits on confirming the production deploy has that code (open a league page
  and a draft room on the live site), then pasting it.
- [x] **Scale.** Tiny: 23 leagues, 41 members, biggest 8. The 50 cap is generous. One league is over 6 members, so it
  is the only one that could hit the "everyone" seating gap.
- [ ] **Nothing else reads the standings views signed out.** Code search says only the league pages do; confirm in a browser signed out.
- [x] **Names on drafts (second query, 2026-12-14).** Every one of the 41 league members has a profile name, so
  the old email fallback never fires for league seating. The **live** name trigger (`set_participant_name_from_profile`,
  text pasted from the live database) only fills a name when none is given, so the explicit **public names** that
  migration C passes are kept. **Drift warning:** the newest version of that function inside the repo's migrations
  (`20250730205301`) is the older one that overwrites the name with the profile name or email, so the repo and the
  live database disagree; the live version was changed outside the migrations. The tests must use the live text, and
  migration C should still set names itself in a second step after seating (as `_seat_human` does for public tables)
  rather than rely on the trigger. **But 24
  `draft_participants` rows have an email-looking name.** This already exists, is not caused by public leagues, and
  public leagues add none (no email invites, public names only), so it is **not a blocker**. It is a separate clean-up.
  **Size, read 2026-12-14 (Query A + B pasted by the user):** of the 24 seats, 20 are guests, 4 have accounts, 0 are
  unclaimed invites; 9 are on finished drafts (2 of those shared), 15 on unfinished drafts, none on a league draft.
  What strangers can already read today on finished drafts: 70 pick rows showing an email-looking name across 9
  drafts, 8 drafts with an email in the turn order, and **28 drafts with real emails in the `participants` invite
  list**. **Live rules:** `draft_participants` has the old "Users can view all participants" rule (`true`, everyone
  including signed-out), so every seat on every draft (even a private, unfinished one) is readable by anyone;
  `drafts` and `draft_picks` are open for finished drafts; `anon` has SELECT on all three tables. Consequence for this
  plan: league draft seats are readable by anyone already, which is why migration C must seat public leagues under
  public names only. The fix is its own task, not built.
- [x] **Public names.** Only **4 of 41** members have a public name yet, so "Member" would be the common case right
  after a league is flipped to public. See the new open item in section 10.

### Phase 1: Database and tests (M)
- [x] Migration A, B, C as in section 6 (written 2026-12-14, **not yet pasted into the live database**).
- [x] `supabase/tests/publicLeagues.test.mjs` (73 tests, all passing) on the same harness as `profileLockdown.test.mjs` (a copy of the live
  league tables, rules and grants), with the "before" problem shown, then gone. Cover: private default; only the admin
  can flip it; name filter on publishing; join works, refuses signed-out / no public name / public-play banned /
  already a member / blocked / over 50 / rate limit; remove-and-block then rejoin refused; signed-out can list and read
  public leagues only; signed-out can no longer read a private league's standings; no email ever returned for a public
  league (members or not); public names in standings, "Member" fallback; `made_public_at` set on going public (and cleared on going private); draft scheduling needs 2 to 6 members and uses
  public names; a member cannot attach a draft or post chat in a public league; private leagues unchanged (invite
  join, members' emails still returned, chat, "everyone" seating).
- [x] Break each migration on purpose (mutation checks) to confirm the tests notice: 15 breaks (guard, cap, the three
  restrictive rules, grants, open ban list, views, `get_league_profiles`, list, join, old start function, skipped rename), every one caught.
  Run one with `MUTATE_LEAGUES_SQL="..." node --test publicLeagues.test.mjs`.
- [x] League fixture and loaders added to `helpers.mjs` (`loadLeagueFixture`, `loadPublicLeagues`). Whole suite: 699 of 701 pass;
  the 2 failures are older and not from this work (`profileLockdown.test.mjs` source checks: mobile files `account.tsx`,
  `DraftSetupFlow.tsx`, `useMyProfile.ts` read the profiles table and are not on its list, and the website and mobile
  `useLeagues.ts` copies differ by `uniqueChannel`). Both need fixing before step 3 of the lockdown and before Phase 3.
- [x] A real bug caught by the tests: the new invites rule and the existing "Invited users can preview the league" rule
  on `leagues` looped into each other ("infinite recursion detected in policy"), which would have broken the leagues
  table live. Fixed with `_is_league_admin()`.

### Phase 2: Website (L) — built 2026-12-15, pushed to Staging
- [x] `src/hooks/useLeagues.ts`: `usePublicLeagues`, `usePublicLeague`, `usePublicLeagueDrafts`, `joinPublicLeague`, `setLeagueVisibility`,
  `removeAndBlockMember`; `League` gets `visibility`, `member_cap`, `made_public_at`. New `src/hooks/useJoinPublicLeague.tsx` (sign-in / public-name / join in one place).
- [x] Screens 1 to 8 in section 5: hub "Public leagues" list (`PublicLeaguesSection`), Create League "Who can join?", settings "Who can join"
  (`LeagueVisibilityCard`, confirm both ways, DB refusal shown inline), stranger view of a league, Report menu (`ReportLeagueButton`, removed 2026-12-16),
  "Remove and block", schedule picker for public leagues (2 to 6 players, online only, members with no public name disabled), draft setup exclusion.
- [x] `LeaguePage`: signed-out / non-member read-only mode with Join (disabled and explained when full or blocked).
- [x] Messages tab hidden for public leagues; "Start New Draft" panel hidden for public leagues (the admin schedules from settings).
- [x] "This league is now public" notice (screen 6) with Leave league; dismissal saved per league on the device.
- [x] `useLeagueSetup` / `useDraftLeague`: public leagues excluded, with a note in draft setup. (`InviteSeatDialog` needed no change: it only lists the people the setup gives it.)
- [x] Not changed on purpose: `sitemap.xml`, `prerender.mjs`, breadcrumbs. League pages already carry `noindex` (both Helmet blocks in `LeaguePage`); the hub list is skipped when `navigator.webdriver` so the prerender snapshot never contains it.
- [x] Copy change on `/league` (indexed marketing page): "Leagues are invite-only" became "invite-only by default ... an admin can also make a league public".
- [x] Browser-checked 2026-12-15 on mocked data (Supabase answers stubbed, nothing written live): hub list incl. full / joined / long-name cards, stranger view
  (standings, drafts upcoming / in progress / completed), join error toast, blocked state, member notice and Leave dialog, settings switch both ways incl. the DB
  refusal message, schedule picker, invite note, Remove and block, Create League public flow (create, then set public, then land on the league), phone width (no sideways scroll).
  **Not checked:** the signed-out Join click (it would mean signing the user out); it is the plain `ask({ reason: 'league' })` path public play already uses.
- [x] Mirrored into `mobile/hooks/useLeagues.ts`; the identical-copy test now ignores the phone's `uniqueChannel(...)` wrapper and passes. Full suite: 700 of 701 pass; the one failure
  ("only the known own-row files touch the profiles table", three mobile files) was already failing before this work.
- Known choices: "has no public name" is detected by the display name `Member` (the database still enforces it); joining reloads the page, like accepting an invite;
  in-progress drafts hide their id from strangers.

### Phase 3: Mobile app (M)
- [ ] Mirror the hook changes (the identical-copy test must stay green).
- [ ] `mobile/app/leagues.tsx`: Public leagues section. `mobile/app/league/create.tsx`: Private / Public.
  `mobile/app/league/[leagueId].tsx`: read-only view, Join, no Messages tab, the "now public" banner. Branded notices only (`showAlert`).
- [ ] Phone UI is React Native TSX, shared by iOS and Android.
- [ ] Mobile work is still uncommitted on Staging and must stay out of any commit that isn't about it.

### Phase 4: Rollout (S)
Production shares this database, so order matters.
- [ ] Phase 0 clear, and the email lockdown fully live (**step 3 still to do**: confirm production has the new code, then paste `20261123150000_profiles_read_own_row_only.sql`). This can happen any time before launch; it does not block building.
- [x] **Migrations A, B and C applied live 2026-12-15** (one combined paste; confirmation row returned). **Post-check matched 2026-12-15:** all 23 leagues `private`; 5 new rules (4 restrictive + "Anyone can view public leagues"); both new triggers present; standings views have the same columns as before.
- [x] Before pasting, run the **pre-check** (read-only, below) and send the result: it confirms the live rule names. **Done 2026-12-15: matches.** All 22 live league rules have the repo names and shapes the tests use (no UPDATE rule on `league_drafts` live either); the three live triggers are exactly the ones assumed; live `accept_league_invite`, `accept_league_invite_by_token` and `start_league_scheduled_draft` are identical to the repo copies (v8, only pg's re-formatting differs); `leagues` has none of the new columns yet. Not covered by the pre-check: the live standings views and `get_league_profiles` (the post-check shows their columns after B).
- [ ] Paste migration A, then B, then C. After B, open a private league you belong to on the live site (production code) and check standings and members still show.
- [ ] Push to **Staging** and run the test script below.
- [ ] Put it on `main` by cherry-picking only these commits in a temporary worktree (never merge Staging, never stash).
- [ ] Update `docs/public-play-setup.md` with the three migrations and the test script.

**Pre-check (read-only; paste in the SQL Editor and send me the result before pasting the migrations).** It lists the
live rules and triggers on the league tables by their real names, and the live text of the two invite functions and the
draft-start function (migration C replaces the last one, so it must match what the repo thinks it is):

```sql
select 'rule' as what, tablename::text || ' / ' || policyname::text as name, cmd::text as command,
       permissive::text as kind, roles::text as who, coalesce(qual, '') || ' || ' || coalesce(with_check, '') as definition
from pg_policies
where schemaname = 'public'
  and tablename in ('leagues', 'league_members', 'league_drafts', 'league_messages', 'league_invites')
union all
select 'trigger', c.relname::text || ' / ' || t.tgname::text, null, null, null, pg_get_triggerdef(t.oid)
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and not t.tgisinternal
  and c.relname in ('leagues', 'league_members', 'league_drafts', 'league_messages', 'league_invites')
union all
select 'function', p.proname::text, null, null, null, pg_get_functiondef(p.oid)
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('accept_league_invite', 'accept_league_invite_by_token', 'start_league_scheduled_draft')
union all
select 'column', column_name::text, data_type::text, null, null, 'leagues'
from information_schema.columns
where table_schema = 'public' and table_name = 'leagues'
order by 1, 2;
```

**After pasting A, B and C** (read-only): every league should still be private, and the views should keep their columns.

```sql
select visibility, count(*) from public.leagues group by 1;
select table_name, string_agg(column_name, ', ' order by ordinal_position) as columns
from information_schema.columns
where table_schema = 'public' and table_name in ('league_standings', 'league_season_standings')
group by 1;
```
Then open a private league you belong to on the live site: standings, members and the invite screens should look the
same as before.

**Test script (two accounts, A and B, plus a signed-out window):**
1. A creates a league with **Public** chosen; it appears in the hub's Public leagues list.
2. Signed out, open the league link: standings and drafts show, no chat, no emails; Request to Join asks to sign in and returns to the league.
3. B taps Request to Join (button becomes "Request Sent"); A gets a bell notice and sees B in Settings > Join Requests; A approves; B appears by public name and avatar in the standings and A's settings show "2 of 50"; B gets a "You're in" notice.
4. A schedules a draft: the player picker is required; pick B and A; start it; names on the draft are public names.
5. B tries to attach their own draft to the league: refused. B tries to post chat: Messages tab is gone.
6. A removes and blocks B; B can no longer ask to join and sees why. Also: a second account C asks, A declines, C sees "Not Accepted" with a date a week away; a third D is "Decline and block"-ed.
7. A flips the league to Private: the hub no longer lists it and a signed-out visitor gets "League not found".
8. (Report button removed 2026-12-16, so this step is skipped.) ~~B reports a different public league: it shows on `/admin/reports`.~~
9. Open an existing private league as a member: nothing has changed (emails in the invite screens, chat, scheduling).

**Staging test run 2026-12-15** (on localhost: same pushed code, same live database; the Staging site address is not in the docs). Test league: "Staging Test League",
id `7c9df48a-9fa1-48db-bc7b-e3eaaeb2fa45`, admin = the user's account (A). Results so far:
- Step 1 PASS: created as Public, shows "Public league", no Messages tab, listed in the hub's Public leagues list.
- Step 2 PASS: signed out (127.0.0.1 origin, no session) the page shows standings and drafts, "Run by <public name>", no Messages tab; Join opens "Sign in to join this league".
  Read as the anonymous role straight from the database: list / get / drafts / standings answer; `league_members`, `league_messages`, `league_invites` come back empty; `get_league_profiles` is denied; an unknown id gives null. Not yet checked: that signing in brings the visitor back to the league.
- Step 9 PASS: the user's private leagues ("The Master") still show Messages, Start New Draft, Schedule (Local / Multiplayer, Deselect all), plain "Remove", no public label or notice.
- Steps 3 to 8: waiting for a second account (B) signed in on the signed-out window. **Re-written 2026-12-15 for join requests** (steps 3 and 6 above): run them after the join-requests SQL is live.
- Note: "Brooklyn Draft League" (also admin = the user) was made public 2026-12-15 16:12 UTC, before this run; leave it.

## 8. Safety checklist (a launch gate)

- [x] No email ever returned for a public league, to anyone (tested: every function and view, as signed-out, stranger and member).
- [x] League names pass the word filter at the moment of going public, and when a public league is renamed (tested).
- [x] Report path works through `report_player` and lands on the admin list (tested). The Report menu was on the league page in Phase 2 and removed 2026-12-16 (user's call), so there is no screen for it right now.
- [x] Removed people cannot rejoin; public-play bans apply (tested).
- [x] Rate limits on asking to join (10 a day, 100 waiting per league) and on flipping visibility (5 an hour) (tested).
- [x] No chat (tested). No indexing and no sitemap entry (league pages are `noindex`).
- [x] Private leagues' standings are no longer readable signed out (tested).

## 9. Risks

- **Shared database.** Migration B changes views and a function that the live production site reads. The columns are
  unchanged, so it should be invisible, but it's the first thing to check after pasting.
- **Spam leagues.** Anyone can now publish a league name. Mitigations: word filter, report button (removed 2026-12-16), admin reports
  page, and leagues don't appear in search engines. **[OPEN]** a limit on how many leagues one account can create
  [recommend 5 per day; today there is none].
- **Points farming with extra accounts.** Mitigated by admin-only drafts with hand-picked players. Public play's
  win-farming and idle-account guards are not in league scoring; revisit if leagues grow.
- **Stranger becomes admin** when the admin leaves (oldest member). Accepted for v1.
- **Standings views get slower** as leagues grow: they compute every league's points and then filter. Already true
  today; watch it.
- **Members who never chose a public name** show as "Member" (37 of 41 members today). The name is claimed
  automatically from their settings name the next time they open the site while public play is open, so active
  members fill in on their own; see the "Flipping a league that already has members" decision in section 2.

## 10. Still open (small items; recommended default in brackets)

- **[OPEN]** Private leagues bigger than 6 have the same "everyone" seating gap (one existing league has 8 members). [Leave it; separate small fix after v1.]
- **[OPEN]** Should the admin be able to change the 50 cap? [Fixed at 50 for v1; the column is ready, changed by SQL.]
- **[OPEN]** A limit on how many leagues one account can create [recommend 5 a day; not built, it would also limit private leagues].
- **Settled while building:** list order = not full, most recent finished draft, most members. No "Public" tag on private
  screens. Rate limits 10 joins a day and 5 visibility changes an hour. Public-league drafts must be online and need
  public names. An admin's invite overrides a block.

## 11. Test files and files touched

- New: `supabase/tests/publicLeagues.test.mjs`, the four migrations (`20261214100000`, `20261214110000`, `20261214120000`, `20261215100000` join requests), this doc.
- Changed (web): `useLeagues.ts`, `LeagueCreate.tsx`, `LeagueSettings.tsx`, `LeagueHub.tsx`, `LeaguePage.tsx`,
  `LeagueMessageBoard.tsx`, `LeagueSetupSection.tsx`, `useLeagueSetup.ts`, `InviteSeatDialog.tsx`, `useDraftLeague.ts`.
- Changed (mobile): `mobile/hooks/useLeagues.ts`, `mobile/app/leagues.tsx`, `mobile/app/league/create.tsx`,
  `mobile/app/league/[leagueId].tsx`, `mobile/components/league/LeagueMessageBoard.tsx`.
- Changed (tests): `supabase/tests/helpers.mjs`.

## 12. Not in v1

- Chat in public leagues, with reporting on messages.
- Admin-adjustable member cap. (Request-to-join was added 2026-12-15, section 13.)
- Level 3: league drafts with open seats members sign up for (reuse the public-table machinery).
- Google indexing, share-link previews (like the final-scores previews), sitemap entries.
- Featured / official leagues curated by the site owner, search and filters on the hub.
- "Someone joined your league" notifications.
- Win-farming guards for league scoring.

## 13. Join requests (added 2026-12-15)

The user did not want public leagues "completely open like Quick Play": joining is now **by request**, and the league
admin decides. Built the same day, one tap for the visitor.

**What people see**
- Visitor: **Request to Join** (league page and hub card). After tapping: a toast, the button reads **Request Sent**, and
  on the league page a "<admin's public name> will see your request" line with **Cancel request**. If the admin said no:
  **Not Accepted** and "You can ask again on <date>" (a week). Full / blocked / signed out work as before.
- Admin: a **"N Requests to Join"** button next to Settings on the league page, a bell notice ("New request to join X" /
  "3 requests to join X", one unread notice per league, kept up to date), and **Settings > Join Requests** with the
  people waiting (public name, photo, how long ago) and **Approve**, **Decline**, **Decline and block** (asks to confirm).
  Approve is disabled while the league is full. An approved person gets a "You're in" bell notice. A "no" is not announced.

**Rules (all in the database)**
- One request per person per league. Asking again while waiting changes nothing. 10 requests a day per person
  (`public_play_events` kind `league_join_request`). At most 100 waiting per league, so one admin cannot be buried.
- Declined: the row stays 7 days so the person cannot ask again at once. "Taking the request back" only works while it is
  waiting (it cannot wipe a decline). **Decline and block** writes the same block list as "Remove and block", permanently.
- A request disappears when the person becomes a member another way (an admin's invite), when they are blocked, or when the
  league goes private. Invites still work and skip the request.
- Nobody gets in without the admin saying yes. The old one-tap `join_public_league` is dropped.
- The web roles have no access to the requests table at all; only the functions use it (like `league_bans`).

**Database** (`supabase/migrations/20261215100000_public_leagues_join_requests.sql`): table `league_join_requests`;
functions `request_to_join_public_league`, `cancel_league_join_request`, `list_my_league_requests`,
`list_league_join_requests` (admin), `approve_league_join_request` (admin), `decline_league_join_request(league, user, block)`
(admin); `get_public_league` gains `my_request`, `my_request_retry_at`, `pending_requests` (admin only); notification types
`league_join_request` and `league_request_approved`; three clean-up triggers. the join tests were rewritten and extended (the whole
suite went from 701 to 717 tests; all pass except 1 old failure in `profileLockdown`), and deliberate breakage is caught.

**Web** (`src/hooks/useRequestToJoinLeague.tsx` replaces `useJoinPublicLeague.tsx`; `useLeagues.ts` has `useMyLeagueRequests`,
`useLeagueJoinRequests` and the four actions, mirrored in `mobile/hooks/useLeagues.ts`; `LeaguePage`, `LeagueSettings`
(new tab), `PublicLeaguesSection`, `NotificationBell`, wording in `LeagueCreate`, `LeagueHub`, `LeagueVisibilityCard`,
`SignInPrompt`). Browser-checked on stubbed data at desktop and 375px: hub card states, request / cancel / declined / full
on the league page, the admin button, Approve / Decline / Decline and block / refusal message, empty state.

**Status (2026-12-16):** the SQL is **LIVE** (the user pasted it; the post-check row matched: 6 new functions, old join gone, table, 3 triggers,
notification types, signed-out cannot ask, web cannot read the table). Web code **pushed to Staging** (commit `ac85dbc`, 2026-12-16). Not on `main`.
Next: run the Staging test steps 3 to 8 with a second account B (user signs in), then Phase 3 (mobile screens) and Phase 4 (rollout).

**League page tweaks (2026-12-16, user feedback, uncommitted):** Report button removed. No sentence under the Request to Join button: the
button itself reads Request to Join / Request Sent (with a small Cancel request link) / Not Accepted (hover shows the date) / Can't Join /
League Full. "Run by <name>" now shows for everyone (public name in a public league, the admin's profile name in a private one). The
Standings / Drafts / Messages tabs use the phone app's sliding segmented control (`src/components/SlidingTabs.tsx`, same look as
`mobile/components/SlidingTabs.tsx`). On a phone the Request button gets its own full-width row under the title text.
