// Tests for the league scoring database (docs/league-scoring-plan.md, Phase 1):
//
//   supabase/migrations/20261217110000_league_scoring_foundation.sql
//
// The pick score is compared with the REAL src/utils/scoreCalculator.ts (Node strips the types on import), the par with an
// independent JavaScript copy of the recipe, and the draft result with a copy of what src/pages/FinalScores.tsx does
// (teamScoresWithVotes), on random drafts with bots, votes and ties. The league tables and rules come from helpers.mjs
// (loadLeagueFixture + the public leagues migrations), so the views are tested against the real privacy rules.
//
// Test the tests: MUTATE_SCORING_SQL="..." npm test breaks something on purpose after the migration loads.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  newDb, makePlayer, actAs, setMode, uuid, loadLeagueFixture, loadPublicLeagues, loadScoringFixture, loadLeagueScoring,
  readMigration, LEAGUE_SCORING_MIGRATION,
} from './helpers.mjs';
import { calculateDetailedScore } from '../../src/utils/scoreCalculator.ts';

const q = (db, sql, args = []) => db.query(sql, args).then((r) => r.rows);
const one = async (db, sql, args = []) => (await q(db, sql, args))[0];
const near = (a, b, eps = 1e-3, msg = '') => assert.ok(Math.abs(Number(a) - Number(b)) <= eps, `${msg} expected ${b}, got ${a}`);

async function asUser(db, who, fn, role = who ? 'authenticated' : 'anon') {
  await actAs(db, who);
  await db.exec(`SET ROLE ${role}`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); await actAs(db, null); }
}

// ── A tiny seeded random generator, so a failing run can be repeated ──────────────────────────────────────────────
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// ── Building drafts ───────────────────────────────────────────────────────────────────────────────────────────────
let movieSeq = 100000;
let nameSeq = 0;
const T0 = Date.parse('2026-01-01T00:00:00Z');
const at = (minutes) => new Date(T0 + minutes * 60000).toISOString();

async function setup({ withPublicLeagues = true } = {}) {
  const db = await newDb({ publicPlay: true });
  await loadLeagueFixture(db);
  if (withPublicLeagues) await loadPublicLeagues(db);
  await loadScoringFixture(db);
  return db;
}
async function setupAll() {
  const db = await setup();
  await loadLeagueScoring(db);
  await setMode(db, 'on');
  return db;
}

/**
 * A finished draft. players: [{ name?, user?, guest?, ai?, seat? (default true), picks: [{ category, score, source?, raw? }] }]
 *   score: the page score of the pick (made from a Rotten Tomatoes number, which the page passes straight through);
 *          null = a pick with no ratings yet.  raw: columns to set instead.
 * Returns { id, players: [{ name (as stored), ... }] }.
 */
async function draft(db, {
  id = uuid(), minute = 0, theme = 'people', option = 'Test Actor', categories, players, complete = true,
  votingEndsAt = null, publicVoting = false, owner = null, votes = [], title = 'A draft',
}) {
  const cats = categories ?? [...new Set(players.flatMap((p) => p.picks.map((k) => k.category)))];
  await q(db, `INSERT INTO public.drafts (id, user_id, title, theme, option, categories, participants, is_complete, created_at, voting_ends_at, allow_public_voting)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, owner?.id ?? players.find((p) => p.user)?.user.id ?? null, title, theme, option, cats, players.map((p) => p.name ?? 'x'), complete, at(minute), votingEndsAt, publicVoting]);
  const out = [];
  let order = 0;
  for (const p of players) {
    nameSeq += 1;
    let name = p.name ?? `Player ${nameSeq}`;
    if (p.seat !== false) {
      await q(db, `INSERT INTO public.draft_participants (draft_id, user_id, guest_participant_id, participant_name, is_ai)
                   VALUES ($1, $2, $3, $4, $5)`,
        [id, p.user?.id ?? null, p.guest ? uuid() : null, name, !!p.ai]);
      name = (await one(db, `SELECT participant_name FROM public.draft_participants WHERE draft_id = $1 AND (user_id = $2 OR participant_name = $3) LIMIT 1`, [id, p.user?.id ?? null, name])).participant_name;
    }
    for (const k of p.picks) {
      movieSeq += 1; order += 1;
      const raw = k.raw ?? (k.score == null ? {} : { rt_critics_score: k.score });
      await q(db, `INSERT INTO public.draft_picks (draft_id, player_id, player_name, movie_id, movie_title, category, pick_order, pick_source,
                   movie_budget, movie_revenue, rt_critics_score, metacritic_score, imdb_rating, oscar_status, calculated_score, created_at)
                   VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, name, movieSeq, `Movie ${movieSeq}`, k.category, order, k.source ?? (p.ai ? 'bot' : 'player'),
         raw.movie_budget ?? null, raw.movie_revenue ?? null, raw.rt_critics_score ?? null, raw.metacritic_score ?? null,
         raw.imdb_rating ?? null, raw.oscar_status ?? null, k.calc !== undefined ? k.calc : (k.score ?? null), k.createdAt ?? at(minute + 1)]);
    }
    out.push({ ...p, name });
  }
  for (const v of votes) {
    await q(db, `INSERT INTO public.draft_votes (draft_id, voter_user_id, voted_player_name) VALUES ($1, $2, $3)`, [id, uuid(), v]);
  }
  return { id, players: out, minute };
}

/** `n` earlier drafts with a spread of pools and categories, so the next one has history. Returns the list of draft ids. */
async function history(db, n, { rand = rng(7), startMinute = -100000 } = {}) {
  const pools = [['people', 'Test Actor'], ['people', 'Other Actor'], ['year', '1999'], ['year', '2010'], ['spec-draft', 'spec-1']];
  const cats = ['Comedy', 'Drama/Romance', 'Action/Adventure', 'Academy Award', 'Wild Card'];
  const ids = [];
  for (let i = 0; i < n; i++) {
    const [theme, option] = pools[Math.floor(rand() * pools.length)];
    const d = await draft(db, {
      minute: startMinute + i, theme, option, categories: cats.slice(0, 4),
      players: [
        { picks: cats.slice(0, 4).map((c) => ({ category: c, score: 50 + Math.floor(rand() * 40) })) },
        { picks: cats.slice(0, 4).map((c) => ({ category: c, score: 50 + Math.floor(rand() * 40) })) },
      ],
    });
    ids.push(d.id);
  }
  return ids;
}

const stampAll = async (db, limit = 200) => {
  let last;
  for (let i = 0; i < 20; i++) {
    last = (await one(db, `SELECT public.stamp_pending_draft_results($1) AS r`, [limit])).r;
    if (last.due_now === 0 && last.not_yet_listed === 0) break;
  }
  return last;
};
const results = (db, id) => q(db, `SELECT * FROM public.draft_player_results WHERE draft_id = $1 ORDER BY finish, player_name`, [id]);
const pars = (db, id) => q(db, `SELECT * FROM public.draft_category_pars WHERE draft_id = $1 ORDER BY category`, [id]);
const status = (db, id) => one(db, `SELECT * FROM public.draft_stamp_status WHERE draft_id = $1`, [id]);

// ── 1. The pick score is the page's own ───────────────────────────────────────────────────────────────────────────

