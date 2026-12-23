// Tests for public leagues (docs/public-leagues-plan.md):
//
//   supabase/migrations/20261214100000_public_leagues_foundation.sql   switch, join, block, cap, strangers' read functions
//   supabase/migrations/20261214110000_public_leagues_identity.sql     standings views, get_league_profiles, invites
//   supabase/migrations/20261214120000_public_leagues_drafts_chat.sql  draft start v9, members cannot attach drafts, no chat
//   supabase/migrations/20261215100000_public_leagues_join_requests.sql join by request: ask, admin approves or declines
//   supabase/migrations/20261223100000_public_league_chat.sql           members-only message board, reporting
//
// The league tables, their rules (by their live names) and the real helper, invite, trigger, standings and draft-start
// functions come from helpers.mjs (loadLeagueFixture), so "before" shows the real problem and "after" shows it gone.
// Everything runs as the real database roles (SET ROLE), so the row-level rules and the function grants are tested too.
//
// Test the tests: MUTATE_LEAGUES_SQL="..." npm test breaks something on purpose after the migrations load.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  newDb, makePlayer, actAs, setMode, rpc, rpcJson, uuid, loadLeagueFixture, loadPublicLeagues,
} from './helpers.mjs';

const q = (db, sql, args = []) => db.query(sql, args).then((r) => r.rows);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run something as a real web role, as this person (null = signed out). */
async function asUser(db, who, fn, role = who ? 'authenticated' : 'anon') {
  await actAs(db, who);
  await db.exec(`SET ROLE ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec('RESET ROLE');
    await actAs(db, null);
  }
}
const asAnon = (db, fn) => asUser(db, null, fn, 'anon');

let personSeq = 0;
/** A signed-up person. publicName: the name strangers see. Real name and email are always different from it. */
async function person(db, label, { publicName = null, avatar = null } = {}) {
  personSeq += 1;
  const p = await makePlayer(db, {
    name: `${label} Real`,
    email: `${label.toLowerCase()}.${personSeq}@example.test`,
    publicName,
  });
  if (avatar) await q(db, `UPDATE public.profiles SET avatar_url = $2 WHERE id = $1`, [p.id, avatar]);
  return { ...p, label, publicName, realName: `${label} Real` };
}

/** A league made straight in the database (as the owner), so tests do not depend on the code under test. */
async function newLeague(db, admin, name, { members = [], visibility = null, cap = null, madePublicAt = null } = {}) {
  const id = uuid();
  await q(db, `INSERT INTO public.leagues (id, name, admin_id) VALUES ($1, $2, $3)`, [id, name, admin.id]);
  await q(db, `INSERT INTO public.league_members (league_id, user_id, role) VALUES ($1, $2, 'admin')`, [id, admin.id]);
  for (const m of members) await q(db, `INSERT INTO public.league_members (league_id, user_id) VALUES ($1, $2)`, [id, m.id]);
  if (visibility === 'public') {
    await q(db, `UPDATE public.leagues SET visibility = 'public', made_public_at = COALESCE($2::timestamptz, now()) WHERE id = $1`, [id, madePublicAt]);
  }
  if (cap) await q(db, `UPDATE public.leagues SET member_cap = $2 WHERE id = $1`, [id, cap]);
  return id;
}

/** The way people get into a public league now: they ask, and the league's admin says yes. */
async function admit(db, admin, who, leagueId) {
  await asUser(db, who, () => rpcJson(db, 'request_to_join_public_league', leagueId));
  await asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', leagueId, who.id));
}

let movieSeq = 5000;
/** A finished draft attached to the league. players: [{ user, score }]. Returns the draft id. */
async function finishedDraft(db, leagueId, players, { title = 'Finished draft' } = {}) {
  const draftId = uuid();
  await q(db, `INSERT INTO public.drafts (id, user_id, title, is_complete, participants) VALUES ($1, $2, $3, true, $4)`,
    [draftId, players[0].user.id, title, players.map((p) => p.user.publicName ?? p.user.realName)]);
  for (const p of players) {
    await q(db, `INSERT INTO public.draft_participants (draft_id, user_id, participant_name) VALUES ($1, $2, $3)`,
      [draftId, p.user.id, p.user.realName]);
    // the seat's name as the database finally stored it (a trigger may have changed it): the pick must carry the same
    const [seat] = await q(db, `SELECT participant_name FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [draftId, p.user.id]);
    movieSeq += 1;
    await q(db, `INSERT INTO public.draft_picks (draft_id, player_id, player_name, movie_id, movie_title, category, pick_order, calculated_score)
                 VALUES ($1, 1, $2, $3, $4, 'Comedy', $5, $6)`, [draftId, seat.participant_name, movieSeq, `Movie ${movieSeq}`, movieSeq, p.score]);
  }
  await q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [leagueId, draftId]);
  return draftId;
}

async function setup() {
  const db = await newDb({ publicPlay: true });
  await loadLeagueFixture(db);
  return db;
}

async function setupWithMigrations() {
  const db = await setup();
  await loadPublicLeagues(db);
  await setMode(db, 'on');
  return db;
}

// ── 0. The problem today ────────────────────────────────────────────────────────────────────────────────────────

describe('before public leagues: the standings views show every league to signed-out visitors', () => {
  let db;
  before(async () => { db = await setup(); });

  test('a PRIVATE league\'s member ids, real names and photos can be read by anyone, signed out too', async () => {
    const ann = await person(db, 'Ann', { avatar: 'https://img/ann.png' });
    const league = await newLeague(db, ann, 'Private friends');
    const rows = await asAnon(db, () => q(db, `SELECT user_id, display_name, photo_url FROM public.league_standings WHERE league_id = $1`, [league]));
    assert.equal(rows.length, 1, 'this is the existing leak the plan closes');
    assert.equal(rows[0].display_name, 'Ann Real');
  });
});

// ── 1. Nothing changes until an admin flips the switch ──────────────────────────────────────────────────────────

describe('existing leagues stay private', () => {
  let db; let old;
  before(async () => {
    db = await setup();
    // A league that exists BEFORE the migrations are applied, like the 23 live ones.
    const ann = await person(db, 'OldAnn');
    const ben = await person(db, 'OldBen');
    const id = uuid();
    await q(db, `INSERT INTO public.leagues (id, name, admin_id) VALUES ($1, 'Old league', $2)`, [id, ann.id]);
    await q(db, `INSERT INTO public.league_members (league_id, user_id, role) VALUES ($1, $2, 'admin')`, [id, ann.id]);
    await q(db, `INSERT INTO public.league_members (league_id, user_id) VALUES ($1, $2)`, [id, ben.id]);
    old = { id, ann, ben };
    await loadPublicLeagues(db);
    await setMode(db, 'on');
  });

  test('every old league is private, with the normal cap and no public date', async () => {
    const [l] = await q(db, `SELECT visibility, member_cap, made_public_at FROM public.leagues WHERE id = $1`, [old.id]);
    assert.deepEqual(l, { visibility: 'private', member_cap: 50, made_public_at: null });
  });

  test('strangers and signed-out visitors cannot see it; its members still can', async () => {
    const stranger = await person(db, 'Stranger1');
    assert.deepEqual(await asAnon(db, () => q(db, `SELECT id FROM public.leagues WHERE id = $1`, [old.id])), []);
    assert.deepEqual(await asUser(db, stranger, () => q(db, `SELECT id FROM public.leagues WHERE id = $1`, [old.id])), []);
    assert.equal((await asUser(db, old.ben, () => q(db, `SELECT id FROM public.leagues WHERE id = $1`, [old.id]))).length, 1);
  });

  test('signed-out visitors can no longer read a private league\'s standings (the leak is closed)', async () => {
    assert.deepEqual(await asAnon(db, () => q(db, `SELECT * FROM public.league_standings WHERE league_id = $1`, [old.id])), []);
    const stranger = await person(db, 'Stranger2');
    assert.deepEqual(await asUser(db, stranger, () => q(db, `SELECT * FROM public.league_standings WHERE league_id = $1`, [old.id])), []);
  });

  test('members of a private league still see real names, as before', async () => {
    const rows = await asUser(db, old.ben, () => q(db, `SELECT display_name FROM public.league_standings WHERE league_id = $1 ORDER BY display_name`, [old.id]));
    assert.deepEqual(rows.map((r) => r.display_name), ['OldAnn Real', 'OldBen Real']);
  });

  test('the standings views keep exactly the same columns, in the same order (the live site reads them)', async () => {
    const cols = async (view) => (await q(db,
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [view]))
      .map((r) => r.column_name);
    assert.deepEqual(await cols('league_standings'),
      ['league_id', 'user_id', 'display_name', 'photo_url', 'draft_count', 'total_score', 'raw_score', 'rank']);
    assert.deepEqual(await cols('league_season_standings'),
      ['league_id', 'season_year', 'season_quarter', 'user_id', 'display_name', 'photo_url', 'draft_count', 'total_score', 'raw_score', 'rank']);
  });

  test('the private league still works the old way: no cap, invite join, chat, members attach their own drafts', async () => {
    const admin = await person(db, 'PrivAdmin');
    const m1 = await person(db, 'PrivM1');
    const league = await newLeague(db, admin, 'Private bigger', { members: [m1], cap: 2 });
    // a third member joins by invite although member_cap says 2: a private league has no cap
    const m2 = await person(db, 'PrivM2');
    const [inv] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_user_id) VALUES ($1, $2, $3) RETURNING id`, [league, admin.id, m2.id]);
    await asUser(db, m2, () => rpcJson(db, 'accept_league_invite', inv.id));
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1`, [league]))[0].n, 3);
    // chat
    await asUser(db, m1, () => q(db, `INSERT INTO public.league_messages (league_id, user_id, content) VALUES ($1, $2, 'hello')`, [league, m1.id]));
    // a member attaches their own draft
    const draftId = uuid();
    await q(db, `INSERT INTO public.drafts (id, user_id) VALUES ($1, $2)`, [draftId, m1.id]);
    await asUser(db, m1, () => q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [league, draftId]));
  });
});

// ── 2. Making a league public or private ────────────────────────────────────────────────────────────────────────

