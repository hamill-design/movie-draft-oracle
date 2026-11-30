// Leaving a draft that has started, and a draft that never stalls on a bot.
// Migration under test: 20261130100000_abandon_draft.sql
//
// The report this answers: "A bot is still thinking and I can't start a new draft." A started Quick Play draft
// could not be left, and the Quick Play button sent the player straight back into it.
//
// The rules: a stuck turn is moved on by the database; leaving makes your seat auto-played; the last real player to
// leave deletes the room; a room with a real player in it is never closed or deleted; cancelled rooms go after 7 days.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { newDb, makePlayer, actAs, setMode, rpcJson, rpc, humanPick, expireClock, refereeResolve } from './helpers.mjs';

let n = 0;

async function fresh() {
  const db = await newDb({ publicPlay: true });
  await setMode(db, 'on');
  await db.query(`UPDATE public.quick_match_pool SET enabled = false`);
  await db.query(`UPDATE public.quick_match_pool SET enabled = true WHERE kind = 'year'`);

  const mk = (base = 'Abandon') => makePlayer(db, { publicName: `${base} ${++n}` });
  const call = async (who, fn, ...args) => { await actAs(db, who); return rpcJson(db, fn, ...args); };
  /** What the Quick Play button does: jump into an open lobby, otherwise open one. */
  const play = async (who) => {
    const j = await call(who, 'quick_join');
    return j.found ? { ...j, created: false } : call(who, 'quick_start');
  };
  const draft = async (id) => (await db.query(`SELECT * FROM public.drafts WHERE id = $1`, [id])).rows[0];
  const seat = async (id, who) => (await db.query(
    `SELECT * FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [id, who.id])).rows[0];
  const here = (id, who) => db.query(
    `UPDATE public.draft_participants SET last_seen_at = now() WHERE draft_id = $1 AND user_id = $2`, [id, who.id]);
  const notes = async (uid) => (await db.query(
    `SELECT * FROM public.notifications WHERE user_id = $1`, [uid])).rows;
  /** Everything still stored for a room: a deleted room has none of it. */
  const stored = async (id) => {
    const q = async (t) => (await db.query(`SELECT count(*)::int AS n FROM public.${t} WHERE draft_id = $1`, [id])).rows[0].n;
    return { drafts: (await db.query(`SELECT count(*)::int AS n FROM public.drafts WHERE id = $1`, [id])).rows[0].n,
             seats: await q('draft_participants'), picks: await q('draft_picks') };
  };
  const secondsToDeadline = async (id) => {
    const r = (await db.query(
      `SELECT extract(epoch FROM (current_turn_deadline_at - clock_timestamp())) AS s FROM public.drafts WHERE id = $1`, [id])).rows[0];
    return r.s === null ? null : Number(r.s);
  };

  /**
   * A started Quick Play draft. `humans` real players (all ready), the rest bots. The host presses Start.
   * With 1 human this is the "host on their own against bots" game the report most likely came from.
   * (The order of turns is shuffled, so tests that care whose turn it is use untilTurnOf.)
   */
  async function started(humans) {
    const players = [];
    let id;
    for (let i = 0; i < humans; i++) {
      const p = await mk(i === 0 ? 'Host' : 'Guest');
      players.push(p);
      id = (await play(p)).draft_id;
    }
    for (const p of players) { await here(id, p); await call(p, 'set_my_ready', id, true); }
    const r = await call(players[0], 'start_public_table', id, true);
    assert.equal(r.status, 'started');
    return { players, id, host: players[0] };
  }

  /** Let the referee play bots and run out other people's clocks until it is this person's turn. */
  async function untilTurnOf(id, who) {
    for (let guard = 0; guard < 25; guard++) {
      const d = await draft(id);
      assert.equal(d.is_complete, false, 'the draft finished before it was their turn');
      if (d.current_turn_participant_id === who.id) return d;
      await expireClock(db, id);
      const { applied } = await refereeResolve(db, { draftId: id });
      assert.equal(applied.applied, true);
    }
    assert.fail('their turn never came');
  }

  /** Push the current turn's deadline into the past, as if nobody had been able to resolve it for that long. */
  const stall = (id, minutesOverdue) => db.query(
    `UPDATE public.drafts SET current_turn_deadline_at = clock_timestamp() - ($2 || ' minutes')::interval WHERE id = $1`,
    [id, String(minutesOverdue)]);
  const picksOf = async (id) => (await db.query(
    `SELECT * FROM public.draft_picks WHERE draft_id = $1 ORDER BY pick_order`, [id])).rows;
  /** The rescue log: one public_play_events row per rescue (kind 'rescue', 'rescue_off_year', 'rescue_none'). */
  const rescues = async (id) => (await db.query(
    `SELECT * FROM public.public_play_events WHERE draft_id = $1 AND kind LIKE 'rescue%' ORDER BY id`, [id])).rows;
  const sweep = () => rpcJson(db, 'referee_sweep_quick_match');

  /**
   * Films that were drafted before, in some other finished draft: what the rescue draws on.
   * films: [{ id, year?, genre?, title? }]. `repeat` drafts each contain them, so they count as drafted that many times.
   */
  async function seedHistory({ theme, option, films, repeat = 1 }) {
    for (let r = 0; r < repeat; r++) {
      const id = crypto.randomUUID();
      await db.query(
        `INSERT INTO public.drafts (id, title, theme, option, categories, participants, is_complete)
         VALUES ($1, 'History', $2, $3, ARRAY['Comedy'], ARRAY[]::text[], true)`, [id, theme, option]);
      let n = 0;
      for (const f of films) {
        await db.query(
          `INSERT INTO public.draft_picks (draft_id, player_id, player_name, movie_id, movie_title, movie_year, movie_genre, category, pick_order, poster_path)
           VALUES ($1, 1, 'Someone', $2, $3, $4, $5, 'Comedy', $6, $7)`,
          [id, f.id, f.title ?? `Film ${f.id}`, f.year ?? null, f.genre ?? 'Comedy', ++n, f.poster ?? null]);
      }
    }
  }
  /** What _rescue_choose would give for this situation (a draft of its own is not needed: it only skips its own picks). */
  const choose = async (theme, option, open, exclude = []) => (await db.query(
    `SELECT * FROM public._rescue_choose($1::uuid, $2, $3, $4::text[], $5::integer[])`,
    [crypto.randomUUID(), theme, option, open, exclude])).rows[0] ?? null;
  /** Play (through the normal referee, with made-up films) until it is a bot's turn. */
  async function untilBotTurn(id) {
    for (let guard = 0; guard < 25; guard++) {
      const d = await draft(id);
      assert.equal(d.is_complete, false);
      const turn = (await db.query(
        `SELECT p.is_ai FROM public.draft_participants p
         WHERE p.draft_id = $1 AND COALESCE(p.user_id, p.guest_participant_id, p.id) = $2`, [id, d.current_turn_participant_id])).rows[0];
      if (turn.is_ai) return d;
      await expireClock(db, id);
      const { applied } = await refereeResolve(db, { draftId: id });
      assert.equal(applied.applied, true);
    }
    assert.fail('no bot turn came up');
  }

  return { db, mk, call, play, draft, seat, here, notes, stored, secondsToDeadline, started, untilTurnOf,
           stall, picksOf, rescues, sweep, seedHistory, choose, untilBotTurn };
}

describe('the trap: a started draft you could not leave', () => {
  test('before leaving, Quick Play sends you straight back into the draft', async () => {
    const { call, play, started } = await fresh();
    const { host, id } = await started(1);
    const again = await play(host);
    assert.equal(again.already_in, true);
    assert.equal(again.draft_id, id);
    // and the lobby-only Leave refuses, which is the other half of the trap
    await assert.rejects(call(host, 'quick_match_leave', id), /already started/);
    await assert.rejects(call(host, 'leave_public_table', id), /already started|started or ended/);
  });

  test('after leaving, Quick Play gives a brand new game instead', async () => {
    const { call, play, started, draft } = await fresh();
    const { host, id } = await started(1);

    const out = await call(host, 'leave_started_draft', id);
    assert.equal(out.left, true);

    const next = await play(host);
    assert.notEqual(next.draft_id, id, 'not sent back to the draft they left');
    assert.equal(next.already_in, false);
    assert.equal((await draft(next.draft_id)).turn_order, null, 'a fresh lobby');
  });

  test('the same when other people are still playing: you leave, they carry on, you get a new game', async () => {
    const { call, play, started, draft } = await fresh();
    const { players: [leaver, stayer], id } = await started(2);
    await call(leaver, 'leave_started_draft', id);

    const next = await play(leaver);
    assert.notEqual(next.draft_id, id);
    assert.equal(next.already_in, false);
    assert.equal((await draft(id)).cancelled_at, null, 'their draft is still running for the player who stayed');
    assert.equal((await play(stayer)).already_in, true, 'and the player who stayed is still taken back to it');
  });

  test('"my tables" (the Play page list) stops showing the draft they left', async () => {
    const { db, call, started } = await fresh();
    const { players: [host, guest], id } = await started(2);
    const mine = async (who) => { await actAs(db, who); return rpc(db, 'my_public_tables'); };
    assert.equal((await mine(host)).length, 1);
    await call(host, 'leave_started_draft', id);
    assert.equal((await mine(host)).length, 0);
    assert.equal((await mine(guest)).length, 1, 'the player who stayed still sees it');
  });
});

describe('leave_started_draft', () => {
  test('others stay in: the draft keeps going, the leaver is marked left and Away, and nothing is closed', async () => {
    const { call, draft, seat, started, db } = await fresh();
    const { players: [host, guest], id } = await started(2);

    const out = await call(guest, 'leave_started_draft', id);
    assert.deepEqual({ left: out.left, room_deleted: out.room_deleted, status: out.status }, { left: true, room_deleted: undefined, status: 'active' });

    const s = await seat(id, guest);
    assert.ok(s.left_at, 'marked as having left');
    assert.equal(s.is_away, true);
    assert.ok(s.consecutive_auto_picks >= 2);
    assert.equal((await seat(id, host)).left_at, null, 'the other player is untouched');
    assert.ok(s, 'the seat itself is kept (picks and the turn order point at it)');

    assert.equal((await draft(id)).cancelled_at, null);
    const kinds = (await db.query(`SELECT kind FROM public.public_play_events WHERE user_id = $1 AND draft_id = $2`, [guest.id, id])).rows.map((r) => r.kind);
    assert.ok(!kinds.includes('leave'), 'it is not counted as walking out of a lobby');
  });

  test('if it is their turn, the others do not wait out a full clock: the turn is cut to about 5 seconds', async () => {
    const { call, secondsToDeadline, started, untilTurnOf } = await fresh();
    const { players: [a], id } = await started(2);
    await untilTurnOf(id, a);
    assert.ok((await secondsToDeadline(id)) > 80, 'a full 90 second clock to begin with');

    await call(a, 'leave_started_draft', id);
    const s = await secondsToDeadline(id);
    assert.ok(s > 0 && s <= 5.5, `cut to ~5s, got ${s}`);
  });

  test('it is not their turn: the clock that is running is left alone', async () => {
    const { call, secondsToDeadline, started, untilTurnOf } = await fresh();
    const { players: [a, b], id } = await started(2);
    await untilTurnOf(id, a);
    await call(b, 'leave_started_draft', id);
    assert.ok((await secondsToDeadline(id)) > 80, 'a still has their full clock');
  });

  test('the referee then plays their turns quickly instead of waiting a full clock each time', async () => {
    const { call, secondsToDeadline, started, untilTurnOf } = await fresh();
    const { players: [, leaver], id } = await started(2);
    await call(leaver, 'leave_started_draft', id);
    await untilTurnOf(id, leaver);
    const s = await secondsToDeadline(id);
    assert.ok(s <= 5.5, `their turn runs on the 5 second Away clock, got ${s}`);
  });

  test('the last real player to leave deletes the room: nobody left to play for, and nothing of it is kept', async () => {
    const { call, started, db, stored, play } = await fresh();
    const { players: [host], id } = await started(1);
    await expireClock(db, id);
    await refereeResolve(db, { draftId: id });   // a pick or two exist, so there is something to clean up
    const before = await stored(id);
    assert.equal(before.drafts, 1);
    assert.ok(before.seats >= 2 && before.picks >= 1, JSON.stringify(before));

    const out = await call(host, 'leave_started_draft', id);
    assert.deepEqual({ left: out.left, room_deleted: out.room_deleted, status: out.status }, { left: true, room_deleted: true, status: 'deleted' });
    assert.deepEqual(await stored(id), { drafts: 0, seats: 0, picks: 0 }, 'the room, its seats and its picks are all gone');

    const claim = (await db.query(`SELECT public.referee_claim_turn($1) AS r`, [id])).rows[0].r;
    assert.equal(claim.claimed, false, 'the referee finds nothing to work on');
    const list = (await db.query(`SELECT * FROM public.referee_list_overdue_drafts(50)`)).rows;
    assert.ok(!list.some((r) => r.draft_id === id), 'not in the sweep\'s list either');
    assert.equal((await play(host)).already_in, false, 'and they are free to start a new game');
  });

  test('a stale tab that still tries to pick in a deleted room just gets "not found" back', async () => {
    const { call, started, db } = await fresh();
    const { players: [host], id } = await started(1);
    await call(host, 'leave_started_draft', id);
    const applied = (await db.query(
      `SELECT public.referee_apply_pick($1, 1, 603, 'The Matrix', 1999, 'Action', 'Wild Card', null) AS r`, [id])).rows[0].r;
    assert.equal(applied.applied, false);
    assert.equal(applied.reason, 'not_found');
  });

  test('both players leave one after the other: the room goes on the second', async () => {
    const { call, started, stored } = await fresh();
    const { players: [a, b], id } = await started(2);
    assert.equal((await call(a, 'leave_started_draft', id)).room_deleted, undefined);
    assert.equal((await stored(id)).drafts, 1, 'still there for the player who stayed');
    assert.equal((await call(b, 'leave_started_draft', id)).room_deleted, true);
    assert.equal((await stored(id)).drafts, 0);
  });

  test('pressing Leave twice is harmless', async () => {
    const { call, started } = await fresh();
    const { players: [a], id } = await started(2);
    await call(a, 'leave_started_draft', id);
    const again = await call(a, 'leave_started_draft', id);
    assert.equal(again.left, true);
    assert.equal(again.already, true);
  });

  test('leaving does not count towards the "you left several matches" limit', async () => {
    const { call, play, started } = await fresh();
    let host;
    for (let i = 0; i < 6; i++) {
      const g = await started(1);
      host = g.host;
      await call(host, 'leave_started_draft', g.id);
    }
    // Six started drafts abandoned in a row: still allowed to look for another game.
    const next = await play(host);
    assert.ok(next.draft_id);
  });

  test('who may call it: signed in, a real player in that draft, a public draft that has started', async () => {
    const { call, mk, started, db, play } = await fresh();
    const { players: [host], id } = await started(1);

    await actAs(db, null);
    await assert.rejects(rpcJson(db, 'leave_started_draft', id), /Sign in first/);

    const stranger = await mk('Stranger');
    await assert.rejects(call(stranger, 'leave_started_draft', id), /not in this draft/);

    // A lobby that has not started is left with the lobby's own Leave.
    const lobbyHost = await mk('Lobby');
    const lobby = (await play(lobbyHost)).draft_id;
    await assert.rejects(call(lobbyHost, 'leave_started_draft', lobby), /not started/);

    await assert.rejects(call(host, 'leave_started_draft', '00000000-0000-0000-0000-000000000000'), /not found/i);
  });

  test('a finished draft has nothing to leave, and says so instead of failing', async () => {
    const { call, draft, started, db } = await fresh();
    const { players: [host], id } = await started(1);
    await db.query(`UPDATE public.drafts SET is_complete = true WHERE id = $1`, [id]);
    const out = await call(host, 'leave_started_draft', id);
    assert.equal(out.left, false);
    assert.equal(out.status, 'complete');
    assert.equal((await draft(id)).cancelled_at, null, 'a finished draft is kept as it is');
  });

  test('a private draft cannot be left this way (it is not a public table)', async () => {
    const { db, call, mk } = await fresh();
    const owner = await mk('Owner');
    const r = (await db.query(
      `INSERT INTO public.drafts (user_id, title, theme, option, categories, participants, is_multiplayer, invite_code)
       VALUES ($1, 'Private', 'year', '1999', ARRAY['Comedy'], ARRAY[]::text[], true, 'PRIVATE1') RETURNING id`, [owner.id])).rows[0];
    await db.query(`INSERT INTO public.draft_participants (draft_id, user_id, participant_name, is_host) VALUES ($1, $2, 'Owner', true)`, [r.id, owner.id]);
    await assert.rejects(call(owner, 'leave_started_draft', r.id), /not found/i);
  });
});

describe('someone who left stays gone', () => {
  test('coming back to look at the draft does not give them a full clock again', async () => {
    const { call, seat, secondsToDeadline, started, untilTurnOf } = await fresh();
    const { players: [, b], id } = await started(2);
    await call(b, 'leave_started_draft', id);
    await untilTurnOf(id, b);
    const before = await secondsToDeadline(id);
    assert.ok(before <= 5.5);

    // The draft page does this when someone Away is back on the screen.
    const back = await call(b, 'return_to_draft', id, b.id);
    assert.equal(back.cleared, false);
    assert.equal(back.extended, false);
    assert.equal((await seat(id, b)).is_away, true);
    assert.ok((await secondsToDeadline(id)) <= before, 'the clock was not lengthened');
  });

  test('a stray pick from a tab they left open clears their strikes but not the fact they left: the next turn is still the short clock', async () => {
    const { call, draft, seat, secondsToDeadline, started, untilTurnOf, db } = await fresh();
    const { players: [, b], id } = await started(2);
    const d0 = await untilTurnOf(id, b);
    await call(b, 'leave_started_draft', id);

    // They are still on the screen from before, and press Confirm on a movie.
    const pick = await humanPick(db, { draftId: id, players: [{ name: 'b', userId: b.id, participantId: b.id }] }, 'b', d0.categories[0]);
    assert.equal(pick.success, true, pick.message);
    const s = await seat(id, b);
    assert.equal(s.is_away, false, 'the pick wiped the Away flag (that part is the old rule)');
    assert.ok(s.left_at, 'but they still left');

    // Their next turn, whenever it comes, runs on the short clock regardless.
    await untilTurnOf(id, b);
    assert.ok((await secondsToDeadline(id)) <= 5.5);
    assert.equal((await draft(id)).cancelled_at, null);
  });
});

describe('what the draft screen can ask', () => {
  test('am I in it, did I leave, is it running', async () => {
    const { call, started } = await fresh();
    const { players: [a, b], id } = await started(2);
    await call(a, 'leave_started_draft', id);
    assert.deepEqual(await call(a, 'get_my_draft_state', id), { status: 'active', i_joined: true, i_left: true });
    assert.deepEqual(await call(b, 'get_my_draft_state', id), { status: 'active', i_joined: true, i_left: false });
  });

  test('a room that was deleted reads as "nothing there"', async () => {
    const { call, started } = await fresh();
    const { players: [host], id } = await started(1);
    await call(host, 'leave_started_draft', id);
    assert.equal(await call(host, 'get_my_draft_state', id), null);
  });

  test('it says nothing for signed-out visitors and unknown drafts, and "not joined" for strangers', async () => {
    const { call, mk, started, db } = await fresh();
    const { id } = await started(1);
    await actAs(db, null);
    assert.equal(await rpcJson(db, 'get_my_draft_state', id), null);
    const stranger = await mk('Stranger');
    const s = await call(stranger, 'get_my_draft_state', id);
    assert.equal(s.i_joined, false);
    assert.equal(s.i_left, false);
    assert.equal(await call(stranger, 'get_my_draft_state', '00000000-0000-0000-0000-000000000000'), null);
  });
});

/** Films for a year draft's history: a spread of genres so every kind of category has something to fit. */
const GENRES = ['Action', 'Comedy', 'Drama', 'Horror', 'Science Fiction', 'Animation'];
const filmsFor = (d, count, base = 9000) =>
  Array.from({ length: count }, (_, i) => ({ id: base + i, year: Number(d.option), genre: GENRES[i % GENRES.length] }));

describe('a bot that cannot find a movie no longer freezes the draft', () => {
  test('the report: a bot has been "thinking" for minutes, and the minute sweep alone moves the draft on', async () => {
    const { draft, started, untilBotTurn, stall, seedHistory, sweep, picksOf, rescues, notes } = await fresh();
    const { players: [host], id } = await started(1);
    const d0 = await untilBotTurn(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    const before = (await picksOf(id)).length;
    await stall(id, 3);                        // the normal referee has been failing for 3 minutes

    const out = await sweep();
    assert.ok(out.rescued >= 1);
    const after = await picksOf(id);
    assert.ok(after.length > before, 'a pick was made');
    const made = after[before];
    assert.equal(made.pick_source, 'bot', 'recorded as the bot\'s own pick');
    assert.ok(made.movie_id >= 9000, 'a film that had been drafted before');
    assert.equal(made.movie_year, Number(d0.option), 'from the draft\'s own year');
    assert.equal((await draft(id)).cancelled_at, null, 'nothing was closed');
    assert.equal((await notes(host.id)).length, 0, 'and nobody was told anything');

    const log = await rescues(id);
    assert.equal(log[0].kind, 'rescue');
    assert.equal(log[0].draft_id, id);
  });

  test('the whole draft can be finished by the rescue alone, with the movie service never answering', async () => {
    const { draft, started, stall, seedHistory, sweep, picksOf, rescues } = await fresh();
    const { id } = await started(1);
    const d0 = await draft(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });

    for (let guard = 0; guard < 40; guard++) {
      if ((await draft(id)).is_complete) break;
      await stall(id, 3);
      await sweep();
    }
    const d = await draft(id);
    assert.equal(d.is_complete, true, 'the draft finished');
    assert.equal(d.cancelled_at, null);

    const picks = await picksOf(id);
    assert.equal(picks.length, 20, '4 players x 5 categories');
    assert.equal(new Set(picks.map((p) => p.movie_id)).size, 20, 'no film twice');
    assert.ok(picks.every((p) => p.movie_id >= 9000 && p.movie_year === Number(d0.option)), 'real films from the right year');
    const byPlayer = new Map();
    for (const p of picks) byPlayer.set(p.player_name, [...(byPlayer.get(p.player_name) ?? []), p.category]);
    assert.equal(byPlayer.size, 4);
    for (const [name, cats] of byPlayer) {
      assert.deepEqual([...cats].sort(), [...d0.categories].sort(), `${name} filled every category exactly once`);
    }
    assert.equal((await rescues(id)).filter((r) => r.kind === 'rescue').length, 20, 'every pick was logged');
  });

  test('after the first rescue the bots catch up at once, and it stops at the player who is here, with a full clock', async () => {
    const { draft, started, untilBotTurn, stall, seedHistory, sweep, picksOf, secondsToDeadline } = await fresh();
    const { players: [host], id } = await started(1);
    const d0 = await untilBotTurn(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    const before = (await picksOf(id)).length;
    await stall(id, 3);

    await sweep();
    const d = await draft(id);
    assert.equal(d.is_complete, false);
    assert.equal(d.current_turn_participant_id, host.id, 'it is the real player\'s turn now');
    assert.ok((await secondsToDeadline(id)) > 80, 'and they have their full clock, not a rushed one');
    const made = (await picksOf(id)).slice(before);
    assert.ok(made.length >= 1);
    assert.ok(made.every((p) => p.pick_source === 'bot'), 'only bots were carried through');
  });

  test('someone who left is carried through too, but the player who stayed is not rushed', async () => {
    const { call, draft, started, untilBotTurn, stall, seedHistory, sweep, secondsToDeadline } = await fresh();
    const { players: [a, b], id } = await started(2);
    await call(b, 'leave_started_draft', id);
    const d0 = await untilBotTurn(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    await stall(id, 3);
    await sweep();
    const d = await draft(id);
    assert.equal(d.is_complete, false);
    assert.equal(d.current_turn_participant_id, a.id, 'stopped at the player who is still here');
    assert.ok((await secondsToDeadline(id)) > 80);
  });

  test('a left seat is still carried through after a stray pick wiped its Away flag', async () => {
    const { call, draft, started, stall, seedHistory, sweep, picksOf, seat, db } = await fresh();
    const { players: [, b], id } = await started(2);
    await call(b, 'leave_started_draft', id);
    const d0 = await draft(id);
    const mine = d0.turn_order.filter((t) => t.participant_id === b.id && t.pick_number >= 2).map((t) => t.pick_number);
    const target = mine[0];                       // a turn of the leaver's, with someone else's turn just before it
    for (let guard = 0; guard < 25 && (await draft(id)).current_pick_number < target - 1; guard++) {
      await db.query(`UPDATE public.drafts SET current_turn_deadline_at = clock_timestamp() - interval '1 second' WHERE id = $1`, [id]);
      const r = (await db.query(`SELECT public.referee_claim_turn($1) AS r`, [id])).rows[0].r;
      assert.equal(r.claimed, true);
      const pickNo = r.pick_number;
      await db.query(`SELECT public.referee_apply_pick($1, $2, $3, 'Filler', 2000, 'Comedy', $4, null)`,
        [id, pickNo, 7000 + pickNo, r.open_categories[0] ?? d0.categories[0]]);
    }
    assert.equal((await draft(id)).current_pick_number, target - 1);
    // The stray pick: strikes and the Away flag are wiped, but they did leave.
    await db.query(`UPDATE public.draft_participants SET is_away = false, consecutive_auto_picks = 0 WHERE draft_id = $1 AND user_id = $2`, [id, b.id]);
    assert.ok((await seat(id, b)).left_at);

    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    await stall(id, 3);
    await sweep();
    const made = (await picksOf(id)).map((p) => p.pick_order);
    assert.ok(made.includes(target), 'their turn was played straight after, not left waiting for them');
  });

  test('a real player whose clock ran out gets the same strike as ever (it is an auto-pick, not a bot pick)', async () => {
    const { started, untilTurnOf, stall, seedHistory, sweep, picksOf, seat } = await fresh();
    const { players: [host], id } = await started(1);
    const d0 = await untilTurnOf(id, host);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    const before = (await picksOf(id)).length;
    await stall(id, 3);
    await sweep();
    const mine = (await picksOf(id))[before];
    assert.equal(mine.player_name, (await seat(id, host)).participant_name);
    assert.equal(mine.pick_source, 'auto');
    assert.ok((await seat(id, host)).auto_pick_count >= 1);
  });

  test('not before the normal referee has had its chance: a turn overdue for 90 seconds is left to it', async () => {
    const { started, untilBotTurn, db, seedHistory, sweep, picksOf } = await fresh();
    const { id } = await started(1);
    const d0 = await untilBotTurn(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    const before = (await picksOf(id)).length;
    await db.query(`UPDATE public.drafts SET current_turn_deadline_at = clock_timestamp() - interval '90 seconds' WHERE id = $1`, [id]);
    const out = await sweep();
    assert.equal(out.rescued, 0);
    assert.equal((await picksOf(id)).length, before);
  });

  test('a turn the normal referee is working on right now is left alone', async () => {
    const { started, untilBotTurn, stall, db, seedHistory, sweep, picksOf } = await fresh();
    const { id } = await started(1);
    const d0 = await untilBotTurn(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    const before = (await picksOf(id)).length;
    await stall(id, 3);
    await db.query(`UPDATE public.drafts SET referee_claim_until = clock_timestamp() + interval '30 seconds' WHERE id = $1`, [id]);
    assert.equal((await sweep()).rescued, 0);
    assert.equal((await picksOf(id)).length, before);
  });

  test('no history at all: it says so in the log and leaves the draft alone (not closed), then rescues once there is something to pick', async () => {
    const { db, draft, started, untilBotTurn, stall, seedHistory, sweep, picksOf, rescues } = await fresh();
    const { id } = await started(1);
    const d0 = await untilBotTurn(id);
    const before = (await picksOf(id)).length;
    await stall(id, 3);

    const out = await sweep();
    assert.equal(out.rescued, 0);
    assert.equal(out.rescue_failed, 1);
    assert.equal((await rescues(id))[0].kind, 'rescue_none');
    assert.equal((await picksOf(id)).length, before);
    assert.equal((await draft(id)).cancelled_at, null, 'not closed');

    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 5) });
    assert.equal((await db.query(`SELECT referee_claim_until FROM public.drafts WHERE id = $1`, [id])).rows[0].referee_claim_until, null,
      'the turn was handed back, so the normal referee is not locked out');
    assert.ok((await sweep()).rescued >= 1, 'next minute it works');
  });

  test('a rescue that had to leave the year is marked, so you can see it', async () => {
    const { started, untilBotTurn, stall, seedHistory, sweep, rescues } = await fresh();
    const { id } = await started(1);
    const d0 = await untilBotTurn(id);
    // Only films from another year exist.
    await seedHistory({ theme: 'year', option: String(Number(d0.option) - 3), films: filmsFor({ option: Number(d0.option) - 3 }, 10) });
    await stall(id, 3);
    await sweep();
    const log = await rescues(id);
    assert.equal(log[0].kind, 'rescue_off_year');
  });

  test('public drafts only: lobbies, private drafts and finished or closed drafts are never touched', async () => {
    const { db, draft, play, mk, started, stall, seedHistory, sweep, picksOf } = await fresh();
    const done = await started(1);
    const dd = await draft(done.id);
    await seedHistory({ theme: dd.theme, option: dd.option, films: filmsFor(dd, 30) });
    await db.query(`UPDATE public.drafts SET is_complete = true WHERE id = $1`, [done.id]);
    await stall(done.id, 60);

    const closed = await started(1);
    await db.query(`UPDATE public.drafts SET cancelled_at = now(), cancel_reason = 'everyone_left' WHERE id = $1`, [closed.id]);

    const lobby = (await play(await mk('Waiting'))).draft_id;     // a lobby: no turns at all

    const owner = await mk('Owner');
    const priv = (await db.query(
      `INSERT INTO public.drafts (user_id, title, theme, option, categories, participants, is_multiplayer, invite_code,
                                  referee_enabled, pick_clock_seconds, turn_order, current_turn_participant_id)
       VALUES ($1, 'Private', 'year', '1999', ARRAY['Comedy'], ARRAY[]::text[], true, 'PRIVATE2', true, 60,
               '[{"pick_number":1,"participant_id":"${owner.id}"}]'::jsonb, $1) RETURNING id`, [owner.id])).rows[0].id;
    await db.query(`UPDATE public.drafts SET current_turn_deadline_at = clock_timestamp() - interval '60 minutes' WHERE id = $1`, [priv]);

    const out = await sweep();
    assert.equal(out.rescued, 0);
    assert.equal((await picksOf(done.id)).length, 0);
    assert.equal((await picksOf(closed.id)).length, 0);
    assert.equal((await picksOf(priv)).length, 0);
    assert.equal((await draft(lobby)).turn_order, null);
  });

  test('the sweep still returns everything the scheduled job already reads, plus the new counts', async () => {
    const { sweep } = await fresh();
    const out = await sweep();
    for (const k of ['started', 'ready_checks', 'cancelled', 'handoffs', 'rescued', 'rescue_failed', 'deleted']) assert.ok(k in out, k);
  });
});

describe('which film the rescue picks', () => {
  test('a year draft: its own year first, then the nearest year, and never a film that is already in the draft', async () => {
    const { seedHistory, choose } = await fresh();
    await seedHistory({ theme: 'year', option: '2018', films: [{ id: 1, year: 2018, genre: 'Drama' }] });
    await seedHistory({ theme: 'year', option: '2017', films: [{ id: 2, year: 2017, genre: 'Drama' }], repeat: 5 });
    await seedHistory({ theme: 'year', option: '2010', films: [{ id: 3, year: 2010, genre: 'Drama' }], repeat: 9 });

    const first = await choose('year', '2018', ['Wild Card']);
    assert.equal(first.pick_movie_id, 1, 'the one from 2018, however rarely drafted');
    assert.equal(first.pick_off_year, false);
    const second = await choose('year', '2018', ['Wild Card'], [1]);
    assert.equal(second.pick_movie_id, 2, 'then the nearest year');
    assert.equal(second.pick_off_year, true);
    assert.equal((await choose('year', '2018', ['Wild Card'], [1, 2])).pick_movie_id, 3);
    assert.equal(await choose('year', '2018', ['Wild Card'], [1, 2, 3]), null, 'nothing left');
  });

  test('a year draft would rather take a film from its own year than a better fit from the wrong year', async () => {
    const { seedHistory, choose } = await fresh();
    await seedHistory({ theme: 'year', option: '2018', films: [{ id: 1, year: 2018, genre: 'Drama' }] });
    await seedHistory({ theme: 'year', option: '2017', films: [{ id: 2, year: 2017, genre: 'Comedy' }], repeat: 4 });
    const r = await choose('year', '2018', ['Comedy']);
    assert.equal(r.pick_movie_id, 1, 'the 2018 drama, not the 2017 comedy');
    assert.equal(r.pick_off_year, false);
  });

  test('a year draft takes a film from its own year even over one that was only ever drafted in this same game', async () => {
    const { seedHistory, choose } = await fresh();
    // Film 1 was picked in earlier 2018 drafts but is tagged 2017 (a mis-dated pick); film 2 really is from 2018.
    await seedHistory({ theme: 'year', option: '2018', films: [{ id: 1, year: 2017 }], repeat: 4 });
    await seedHistory({ theme: 'year', option: '2019', films: [{ id: 2, year: 2018 }] });
    const r = await choose('year', '2018', ['Wild Card']);
    assert.equal(r.pick_movie_id, 2, 'the film that is really from 2018');
    assert.equal(r.pick_off_year, false);
  });

  test('the film goes in a Wild Card slot if one is open, otherwise the first open slot', async () => {
    const { seedHistory, choose } = await fresh();
    await seedHistory({ theme: 'year', option: '1999', films: [{ id: 1, year: 1999, genre: 'Comedy' }] });
    assert.equal((await choose('year', '1999', ['Comedy', 'Wild Card', 'Drama/Romance'])).pick_category, 'Wild Card');
    assert.equal((await choose('year', '1999', ['Drama/Romance', 'Comedy'])).pick_category, 'Drama/Romance');
  });

  test('the most drafted film wins when nothing else separates them', async () => {
    const { seedHistory, choose } = await fresh();
    await seedHistory({ theme: 'year', option: '1999', films: [{ id: 1, year: 1999 }] });
    await seedHistory({ theme: 'year', option: '1999', films: [{ id: 2, year: 1999 }], repeat: 3 });
    assert.equal((await choose('year', '1999', ['Wild Card'])).pick_movie_id, 2);
  });

  test('an actor draft prefers films from that actor\'s earlier drafts, but still finds something if there are none', async () => {
    const { seedHistory, choose } = await fresh();
    await seedHistory({ theme: 'people', option: 'Tom Hanks', films: [{ id: 1, genre: 'Drama' }] });
    await seedHistory({ theme: 'people', option: 'Someone Else', films: [{ id: 2, genre: 'Drama' }], repeat: 9 });
    assert.equal((await choose('people', 'Tom Hanks', ['Wild Card'])).pick_movie_id, 1);
    assert.equal((await choose('people', 'Brand New Actor', ['Wild Card'])).pick_movie_id, 2, 'thin history: the most drafted overall');
  });
});

describe('a room with a real player in it is never closed, and cancelled rooms do not pile up', () => {
  const gone = (db, id, hours) => db.query(
    `UPDATE public.draft_participants SET last_seen_at = now() - ($2 || ' hours')::interval WHERE draft_id = $1 AND NOT COALESCE(is_ai, false)`,
    [id, String(hours)]);
  const overdue = (db, id, hours) => db.query(
    `UPDATE public.drafts SET current_turn_deadline_at = clock_timestamp() - ($2 || ' hours')::interval WHERE id = $1`, [id, String(hours)]);

  test('nobody on the page for days and the draft cannot move (no history): the sweep leaves it exactly as it is', async () => {
    const { db, draft, started, sweep, stored, notes } = await fresh();
    const { host, id } = await started(1);
    await gone(db, id, 72);
    await overdue(db, id, 72);
    const out = await sweep();
    assert.equal(out.rescued, 0);
    assert.equal(out.deleted, 0);
    const d = await draft(id);
    assert.equal(d.cancelled_at, null, 'not closed');
    assert.equal((await stored(id)).drafts, 1, 'not deleted');
    assert.equal((await notes(host.id)).length, 0, 'nobody is told anything');
  });

  test('everyone closed the tab: with history the bots and Away seats play it to the end, and it finishes as a normal draft', async () => {
    const { db, draft, started, seedHistory, sweep, stall } = await fresh();
    const { id } = await started(1);
    const d0 = await draft(id);
    await seedHistory({ theme: d0.theme, option: d0.option, films: filmsFor(d0, 30) });
    await gone(db, id, 3);
    for (let guard = 0; guard < 40 && !(await draft(id)).is_complete; guard++) { await stall(id, 3); await sweep(); }
    const d = await draft(id);
    assert.equal(d.is_complete, true);
    assert.equal(d.cancelled_at, null);
  });

  const cancelled = async (play, mk, db, daysAgo) => {
    const lobby = (await play(await mk('Closed'))).draft_id;
    await db.query(`UPDATE public.drafts SET cancelled_at = now() - ($2 || ' days')::interval, cancel_reason = 'host_cancelled' WHERE id = $1`, [lobby, String(daysAgo)]);
    return lobby;
  };

  test('a room cancelled more than 7 days ago is deleted by the sweep, with everything attached', async () => {
    const { db, play, mk, sweep, stored } = await fresh();
    const old = await cancelled(play, mk, db, 8);
    assert.equal((await stored(old)).seats, 1);
    const out = await sweep();
    assert.equal(out.deleted, 1);
    assert.deepEqual(await stored(old), { drafts: 0, seats: 0, picks: 0 });
  });

  test('a room cancelled 6 days ago is still there (a link to it still says what happened)', async () => {
    const { db, play, mk, sweep, stored } = await fresh();
    const recent = await cancelled(play, mk, db, 6);
    assert.equal((await sweep()).deleted, 0);
    assert.equal((await stored(recent)).drafts, 1);
  });

  test('only cancelled public rooms: waiting, running, finished and private rooms are never deleted', async () => {
    const { db, play, mk, started, sweep, stored, draft } = await fresh();
    const running = (await started(1)).id;
    const finished = (await started(1)).id;
    await db.query(`UPDATE public.drafts SET is_complete = true WHERE id = $1`, [finished]);
    const waiting = (await play(await mk('Waiting'))).draft_id;   // last: an open lobby would take the next player in
    const owner = await mk('Owner');
    const priv = (await db.query(
      `INSERT INTO public.drafts (user_id, title, theme, option, categories, participants, is_multiplayer, invite_code, cancelled_at)
       VALUES ($1, 'Private', 'year', '1999', ARRAY['Comedy'], ARRAY[]::text[], true, 'PRIVATE3', now() - interval '30 days') RETURNING id`, [owner.id])).rows[0].id;
    // old in every way except being cancelled
    await db.query(`UPDATE public.drafts SET created_at = now() - interval '30 days' WHERE id = ANY($1::uuid[])`, [[waiting, running, finished]]);

    assert.equal((await sweep()).deleted, 0);
    for (const id of [waiting, running, finished, priv]) assert.equal((await stored(id)).drafts, 1, id);
    assert.equal((await draft(running)).cancelled_at, null);
  });

  test('a big backlog is cleared a batch at a time, never all at once', async () => {
    const { db, play, mk, sweep } = await fresh();
    for (let i = 0; i < 3; i++) await cancelled(play, mk, db, 9);
    assert.equal((await sweep()).deleted, 3);
    assert.equal((await sweep()).deleted, 0, 'and a second run finds nothing more');
  });
});

describe('who may call what', () => {
  test('leaving and the status read are for signed-in players only; the rescue and the cleanup are the server\'s', async () => {
    const { db, started } = await fresh();
    const { id } = await started(1);
    const can = async (role, sql) => {
      await db.exec(`SET ROLE ${role}`);
      try { await db.query(sql); return true; } catch (e) { return /permission denied/.test(e.message) ? false : true; }
      finally { await db.exec('RESET ROLE'); }
    };
    assert.equal(await can('anon', `SELECT public.leave_started_draft('${id}')`), false);
    assert.equal(await can('anon', `SELECT public.get_my_draft_state('${id}')`), false);
    for (const fn of ['referee_rescue_stalled()', '_delete_old_cancelled_drafts()', 'referee_sweep_quick_match()', `_rescue_one_turn('${id}')`, `_log_rescue('${id}', 'rescue')`]) {
      assert.equal(await can('authenticated', `SELECT public.${fn}`), false, fn);
      assert.equal(await can('anon', `SELECT public.${fn}`), false, fn);
    }
    assert.equal(await can('service_role', `SELECT public.referee_rescue_stalled()`), true);
  });
});