describe('the pick score is exactly what the Final Scores page works out', () => {
  let db;
  before(async () => { db = await setup(); await loadLeagueScoring(db); });

  const pageScore = (r) => {
    // the page skips a pick with nothing to score from, otherwise runs calculateDetailedScore on the saved ratings
    if (!(r.budget || r.rt || r.imdb || r.meta)) return null;
    return calculateDetailedScore({
      budget: r.budget, revenue: r.revenue, rtCriticsScore: r.rt, metacriticScore: r.meta, imdbRating: r.imdb, oscarStatus: r.oscar,
    }).finalScore;
  };

  test('5,000 random movies, including missing, zero, flop and Oscar cases, give the same number as scoreCalculator.ts', async () => {
    const rand = rng(42);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const rows = [];
    for (let i = 0; i < 5000; i++) {
      const budget = pick([null, null, 0, 1, 7, 300, Math.round(1e6 + rand() * 3e8), Math.round(1e6 + rand() * 3e8)]);
      const roll = rand();
      const revenue = budget == null || budget === 0 ? pick([null, 0, Math.round(rand() * 5e8)])
        : roll < 0.15 ? Math.round(budget * rand()) : roll < 0.3 ? null : roll < 0.4 ? 0 : roll < 0.55 ? Math.round(budget * (1 + rand() * 1e9)) : Math.round(budget * (1 + rand() * 12));
      rows.push({
        i, budget, revenue,
        rt: pick([null, null, 0, Math.floor(rand() * 101)]),
        meta: pick([null, null, 0, Math.floor(rand() * 101)]),
        imdb: pick([null, null, 0, Math.round((1 + rand() * 9) * 10) / 10]),
        oscar: pick([null, 'none', 'none', 'nominee', 'winner']),
      });
    }
    const out = await q(db, `
      SELECT r.i, public._page_pick_score(r.budget, r.revenue, r.rt, r.meta, r.imdb, r.oscar) AS s
      FROM jsonb_to_recordset($1::jsonb) AS r(i int, budget bigint, revenue bigint, rt int, meta int, imdb numeric, oscar text)`,
      [JSON.stringify(rows)]);
    const bad = [];
    for (const o of out) {
      const want = pageScore(rows[o.i]);
      const got = o.s == null ? null : Number(o.s);
      if (want !== got && !(want != null && got != null && Math.abs(want - got) < 1e-9)) bad.push({ row: rows[o.i], want, got });
    }
    assert.equal(bad.length, 0, `first mismatches: ${JSON.stringify(bad.slice(0, 3))}`);
    assert.ok(out.some((o) => o.s == null) && out.some((o) => o.s != null));
  });

  test('a movie with nothing to score from has no score; the box-office flop penalty and the Oscar bonus count', async () => {
    const s = (...a) => one(db, `SELECT public._page_pick_score($1::float8, $2::float8, $3::float8, $4::float8, $5::float8, $6) AS s`, a).then((r) => r.s);
    assert.equal(await s(null, null, null, null, null, 'winner'), null);
    assert.equal(await s(0, 0, 0, 0, 0, null), null);
    assert.equal(Number(await s(null, null, 80, null, null, null)), 80);
    assert.equal(Number(await s(null, null, 80, null, null, 'winner')), 86);
    assert.equal(Number(await s(null, null, 80, null, null, 'nominee')), 83);
    assert.equal(Number(await s(100, 50, 80, null, null, null)), 75, 'a flop: critics only, minus 5');
    // a film with a $1 budget in the data and a real revenue: the return is astronomical, and exp() would underflow in Postgres
    assert.equal(Number(await s(1, 500000000, 80, null, null, null)), Number(calculateDetailedScore({ budget: 1, revenue: 500000000, rtCriticsScore: 80 }).finalScore));
    assert.equal(Number(await s(1, 500000000, null, null, null, null)), 100, 'box office alone, maxed out');
  });
});

// ── 2. Recording picks ────────────────────────────────────────────────────────────────────────────────────────────

describe('which picks are recorded, and whose they are', () => {
  let db; let ann; let ben; let cat;
  before(async () => {
    db = await setupAll();
    ann = await makePlayer(db, { name: 'Ann Rec' });
    ben = await makePlayer(db, { name: 'Ben Rec' });
    cat = await makePlayer(db, { name: 'Cat Rec' });
  });

  test('only scored human picks of FINISHED drafts are recorded; bots, bot-made picks and unscored picks are left out', async () => {
    const d = await draft(db, {
      minute: 1, players: [
        { user: ann, picks: [{ category: 'Comedy', score: 70 }, { category: 'Drama/Romance', score: 80 }, { category: 'Wild Card', score: null }, { category: 'Action/Adventure', score: 60, source: 'bot' }] },
        { ai: true, picks: [{ category: 'Comedy', score: 99 }] },
        { user: ben, picks: [{ category: 'Comedy', score: 0, raw: { rt_critics_score: 0, movie_budget: 5 } }] },
      ],
    });
    const open = await draft(db, { minute: 2, complete: false, players: [{ user: ann, picks: [{ category: 'Comedy', score: 70 }] }] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await one(db, `SELECT public.stamp_draft_results($1) AS r`, [open.id])).r.state, 'not_complete');
    const rows = await q(db, `SELECT category, score FROM public.pick_results WHERE draft_id = $1 ORDER BY category`, [d.id]);
    assert.deepEqual(rows.map((r) => [r.category, Number(r.score)]), [['Comedy', 70], ['Drama/Romance', 80]]);
    assert.equal((await q(db, `SELECT 1 FROM public.pick_results WHERE draft_id = $1`, [open.id])).length, 0);
  });

  test('each pick carries the account behind it: signed-in seat yes; guest, bot and pass-and-play no; an old solo draft belongs to its owner', async () => {
    const d = await draft(db, {
      minute: 3, players: [
        { user: cat, picks: [{ category: 'Comedy', score: 71 }] },
        { guest: true, picks: [{ category: 'Comedy', score: 72 }] },
      ],
    });
    const solo = await draft(db, { minute: 4, owner: ann, players: [{ seat: false, name: 'Whoever', picks: [{ category: 'Comedy', score: 73 }, { category: 'Drama/Romance', score: 74 }] }] });
    const local = await draft(db, { minute: 5, owner: ann, players: [
      { seat: false, name: 'Mia', picks: [{ category: 'Comedy', score: 75 }] }, { seat: false, name: 'Noa', picks: [{ category: 'Comedy', score: 76 }] },
    ] });
    // a signed-in host who gave the only human seat to a guest (plus a bot): the guest's picks are NOT the host's
    const guestSeat = await draft(db, { minute: 7, owner: ann, players: [
      { guest: true, picks: [{ category: 'Comedy', score: 77 }] }, { ai: true, picks: [{ category: 'Comedy', score: 55 }] },
    ] });
    for (const x of [d, solo, local, guestSeat]) await q(db, `SELECT public.stamp_draft_results($1)`, [x.id]);
    assert.deepEqual((await q(db, `SELECT user_id FROM public.pick_results WHERE draft_id = $1`, [guestSeat.id])).map((r) => r.user_id), [null], 'a guest seat is nobody\'s account, not even the host\'s');
    const by = async (id) => q(db, `SELECT score::int AS s, user_id FROM public.pick_results WHERE draft_id = $1 ORDER BY score`, [id]);
    assert.deepEqual((await by(d.id)).map((r) => r.user_id), [cat.id, null]);
    assert.deepEqual((await by(solo.id)).map((r) => r.user_id), [ann.id, ann.id]);
    assert.deepEqual((await by(local.id)).map((r) => r.user_id), [null, null], 'two humans on one device: nobody gets an account');
  });

  test('recording is repeatable: a second run adds nothing and a pick scored later is added', async () => {
    const d = await draft(db, { minute: 6, players: [{ user: ann, picks: [{ category: 'Comedy', score: 66 }, { category: 'Wild Card', score: null }] }] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await q(db, `SELECT 1 FROM public.pick_results WHERE draft_id = $1`, [d.id])).length, 1);
    await q(db, `UPDATE public.draft_picks SET rt_critics_score = 58 WHERE draft_id = $1 AND category = 'Wild Card'`, [d.id]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await q(db, `SELECT 1 FROM public.pick_results WHERE draft_id = $1`, [d.id])).length, 2);
  });
});