describe('set_league_visibility', () => {
  let db;
  before(async () => { db = await setupWithMigrations(); });

  test('the admin makes it public: the date is set, then private again: the date is cleared and nobody is removed', async () => {
    const admin = await person(db, 'VisAdmin', { publicName: 'Vis_Admin' });
    const member = await person(db, 'VisMember');
    const league = await newLeague(db, admin, 'Movie Night', { members: [member] });

    const res = await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'public'));
    assert.equal(res.visibility, 'public');
    assert.ok(res.made_public_at);
    assert.equal(res.member_count, 2);
    assert.equal(res.member_cap, 50);

    const back = await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'private'));
    assert.equal(back.visibility, 'private');
    assert.equal(back.made_public_at, null);
    assert.equal(back.member_count, 2, 'going private removes nobody');
  });

  test('setting what it already is changes nothing and costs no rate limit', async () => {
    const admin = await person(db, 'SameAdmin', { publicName: 'Same_Admin' });
    const league = await newLeague(db, admin, 'Same league');
    for (let i = 0; i < 12; i += 1) {
      const r = await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'private'));
      assert.equal(r.visibility, 'private');
    }
  });

  test('only the admin: a member, a stranger and a signed-out visitor are refused, and nothing changes', async () => {
    const admin = await person(db, 'OnlyAdmin', { publicName: 'Only_Admin' });
    const member = await person(db, 'OnlyMember', { publicName: 'Only_Member' });
    const stranger = await person(db, 'OnlyStranger', { publicName: 'Only_Stranger' });
    const league = await newLeague(db, admin, 'Admins only', { members: [member] });

    await assert.rejects(asUser(db, member, () => rpcJson(db, 'set_league_visibility', league, 'public')), /Only the league admin/);
    await assert.rejects(asUser(db, stranger, () => rpcJson(db, 'set_league_visibility', league, 'public')), /Only the league admin/);
    await assert.rejects(asUser(db, null, () => rpcJson(db, 'set_league_visibility', league, 'public'), 'authenticated'), /Sign in first/);
    await assert.rejects(asAnon(db, () => rpcJson(db, 'set_league_visibility', league, 'public')), /permission denied/);
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', uuid(), 'public')), /Only the league admin/);
    assert.equal((await q(db, `SELECT visibility FROM public.leagues WHERE id = $1`, [league]))[0].visibility, 'private');
  });

  test('only "private" or "public"', async () => {
    const admin = await person(db, 'TypoAdmin', { publicName: 'Typo_Admin' });
    const league = await newLeague(db, admin, 'Typo league');
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'open')), /private or public/);
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, null)), /private or public/);
  });

  test('the league name has to pass the same word filter as player names', async () => {
    const admin = await person(db, 'NameAdmin', { publicName: 'Name_Admin' });
    const rude = await newLeague(db, admin, 'Fuck Club');
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', rude, 'public')), /Rename the league before making it public/);
    const emailish = await newLeague(db, admin, 'write to bob@example.com');
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', emailish, 'public')), /email address or a link/);
    assert.deepEqual((await q(db, `SELECT visibility FROM public.leagues WHERE id = ANY($1)`, [[rude, emailish]])).map((r) => r.visibility), ['private', 'private']);
    // a private league can keep any name, and once renamed the league can go public
    await q(db, `UPDATE public.leagues SET name = 'Friday Films' WHERE id = $1`, [rude]);
    assert.equal((await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', rude, 'public'))).visibility, 'public');
  });

  test('the admin needs a public name, like anyone using public play', async () => {
    const admin = await person(db, 'NoNameAdmin');
    const league = await newLeague(db, admin, 'Nameless admin league');
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'public')), /Choose a display name first/);
  });

  test('a suspended admin cannot publish a league, and public play being off stops publishing but not going private', async () => {
    const banned = await person(db, 'BannedAdmin', { publicName: 'Banned_Admin' });
    const league = await newLeague(db, banned, 'Banned admin league');
    await q(db, `UPDATE public.profiles SET is_banned = true WHERE id = $1`, [banned.id]);
    await assert.rejects(asUser(db, banned, () => rpcJson(db, 'set_league_visibility', league, 'public')), /suspended/);

    const admin = await person(db, 'SwitchAdmin', { publicName: 'Switch_Admin' });
    const open = await newLeague(db, admin, 'Switch league');
    const live = await newLeague(db, admin, 'Already public', { visibility: 'public' });
    await setMode(db, 'off');
    try {
      await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', open, 'public')), /Public play is not open yet/);
      assert.equal((await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', live, 'private'))).visibility, 'private');
    } finally {
      await setMode(db, 'on');
    }
  });

  test('rate limited: five changes an hour, then it asks you to wait', async () => {
    const admin = await person(db, 'RateAdmin', { publicName: 'Rate_Admin' });
    const league = await newLeague(db, admin, 'Rate league');
    for (let i = 0; i < 5; i += 1) {
      await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, i % 2 === 0 ? 'public' : 'private'));
    }
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'private')), /changed this a lot/);
  });

  test('going public again later starts a new "public since" date, so the banner is shown to whoever was there before', async () => {
    const admin = await person(db, 'BannerAdmin', { publicName: 'Banner_Admin' });
    const early = await person(db, 'BannerEarly', { publicName: 'Banner_Early' });
    const late = await person(db, 'BannerLate', { publicName: 'Banner_Late' });
    const league = await newLeague(db, admin, 'Banner league', { members: [early] });
    await sleep(15);
    await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'public'));
    await sleep(15);
    await admit(db, admin, late, league);
    const rows = await q(db, `SELECT m.user_id, m.joined_at < l.made_public_at AS joined_before_public
                              FROM public.league_members m JOIN public.leagues l ON l.id = m.league_id WHERE m.league_id = $1`, [league]);
    const flag = (u) => rows.find((r) => r.user_id === u.id).joined_before_public;
    assert.equal(flag(early), true, 'joined before it went public: sees the banner');
    assert.equal(flag(admin), true, 'the admin is in that group too (the screen hides it for the admin)');
    assert.equal(flag(late), false, 'joined after: no banner');
  });
});

// ── 3. The three columns and a public league's name cannot be changed around the functions ─────────────────────

describe('the guard on the leagues table', () => {
  let db;
  before(async () => { db = await setupWithMigrations(); });

  test('an admin cannot flip visibility, the cap or the date through a plain table update', async () => {
    const admin = await person(db, 'GuardAdmin', { publicName: 'Guard_Admin' });
    const league = await newLeague(db, admin, 'Guarded league');
    for (const set of [`visibility = 'public'`, `member_cap = 400`, `made_public_at = now()`]) {
      await assert.rejects(asUser(db, admin, () => q(db, `UPDATE public.leagues SET ${set} WHERE id = $1`, [league])), /Use the league settings/, set);
    }
    assert.deepEqual((await q(db, `SELECT visibility, member_cap, made_public_at FROM public.leagues WHERE id = $1`, [league]))[0],
      { visibility: 'private', member_cap: 50, made_public_at: null });
  });

  test('a public league cannot be renamed to something the filter refuses, and can be renamed to something fine', async () => {
    const admin = await person(db, 'RenameAdmin', { publicName: 'Rename_Admin' });
    const league = await newLeague(db, admin, 'Fine name', { visibility: 'public' });
    await assert.rejects(asUser(db, admin, () => q(db, `UPDATE public.leagues SET name = 'Total Nazi Club' WHERE id = $1`, [league])), /Choose a different league name/);
    await asUser(db, admin, () => q(db, `UPDATE public.leagues SET name = 'Even better name' WHERE id = $1`, [league]));
    assert.equal((await q(db, `SELECT name FROM public.leagues WHERE id = $1`, [league]))[0].name, 'Even better name');
  });

  test('a private league can be renamed to anything, as before', async () => {
    const admin = await person(db, 'FreeRenameAdmin');
    const league = await newLeague(db, admin, 'Private one');
    await asUser(db, admin, () => q(db, `UPDATE public.leagues SET name = 'Anything goes damn' WHERE id = $1`, [league]));
    assert.equal((await q(db, `SELECT name FROM public.leagues WHERE id = $1`, [league]))[0].name, 'Anything goes damn');
  });

  test('a league created straight through the table always starts private with the normal cap', async () => {
    const admin = await person(db, 'CreateAdmin', { publicName: 'Create_Admin' });
    const id = uuid();
    await asUser(db, admin, async () => {
      await q(db, `INSERT INTO public.leagues (id, name, admin_id, visibility, member_cap, made_public_at) VALUES ($1, 'Sneaky', $2, 'public', 500, now())`, [id, admin.id]);
      await q(db, `INSERT INTO public.league_members (league_id, user_id, role) VALUES ($1, $2, 'admin')`, [id, admin.id]);
    });
    assert.deepEqual((await q(db, `SELECT visibility, member_cap, made_public_at FROM public.leagues WHERE id = $1`, [id]))[0],
      { visibility: 'private', member_cap: 50, made_public_at: null });
  });

  test('the owner (SQL Editor) can still change the cap, for a bigger league later', async () => {
    const admin = await person(db, 'CapAdmin', { publicName: 'Cap_Admin' });
    const league = await newLeague(db, admin, 'Cap league', { visibility: 'public' });
    await q(db, `UPDATE public.leagues SET member_cap = 120 WHERE id = $1`, [league]);
    assert.equal((await q(db, `SELECT member_cap FROM public.leagues WHERE id = $1`, [league]))[0].member_cap, 120);
    await assert.rejects(q(db, `UPDATE public.leagues SET member_cap = 1 WHERE id = $1`, [league]), /member_cap/);
  });
});

// ── 4. What strangers can read ──────────────────────────────────────────────────────────────────────────────────

describe('what strangers can read from a public league', () => {
  let db; let admin; let ben; let cy; let publicLeague; let privateLeague; let finishedId; let stranger;
  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'ReadAdmin', { publicName: 'Read_Admin', avatar: 'https://img/admin.png' });
    ben = await person(db, 'ReadBen', { publicName: 'Read_Ben' });
    cy = await person(db, 'ReadCy', { avatar: 'https://img/cy.png' }); // no public name
    stranger = await person(db, 'ReadStranger', { publicName: 'Read_Stranger' });
    publicLeague = await newLeague(db, admin, 'Open Reel', { members: [ben, cy], visibility: 'public' });
    privateLeague = await newLeague(db, admin, 'Closed Reel', { members: [ben] });
    finishedId = await finishedDraft(db, publicLeague, [{ user: admin, score: 30 }, { user: ben, score: 20 }, { user: cy, score: 10 }], { title: 'Finished Reel' });
    // an upcoming one with an admin note, and one in progress
    await q(db, `INSERT INTO public.league_drafts (league_id, notes, theme, draft_type, scheduled_at) VALUES ($1, 'secret admin note', 'Spielberg', 'people', now() + interval '3 days')`, [publicLeague]);
    const live = uuid();
    await q(db, `INSERT INTO public.drafts (id, user_id, title, is_complete) VALUES ($1, $2, 'Live now', false)`, [live, admin.id]);
    await q(db, `INSERT INTO public.league_drafts (league_id, draft_id, draft_type, theme) VALUES ($1, $2, 'year', '1999')`, [publicLeague, live]);
    await q(db, `INSERT INTO public.league_drafts (league_id, notes) VALUES ($1, 'private note')`, [privateLeague]);
  });

  test('anyone, signed out too, can read the row of a public league but not of a private one', async () => {
    const seen = await asAnon(db, () => q(db, `SELECT id FROM public.leagues WHERE id = ANY($1)`, [[publicLeague, privateLeague]]));
    assert.deepEqual(seen.map((r) => r.id), [publicLeague]);
    const seen2 = await asUser(db, stranger, () => q(db, `SELECT id FROM public.leagues WHERE id = ANY($1)`, [[publicLeague, privateLeague]]));
    assert.deepEqual(seen2.map((r) => r.id), [publicLeague]);
  });

  test('get_public_league: the header numbers for a signed-out visitor, nothing personal', async () => {
    const l = await asAnon(db, () => rpcJson(db, 'get_public_league', publicLeague));
    assert.deepEqual(Object.keys(l).sort(), [
      'admin_name', 'blocked_me', 'created_at', 'drafts_played', 'id', 'is_full', 'is_member', 'made_public_at',
      'member_cap', 'member_count', 'my_request', 'my_request_retry_at', 'name', 'pending_requests', 'upcoming_drafts',
    ]);
    // The three request fields are empty for a signed-out visitor.
    assert.equal(l.my_request, null);
    assert.equal(l.my_request_retry_at, null);
    assert.equal(l.pending_requests, null);
    assert.equal(l.name, 'Open Reel');
    assert.equal(l.member_count, 3);
    assert.equal(l.member_cap, 50);
    assert.equal(l.is_full, false);
    assert.equal(l.drafts_played, 1, 'only the finished draft counts as played');
    assert.equal(l.upcoming_drafts, 1);
    assert.equal(l.admin_name, 'Read_Admin', 'the public name, never the profile name');
    assert.equal(l.is_member, false);
    assert.equal(l.blocked_me, false);
  });

  test('get_public_league says who is a member, and is null for a private league or one that does not exist', async () => {
    assert.equal((await asUser(db, ben, () => rpcJson(db, 'get_public_league', publicLeague))).is_member, true);
    assert.equal((await asUser(db, stranger, () => rpcJson(db, 'get_public_league', publicLeague))).is_member, false);
    assert.equal(await asAnon(db, () => rpcJson(db, 'get_public_league', privateLeague)), null);
    assert.equal(await asUser(db, ben, () => rpcJson(db, 'get_public_league', privateLeague)), null, 'even a member goes through the normal screens for a private league');
    assert.equal(await asAnon(db, () => rpcJson(db, 'get_public_league', uuid())), null);
  });

  test('list_public_leagues: signed out can call it; only public leagues; only safe fields', async () => {
    const rows = await asAnon(db, () => rpc(db, 'list_public_leagues', 100));
    const mine = rows.find((r) => r.league_id === publicLeague);
    assert.ok(mine);
    assert.deepEqual(Object.keys(mine).sort(), ['drafts_played', 'is_full', 'is_member', 'last_draft_at', 'league_id', 'member_cap', 'member_count', 'name']);
    assert.equal(mine.member_count, 3);
    assert.equal(mine.drafts_played, 1);
    assert.equal(mine.is_member, false);
    assert.ok(!rows.some((r) => r.league_id === privateLeague));
    assert.equal((await asUser(db, ben, () => rpc(db, 'list_public_leagues', 100))).find((r) => r.league_id === publicLeague).is_member, true);
  });

  test('list_public_leagues: the limit is kept between 1 and 100', async () => {
    assert.equal((await asAnon(db, () => rpc(db, 'list_public_leagues', 0))).length, 1);
    assert.equal((await asAnon(db, () => rpc(db, 'list_public_leagues', -5))).length, 1);
    assert.ok((await asAnon(db, () => rpc(db, 'list_public_leagues', 100000))).length <= 100);
    assert.ok((await asAnon(db, () => rpc(db, 'list_public_leagues', null))).length <= 24);
  });

  test('get_public_league_drafts: upcoming, in progress, then finished; the draft id only once it is finished; no admin note', async () => {
    const rows = await asAnon(db, () => rpc(db, 'get_public_league_drafts', publicLeague));
    assert.deepEqual(rows.map((r) => r.status), ['scheduled', 'in_progress', 'completed']);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['added_at', 'draft_id', 'draft_title', 'draft_type', 'entry_id', 'scheduled_at', 'status', 'theme']);
    assert.equal(rows[0].draft_id, null);
    assert.equal(rows[0].theme, 'Spielberg');
    assert.equal(rows[1].draft_id, null, 'an unfinished draft is not handed out');
    assert.equal(rows[1].draft_title, null);
    assert.equal(rows[2].draft_id, finishedId);
    assert.equal(rows[2].draft_title, 'Finished Reel');
    assert.ok(!JSON.stringify(rows).includes('secret admin note'));
  });

  test('get_public_league_drafts gives nothing for a private league or one that does not exist', async () => {
    assert.deepEqual(await asAnon(db, () => rpc(db, 'get_public_league_drafts', privateLeague)), []);
    assert.deepEqual(await asUser(db, ben, () => rpc(db, 'get_public_league_drafts', privateLeague)), []);
    assert.deepEqual(await asAnon(db, () => rpc(db, 'get_public_league_drafts', uuid())), []);
  });

  test('standings in a public league: public names, "Member" with no photo when there is no public name', async () => {
    const rows = await asAnon(db, () => q(db, `SELECT user_id, display_name, photo_url, total_score, rank FROM public.league_standings WHERE league_id = $1 ORDER BY rank`, [publicLeague]));
    assert.deepEqual(rows.map((r) => r.display_name), ['Read_Admin', 'Read_Ben', 'Member']);
    assert.deepEqual(rows.map((r) => r.total_score), [10, 7, 5]);
    assert.equal(rows[0].photo_url, 'https://img/admin.png');
    assert.equal(rows[2].photo_url, null, 'Cy has a photo but no public name: no photo for strangers');
    const season = await asAnon(db, () => q(db, `SELECT display_name, photo_url FROM public.league_season_standings WHERE league_id = $1 ORDER BY rank`, [publicLeague]));
    assert.deepEqual(season.map((r) => r.display_name), ['Read_Admin', 'Read_Ben', 'Member']);
    assert.equal(season[2].photo_url, null);
    const text = JSON.stringify([rows, season]);
    for (const hidden of ['Real', '@', 'cy.png']) assert.ok(!text.includes(hidden), `"${hidden}" must not appear`);
  });

  test('a private league\'s standings stay hidden from everyone but its members', async () => {
    assert.deepEqual(await asAnon(db, () => q(db, `SELECT * FROM public.league_standings WHERE league_id = $1`, [privateLeague])), []);
    assert.deepEqual(await asUser(db, stranger, () => q(db, `SELECT * FROM public.league_standings WHERE league_id = $1`, [privateLeague])), []);
    const asMember = await asUser(db, ben, () => q(db, `SELECT display_name FROM public.league_standings WHERE league_id = $1 ORDER BY display_name`, [privateLeague]));
    assert.deepEqual(asMember.map((r) => r.display_name), ['ReadAdmin Real', 'ReadBen Real']);
  });

  test('going private hides it again: not in the list, no header, no standings, no row', async () => {
    const admin2 = await person(db, 'HideAdmin', { publicName: 'Hide_Admin' });
    const league = await newLeague(db, admin2, 'Hide me', { visibility: 'public' });
    await asUser(db, admin2, () => rpcJson(db, 'set_league_visibility', league, 'private'));
    assert.equal(await asAnon(db, () => rpcJson(db, 'get_public_league', league)), null);
    assert.ok(!(await asAnon(db, () => rpc(db, 'list_public_leagues', 100))).some((r) => r.league_id === league));
    assert.deepEqual(await asAnon(db, () => q(db, `SELECT * FROM public.league_standings WHERE league_id = $1`, [league])), []);
    assert.deepEqual(await asAnon(db, () => q(db, `SELECT id FROM public.leagues WHERE id = $1`, [league])), []);
  });
});

describe('list_public_leagues: the order', () => {
  test('busy leagues first, full ones last', async () => {
    const db = await setupWithMigrations();
    const a = await person(db, 'OrdA', { publicName: 'Ord_A' });
    const extra = [];
    for (let i = 0; i < 4; i += 1) extra.push(await person(db, `OrdX${i}`, { publicName: `Ord_X${i}` }));
    const full = await newLeague(db, a, 'Full house', { members: [extra[0], extra[1]], visibility: 'public', cap: 3 });
    const recent = await newLeague(db, a, 'Recent draft', { members: [extra[0]], visibility: 'public' });
    const big = await newLeague(db, a, 'Big and quiet', { members: [extra[0], extra[1], extra[2]], visibility: 'public' });
    const small = await newLeague(db, a, 'Small and quiet', { visibility: 'public' });
    const old = await newLeague(db, a, 'Old draft', { members: [extra[0]], visibility: 'public' });
    await finishedDraft(db, full, [{ user: a, score: 1 }, { user: extra[0], score: 2 }]);
    await finishedDraft(db, old, [{ user: a, score: 1 }, { user: extra[0], score: 2 }]);
    await q(db, `UPDATE public.drafts SET created_at = now() - interval '90 days' WHERE id IN (SELECT draft_id FROM public.league_drafts WHERE league_id = $1)`, [old]);
    await finishedDraft(db, recent, [{ user: a, score: 1 }, { user: extra[0], score: 2 }]);
    const rows = await asAnon(db, () => rpc(db, 'list_public_leagues', 100));
    assert.deepEqual(rows.map((r) => r.name), ['Recent draft', 'Old draft', 'Big and quiet', 'Small and quiet', 'Full house']);
    assert.equal(rows[4].is_full, true);
  });
});

// ── 5. Asking to join, and the admin's answer ───────────────────────────────────────────────────────────────────

const notices = (db, userId, type) =>
  q(db, `SELECT title, body, link, reference_id, metadata, is_read FROM public.notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at, id`, [userId, type]);
const memberCount = (db, league, userId) =>
  q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [league, userId]).then((r) => r[0].n);
const requestRows = (db, league) =>
  q(db, `SELECT user_id, status FROM public.league_join_requests WHERE league_id = $1`, [league]);