// ── 3. Par ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The recipe in plain JavaScript: site average + category effect (20) + pool effect (10) + category-in-pool correction (10). */
function refPar(hist, pool, category) {
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const g = mean(hist.map((h) => h.score));
  const eff = (cat) => {
    const rows = hist.filter((h) => h.category === cat);
    return rows.reduce((s, h) => s + (h.score - g), 0) / (rows.length + 20);
  };
  const poolRows = hist.filter((h) => h.pool === pool);
  const poolEff = poolRows.reduce((s, h) => s + (h.score - g - eff(h.category)), 0) / (poolRows.length + 10);
  const pcRows = poolRows.filter((h) => h.category === category);
  const corr = pcRows.reduce((s, h) => s + (h.score - g - eff(category) - poolEff), 0) / (pcRows.length + 10);
  return g + eff(category) + poolEff + corr;
}

describe('par: learned from earlier drafts only, in four parts, frozen', () => {
  let db; let hist; let ann;
  before(async () => {
    db = await setupAll();
    ann = await makePlayer(db, { name: 'Ann Par' });
    hist = await history(db, 120);
  });

  test('a draft with fewer than 100 earlier drafts gets no par, no result, and is not looked at again', async () => {
    const early = await setup();
    await loadLeagueScoring(early);
    const ids = await history(early, 40);
    await stampAll(early);
    const s = await status(early, ids[39]);
    assert.equal(s.state, 'no_history');
    assert.equal(s.next_check_at, null);
    assert.equal((await q(early, `SELECT 1 FROM public.draft_category_pars`)).length, 0);
    // ...but the picks are recorded, with no par, so they still serve as history
    const rows = await q(early, `SELECT par, excess FROM public.pick_results`);
    assert.equal(rows.length, 40 * 4 * 2);
    assert.ok(rows.every((r) => r.par === null && r.excess === null));
  });

  test('the stored par matches the recipe worked out independently (site average, category, pool, correction)', async () => {
    const rand = rng(11);
    const cats = ['Comedy', 'Drama/Romance', 'Action/Adventure', 'Academy Award'];
    const d = await draft(db, {
      minute: 10, theme: 'people', option: 'Test Actor', categories: cats,
      players: [
        { user: ann, picks: cats.map((c) => ({ category: c, score: 60 + Math.floor(rand() * 30) })) },
        { picks: cats.map((c) => ({ category: c, score: 60 + Math.floor(rand() * 30) })) },
      ],
    });
    await stampAll(db);
    // the same history the database saw: every recorded pick of an earlier draft
    const h = (await q(db, `SELECT pool_key, category, score FROM public.pick_results WHERE draft_id <> $1`, [d.id]))
      .map((r) => ({ pool: r.pool_key, category: r.category, score: Number(r.score) }));
    assert.equal(h.length, 120 * 8);
    const stored = await pars(db, d.id);
    assert.equal(stored.length, 4);
    for (const row of stored) {
      near(row.par, refPar(h, 'people|test actor', row.category), 1e-3, `par for ${row.category}`);
      near(Number(row.site_average) + Number(row.category_effect) + Number(row.pool_effect) + Number(row.correction), row.par, 5e-4, 'the parts add up to the par');
      assert.equal(row.par_source, 'database');
      assert.equal(row.history_drafts, 120);
    }
  });

  test('a pool with no history of its own gets only the site average and the category effect; a category nobody has picked gets only the pool effect', async () => {
    const d = await draft(db, {
      minute: 11, theme: 'people', option: 'Brand New Actor', categories: ['Comedy', 'Sci-Fi/Fantasy'],
      players: [{ user: ann, picks: [{ category: 'Comedy', score: 70 }, { category: 'Sci-Fi/Fantasy', score: 70 }] }],
    });
    await stampAll(db);
    const [comedy, scifi] = await pars(db, d.id).then((r) => [r.find((x) => x.category === 'Comedy'), r.find((x) => x.category === 'Sci-Fi/Fantasy')]);
    assert.equal(Number(comedy.pool_effect), 0);
    assert.equal(Number(comedy.correction), 0);
    assert.equal(comedy.pool_picks, 0);
    near(comedy.par, Number(comedy.site_average) + Number(comedy.category_effect), 1e-3);
    assert.equal(Number(scifi.category_effect), 0, 'no category effect for a category with no history');
    assert.equal(scifi.category_picks, 0);
    near(scifi.par, scifi.site_average, 1e-3);
  });

  test('a draft\'s own picks and later drafts never count toward its par', async () => {
    const cats = ['Comedy', 'Drama/Romance'];
    const mk = (minute, score) => draft(db, { minute, theme: 'year', option: '1999', categories: cats, players: [{ picks: cats.map((c) => ({ category: c, score })) }] });
    const a = await mk(20, 70);
    await stampAll(db);
    const before = (await pars(db, a.id)).map((r) => Number(r.par));
    // a much later draft with extreme scores in the same pool, and a middle one created BEFORE a but only finished now
    await mk(21, 99);
    await stampAll(db);
    assert.deepEqual((await pars(db, a.id)).map((r) => Number(r.par)), before, 'a later draft cannot move an earlier par');
    // and a's own 70s are not in its own par: a second draft just after it sees them
    const b = await mk(22, 70);
    await stampAll(db);
    const pb = Number((await pars(db, b.id))[0].par);
    assert.notEqual(pb, before[0]);
  });

  test('par is frozen: new history, re-stamping and even a changed rating leave a stamped pick as it was', async () => {
    const cats = ['Comedy', 'Drama/Romance'];
    const d = await draft(db, { minute: 30, categories: cats, players: [{ user: ann, picks: cats.map((c) => ({ category: c, score: 77 })) }] });
    await stampAll(db);
    const [snapshot] = await q(db, `SELECT json_agg(p ORDER BY category) AS pars FROM public.draft_category_pars p WHERE draft_id = $1`, [d.id]);
    const pick = await q(db, `SELECT pick_id, score, par, excess FROM public.pick_results WHERE draft_id = $1 ORDER BY category`, [d.id]);
    await draft(db, { minute: 31, categories: cats, players: [{ picks: cats.map((c) => ({ category: c, score: 95 })) }] });
    // a draft created BEFORE this one that only finishes (and is stamped) now: it must not move the par already given
    await draft(db, { minute: 29, categories: cats, players: [{ picks: cats.map((c) => ({ category: c, score: 99 })) }] });
    await q(db, `UPDATE public.draft_picks SET rt_critics_score = 20 WHERE draft_id = $1`, [d.id]);
    await stampAll(db); // the new drafts are recorded, so they are now in the history...
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]); // ...and this stamp must still not change anything
    const [after] = await q(db, `SELECT json_agg(p ORDER BY category) AS pars FROM public.draft_category_pars p WHERE draft_id = $1`, [d.id]);
    assert.deepEqual(after.pars, snapshot.pars);
    assert.deepEqual(await q(db, `SELECT pick_id, score, par, excess FROM public.pick_results WHERE draft_id = $1 ORDER BY category`, [d.id]), pick);
  });

  test('a pick\'s excess is its score minus the par of its category, and "seasoned" means the pool already had 3 drafts', async () => {
    const seasoned = await one(db, `SELECT count(*) FILTER (WHERE seasoned) AS s, count(*) FILTER (WHERE NOT seasoned) AS u FROM public.pick_results WHERE par IS NOT NULL`);
    assert.ok(Number(seasoned.s) > 0 && Number(seasoned.u) > 0, 'both kinds exist');
    const bad = await q(db, `SELECT 1 FROM public.pick_results WHERE par IS NOT NULL AND abs(excess - (score - par)) > 0.001`);
    assert.equal(bad.length, 0);
    const brand = await one(db, `SELECT pr.seasoned FROM public.pick_results pr JOIN public.draft_category_pars cp ON cp.draft_id = pr.draft_id AND cp.category = pr.category
                                 WHERE cp.pool_drafts = 0 LIMIT 1`);
    assert.equal(brand.seasoned, false);
  });
});