describe('request_to_join_public_league', () => {
  let db; let admin; let league;
  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'JoinAdmin', { publicName: 'Join_Admin' });
    league = await newLeague(db, admin, 'Join me', { visibility: 'public' });
  });

  test('a signed-in person with a public name asks with one call: waiting, NOT a member, and the admin is told', async () => {
    const asker = await person(db, 'Asker', { publicName: 'The_Asker' });
    const r = await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', league));
    assert.deepEqual(r, { league_id: league, status: 'pending' });
    assert.equal(await memberCount(db, league, asker.id), 0, 'asking does not let anyone in');
    assert.deepEqual((await requestRows(db, league)).map((x) => [x.user_id, x.status]), [[asker.id, 'pending']]);

    const info = await asUser(db, asker, () => rpcJson(db, 'get_public_league', league));
    assert.equal(info.is_member, false);
    assert.equal(info.my_request, 'pending');

    const adminNotices = await notices(db, admin.id, 'league_join_request');
    assert.equal(adminNotices.length, 1);
    assert.equal(adminNotices[0].title, 'New request to join Join me');
    assert.equal(adminNotices[0].body, 'The_Asker wants to join');
    assert.equal(adminNotices[0].link, `/league/${league}/settings?tab=requests`);
    assert.equal(adminNotices[0].reference_id, league);
    assert.equal(adminNotices[0].is_read, false);
    assert.equal((await notices(db, asker.id, 'league_join_request')).length, 0, 'only the admin is told');
  });

  test('asking twice is harmless: one request, one notice, no extra rate limit use', async () => {
    const asker = await person(db, 'Twice', { publicName: 'Asks_Twice' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', league));
    const again = await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', league));
    assert.deepEqual(again, { league_id: league, status: 'pending' });
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_join_requests WHERE league_id = $1 AND user_id = $2`, [league, asker.id]))[0].n, 1);
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.public_play_events WHERE user_id = $1 AND kind = 'league_join_request'`, [asker.id]))[0].n, 1);
  });

  test('someone who is already a member just hears so: no request, no notice', async () => {
    const member = await person(db, 'AlreadyIn', { publicName: 'Already_In' });
    const l = await newLeague(db, admin, 'Already in league', { visibility: 'public', members: [member] });
    const r = await asUser(db, member, () => rpcJson(db, 'request_to_join_public_league', l));
    assert.deepEqual(r, { league_id: l, status: 'already_member' });
    assert.equal((await requestRows(db, l)).length, 0);
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l).length, 0);
  });

  test('refused: signed out, signed-out database role, no public name, suspended, public play off', async () => {
    const noName = await person(db, 'NoPublicName');
    await assert.rejects(asUser(db, null, () => rpcJson(db, 'request_to_join_public_league', league), 'authenticated'), /Sign in to play public games/);
    await assert.rejects(asAnon(db, () => rpcJson(db, 'request_to_join_public_league', league)), /permission denied/);
    await assert.rejects(asUser(db, noName, () => rpcJson(db, 'request_to_join_public_league', league)), /Choose a display name first/);

    const banned = await person(db, 'JoinBanned', { publicName: 'Join_Banned' });
    await q(db, `UPDATE public.profiles SET is_banned = true WHERE id = $1`, [banned.id]);
    await assert.rejects(asUser(db, banned, () => rpcJson(db, 'request_to_join_public_league', league)), /suspended from public play/);

    const ok = await person(db, 'SwitchJoiner', { publicName: 'Switch_Joiner' });
    await setMode(db, 'off');
    try {
      await assert.rejects(asUser(db, ok, () => rpcJson(db, 'request_to_join_public_league', league)), /Public play is not open yet/);
    } finally {
      await setMode(db, 'on');
    }
    const ids = [noName, banned, ok].map((p) => p.id);
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_join_requests WHERE user_id = ANY($1::uuid[])`, [ids]))[0].n, 0);
  });

  test('a private league and one that does not exist look the same, and nothing is recorded', async () => {
    const privateLeague = await newLeague(db, admin, 'Not for joining');
    const asker = await person(db, 'PrivAsker', { publicName: 'Priv_Asker' });
    await assert.rejects(asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', privateLeague)), /not open to new members/);
    await assert.rejects(asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', uuid())), /not open to new members/);
    assert.equal((await requestRows(db, privateLeague)).length, 0);
  });

  test('a full league refuses a request (and the cap is a number on the league, so it can change)', async () => {
    const tiny = await newLeague(db, admin, 'Tiny league', { visibility: 'public', cap: 2 });
    const first = await person(db, 'TinyFirst', { publicName: 'Tiny_First' });
    const second = await person(db, 'TinySecond', { publicName: 'Tiny_Second' });
    await admit(db, admin, first, tiny);
    assert.equal((await asAnon(db, () => rpcJson(db, 'get_public_league', tiny))).is_full, true);
    await assert.rejects(asUser(db, second, () => rpcJson(db, 'request_to_join_public_league', tiny)), /This league is full/);
    await q(db, `UPDATE public.leagues SET member_cap = 3 WHERE id = $1`, [tiny]);
    await admit(db, admin, second, tiny);
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1`, [tiny]))[0].n, 3);
  });

  test('rate limited: ten requests a day', async () => {
    const asker = await person(db, 'Greedy', { publicName: 'Greedy_Asker' });
    for (let i = 0; i < 10; i += 1) {
      const l = await newLeague(db, admin, `Rate league ${i}`, { visibility: 'public' });
      await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    }
    const eleventh = await newLeague(db, admin, 'Rate league 11', { visibility: 'public' });
    await assert.rejects(asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', eleventh)), /asked to join a lot of leagues today/);
  });

  test('a league only keeps 100 requests waiting, so one admin cannot be buried', async () => {
    const busy = await newLeague(db, admin, 'Very busy league', { visibility: 'public' });
    for (let i = 0; i < 100; i += 1) {
      const p = await makePlayer(db, { name: `Crowd ${i}`, email: `crowd.${i}.${busy.slice(0, 6)}@example.test`, publicName: `Crowd_${i}_${busy.slice(0, 4)}` });
      await q(db, `INSERT INTO public.league_join_requests (league_id, user_id) VALUES ($1, $2)`, [busy, p.id]);
    }
    const late = await person(db, 'CrowdLate', { publicName: 'Crowd_Late' });
    await assert.rejects(asUser(db, late, () => rpcJson(db, 'request_to_join_public_league', busy)), /lot of requests waiting/);
  });

  test('the old one-tap join is gone, and the web roles cannot add themselves to a league or touch the requests table', async () => {
    const sneak = await person(db, 'Sneak', { publicName: 'Sneaky_One' });
    await assert.rejects(asUser(db, sneak, () => rpcJson(db, 'join_public_league', league)), /does not exist|permission denied/);
    await assert.rejects(asUser(db, sneak, () => q(db, `INSERT INTO public.league_members (league_id, user_id) VALUES ($1, $2)`, [league, sneak.id])), /row-level security/);
    await assert.rejects(asUser(db, sneak, () => q(db, `INSERT INTO public.league_join_requests (league_id, user_id, status) VALUES ($1, $2, 'approved')`, [league, sneak.id])), /permission denied/);
    await assert.rejects(asUser(db, sneak, () => q(db, `SELECT * FROM public.league_join_requests`)), /permission denied/);
    await assert.rejects(asAnon(db, () => q(db, `SELECT * FROM public.league_join_requests`)), /permission denied/);
    await assert.rejects(asUser(db, sneak, () => q(db, `DELETE FROM public.league_join_requests`)), /permission denied/);
  });
});

describe('the admin answers requests', () => {
  let db; let admin; let league;
  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'AnsAdmin', { publicName: 'Answer_Admin' });
    league = await newLeague(db, admin, 'Answer league', { visibility: 'public' });
  });

  test('the admin sees who is waiting, oldest first, by public name and photo: never an email or a real name', async () => {
    const ann = await person(db, 'ListAnn', { publicName: 'List_Ann', avatar: 'https://img/ann.png' });
    const bob = await person(db, 'ListBob', { publicName: 'List_Bob' });
    const l = await newLeague(db, admin, 'List league', { visibility: 'public' });
    await asUser(db, ann, () => rpcJson(db, 'request_to_join_public_league', l));
    await sleep(15);
    await asUser(db, bob, () => rpcJson(db, 'request_to_join_public_league', l));
    const rows = await asUser(db, admin, () => rpc(db, 'list_league_join_requests', l));
    assert.deepEqual(rows.map((r) => r.public_name), ['List_Ann', 'List_Bob']);
    assert.equal(rows[0].avatar_url, 'https://img/ann.png');
    assert.deepEqual(Object.keys(rows[0]).sort(), ['avatar_url', 'public_name', 'requested_at', 'user_id']);
    assert.ok(!JSON.stringify(rows).includes('example.test'), 'no email');
    assert.ok(!JSON.stringify(rows).includes('Real'), 'no real name');
  });

  test('only the admin can see or answer requests: not a member, not the person asking, not a stranger, not signed out', async () => {
    const member = await person(db, 'OnlyMember', { publicName: 'Only_Member' });
    const asker = await person(db, 'OnlyAsker', { publicName: 'Only_Asker' });
    const l = await newLeague(db, admin, 'Admin-only league', { visibility: 'public', members: [member] });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    for (const who of [member, asker]) {
      await assert.rejects(asUser(db, who, () => rpc(db, 'list_league_join_requests', l)), /Only the league admin/);
      await assert.rejects(asUser(db, who, () => rpcJson(db, 'approve_league_join_request', l, asker.id)), /Only the league admin/);
      await assert.rejects(asUser(db, who, () => rpc(db, 'decline_league_join_request', l, asker.id)), /Only the league admin/);
    }
    await assert.rejects(asUser(db, null, () => rpc(db, 'list_league_join_requests', l), 'authenticated'), /Sign in first/);
    await assert.rejects(asAnon(db, () => rpc(db, 'list_league_join_requests', l)), /permission denied/);
    await assert.rejects(asAnon(db, () => rpcJson(db, 'approve_league_join_request', l, asker.id)), /permission denied/);
    assert.equal(await memberCount(db, l, asker.id), 0);
    assert.equal((await requestRows(db, l))[0].status, 'pending');
  });

  test('approving lets them in as a member, clears the request, tells them, and clears the admin\'s notice', async () => {
    const asker = await person(db, 'ApprovedOne', { publicName: 'Approved_One' });
    const l = await newLeague(db, admin, 'Approve league', { visibility: 'public' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l).length, 1);

    const r = await asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', l, asker.id));
    assert.deepEqual(r, { league_id: l, user_id: asker.id, approved: true });
    const [m] = await q(db, `SELECT role FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [l, asker.id]);
    assert.equal(m.role, 'member');
    assert.equal((await requestRows(db, l)).length, 0);
    assert.equal((await asUser(db, asker, () => rpcJson(db, 'get_public_league', l))).is_member, true);

    const told = await notices(db, asker.id, 'league_request_approved');
    assert.equal(told.length, 1);
    assert.equal(told[0].body, 'Approve league accepted your request to join');
    assert.equal(told[0].link, `/league/${l}`);
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l).length, 0, 'nobody is waiting any more');
  });

  test('approving into a full league is refused and the request stays', async () => {
    const first = await person(db, 'FullFirst', { publicName: 'Full_First' });
    const second = await person(db, 'FullSecond', { publicName: 'Full_Second' });
    const l = await newLeague(db, admin, 'Fills up', { visibility: 'public', cap: 2 });
    await asUser(db, first, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, second, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', l, first.id));
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', l, second.id)), /This league is full/);
    assert.equal(await memberCount(db, l, second.id), 0);
    assert.deepEqual((await requestRows(db, l)).map((x) => [x.user_id, x.status]), [[second.id, 'pending']]);
  });

  test('approving is refused for someone who never asked, who was already answered, or who is suspended now', async () => {
    const stranger = await person(db, 'NeverAsked', { publicName: 'Never_Asked' });
    const asker = await person(db, 'SuspendedAfter', { publicName: 'Suspended_After' });
    const l = await newLeague(db, admin, 'Refusals league', { visibility: 'public' });
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', l, stranger.id)), /no longer there/);
    await assert.rejects(asUser(db, admin, () => rpc(db, 'decline_league_join_request', l, stranger.id)), /no longer there/);
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    await q(db, `UPDATE public.profiles SET is_banned = true WHERE id = $1`, [asker.id]);
    await assert.rejects(asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', l, asker.id)), /cannot join public leagues right now/);
    assert.equal(await memberCount(db, l, asker.id), 0);
  });

  test('declining keeps them out for 7 days (they are told when they may ask again), then they can ask again', async () => {
    const asker = await person(db, 'DeclinedOne', { publicName: 'Declined_One' });
    const l = await newLeague(db, admin, 'Decline league', { visibility: 'public' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, admin, () => rpc(db, 'decline_league_join_request', l, asker.id));

    assert.equal(await memberCount(db, l, asker.id), 0);
    assert.equal((await asUser(db, admin, () => rpc(db, 'list_league_join_requests', l))).length, 0, 'a declined request is off the admin\'s list');
    assert.equal((await notices(db, asker.id, 'league_request_approved')).length, 0, 'a no is not announced');
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l).length, 0);

    const info = await asUser(db, asker, () => rpcJson(db, 'get_public_league', l));
    assert.equal(info.my_request, 'declined');
    assert.ok(new Date(info.my_request_retry_at) > new Date(Date.now() + 6 * 86400000), 'asking opens up about a week from now');
    await assert.rejects(asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l)), /not accepted. You can ask again on/);
    await assert.rejects(asUser(db, asker, () => rpc(db, 'cancel_league_join_request', l)).then(() => asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l))), /not accepted/,
      'taking the request back does not wipe a decline');

    await q(db, `UPDATE public.league_join_requests SET decided_at = now() - interval '8 days' WHERE league_id = $1 AND user_id = $2`, [l, asker.id]);
    assert.equal((await asUser(db, asker, () => rpcJson(db, 'get_public_league', l))).my_request, null);
    const again = await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    assert.equal(again.status, 'pending');
    assert.equal((await asUser(db, admin, () => rpc(db, 'list_league_join_requests', l))).length, 1);
  });

  test('decline and block: the request is gone, they can never ask again, and they are told they cannot join', async () => {
    const asker = await person(db, 'BlockedAsker', { publicName: 'Blocked_Asker' });
    const l = await newLeague(db, admin, 'Block league', { visibility: 'public' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, admin, () => rpc(db, 'decline_league_join_request', l, asker.id, true));
    assert.equal((await requestRows(db, l)).length, 0);
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_bans WHERE league_id = $1 AND user_id = $2`, [l, asker.id]))[0].n, 1);
    await assert.rejects(asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l)), /You cannot join this league/);
    assert.equal((await asUser(db, asker, () => rpcJson(db, 'get_public_league', l))).blocked_me, true);
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l).length, 0);
  });

  test('taking a request back removes it and the admin\'s notice; asking again later works', async () => {
    const asker = await person(db, 'Changer', { publicName: 'Changed_Mind' });
    const l = await newLeague(db, admin, 'Cancel league', { visibility: 'public' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, asker, () => rpc(db, 'cancel_league_join_request', l));
    assert.equal((await requestRows(db, l)).length, 0);
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l).length, 0);
    assert.equal((await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l))).status, 'pending');
    await assert.rejects(asUser(db, null, () => rpc(db, 'cancel_league_join_request', l), 'authenticated'), /Sign in first/);
    await assert.rejects(asAnon(db, () => rpc(db, 'cancel_league_join_request', l)), /permission denied/);
  });

  test('nobody can take back someone else\'s request', async () => {
    const asker = await person(db, 'Keeper', { publicName: 'Keeps_Request' });
    const other = await person(db, 'Meddler', { publicName: 'Meddles_Around' });
    const l = await newLeague(db, admin, 'Meddle league', { visibility: 'public' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, other, () => rpc(db, 'cancel_league_join_request', l));
    assert.equal((await requestRows(db, l)).length, 1);
  });

  test('the admin\'s one unread notice always shows the real number waiting, and stays one notice', async () => {
    const l = await newLeague(db, admin, 'Many asks', { visibility: 'public' });
    const people = [];
    for (let i = 0; i < 3; i += 1) {
      const p = await person(db, `Many${i}`, { publicName: `Many_${i}_Asks` });
      people.push(p);
      await asUser(db, p, () => rpcJson(db, 'request_to_join_public_league', l));
    }
    const mine = async () => (await notices(db, admin.id, 'league_join_request')).filter((n) => n.reference_id === l);
    let n = await mine();
    assert.equal(n.length, 1);
    assert.equal(n[0].title, '3 requests to join Many asks');
    assert.equal(n[0].body, 'Many_2_Asks and 2 more are waiting');
    assert.equal(n[0].metadata.pending, 3);

    await asUser(db, admin, () => rpcJson(db, 'approve_league_join_request', l, people[0].id));
    n = await mine();
    assert.equal(n.length, 1);
    assert.equal(n[0].title, '2 requests to join Many asks');
    assert.equal(n[0].is_read, false);

    // Once the admin has read it, the next request is a new notice.
    await q(db, `UPDATE public.notifications SET is_read = true WHERE user_id = $1 AND type = 'league_join_request' AND reference_id = $2`, [admin.id, l]);
    const extra = await person(db, 'ManyExtra', { publicName: 'Many_Extra' });
    await asUser(db, extra, () => rpcJson(db, 'request_to_join_public_league', l));
    n = await mine();
    assert.equal(n.length, 2);
    assert.equal(n.filter((x) => !x.is_read).length, 1);
    assert.equal(n.find((x) => !x.is_read).title, '3 requests to join Many asks');
  });

  test('a request ends when the person gets in another way, and when the league goes private', async () => {
    const invited = await person(db, 'InvitedToo', { publicName: 'Invited_Too' });
    const l = await newLeague(db, admin, 'Cleanup league', { visibility: 'public' });
    await asUser(db, invited, () => rpcJson(db, 'request_to_join_public_league', l));
    const [inv] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_user_id) VALUES ($1, $2, $3) RETURNING id`, [l, admin.id, invited.id]);
    await asUser(db, invited, () => rpcJson(db, 'accept_league_invite', inv.id));
    assert.equal(await memberCount(db, l, invited.id), 1);
    assert.equal((await requestRows(db, l)).length, 0, 'an invite makes the request pointless');

    const waiting = await person(db, 'StillWaiting', { publicName: 'Still_Waiting' });
    await asUser(db, waiting, () => rpcJson(db, 'request_to_join_public_league', l));
    assert.equal((await requestRows(db, l)).length, 1);
    await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', l, 'private'));
    assert.equal((await requestRows(db, l)).length, 0, 'a private league takes no requests');
    assert.equal((await notices(db, admin.id, 'league_join_request')).filter((x) => x.reference_id === l).length, 0);
    await assert.rejects(asUser(db, waiting, () => rpcJson(db, 'request_to_join_public_league', l)), /not open to new members/);
  });

  test('"Remove and block" also drops a request that person had waiting', async () => {
    const asker = await person(db, 'RemovedAsker', { publicName: 'Removed_Asker' });
    const l = await newLeague(db, admin, 'Remove-block league', { visibility: 'public' });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    await asUser(db, admin, () => rpc(db, 'remove_and_block_league_member', l, asker.id));
    assert.equal((await requestRows(db, l)).length, 0);
  });

  test('people see only their own requests, with the date a declined one opens up again', async () => {
    const a = await person(db, 'MineA', { publicName: 'Mine_A' });
    const b = await person(db, 'MineB', { publicName: 'Mine_B' });
    const l1 = await newLeague(db, admin, 'Mine one', { visibility: 'public' });
    const l2 = await newLeague(db, admin, 'Mine two', { visibility: 'public' });
    await asUser(db, a, () => rpcJson(db, 'request_to_join_public_league', l1));
    await asUser(db, a, () => rpcJson(db, 'request_to_join_public_league', l2));
    await asUser(db, b, () => rpcJson(db, 'request_to_join_public_league', l1));
    await asUser(db, admin, () => rpc(db, 'decline_league_join_request', l2, a.id));
    const mine = await asUser(db, a, () => rpc(db, 'list_my_league_requests'));
    assert.deepEqual(mine.map((r) => [r.league_id, r.status]).sort(), [[l1, 'pending'], [l2, 'declined']].sort());
    assert.equal(mine.find((r) => r.league_id === l1).retry_at, null);
    assert.ok(new Date(mine.find((r) => r.league_id === l2).retry_at) > new Date());
    assert.deepEqual((await asUser(db, b, () => rpc(db, 'list_my_league_requests'))).map((r) => r.league_id), [l1]);
    await assert.rejects(asAnon(db, () => rpc(db, 'list_my_league_requests')), /permission denied/);
  });

  test('get_public_league: only the admin sees how many are waiting; a signed-out visitor sees none of it', async () => {
    const asker = await person(db, 'CountAsker', { publicName: 'Count_Asker' });
    const member = await person(db, 'CountMember', { publicName: 'Count_Member' });
    const l = await newLeague(db, admin, 'Count league', { visibility: 'public', members: [member] });
    await asUser(db, asker, () => rpcJson(db, 'request_to_join_public_league', l));
    assert.equal((await asUser(db, admin, () => rpcJson(db, 'get_public_league', l))).pending_requests, 1);
    assert.equal((await asUser(db, member, () => rpcJson(db, 'get_public_league', l))).pending_requests, null);
    assert.equal((await asUser(db, asker, () => rpcJson(db, 'get_public_league', l))).pending_requests, null);
    const anon = await asAnon(db, () => rpcJson(db, 'get_public_league', l));
    assert.equal(anon.pending_requests, null);
    assert.equal(anon.my_request, null);
    assert.equal(anon.my_request_retry_at, null);
  });
});

describe('the cap holds for invites too, and private leagues have none', () => {
  let db;
  before(async () => { db = await setupWithMigrations(); });

  async function invite(league, admin, who) {
    const [inv] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_user_id) VALUES ($1, $2, $3) RETURNING id, token`, [league, admin.id, who.id]);
    return inv;
  }

  test('accepting an invite into a full public league is refused, by id or by link, and the invite stays unused', async () => {
    const admin = await person(db, 'CapInvAdmin', { publicName: 'Cap_Inv_Admin' });
    const league = await newLeague(db, admin, 'Full by invite', { visibility: 'public', cap: 2, members: [await person(db, 'CapInvM1', { publicName: 'Cap_Inv_M1' })] });
    const late = await person(db, 'CapInvLate', { publicName: 'Cap_Inv_Late' });
    const inv = await invite(league, admin, late);
    await assert.rejects(asUser(db, late, () => rpcJson(db, 'accept_league_invite', inv.id)), /This league is full/);
    await assert.rejects(asUser(db, late, () => rpcJson(db, 'accept_league_invite_by_token', inv.token)), /This league is full/);
    assert.equal((await q(db, `SELECT status FROM public.league_invites WHERE id = $1`, [inv.id]))[0].status, 'pending');
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1`, [league]))[0].n, 2);
  });

  test('someone who is already a member can accept another invite to a full league without an error', async () => {
    const admin = await person(db, 'CapDupAdmin', { publicName: 'Cap_Dup_Admin' });
    const member = await person(db, 'CapDupMember', { publicName: 'Cap_Dup_Member' });
    const league = await newLeague(db, admin, 'Full, already in', { visibility: 'public', cap: 2, members: [member] });
    const inv = await invite(league, admin, member);
    await asUser(db, member, () => rpcJson(db, 'accept_league_invite', inv.id));
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1`, [league]))[0].n, 2);
  });

  test('an invite with room left works as before', async () => {
    const admin = await person(db, 'RoomAdmin', { publicName: 'Room_Admin' });
    const league = await newLeague(db, admin, 'Room league', { visibility: 'public' });
    const guest = await person(db, 'RoomGuest');
    const inv = await invite(league, admin, guest);
    await asUser(db, guest, () => rpcJson(db, 'accept_league_invite', inv.id));
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [league, guest.id]))[0].n, 1);
  });
});

// ── 6. Removing and blocking ────────────────────────────────────────────────────────────────────────────────────