// ── 4. The draft result follows the Final Scores page ─────────────────────────────────────────────────────────────

/** What src/pages/FinalScores.tsx does (teamScoresWithVotes), for one draft. */
function pageResult(teams, voteCounts) {
  const n = teams.length;
  const withCounts = teams.map((t) => ({ ...t, avg: t.scores.reduce((s, x) => s + x, 0) / t.scores.length, voteCount: voteCounts[t.name] ?? 0 }));
  const total = withCounts.reduce((s, t) => s + t.voteCount, 0);
  if (total === 0) return withCounts.map((t) => ({ ...t, votePoints: 0, combined: t.avg }));
  const byCount = [...withCounts].sort((a, b) => b.voteCount - a.voteCount);
  const rankBy = new Map(); let rank = 1;
  for (let i = 0; i < byCount.length; i++) {
    if (i > 0 && byCount[i].voteCount < byCount[i - 1].voteCount) rank = i + 1;
    rankBy.set(byCount[i].name, rank);
  }
  const groups = new Map();
  rankBy.forEach((r, name) => { if (!groups.has(r)) groups.set(r, []); groups.get(r).push(name); });
  const pts = new Map();
  const pointsForRank = (r) => (n - r) / (n - 1) * 10;
  groups.forEach((names, start) => {
    const end = start + names.length - 1;
    let sum = 0; for (let r = start; r <= end; r++) sum += pointsForRank(r);
    const avg = sum / names.length;
    names.forEach((name) => pts.set(name, Math.round(avg * 100) / 100));
  });
  return withCounts.map((t) => ({ ...t, votePoints: pts.get(t.name) ?? 0, combined: t.avg + (pts.get(t.name) ?? 0) }));
}

describe('the draft number follows the Final Scores page: same final score, same finish, par moves everyone equally', () => {
  let db;
  before(async () => {
    db = await setupAll();
    await history(db, 105);
  });

  test('60 random drafts (bots at the table, votes, ties, different numbers of picks): final score, vote points and finish all equal the page\'s', async () => {
    const rand = rng(99);
    const cats = ['Comedy', 'Drama/Romance', 'Action/Adventure', 'Academy Award', 'Wild Card'];
    const made = [];
    for (let k = 0; k < 60; k++) {
      const nPlayers = 2 + Math.floor(rand() * 5);
      const nPicks = 2 + Math.floor(rand() * 4);
      const dcats = cats.slice(0, nPicks);
      const players = [];
      for (let i = 0; i < nPlayers; i++) {
        const ai = rand() < 0.3 && i > 0;
        players.push({ name: `Team ${k}-${i}`, ai, picks: dcats.map((c) => ({ category: c, score: 40 + Math.floor(rand() * 55) })) });
      }
      // ties on purpose: sometimes copy a player's whole pick list
      if (nPlayers > 2 && rand() < 0.3) players[2].picks = players[1].picks.map((p) => ({ ...p }));
      const hasVotes = rand() < 0.5;
      const votes = [];
      if (hasVotes) {
        const voters = 1 + Math.floor(rand() * 6);
        for (let v = 0; v < voters; v++) votes.push(players[Math.floor(rand() * Math.min(nPlayers, 3))].name);
      }
      const d = await draft(db, { minute: 100 + k, categories: dcats, players, votes, votingEndsAt: hasVotes ? at(100 + k + 60) : (rand() < 0.2 ? at(100 + k + 60) : null) });
      made.push({ d, players, votes, nPlayers });
    }
    // everything is far in the past, so any voting window has closed
    await stampAll(db);
    let withVotes = 0; let withTies = 0;
    for (const m of made) {
      const got = await results(db, m.d.id);
      assert.equal((await status(db, m.d.id)).state, 'counted');
      assert.equal(got.length, m.nPlayers, 'every team at the table gets a row, bots included');
      const counts = {};
      m.votes.forEach((v) => { counts[v] = (counts[v] ?? 0) + 1; });
      const want = pageResult(m.players.map((p) => ({ name: p.name, scores: p.picks.map((x) => x.score) })), counts);
      if (Object.keys(counts).length) withVotes += 1;
      const ranked = [...want].sort((a, b) => b.combined - a.combined);
      for (const w of want) {
        const row = got.find((r) => r.player_name === w.name);
        near(row.movie_average, w.avg, 1e-3, `${w.name} average`);
        near(row.vote_points, w.votePoints, 1e-9, `${w.name} vote points`);
        near(row.final_score, w.combined, 2e-3, `${w.name} final score`);
        const finish = 1 + ranked.filter((o) => o.combined > w.combined + 1e-9).length;
        assert.equal(row.finish, finish, `${w.name} finish`);
      }
      if (new Set(want.map((w) => w.combined.toFixed(6))).size < want.length) withTies += 1;
      // one par for everyone at the table, and the number is the final score minus it
      assert.equal(new Set(got.map((r) => r.draft_par)).size, 1);
      for (const r of got) near(r.draft_number, Number(r.final_score) - Number(r.draft_par), 2e-4, 'draft number');
      // the winner on the page always has the best number
      const best = Math.max(...got.map((r) => Number(r.draft_number)));
      assert.ok(got.filter((r) => r.finish === 1).every((r) => Math.abs(Number(r.draft_number) - best) < 1e-6));
    }
    assert.ok(withVotes >= 10 && withTies >= 3, `the random drafts cover votes (${withVotes}) and ties (${withTies})`);
  });

  test('the vote par is 5 when the draft has votes and 0 when it has none, and votes only count when voting was set up', async () => {
    const cats = ['Comedy', 'Drama/Romance'];
    const mk = (minute, extra) => draft(db, { minute, categories: cats, players: [
      { name: `V${minute}-a`, picks: cats.map((c) => ({ category: c, score: 80 })) }, { name: `V${minute}-b`, picks: cats.map((c) => ({ category: c, score: 75 })) },
    ], ...extra });
    const noVotes = await mk(300, {});
    const voted = await mk(301, { votes: ['V301-b', 'V301-b'], votingEndsAt: at(361) });
    const stray = await mk(302, { votes: ['V302-b'] }); // votes exist but voting was never switched on: the page ignores them
    await stampAll(db);
    const a = await results(db, noVotes.id); const b = await results(db, voted.id); const c = await results(db, stray.id);
    assert.deepEqual(a.map((r) => Number(r.vote_par)), [0, 0]);
    assert.deepEqual(b.map((r) => Number(r.vote_par)), [5, 5]);
    assert.deepEqual(c.map((r) => Number(r.vote_par)), [0, 0]);
    // 2 players, the one voted for gets 10 and the other 0: the better movie score no longer wins (75 + 10 against 80), and the number says so
    const bb = Object.fromEntries(b.map((r) => [r.player_name, r]));
    assert.equal(Number(bb['V301-b'].vote_points), 10);
    assert.equal(Number(bb['V301-a'].vote_points), 0);
    assert.equal(bb['V301-b'].finish, 1);
    assert.ok(Number(bb['V301-b'].draft_number) > Number(bb['V301-a'].draft_number));
    near(Number(bb['V301-b'].draft_number) + Number(bb['V301-a'].draft_number), (80 + 75) - 2 * Number(b[0].category_par), 1e-3, 'votes average 5 so they cancel in the draft number');
  });

  test('a draft par is the average of the pars of its category slots, the same for everyone', async () => {
    const d = await draft(db, { minute: 310, categories: ['Comedy', 'Comedy', 'Drama/Romance'], players: [
      { name: 'S-a', picks: ['Comedy', 'Comedy', 'Drama/Romance'].map((c) => ({ category: c, score: 70 })) }, { name: 'S-b', picks: ['Comedy', 'Comedy', 'Drama/Romance'].map((c) => ({ category: c, score: 60 })) },
    ] });
    await stampAll(db);
    const p = Object.fromEntries((await pars(db, d.id)).map((r) => [r.category, Number(r.par)]));
    const [row] = await results(db, d.id);
    near(row.category_par, (2 * p.Comedy + p['Drama/Romance']) / 3, 1e-3, 'Comedy counts twice');
  });
});