describe('remove_and_block_league_member', () => {
  let db; let admin; let victim; let bystander; let league;
  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'BlockAdmin', { publicName: 'Block_Admin' });
    victim = await person(db, 'BlockVictim', { publicName: 'Block_Victim' });
    bystander = await person(db, 'BlockBystander', { publicName: 'Block_Bystander' });
    league = await newLeague(db, admin, 'Blocking league', { visibility: 'public', members: [victim, bystander] });
  });

  test('only the admin can do it; not a member, not a stranger, not signed out, and not to themselves', async () => {
    await assert.rejects(asUser(db, bystander, () => rpc(db, 'remove_and_block_league_member', league, victim.id)), /Only the league admin/);
    await assert.rejects(asUser(db, null, () => rpc(db, 'remove_and_block_league_member', league, victim.id), 'authenticated'), /Sign in first/);
    await assert.rejects(asAnon(db, () => rpc(db, 'remove_and_block_league_member', league, victim.id)), /permission denied/);
    await assert.rejects(asUser(db, admin, () => rpc(db, 'remove_and_block_league_member', league, admin.id)), /cannot remove yourself/);
    await assert.rejects(asUser(db, admin, () => rpc(db, 'remove_and_block_league_member', league, null)), /cannot remove yourself/);
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1`, [league]))[0].n, 3);
  });

  test('the admin removes and blocks: they are out, they cannot rejoin, and nobody else is touched', async () => {
    await asUser(db, admin, () => rpc(db, 'remove_and_block_league_member', league, victim.id));
    assert.deepEqual((await q(db, `SELECT user_id FROM public.league_members WHERE league_id = $1 ORDER BY role`, [league])).map((r) => r.user_id).sort(),
      [admin.id, bystander.id].sort());
    await assert.rejects(asUser(db, victim, () => rpcJson(db, 'request_to_join_public_league', league)), /You cannot join this league/);
    assert.equal((await asUser(db, victim, () => rpcJson(db, 'get_public_league', league))).blocked_me, true, 'the blocked person is told');
    assert.equal((await asUser(db, bystander, () => rpcJson(db, 'get_public_league', league))).blocked_me, false, 'nobody else learns who is blocked');
    assert.equal((await asAnon(db, () => rpcJson(db, 'get_public_league', league))).blocked_me, false);
  });

  test('blocking twice is fine', async () => {
    await asUser(db, admin, () => rpc(db, 'remove_and_block_league_member', league, victim.id));
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_bans WHERE league_id = $1`, [league]))[0].n, 1);
  });

  test('the admin can still invite someone they blocked, and that invite works', async () => {
    const [inv] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_user_id) VALUES ($1, $2, $3) RETURNING id`, [league, admin.id, victim.id]);
    await asUser(db, victim, () => rpcJson(db, 'accept_league_invite', inv.id));
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [league, victim.id]))[0].n, 1);
  });

  test('the block list is closed to the web: no table access at all', async () => {
    await assert.rejects(asUser(db, admin, () => q(db, `SELECT * FROM public.league_bans`)), /permission denied/);
    await assert.rejects(asAnon(db, () => q(db, `SELECT * FROM public.league_bans`)), /permission denied/);
    await assert.rejects(asUser(db, victim, () => q(db, `DELETE FROM public.league_bans`)), /permission denied/);
  });

  test('a block follows the person only in that league', async () => {
    const other = await newLeague(db, admin, 'Another league', { visibility: 'public' });
    await admit(db, admin, victim, other);
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [other, victim.id]))[0].n, 1);
  });
});

// ── 7. People in a league, and who can read the invites ────────────────────────────────────────────────────────

describe('names, emails and invites in a public league', () => {
  let db; let admin; let ben; let cy; let outsider; let publicLeague; let privateLeague;
  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'PeopleAdmin', { publicName: 'People_Admin', avatar: 'https://img/pa.png' });
    ben = await person(db, 'PeopleBen', { publicName: 'People_Ben', avatar: 'https://img/pb.png' });
    cy = await person(db, 'PeopleCy', { avatar: 'https://img/pc.png' });
    outsider = await person(db, 'PeopleOutsider', { publicName: 'People_Outsider' });
    publicLeague = await newLeague(db, admin, 'People public', { members: [ben, cy], visibility: 'public' });
    privateLeague = await newLeague(db, admin, 'People private', { members: [ben, cy] });
  });

  test('a PRIVATE league is as before: league mates see name, photo and email; strangers and signed-out see nothing', async () => {
    const rows = await asUser(db, ben, () => rpc(db, 'get_league_profiles', privateLeague));
    assert.equal(rows.length, 3);
    const a = rows.find((r) => r.user_id === admin.id);
    assert.deepEqual([a.name, a.avatar_url, a.email], ['PeopleAdmin Real', 'https://img/pa.png', admin.email]);
    assert.deepEqual(await asUser(db, outsider, () => rpc(db, 'get_league_profiles', privateLeague)), []);
    assert.deepEqual(await asUser(db, null, () => rpc(db, 'get_league_profiles', privateLeague), 'authenticated'), []);
    await assert.rejects(asAnon(db, () => rpc(db, 'get_league_profiles', privateLeague)), /permission denied/);
  });

  test('a PUBLIC league: public names for everyone, "Member" with no photo when there is no public name, never an email', async () => {
    for (const viewer of [ben, admin, outsider]) {
      const rows = await asUser(db, viewer, () => rpc(db, 'get_league_profiles', publicLeague));
      assert.equal(rows.length, 3, `${viewer.label} sees the three members`);
      assert.deepEqual(rows.map((r) => r.email), [null, null, null], `${viewer.label}: no emails`);
      const byId = (u) => rows.find((r) => r.user_id === u.id);
      assert.deepEqual([byId(admin).name, byId(admin).avatar_url], ['People_Admin', 'https://img/pa.png']);
      assert.deepEqual([byId(ben).name, byId(ben).avatar_url], ['People_Ben', 'https://img/pb.png']);
      assert.deepEqual([byId(cy).name, byId(cy).avatar_url], ['Member', null]);
      assert.ok(!JSON.stringify(rows).includes('Real'), 'no profile names');
    }
  });

  test('signed out cannot call get_league_profiles even for a public league (standings carry the names)', async () => {
    await assert.rejects(asAnon(db, () => rpc(db, 'get_league_profiles', publicLeague)), /permission denied/);
    assert.deepEqual(await asUser(db, null, () => rpc(db, 'get_league_profiles', publicLeague), 'authenticated'), []);
  });

  test('someone who left a public league shows only to its members, and only by public name', async () => {
    const leaver = await person(db, 'PeopleLeaver', { publicName: 'People_Leaver' });
    const league = await newLeague(db, admin, 'People leaver league', { members: [leaver], visibility: 'public' });
    await q(db, `INSERT INTO public.league_messages (league_id, user_id, content) VALUES ($1, $2, 'old message')`, [league, leaver.id]);
    await q(db, `DELETE FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [league, leaver.id]);
    const asMember = await asUser(db, admin, () => rpc(db, 'get_league_profiles', league));
    assert.deepEqual(asMember.find((r) => r.user_id === leaver.id), { user_id: leaver.id, name: 'People_Leaver', avatar_url: null, email: null });
    const asOutsider = await asUser(db, outsider, () => rpc(db, 'get_league_profiles', league));
    assert.ok(!asOutsider.some((r) => r.user_id === leaver.id), 'a stranger does not get people who only posted');
  });

  test('pending invites in a public league are not readable by ordinary members; the admin, the sender and the invitee can read them', async () => {
    const invitee = await person(db, 'PeopleInvitee');
    const [byEmail] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_email) VALUES ($1, $2, 'secret.guest@example.test') RETURNING id`, [publicLeague, admin.id]);
    const [byUser] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_user_id) VALUES ($1, $2, $3) RETURNING id`, [publicLeague, admin.id, invitee.id]);
    const ids = async (who) => (await asUser(db, who, () => q(db, `SELECT id FROM public.league_invites WHERE league_id = $1`, [publicLeague]))).map((r) => r.id).sort();
    assert.deepEqual(await ids(ben), [], 'an ordinary member reads no invites (they hold email addresses)');
    assert.deepEqual(await ids(outsider), []);
    assert.deepEqual(await ids(admin), [byEmail.id, byUser.id].sort());
    assert.deepEqual(await ids(invitee), [byUser.id]);
    assert.deepEqual(await asAnon(db, () => q(db, `SELECT id FROM public.league_invites`)), []);
  });

  test('a person invited by email can still see their own invite in a public league', async () => {
    const guest = await person(db, 'PeopleEmailGuest');
    const [inv] = await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_email) VALUES ($1, $2, $3) RETURNING id`, [publicLeague, admin.id, guest.email]);
    assert.deepEqual((await asUser(db, guest, () => q(db, `SELECT id FROM public.league_invites WHERE league_id = $1`, [publicLeague]))).map((r) => r.id), [inv.id]);
  });

  test('in a PRIVATE league members still read the invites, as before', async () => {
    await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_email) VALUES ($1, $2, 'someone@example.test')`, [privateLeague, admin.id]);
    assert.equal((await asUser(db, ben, () => q(db, `SELECT id FROM public.league_invites WHERE league_id = $1`, [privateLeague]))).length, 1);
  });

  test('going public hides the invites from members at once; going private gives them back', async () => {
    const league = await newLeague(db, admin, 'Flip invites', { members: [ben] });
    await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_email) VALUES ($1, $2, 'flip@example.test')`, [league, admin.id]);
    const count = async () => (await asUser(db, ben, () => q(db, `SELECT id FROM public.league_invites WHERE league_id = $1`, [league]))).length;
    assert.equal(await count(), 1);
    await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'public'));
    assert.equal(await count(), 0);
    await asUser(db, admin, () => rpcJson(db, 'set_league_visibility', league, 'private'));
    assert.equal(await count(), 1);
  });
});

// ── 8. Drafts and chat ──────────────────────────────────────────────────────────────────────────────────────────

describe('starting a draft in a public league', () => {
  let db; let admin; let members; let league;
  const start = (who, entry) => asUser(db, who, () => rpcJson(db, 'start_league_scheduled_draft', entry));

  async function entry(leagueId, { playerIds = [], multi = true, notes = null } = {}) {
    const [e] = await q(db, `INSERT INTO public.league_drafts (league_id, draft_type, theme, categories, is_multiplayer, player_ids, notes)
                             VALUES ($1, 'year', '1999', ARRAY['Comedy','Drama/Romance'], $2, $3, $4) RETURNING id`,
      [leagueId, multi, playerIds, notes]);
    return e.id;
  }
  const seats = (draftId) => q(db, `SELECT participant_name, status, is_host FROM public.draft_participants WHERE draft_id = $1 ORDER BY participant_name`, [draftId]);

  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'StartAdmin', { publicName: 'Start_Admin' });
    members = [];
    for (let i = 1; i <= 7; i += 1) members.push(await person(db, `StartM${i}`, { publicName: `Start_M${i}` }));
    league = await newLeague(db, admin, 'Start league', { members, visibility: 'public' });
  });

  test('"everyone" is not allowed: no hand-picked players is refused', async () => {
    const e = await entry(league, { playerIds: [] });
    await assert.rejects(start(admin, e), /pick the 2 to 6 players/);
    assert.equal((await q(db, `SELECT draft_id FROM public.league_drafts WHERE id = $1`, [e]))[0].draft_id, null);
  });

  test('2 to 6 seats including the admin: one player alone, and seven, are refused', async () => {
    const alone = await entry(league, { playerIds: [admin.id] });
    await assert.rejects(start(admin, alone), /needs 2 to 6 players \(this one has 1\)/);
    const seven = await entry(league, { playerIds: members.slice(0, 6).map((m) => m.id) });
    await assert.rejects(start(admin, seven), /needs 2 to 6 players \(this one has 7\)/);
  });

  test('picked people who are not in the league do not count', async () => {
    const stranger = await person(db, 'StartStranger', { publicName: 'Start_Stranger' });
    const e = await entry(league, { playerIds: [stranger.id] });
    await assert.rejects(start(admin, e), /needs 2 to 6 players \(this one has 1\)/);
  });

  test('only the admin can start it', async () => {
    const e = await entry(league, { playerIds: [members[0].id] });
    await assert.rejects(start(members[0], e), /Only a league admin/);
  });

  test('it must be an online draft', async () => {
    const e = await entry(league, { playerIds: [members[0].id], multi: false });
    await assert.rejects(start(admin, e), /played online/);
  });

  test('everyone seated needs a public name', async () => {
    const nameless = await person(db, 'StartNameless');
    await q(db, `INSERT INTO public.league_members (league_id, user_id) VALUES ($1, $2)`, [league, nameless.id]);
    const e = await entry(league, { playerIds: [members[0].id, nameless.id] });
    await assert.rejects(start(admin, e), /needs a public name first \(1 of the players/);
    await q(db, `DELETE FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [league, nameless.id]);
  });

  test('hand-picked players are seated under their PUBLIC names, in the seats and in the list anyone can read', async () => {
    // The repo's name trigger (loaded by the test database) replaces a seat's name with the profile name; the
    // function sets the names again afterwards, so the seats still carry the public names.
    const e = await entry(league, { playerIds: [members[0].id, members[1].id], notes: 'Friday night' });
    const draftId = await start(admin, e);
    assert.deepEqual(await seats(draftId), [
      { participant_name: 'Start_Admin', status: 'joined', is_host: true },
      { participant_name: 'Start_M1', status: 'invited', is_host: false },
      { participant_name: 'Start_M2', status: 'invited', is_host: false },
    ]);
    const [d] = await q(db, `SELECT participants, title, theme, option, is_multiplayer, user_id FROM public.drafts WHERE id = $1`, [draftId]);
    assert.deepEqual([...d.participants].sort(), ['Start_Admin', 'Start_M1', 'Start_M2']);
    assert.equal(d.title, 'Friday night');
    assert.equal(d.theme, 'year');
    assert.equal(d.option, '1999');
    assert.equal(d.is_multiplayer, true);
    assert.equal(d.user_id, admin.id);
    assert.equal((await q(db, `SELECT draft_id FROM public.league_drafts WHERE id = $1`, [e]))[0].draft_id, draftId, 'the league entry points at the new draft');
    const everything = JSON.stringify([await seats(draftId), d.participants]);
    for (const hidden of ['Real', '@']) assert.ok(!everything.includes(hidden), `"${hidden}" must not be in the draft`);
  });

  test('six seats is fine, and starting an entry that is already open returns the same draft', async () => {
    const e = await entry(league, { playerIds: members.slice(0, 5).map((m) => m.id) });
    const draftId = await start(admin, e);
    assert.equal((await seats(draftId)).length, 6);
    assert.equal(await start(admin, e), draftId);
  });

  test('the names are right with the LIVE name trigger too (the one that keeps names it is given)', async () => {
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.set_participant_name_from_profile() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $function$
      BEGIN
        IF NEW.user_id IS NOT NULL AND
           (NEW.participant_name IS NULL OR trim(NEW.participant_name) = '' OR NEW.participant_name = auth.email()) THEN
          SELECT COALESCE(name, email) INTO NEW.participant_name FROM public.profiles WHERE id = NEW.user_id;
          IF NEW.participant_name IS NULL THEN NEW.participant_name = auth.email(); END IF;
        END IF;
        RETURN NEW;
      END;
      $function$;
    `);
    const e = await entry(league, { playerIds: [members[2].id, members[3].id] });
    const draftId = await start(admin, e);
    assert.deepEqual((await seats(draftId)).map((s) => s.participant_name), ['Start_Admin', 'Start_M3', 'Start_M4']);
  });

  test('a profile name that equals someone else\'s public name cannot make the seats collide', async () => {
    // Member 5's profile name is the same as member 6's public name. With the repo trigger the seats are first named
    // after profiles, so the final names would clash for a moment if they were set one at a time.
    await q(db, `UPDATE public.profiles SET name = 'Start_M6' WHERE id = $1`, [members[4].id]);
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.set_participant_name_from_profile() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $function$
      BEGIN
        IF NEW.user_id IS NOT NULL THEN
          SELECT COALESCE(name, email) INTO NEW.participant_name FROM public.profiles WHERE id = NEW.user_id;
          IF NEW.participant_name IS NULL THEN NEW.participant_name = auth.email(); END IF;
        END IF;
        RETURN NEW;
      END;
      $function$;
    `);
    const e = await entry(league, { playerIds: [members[4].id, members[5].id] });
    const draftId = await start(admin, e);
    assert.deepEqual((await seats(draftId)).map((s) => s.participant_name), ['Start_Admin', 'Start_M5', 'Start_M6']);
  });
});

describe('a PRIVATE league starts drafts exactly as before', () => {
  // The same scenario on a database with only the old function (v8) and on one with the new migrations: the drafts and
  // seats that come out must be identical.
  async function scenario(withMigrations) {
    const db = withMigrations ? await setupWithMigrations() : await setup();
    const admin = await makePlayer(db, { name: 'Ann Admin', email: 'ann.admin@example.test' });
    const ben = await makePlayer(db, { name: 'Ben', email: 'ben@example.test' });
    const cy = await makePlayer(db, { name: 'Cy', email: 'cy@example.test' });
    const drifter = await makePlayer(db, { name: null, email: 'no.name@example.test' });
    const league = uuid();
    await q(db, `INSERT INTO public.leagues (id, name, admin_id) VALUES ($1, 'Same league', $2)`, [league, admin.id]);
    await q(db, `INSERT INTO public.league_members (league_id, user_id, role) VALUES ($1, $2, 'admin')`, [league, admin.id]);
    for (const m of [ben, cy, drifter]) {
      await q(db, `INSERT INTO public.league_members (league_id, user_id) VALUES ($1, $2)`, [league, m.id]);
      await sleep(3);
    }
    const out = {};
    const cases = {
      everyone: { playerIds: [], multi: true, notes: null },
      picked: { playerIds: [ben.id, drifter.id], multi: true, notes: 'With notes' },
      local: { playerIds: [], multi: false, notes: null },
    };
    for (const [key, c] of Object.entries(cases)) {
      const [e] = await q(db, `INSERT INTO public.league_drafts (league_id, draft_type, theme, categories, is_multiplayer, player_ids, notes)
                               VALUES ($1, 'filmography', 'Steven Spielberg', ARRAY['Comedy'], $2, $3, $4) RETURNING id`, [league, c.multi, c.playerIds, c.notes]);
      const draftId = await asUser(db, admin, () => rpcJson(db, 'start_league_scheduled_draft', e.id));
      const [d] = await q(db, `SELECT title, theme, option, participants, categories, is_multiplayer FROM public.drafts WHERE id = $1`, [draftId]);
      const seats = await q(db, `SELECT participant_name, status, is_host, is_ai FROM public.draft_participants WHERE draft_id = $1 ORDER BY participant_name`, [draftId]);
      out[key] = { d, seats };
    }
    return out;
  }

  test('the same drafts and seats come out of the old and the new function', async () => {
    const before = await scenario(false);
    const after = await scenario(true);
    assert.deepEqual(after, before);
    assert.equal(before.everyone.seats.length, 4, 'sanity: "everyone" really seated every member');
    assert.equal(before.local.seats.length, 0, 'sanity: a local draft has no seats');
  });
});