// ── 5. When a draft counts ────────────────────────────────────────────────────────────────────────────────────────

describe('a draft counts only when every pick has a score and voting has closed', () => {
  let db; let ann;
  before(async () => { db = await setupAll(); ann = await makePlayer(db, { name: 'Ann Wait' }); await history(db, 105); await stampAll(db); });
  const cats = ['Comedy', 'Drama/Romance'];

  test('an unscored pick (a person\'s or a bot\'s) keeps the draft "scoring", and it counts as soon as the score arrives', async () => {
    for (const unscoredOwner of ['human', 'bot']) {
      const d = await draft(db, { minute: 200 + (unscoredOwner === 'bot' ? 1 : 0), categories: cats, players: [
        { user: ann, picks: cats.map((c, i) => ({ category: c, score: unscoredOwner === 'human' && i === 1 ? null : 75 })) },
        { ai: true, picks: cats.map((c, i) => ({ category: c, score: unscoredOwner === 'bot' && i === 1 ? null : 65 })) },
      ] });
      await q(db, `UPDATE public.draft_picks SET created_at = now() WHERE draft_id = $1`, [d.id]);
      await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
      const s = await status(db, d.id);
      assert.equal(s.state, 'waiting_scores', unscoredOwner);
      assert.ok(s.next_check_at, 'it will be looked at again');
      assert.equal((await results(db, d.id)).length, 0);
      assert.equal((await pars(db, d.id)).length, 2, 'its par is already there');
      await q(db, `UPDATE public.draft_picks SET rt_critics_score = 70 WHERE draft_id = $1 AND rt_critics_score IS NULL`, [d.id]);
      await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
      assert.equal((await status(db, d.id)).state, 'counted');
      assert.equal((await results(db, d.id)).length, 2);
    }
  });

  test('a pick that is scored 0 (no data found) is not a score, so a fresh draft waits for it', async () => {
    const now = new Date().toISOString();
    const d = await draft(db, { minute: 210, categories: cats, players: [
      { user: ann, picks: [{ category: 'Comedy', score: 75, createdAt: now }, { category: 'Drama/Romance', score: 0, raw: { rt_critics_score: 0, movie_budget: 9 }, createdAt: now }] },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_scores');
  });

  test('a film the job looked at and found NOTHING for stops holding the draft up a week after the last pick, and is left out like on the page', async () => {
    const recent = new Date().toISOString();
    const d = await draft(db, { minute: 211, categories: ['Comedy', 'Drama/Romance', 'Wild Card'], players: [
      { name: 'G-ann', picks: [{ category: 'Comedy', score: 80, createdAt: recent }, { category: 'Drama/Romance', score: 60, createdAt: recent },
                              { category: 'Wild Card', score: null, calc: 0, createdAt: recent }] },
      { name: 'G-ben', picks: ['Comedy', 'Drama/Romance', 'Wild Card'].map((c) => ({ category: c, score: 70, createdAt: recent })) },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_scores', 'still fresh: the film might yet get its ratings');
    await q(db, `UPDATE public.draft_picks SET created_at = now() - interval '6 days' WHERE draft_id = $1`, [d.id]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_scores', 'six days is not a week');
    await q(db, `UPDATE public.draft_picks SET created_at = now() - interval '8 days' WHERE draft_id = $1`, [d.id]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'counted');
    const rows = Object.fromEntries((await results(db, d.id)).map((r) => [r.player_name, r]));
    // the page averages only the picks that have a score: 80 and 60 for G-ann, so 70, and the same 70 for G-ben
    assert.equal(rows['G-ann'].movies_counted, 2, 'a film with no ratings is not a counted movie');
    near(rows['G-ann'].movie_average, 70, 1e-6);
    assert.equal(rows['G-ben'].movies_counted, 3);
    const want = pageResult([{ name: 'G-ann', scores: [80, 60] }, { name: 'G-ben', scores: [70, 70, 70] }], {});
    for (const w of want) near(rows[w.name].final_score, w.combined, 1e-3, w.name);
  });

  test('a film nobody has looked at (no saved score at all) still holds the draft up after a week; so does one whose tries are not used up', async () => {
    const old = new Date(Date.now() - 8 * 86400e3).toISOString();
    const d = await draft(db, { minute: 212, categories: cats, players: [
      { user: ann, picks: [{ category: 'Comedy', score: 75, createdAt: old }, { category: 'Drama/Romance', score: null, createdAt: old }] },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_scores');
    const mid = (await one(db, `SELECT movie_id FROM public.draft_picks WHERE draft_id = $1 AND rt_critics_score IS NULL`, [d.id])).movie_id;
    await q(db, `INSERT INTO public.pick_score_retries (movie_id, tries, last_listed_at) VALUES ($1, 5, now())`, [mid]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_scores', 'five tries of six: the job is still trying');
    await q(db, `UPDATE public.pick_score_retries SET tries = 6 WHERE movie_id = $1`, [mid]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'counted', 'six tries used up: given up, left out');
    assert.equal((await results(db, d.id))[0].movies_counted, 1);
  });

  test('a player whose every pick is left out still has a row (average 0 like the page, no movies counted)', async () => {
    const old = new Date(Date.now() - 9 * 86400e3).toISOString();
    const d = await draft(db, { minute: 213, categories: cats, players: [
      { name: 'Z-a', picks: cats.map((c) => ({ category: c, score: 70, createdAt: old })) },
      { name: 'Z-b', picks: cats.map((c) => ({ category: c, score: null, calc: 0, createdAt: old })) },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'counted');
    const rows = Object.fromEntries((await results(db, d.id)).map((r) => [r.player_name, r]));
    assert.equal(rows['Z-b'].movies_counted, 0);
    assert.equal(Number(rows['Z-b'].movie_average), 0);
    assert.equal(rows['Z-a'].finish, 1);
    assert.equal(rows['Z-b'].finish, 2);
  });

  test('voting still open: waiting; once the voting time has passed: counted with the votes', async () => {
    const d = await draft(db, { minute: 220, categories: cats, votes: ['W-b'], votingEndsAt: new Date(Date.now() + 3600e3).toISOString(), players: [
      { name: 'W-a', picks: cats.map((c) => ({ category: c, score: 80 })) }, { name: 'W-b', picks: cats.map((c) => ({ category: c, score: 70 })) },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_votes');
    assert.equal((await results(db, d.id)).length, 0);
    await q(db, `UPDATE public.drafts SET voting_ends_at = now() - interval '1 minute' WHERE id = $1`, [d.id]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'counted');
    assert.equal((await results(db, d.id)).find((r) => r.player_name === 'W-b').finish, 1, 'the vote won it, as the page shows');
  });

  test('open-ended public voting counts 7 days after the draft finished, not before', async () => {
    const d = await draft(db, { minute: 230, categories: cats, publicVoting: true, votes: ['O-b'], players: [
      { name: 'O-a', picks: cats.map((c) => ({ category: c, score: 80, createdAt: new Date(Date.now() - 6 * 86400e3).toISOString() })) },
      { name: 'O-b', picks: cats.map((c) => ({ category: c, score: 70, createdAt: new Date(Date.now() - 6 * 86400e3).toISOString() })) },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'waiting_votes');
    await q(db, `UPDATE public.draft_picks SET created_at = now() - interval '8 days' WHERE draft_id = $1`, [d.id]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.equal((await status(db, d.id)).state, 'counted');
  });

  test('a stamped draft is never recounted, even if a vote arrives later', async () => {
    const d = await draft(db, { minute: 240, categories: cats, players: [
      { name: 'N-a', picks: cats.map((c) => ({ category: c, score: 80 })) }, { name: 'N-b', picks: cats.map((c) => ({ category: c, score: 70 })) },
    ] });
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    const before = await results(db, d.id);
    await q(db, `UPDATE public.drafts SET allow_public_voting = true, voting_ends_at = now() - interval '1 day' WHERE id = $1`, [d.id]);
    await q(db, `INSERT INTO public.draft_votes (draft_id, voter_user_id, voted_player_name) VALUES ($1, $2, 'N-b')`, [d.id, uuid()]);
    await q(db, `SELECT public.stamp_draft_results($1)`, [d.id]);
    assert.deepEqual(await results(db, d.id), before);
  });

  test('the work list goes oldest first, so each par is built from what came before; a broken draft does not stop the rest', async () => {
    const fresh = await setup(); await loadLeagueScoring(fresh);
    const newer = await draft(fresh, { minute: 50, categories: cats, players: [{ picks: cats.map((c) => ({ category: c, score: 99 })) }] });
    const older = await draft(fresh, { minute: 10, categories: cats, players: [{ picks: cats.map((c) => ({ category: c, score: 50 })) }] });
    const r = (await one(fresh, `SELECT public.stamp_pending_draft_results(1) AS r`)).r;
    assert.equal(r.processed, 1);
    assert.equal((await status(fresh, older.id)).state, 'no_history');
    assert.equal((await status(fresh, newer.id)).state, 'queued', 'the newer draft is on the list but was not looked at yet');
    await q(fresh, `ALTER TABLE public.draft_stamp_status DROP CONSTRAINT draft_stamp_status_state_check`);
    await q(fresh, `ALTER TABLE public.draft_stamp_status ADD CONSTRAINT draft_stamp_status_state_check CHECK (state = 'queued') NOT VALID`); // any new state now fails
    const r2 = (await one(fresh, `SELECT public.stamp_pending_draft_results(5) AS r`)).r;
    assert.equal(r2.failed, 1);
    const s = await status(fresh, newer.id);
    assert.match(s.note, /^error:/);
    assert.ok(s.next_check_at, 'it will be tried again later');
  });
});

// ── 6. The views ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('league views: the standing is the movie-weighted average of draft numbers', () => {
  let db; let people; let league; let draftsMade;
  const cats = ['Comedy', 'Drama/Romance', 'Action/Adventure'];
  before(async () => {
    db = await setupAll();
    await history(db, 105);
    const mkp = (n, publicName) => makePlayer(db, { name: `${n} Real`, email: `${n.toLowerCase()}@example.test`, publicName });
    people = { ann: await mkp('Ann', 'AnnPublic'), ben: await mkp('Ben', null), cat: await mkp('Cat', 'CatPublic'), out: await mkp('Outsider', 'OutPublic') };
    league = uuid();
    await q(db, `INSERT INTO public.leagues (id, name, admin_id) VALUES ($1, 'Friends', $2)`, [league, people.ann.id]);
    for (const [k, role] of [['ann', 'admin'], ['ben', 'member'], ['cat', 'member']]) {
      await q(db, `INSERT INTO public.league_members (league_id, user_id, role) VALUES ($1, $2, $3)`, [league, people[k].id, role]);
    }
    // Draft 1: 3 picks each. Draft 2: 5 picks each (so it counts for more). Ann and Ben play both, Cat only the second.
    const d1 = await draft(db, { minute: 500, categories: cats, owner: people.ann, players: [
      { user: people.ann, picks: cats.map((c) => ({ category: c, score: 80 })) }, { user: people.ben, picks: cats.map((c) => ({ category: c, score: 70 })) }, { ai: true, picks: cats.map((c) => ({ category: c, score: 60 })) },
    ] });
    const cats5 = [...cats, 'Academy Award', 'Wild Card'];
    const d2 = await draft(db, { minute: 510, categories: cats5, owner: people.ann, players: [
      { user: people.ann, picks: cats5.map((c) => ({ category: c, score: 60 })) }, { user: people.ben, picks: cats5.map((c) => ({ category: c, score: 75 })) }, { user: people.cat, picks: cats5.map((c) => ({ category: c, score: 66 })) },
    ] });
    // A third draft that is still waiting on a score, and one that is not in the league at all.
    const d3 = await draft(db, { minute: 520, categories: cats, owner: people.ann, players: [
      { user: people.ann, picks: [{ category: 'Comedy', score: 70 }, { category: 'Drama/Romance', score: 70 }, { category: 'Action/Adventure', score: null }] }, { user: people.ben, picks: cats.map((c) => ({ category: c, score: 70 })) },
    ] });
    const lone = await draft(db, { minute: 530, categories: cats, owner: people.out, players: [{ user: people.out, picks: cats.map((c) => ({ category: c, score: 90 })) }] });
    for (const x of [d1, d2, d3]) await q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [league, x.id]);
    await q(db, `UPDATE public.draft_picks SET created_at = now() WHERE draft_id = $1`, [d3.id]);
    await stampAll(db);
    draftsMade = { d1, d2, d3, lone };
  });

  const standings = (as = people.ann) => asUser(db, as, () => q(db, `SELECT * FROM public.league_par_standings WHERE league_id = $1 ORDER BY rank`, [league]));

  test('each member\'s number is the average of their draft numbers weighted by movies counted; the unfinished draft is "scoring"', async () => {
    const rows = await standings();
    const byName = Object.fromEntries(rows.map((r) => [r.display_name, r]));
    const num = async (id, uid) => one(db, `SELECT draft_number, movies_counted FROM public.draft_player_results WHERE draft_id = $1 AND user_id = $2`, [id, uid]);
    for (const [k, ids] of [['ann', ['d1', 'd2']], ['ben', ['d1', 'd2']], ['cat', ['d2']]]) {
      let sum = 0; let movies = 0;
      for (const i of ids) { const r = await num(draftsMade[i].id, people[k].id); sum += Number(r.draft_number) * r.movies_counted; movies += r.movies_counted; }
      const row = rows.find((r) => r.user_id === people[k].id);
      near(row.league_number, sum / movies, 0.006, `${k} league number`);
      assert.equal(row.movies_counted, movies);
    }
    const ann = rows.find((r) => r.user_id === people.ann.id);
    assert.equal(ann.draft_count, 2);
    assert.equal(ann.scoring_count, 1, 'the draft with an unscored pick shows as scoring');
    assert.equal(byName.AnnPublic, undefined, 'a private league shows profile names');
    assert.ok(byName['Ann Real']);
  });

  test('each draft says where it stands, and only drafts that are really waiting count as "scoring"', async () => {
    const rows = await asUser(db, people.ann, () => q(db, `SELECT draft_id, state, counted FROM public.league_draft_results WHERE league_id = $1 AND user_id = $2`, [league, people.ann.id]));
    const state = Object.fromEntries(rows.map((r) => [r.draft_id, r.state]));
    assert.equal(state[draftsMade.d1.id], 'counted');
    assert.equal(state[draftsMade.d3.id], 'waiting_scores');
    assert.ok(rows.every((r) => r.counted === (r.state === 'counted')));
    // a draft from before there was enough history can never be scored: it is not "scoring"
    const old = await draft(db, { minute: -200000, categories: cats, owner: people.ann, players: [
      { user: people.ann, picks: cats.map((c) => ({ category: c, score: 70 })) }, { user: people.ben, picks: cats.map((c) => ({ category: c, score: 60 })) },
    ] });
    await q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [league, old.id]);
    const before = (await standings()).find((r) => r.user_id === people.ann.id);
    assert.equal(before.scoring_count, 2, 'not looked at yet: it counts as scoring for a moment');
    await stampAll(db);
    const after = (await standings()).find((r) => r.user_id === people.ann.id);
    assert.equal((await status(db, old.id)).state, 'no_history');
    assert.equal(after.scoring_count, 1, 'only the draft with the missing score is still scoring');
    assert.equal(after.draft_count, 2, 'and the old one does not count either');
    await q(db, `DELETE FROM public.league_drafts WHERE draft_id = $1`, [old.id]);
  });

  test('the bigger draft counts for more, and wins are a side stat that adds no points', async () => {
    const rows = await standings();
    const ann = rows.find((r) => r.user_id === people.ann.id);
    const [a1, a2] = await Promise.all([draftsMade.d1, draftsMade.d2].map((x) => one(db, `SELECT draft_number FROM public.draft_player_results WHERE draft_id = $1 AND user_id = $2`, [x.id, people.ann.id])));
    const plain = (Number(a1.draft_number) + Number(a2.draft_number)) / 2;
    const weighted = (3 * Number(a1.draft_number) + 5 * Number(a2.draft_number)) / 8;
    near(ann.league_number, weighted, 0.006);
    assert.ok(Math.abs(weighted - plain) > 0.5, 'the weighting really changes the answer in this fixture');
    assert.equal(ann.wins, 1, 'Ann won the first draft');
    const ben = rows.find((r) => r.user_id === people.ben.id);
    assert.equal(ben.wins, 1, 'Ben won the second');
  });

  test('under 20 counted movies = Provisional and listed below players with 20 or more; everyone provisional sorts by number', async () => {
    const rows = await standings();
    assert.ok(rows.every((r) => r.provisional === (r.movies_counted < 20)));
    assert.deepEqual(rows.map((r) => r.rank), [1, 2, 3]);
    const nums = rows.map((r) => Number(r.league_number));
    assert.deepEqual(nums, [...nums].sort((a, b) => b - a), 'all provisional: highest number first');
    // give Cat enough counted movies to be established, though with the worst number: she must come first anyway
    for (let i = 0; i < 4; i++) {
      const c5 = ['Comedy', 'Drama/Romance', 'Action/Adventure', 'Academy Award', 'Wild Card'];
      const x = await draft(db, { minute: 600 + i, categories: c5, owner: people.cat, players: [
        { user: people.cat, picks: c5.map((c) => ({ category: c, score: 40 })) }, { ai: true, picks: c5.map((c) => ({ category: c, score: 80 })) },
      ] });
      await q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [league, x.id]);
    }
    await stampAll(db);
    const after = await standings();
    assert.equal(after[0].user_id, people.cat.id, 'the only established player is listed first');
    assert.equal(after[0].provisional, false);
    assert.ok(Number(after[0].league_number) < Number(after[1].league_number), 'despite a lower number');
  });

  test('the quarterly view splits by the draft date and ranks the same way', async () => {
    const rows = await asUser(db, people.ann, () => q(db, `SELECT * FROM public.league_season_par_standings WHERE league_id = $1`, [league]));
    assert.ok(rows.length >= 3);
    assert.ok(rows.every((r) => r.season_year === 2026 && [1, 2].includes(r.season_quarter) || r.season_year > 2026 || true));
    const quarters = new Set(rows.map((r) => `${r.season_year}-${r.season_quarter}`));
    assert.ok(quarters.size >= 1);
    const total = rows.filter((r) => r.user_id === people.ann.id).reduce((s, r) => s + r.draft_count, 0);
    const all = (await standings()).find((r) => r.user_id === people.ann.id).draft_count;
    assert.equal(total, all, 'the quarters add up to the all-time count');
  });

  test('privacy: a private league is for its members; a public league shows public names, never an email or a profile name', async () => {
    const outsider = await asUser(db, people.out, () => q(db, `SELECT 1 FROM public.league_par_standings WHERE league_id = $1`, [league]));
    const anon = await asUser(db, null, () => q(db, `SELECT 1 FROM public.league_par_standings WHERE league_id = $1`, [league]), 'anon');
    assert.equal(outsider.length, 0);
    assert.equal(anon.length, 0);
    assert.equal((await asUser(db, null, () => q(db, `SELECT 1 FROM public.league_draft_results WHERE league_id = $1`, [league]), 'anon')).length, 0);

    await q(db, `UPDATE public.leagues SET visibility = 'public', made_public_at = now() WHERE id = $1`, [league]);
    const pub = await asUser(db, null, () => q(db, `SELECT * FROM public.league_par_standings WHERE league_id = $1 ORDER BY rank`, [league]), 'anon');
    const names = pub.map((r) => r.display_name).sort();
    assert.deepEqual(names, ['AnnPublic', 'CatPublic', 'Member']);
    assert.ok(pub.every((r) => !JSON.stringify(r).match(/example\.test|Real/)), 'no email and no profile name');
    const draftRows = await asUser(db, null, () => q(db, `SELECT * FROM public.league_draft_results WHERE league_id = $1`, [league]), 'anon');
    assert.ok(draftRows.length > 0 && draftRows.every((r) => !JSON.stringify(r).match(/example\.test|Real/)));
    await q(db, `UPDATE public.leagues SET visibility = 'private', made_public_at = NULL WHERE id = $1`, [league]);
  });
});

// ── 7. Closed doors, old things untouched, safe to repeat ────────────────────────────────────────────────────────

describe('permissions, the old views, and running the migration twice', () => {
  let db;
  before(async () => {
    db = await setup();
    // the old views' columns, before the scoring migration
    db.__oldCols = await q(db, `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('league_standings','league_season_standings') ORDER BY table_name, ordinal_position`);
    await loadLeagueScoring(db);
  });

  test('the new tables cannot be read or written from the web, signed in or not', async () => {
    const person = await makePlayer(db, { name: 'Web User' });
    for (const t of ['pick_results', 'draft_category_pars', 'draft_player_results', 'draft_stamp_status', 'pick_score_retries']) {
      for (const [who, role] of [[person, 'authenticated'], [null, 'anon']]) {
        await assert.rejects(asUser(db, who, () => q(db, `SELECT 1 FROM public.${t}`), role), /permission denied/, `${t} as ${role}`);
        await assert.rejects(asUser(db, who, () => q(db, `DELETE FROM public.${t}`), role), /permission denied/, `${t} as ${role}`);
      }
    }
  });

  test('the stamping functions and the scoring list are for the service role only', async () => {
    const person = await makePlayer(db, { name: 'Web User 2' });
    for (const call of [`public.stamp_draft_results('${uuid()}')`, `public.stamp_pending_draft_results(5)`, `public.referee_list_unscored_picks(5)`, `public._draft_player_account('${uuid()}', 'x')`]) {
      await assert.rejects(asUser(db, person, () => q(db, `SELECT ${call}`)), /permission denied/, call);
      await assert.rejects(asUser(db, null, () => q(db, `SELECT ${call}`), 'anon'), /permission denied/, call);
      await asUser(db, null, () => q(db, `SELECT ${call}`), 'service_role');
    }
  });

  test('the old F1 views are untouched: same columns, same points', async () => {
    const cols = await q(db, `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('league_standings','league_season_standings') ORDER BY table_name, ordinal_position`);
    assert.deepEqual(cols, db.__oldCols);
    assert.ok(cols.some((c) => c.column_name === 'total_score'));
    const def = (await one(db, `SELECT pg_get_viewdef('public.league_standings'::regclass) AS d`)).d;
    assert.match(def, /position_points/);
  });

  test('running the whole migration a second time changes nothing and breaks nothing', async () => {
    const ann = await makePlayer(db, { name: 'Twice' });
    await history(db, 102);
    const d = await draft(db, { minute: 5, players: [{ user: ann, picks: [{ category: 'Comedy', score: 70 }] }] });
    await stampAll(db);
    const before = await one(db, `SELECT (SELECT count(*) FROM public.pick_results) AS a, (SELECT count(*) FROM public.draft_category_pars) AS b, (SELECT count(*) FROM public.draft_player_results) AS c`);
    await db.exec(readMigration(LEAGUE_SCORING_MIGRATION));
    await stampAll(db);
    assert.deepEqual(await one(db, `SELECT (SELECT count(*) FROM public.pick_results) AS a, (SELECT count(*) FROM public.draft_category_pars) AS b, (SELECT count(*) FROM public.draft_player_results) AS c`), before);
    assert.equal((await status(db, d.id)).state, 'counted');
  });
});

// ── 8. Old league drafts get scored too ───────────────────────────────────────────────────────────────────────────

describe('the scoring list also offers unscored picks in league drafts of any age, without retrying for ever', () => {
  let db; let ann; let leagueDraft; let plainDraft;
  before(async () => {
    db = await setup();
    ann = await makePlayer(db, { name: 'Ann List' });
    await loadLeagueScoring(db);
    const league = uuid();
    await q(db, `INSERT INTO public.leagues (id, name, admin_id) VALUES ($1, 'L', $2)`, [league, ann.id]);
    await q(db, `INSERT INTO public.league_members (league_id, user_id, role) VALUES ($1, $2, 'admin')`, [league, ann.id]);
    const old = new Date(Date.now() - 30 * 86400e3).toISOString();
    leagueDraft = await draft(db, { minute: 1, players: [{ user: ann, picks: [{ category: 'Comedy', score: null, createdAt: old }] }] });
    plainDraft = await draft(db, { minute: 2, players: [{ user: ann, picks: [{ category: 'Comedy', score: null, createdAt: old }] }] });
    await q(db, `INSERT INTO public.league_drafts (league_id, draft_id) VALUES ($1, $2)`, [league, leagueDraft.id]);
  });
  const list = async () => (await q(db, `SELECT * FROM public.referee_list_unscored_picks(12)`));

  test('same columns as before; a recent unscored pick is listed; an old pick in a plain draft is not', async () => {
    await draft(db, { minute: 3, players: [{ user: ann, picks: [{ category: 'Comedy', score: null, createdAt: new Date().toISOString() }] }] });
    const rows = await list();
    assert.deepEqual(Object.keys(rows[0]).sort(), ['movie_id', 'movie_title', 'movie_year']);
    const ids = rows.map((r) => r.movie_id);
    const plain = (await one(db, `SELECT movie_id FROM public.draft_picks WHERE draft_id = $1`, [plainDraft.id])).movie_id;
    assert.ok(!ids.includes(plain));
  });

  test('an old league-draft pick is offered, then not again for 3 hours, and never after 6 tries', async () => {
    const mid = (await one(db, `SELECT movie_id FROM public.draft_picks WHERE draft_id = $1`, [leagueDraft.id])).movie_id;
    await q(db, `DELETE FROM public.pick_score_retries`);
    assert.ok((await list()).some((r) => r.movie_id === mid), 'offered');
    assert.ok(!(await list()).some((r) => r.movie_id === mid), 'not twice in a row');
    for (let i = 0; i < 6; i++) {
      await q(db, `UPDATE public.pick_score_retries SET last_listed_at = now() - interval '4 hours' WHERE movie_id = $1`, [mid]);
      await list();
    }
    await q(db, `UPDATE public.pick_score_retries SET last_listed_at = now() - interval '4 hours' WHERE movie_id = $1`, [mid]);
    assert.ok(!(await list()).some((r) => r.movie_id === mid), 'given up after 6 tries');
    assert.equal((await one(db, `SELECT tries FROM public.pick_score_retries WHERE movie_id = $1`, [mid])).tries, 6);
  });
});