describe('attaching drafts and chat in a public league', () => {
  let db; let admin; let member; let publicLeague; let privateLeague;
  before(async () => {
    db = await setupWithMigrations();
    admin = await person(db, 'ChatAdmin', { publicName: 'Chat_Admin' });
    member = await person(db, 'ChatMember', { publicName: 'Chat_Member' });
    publicLeague = await newLeague(db, admin, 'Public chat league', { members: [member], visibility: 'public' });
    privateLeague = await newLeague(db, admin, 'Private chat league', { members: [member] });
  });

  async function ownDraft(who) {
    const id = uuid();
    await q(db, `INSERT INTO public.drafts (id, user_id) VALUES ($1, $2)`, [id, who.id]);
    return id;
  }
  const attach = (who, league, draftId) => asUser(db, who, () => q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [league, draftId]));

  test('a member can attach their own draft to a PRIVATE league, but not to a public one', async () => {
    await attach(member, privateLeague, await ownDraft(member));
    await assert.rejects(attach(member, publicLeague, await ownDraft(member)), /row-level security/);
  });

  test('the admin can still attach a draft to their public league', async () => {
    await attach(admin, publicLeague, await ownDraft(admin));
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_drafts WHERE league_id = $1`, [publicLeague]))[0].n, 1);
  });

  test('a member cannot change a scheduled entry in a public league, even if some other rule would let them', async () => {
    await db.exec(`CREATE POLICY tmp_members_update ON public.league_drafts FOR UPDATE USING (public.is_league_member(league_id))`);
    try {
      const [pub] = await q(db, `INSERT INTO public.league_drafts (league_id, notes) VALUES ($1, 'before') RETURNING id`, [publicLeague]);
      const [priv] = await q(db, `INSERT INTO public.league_drafts (league_id, notes) VALUES ($1, 'before') RETURNING id`, [privateLeague]);
      await asUser(db, member, () => q(db, `UPDATE public.league_drafts SET notes = 'changed' WHERE id = ANY($1)`, [[pub.id, priv.id]]));
      const notes = Object.fromEntries((await q(db, `SELECT id, notes FROM public.league_drafts WHERE id = ANY($1)`, [[pub.id, priv.id]])).map((r) => [r.id, r.notes]));
      assert.equal(notes[priv.id], 'changed', 'private league: unchanged behaviour');
      assert.equal(notes[pub.id], 'before', 'public league: the member\'s change did nothing');
      await asUser(db, admin, () => q(db, `UPDATE public.league_drafts SET notes = 'admin edit' WHERE id = $1`, [pub.id]));
      assert.equal((await q(db, `SELECT notes FROM public.league_drafts WHERE id = $1`, [pub.id]))[0].notes, 'admin edit');
    } finally {
      await db.exec(`DROP POLICY tmp_members_update ON public.league_drafts`);
    }
  });

  const post = (who, league, content = 'hi', parent = null) => asUser(db, who, () => q(db,
    `INSERT INTO public.league_messages (league_id, user_id, content, parent_id) VALUES ($1, $2, $3, $4) RETURNING id`,
    [league, who.id, content, parent])).then((rows) => rows[0].id);
  const read = (who, league) => asUser(db, who, () => q(db, `SELECT content FROM public.league_messages WHERE league_id = $1`, [league]));
  const report = (who, message, reason = 'harassment', details = null) =>
    asUser(db, who, () => rpcJson(db, 'report_league_message', message, reason, details));
  const resolve = async (reportId, status) => q(db, `UPDATE public.player_reports SET status = $2 WHERE id = $1`, [reportId, status]);
  const reportsFor = (message) => q(db, `SELECT * FROM public.player_reports WHERE message_id = $1`, [message]);

  test('members can post in both kinds of league; outsiders and signed-out visitors can neither read nor post', async () => {
    const outsider = await person(db, 'ChatOutsider', { publicName: 'Chat_Outsider' });
    for (const league of [publicLeague, privateLeague]) {
      await post(member, league, 'from a member');
      await post(admin, league, 'from the admin');
      assert.equal((await read(member, league)).length, 2);
      assert.deepEqual(await read(outsider, league), []);
      assert.deepEqual(await asAnon(db, () => q(db, `SELECT content FROM public.league_messages WHERE league_id = $1`, [league])), []);
      await assert.rejects(post(outsider, league), /row-level security/);
    }
  });

  test('a stray open rule cannot widen who reads or posts', async () => {
    const league = await newLeague(db, admin, 'Drift league', { members: [member], visibility: 'public' });
    await post(member, league, 'secret');
    const outsider = await person(db, 'Drifter', { publicName: 'Drift_Er' });
    await db.exec(`CREATE POLICY tmp_read ON public.league_messages FOR SELECT USING (true);
                   CREATE POLICY tmp_post ON public.league_messages FOR INSERT WITH CHECK (true)`);
    try {
      assert.deepEqual(await read(outsider, league), []);
      await assert.rejects(post(outsider, league), /row-level security/);
    } finally {
      await db.exec(`DROP POLICY tmp_read ON public.league_messages; DROP POLICY tmp_post ON public.league_messages`);
    }
  });

  test('someone removed from the league stops seeing the messages', async () => {
    const leaver = await person(db, 'Leaver', { publicName: 'Lea_Ver' });
    const league = await newLeague(db, admin, 'Leaving league', { members: [leaver], visibility: 'public' });
    await post(leaver, league);
    await q(db, `DELETE FROM public.league_members WHERE league_id = $1 AND user_id = $2`, [league, leaver.id]);
    assert.deepEqual(await read(leaver, league), []);
    await assert.rejects(post(leaver, league), /row-level security/);
  });

  test('a message cannot be edited or moved, and a reply stays in its own league', async () => {
    const mine = await post(member, privateLeague, 'original');
    const stranger = await newLeague(db, await person(db, 'Elsewhere'), 'Not my league', { visibility: 'public' });
    await asUser(db, member, () => q(db, `UPDATE public.league_messages SET content = 'edited', league_id = $2 WHERE id = $1`, [mine, stranger]));
    const [row] = await q(db, `SELECT content, league_id FROM public.league_messages WHERE id = $1`, [mine]);
    assert.deepEqual(row, { content: 'original', league_id: privateLeague });
    await assert.rejects(post(member, publicLeague, 'reply', mine), /not there anymore/);
    await post(member, privateLeague, 'reply', mine);
  });

  test('the time on a message is the server time, whatever the screen sends', async () => {
    const [row] = await asUser(db, member, () => q(db,
      `INSERT INTO public.league_messages (league_id, user_id, content, created_at) VALUES ($1, $2, 'old', '2001-01-01') RETURNING created_at`,
      [publicLeague, member.id]));
    assert.ok(new Date(row.created_at).getFullYear() > 2001);
  });

  test('public league: 20 messages in 10 minutes, then wait. Private leagues have no limit', async () => {
    const chatty = await person(db, 'Chatty', { publicName: 'Chat_Ty' });
    const league = await newLeague(db, admin, 'Busy league', { members: [chatty], visibility: 'public' });
    const home = await newLeague(db, admin, 'Home league', { members: [chatty] });
    for (let i = 0; i < 20; i++) await post(chatty, league);
    await assert.rejects(post(chatty, league), /posting very quickly/);
    for (let i = 0; i < 21; i++) await post(chatty, home);
  });

  test('a suspended player cannot post in a public league', async () => {
    const banned = await person(db, 'Banned', { publicName: 'Ban_Ned' });
    const league = await newLeague(db, admin, 'Strict league', { members: [banned], visibility: 'public' });
    await q(db, `UPDATE public.profiles SET is_banned = true WHERE id = $1`, [banned.id]);
    await assert.rejects(post(banned, league), /suspended/);
    await q(db, `UPDATE public.profiles SET banned_until = now() - interval '1 day' WHERE id = $1`, [banned.id]);
    await post(banned, league);
  });

  test('a member can report a message once; the report keeps the text', async () => {
    const id = await post(admin, publicLeague, 'something rude');
    await report(member, id, 'harassment', 'please look');
    await report(member, id, 'spam');
    const rows = await reportsFor(id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reported_id, admin.id);
    assert.equal(rows[0].reporter_id, member.id);
    assert.match(rows[0].details, /Public chat league: something rude \(Reporter added: please look\)/);
  });

  test('a very long message and note still fit in a report', async () => {
    const id = await post(admin, publicLeague, 'x'.repeat(2000));
    await report(member, id, 'spam', 'y'.repeat(400));
    const [row] = await reportsFor(id);
    assert.ok(row.details.length <= 500);
    assert.match(row.details, /Reporter added: y{150}\)$/);
  });

  test('no reporting your own message, from outside the league, signed out, or without a reason', async () => {
    const id = await post(member, publicLeague, 'mine');
    const outsider = await person(db, 'Snoop', { publicName: 'Sn_Oop' });
    await assert.rejects(report(member, id), /cannot report yourself/);
    await assert.rejects(report(outsider, id), /not there anymore/);
    await assert.rejects(asAnon(db, () => rpcJson(db, 'report_league_message', id, 'spam', null)), /permission denied/);
    await assert.rejects(report(admin, id, 'cheating'), /Choose a reason/);
    assert.deepEqual(await reportsFor(id), []);
  });

  test('warn or ban on a message report removes the message; dismiss keeps it', async () => {
    for (const [status, left] of [['dismissed', 1], ['warned', 0], ['banned', 0]]) {
      const id = await post(member, publicLeague, `will be ${status}`);
      await report(admin, id);
      const [r] = await reportsFor(id);
      await resolve(r.id, status);
      assert.equal((await q(db, `SELECT count(*)::int AS n FROM public.league_messages WHERE id = $1`, [id]))[0].n, left, status);
      assert.match((await reportsFor(id))[0].details, /will be/, 'the report still says what was written');
    }
  });
});

// ── 9. Reporting ────────────────────────────────────────────────────────────────────────────────────────────────

describe('reporting a public league', () => {
  test('a signed-in stranger reports it through report_player against the admin, with the league name in the details', async () => {
    const db = await setupWithMigrations();
    const admin = await person(db, 'RepAdmin', { publicName: 'Rep_Admin' });
    const reporter = await person(db, 'RepReporter', { publicName: 'Rep_Reporter' });
    const league = await newLeague(db, admin, 'Reported league', { visibility: 'public' });
    await asUser(db, reporter, () => q(db, `SELECT public.report_player($1, NULL, 'abusive_name', $2)`, [admin.id, 'League: Reported league']));
    const rows = await q(db, `SELECT reporter_id, reported_id, draft_id, reason, details, status FROM public.player_reports`);
    assert.deepEqual(rows, [{ reporter_id: reporter.id, reported_id: admin.id, draft_id: null, reason: 'abusive_name', details: 'League: Reported league', status: 'open' }]);
    const open = await asUser(db, { id: admin.id, email: 'contact@roberthamill.design' }, () => rpc(db, 'admin_list_reports', 'open', 50));
    assert.equal(open.length, 1, 'it lands on the admin reports page');
    assert.equal(league.length > 0, true);
  });
});

// ── 10. Nothing a stranger can reach holds an email ─────────────────────────────────────────────────────────────

describe('no email address anywhere a stranger can look', () => {
  test('every function and view, as a signed-out visitor, a stranger and a member', async () => {
    const db = await setupWithMigrations();
    const admin = await person(db, 'SweepAdmin', { publicName: 'Sweep_Admin', avatar: 'https://img/sa.png' });
    const ben = await person(db, 'SweepBen', { publicName: 'Sweep_Ben' });
    const cy = await person(db, 'SweepCy'); // no public name
    const stranger = await person(db, 'SweepStranger', { publicName: 'Sweep_Stranger' });
    const league = await newLeague(db, admin, 'Sweep league', { members: [ben, cy], visibility: 'public' });
    await finishedDraft(db, league, [{ user: admin, score: 3 }, { user: ben, score: 2 }, { user: cy, score: 1 }]);
    await q(db, `INSERT INTO public.league_invites (league_id, invited_by, invited_email) VALUES ($1, $2, 'sweep.invitee@example.test')`, [league, admin.id]);
    // a draft started from the league, seated under public names
    const [e] = await q(db, `INSERT INTO public.league_drafts (league_id, draft_type, theme, categories, is_multiplayer, player_ids) VALUES ($1, 'year', '1999', ARRAY['Comedy'], true, $2) RETURNING id`, [league, [ben.id]]);
    const startedId = await asUser(db, admin, () => rpcJson(db, 'start_league_scheduled_draft', e.id));
    const emails = [admin, ben, cy, stranger].map((p) => p.email).concat('sweep.invitee@example.test');

    const looks = async (who) => {
      const out = {};
      out.header = await rpcJson(db, 'get_public_league', league);
      out.list = await rpc(db, 'list_public_leagues', 100);
      out.drafts = await rpc(db, 'get_public_league_drafts', league);
      out.standings = await q(db, `SELECT * FROM public.league_standings`);
      out.season = await q(db, `SELECT * FROM public.league_season_standings`);
      out.leagues = await q(db, `SELECT * FROM public.leagues`);
      out.invites = await q(db, `SELECT * FROM public.league_invites`);
      out.seats = await q(db, `SELECT participant_name FROM public.draft_participants WHERE draft_id = $1`, [startedId]);
      out.draft = await q(db, `SELECT participants FROM public.drafts WHERE id = $1`, [startedId]);
      return out;
    };
    const signedOut = await asAnon(db, () => looks());
    const asStranger = await asUser(db, stranger, async () => ({ ...(await looks()), profiles: await rpc(db, 'get_league_profiles', league) }));
    const asMember = await asUser(db, ben, async () => ({ ...(await looks()), profiles: await rpc(db, 'get_league_profiles', league) }));
    for (const [who, seen] of Object.entries({ signedOut, asStranger, asMember })) {
      const text = JSON.stringify(seen);
      for (const email of emails) assert.ok(!text.includes(email), `${who} can see ${email}`);
      assert.ok(!text.includes('Real'), `${who} can see a profile name`);
      assert.ok(!/[\w.]+@[\w.]+/.test(text), `${who} sees something email-shaped`);
    }
    assert.equal(asMember.profiles.length, 3);
    assert.deepEqual(asMember.invites, [], 'a member of a public league reads no invites');
  });
});
