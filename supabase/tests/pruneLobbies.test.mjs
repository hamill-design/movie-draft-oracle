// Players who left a public lobby are removed until the draft starts.
// Migration under test: 20261207100000_remove_absent_players.sql

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { newDb, makePlayer, actAs, setMode, rpcJson, readMigration, inHours } from './helpers.mjs';

let n = 0;
const CATS = ['Comedy', 'Drama/Romance'];

async function fresh() {
  const db = await newDb({ publicPlay: true, notifications: true });
  await setMode(db, 'on');
  const mk = (base = 'Idle') => makePlayer(db, { publicName: `${base} ${++n}` });
  const call = async (who, fn, ...args) => { await actAs(db, who); return rpcJson(db, fn, ...args); };
  const prune = () => rpcJson(db, 'referee_prune_lobbies');
  const people = async (id) => (await db.query(
    `SELECT * FROM public.draft_participants WHERE draft_id = $1 ORDER BY joined_at, created_at`, [id])).rows;
  const humans = async (id) => (await people(id)).filter((p) => !p.is_ai && p.user_id);
  const draft = async (id) => (await db.query(`SELECT * FROM public.drafts WHERE id = $1`, [id])).rows[0];
  const events = async (kind = 'idle_removed') => (await db.query(
    `SELECT * FROM public.public_play_events WHERE kind = $1`, [kind])).rows;

  /** What the Quick Play button does: jump into an open lobby, otherwise open one. */
  const play = async (who) => {
    const j = await call(who, 'quick_join');
    return j.found ? j : call(who, 'quick_start');
  };
  /** The first person opens a Quick Play lobby and is its host; the rest join it. Everyone starts out here. */
  async function lobbyOf(count) {
    const players = [];
    let id;
    for (let i = 0; i < count; i++) {
      const p = await mk(i === 0 ? 'Host' : 'Guest');
      players.push(p);
      id = (await play(p)).draft_id;
    }
    await db.query(`UPDATE public.draft_participants SET last_seen_at = now() WHERE draft_id = $1 AND NOT COALESCE(is_ai, false)`, [id]);
    return { players, id, host: players[0] };
  }
  /**
   * Put one player into a state, as if it happened `minutes` ago:
   *   here    - their lobby page is open (checked in just now)
   *   cleared - they closed or hid the page (the check-in was cleared and the time stamped)
   *   silent  - the page just stopped checking in (a dead phone): the old check-in is still there
   *   never   - they joined and never opened the lobby page
   */
  async function setState(id, who, state, minutes = 0) {
    const ago = `now() - ($3 || ' minutes')::interval`;
    const sets = {
      here:    `last_seen_at = now(), away_since = NULL`,
      cleared: `last_seen_at = NULL, away_since = ${ago}`,
      silent:  `last_seen_at = ${ago}, away_since = NULL`,
      never:   `last_seen_at = NULL, away_since = NULL, joined_at = ${ago}`,
    }[state];
    await db.query(`UPDATE public.draft_participants SET ${sets} WHERE draft_id = $1 AND user_id = $2`,
      state === 'here' ? [id, who.id] : [id, who.id, String(minutes)]);
  }
  /**
   * Everyone but the host presses Ready, then the host starts the draft (once Ready up is installed, anyone who is not
   * ready is dropped at Start; before it, there is no Ready button and everyone is kept).
   */
  async function startWithEveryone(id, players) {
    const readyUpInstalled = (await db.query(`SELECT 1 FROM pg_proc WHERE proname = 'set_my_ready'`)).rows.length > 0;
    if (readyUpInstalled) for (const p of players.slice(1)) await call(p, 'set_my_ready', id, true);
    return call(players[0], 'start_public_table', id, true);
  }
  /** An open game with a slow clock (4 hours a pick) that its host made. */
  async function slowTable(host, size = 4, scheduled = null) {
    const r = await call(host, 'create_public_table', 'Slow game', 'year', '1999', CATS, size, 14400, true, scheduled);
    const id = r.draft_id ?? r.id;
    await db.query(`UPDATE public.draft_participants SET last_seen_at = now() WHERE draft_id = $1`, [id]);
    return id;
  }
  return { uuidOf: () => crypto.randomUUID(), db, mk, call, prune, people, humans, draft, events, play, lobbyOf, setState, slowTable, startWithEveryone };
}

describe('removing players who left a live lobby', () => {
  test('someone away longer than 5 minutes is removed; someone away less is kept', async () => {
    const { lobbyOf, setState, prune, humans, events } = await fresh();
    const { players: [host, ann, ben], id } = await lobbyOf(3);
    await setState(id, ann, 'cleared', 6);
    await setState(id, ben, 'cleared', 4);

    const out = await prune();
    assert.equal(out.removed, 1);
    const left = (await humans(id)).map((p) => p.user_id);
    assert.ok(!left.includes(ann.id), 'Ann (6 minutes) is gone');
    assert.ok(left.includes(ben.id), 'Ben (4 minutes) stays');
    assert.ok(left.includes(host.id), 'the host, who is here, stays');
    const ev = await events();
    assert.equal(ev.length, 1);
    assert.equal(ev[0].user_id, ann.id);
  });

  test('flicking to another tab does not cost your seat, however long you have been in the lobby', async () => {
    // The page clears its check-in when hidden. Joined 30 minutes ago, hid the tab 1 minute ago: still fine.
    const { lobbyOf, db, setState, prune, humans } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    await db.query(`UPDATE public.draft_participants SET joined_at = now() - interval '30 minutes' WHERE draft_id = $1`, [id]);
    await setState(id, ann, 'cleared', 1);
    const out = await prune();
    assert.equal(out.removed, 0);
    assert.equal((await humans(id)).length, 2);
    assert.ok(host);
  });

  test('a page that just went quiet (a dead phone) is removed 5 minutes after its last check-in', async () => {
    const { lobbyOf, setState, prune, humans } = await fresh();
    const { players: [host, ann, ben], id } = await lobbyOf(3);
    await setState(id, ann, 'silent', 6);
    await setState(id, ben, 'silent', 2);
    await prune();
    const left = (await humans(id)).map((p) => p.user_id);
    assert.deepEqual(left.sort(), [host.id, ben.id].sort());
  });

  test('someone who joined and never opened the lobby page is removed after 5 minutes', async () => {
    const { lobbyOf, setState, prune, humans } = await fresh();
    const { players: [host, ann, ben], id } = await lobbyOf(3);
    await setState(id, ann, 'never', 6);
    await setState(id, ben, 'never', 1);   // only just joined: give them time to load the page
    await prune();
    const left = (await humans(id)).map((p) => p.user_id);
    assert.deepEqual(left.sort(), [host.id, ben.id].sort());
  });

  test('a player who is here is never removed, however old their seat', async () => {
    const { lobbyOf, db, prune, humans } = await fresh();
    const { id } = await lobbyOf(3);
    await db.query(`UPDATE public.draft_participants SET joined_at = now() - interval '3 hours' WHERE draft_id = $1`, [id]);
    const out = await prune();
    assert.equal(out.removed, 0);
    assert.equal((await humans(id)).length, 3);
  });

  test('removal is the same as leaving, without the leave limits: it is logged as its own kind', async () => {
    const { lobbyOf, setState, prune, events } = await fresh();
    const { players: [, ann], id } = await lobbyOf(2);
    await setState(id, ann, 'cleared', 10);
    await prune();
    assert.equal((await events('idle_removed')).length, 1);
    assert.equal((await events('leave')).length, 0, 'it must not count toward the "left several games" limit');
    assert.equal((await events('kicked')).length, 0);
  });

  test('a removed player is not blocked: they can sit down again', async () => {
    const { lobbyOf, setState, prune, call, humans } = await fresh();
    const { players: [, ann], id } = await lobbyOf(2);
    await setState(id, ann, 'cleared', 10);
    await prune();
    assert.equal((await humans(id)).length, 1);
    const back = await call(ann, 'join_public_table', id);
    assert.ok(back);
    assert.equal((await humans(id)).length, 2);
  });

  test('no notification is sent to someone who was removed', async () => {
    const { lobbyOf, setState, prune, db } = await fresh();
    const { players: [, ann], id } = await lobbyOf(2);
    await setState(id, ann, 'cleared', 10);
    await prune();
    const notes = (await db.query(`SELECT * FROM public.notifications WHERE user_id = $1`, [ann.id])).rows;
    assert.equal(notes.length, 0);
  });
});

describe('the host who left', () => {
  test('the host role passes to a player who is still here, then the old host is removed', async () => {
    const { lobbyOf, setState, prune, humans, draft, db } = await fresh();
    const { players: [host, ann, ben], id } = await lobbyOf(3);
    await setState(id, host, 'cleared', 10);
    await setState(id, ann, 'cleared', 2);      // not here right now, but only just gone
    // Ben is here.
    const out = await prune();
    assert.equal(out.removed, 1);
    assert.equal(out.handoffs, 1);

    const rows = await humans(id);
    assert.ok(!rows.some((p) => p.user_id === host.id), 'the old host is gone');
    assert.equal(rows.filter((p) => p.is_host).length, 1, 'exactly one host');
    // The role went to someone who is still here (Ben), not Ann who had just stepped away.
    assert.equal(rows.find((p) => p.is_host).user_id, ben.id);
    assert.equal((await draft(id)).user_id, ben.id, 'ownership moved with the role');
    const note = (await db.query(`SELECT * FROM public.notifications WHERE user_id = $1 AND type = 'you_are_host'`, [ben.id])).rows;
    assert.equal(note.length, 1);
  });

  test('the host role never lands on someone who is also being removed', async () => {
    const { lobbyOf, setState, prune, humans } = await fresh();
    const { players: [host, ann, ben, cam], id } = await lobbyOf(4);
    await setState(id, host, 'cleared', 10);
    await setState(id, ann, 'cleared', 10);     // joined before Ben, but gone too
    await setState(id, ben, 'cleared', 10);
    // Cam is here.
    await prune();
    const rows = await humans(id);
    assert.deepEqual(rows.map((p) => p.user_id), [cam.id]);
    assert.ok(rows[0].is_host, 'Cam, the only one here, is the host');
  });
});

describe('when everyone has left', () => {
  test('the lobby is cancelled, like the last person pressing Leave', async () => {
    const { lobbyOf, setState, prune, humans, draft, events } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    await setState(id, host, 'cleared', 8);
    await setState(id, ann, 'silent', 9);
    const out = await prune();
    assert.equal(out.removed, 2);
    assert.equal(out.cancelled, 1);
    assert.equal((await humans(id)).length, 0);
    const d = await draft(id);
    assert.ok(d.cancelled_at);
    assert.equal(d.cancel_reason, 'everyone_left');
    assert.equal((await events()).length, 2);
  });

  test('the next Quick Play opens a fresh lobby instead of landing in the empty one', async () => {
    const { lobbyOf, setState, prune, play, mk } = await fresh();
    const { players: [host], id } = await lobbyOf(1);
    await setState(id, host, 'cleared', 8);
    await prune();
    const next = await mk('Next');
    const r = await play(next);
    assert.notEqual(r.draft_id, id);
  });

  test('bots do not keep a lobby alive, and are not touched when everyone leaves', async () => {
    const { lobbyOf, setState, prune, people, draft, db } = await fresh();
    const { players: [host], id } = await lobbyOf(1);
    await db.query(`INSERT INTO public.draft_participants (draft_id, participant_name, is_ai, status) VALUES ($1, 'Bot 1', true, 'joined')`, [id]);
    await setState(id, host, 'cleared', 8);
    const out = await prune();
    assert.equal(out.cancelled, 1);
    assert.equal((await draft(id)).cancel_reason, 'everyone_left');
    assert.equal((await people(id)).filter((p) => p.is_ai).length, 1, 'the bot row is left alone');
  });
});

describe('what is never removed', () => {
  test('nobody is removed once the draft has started, however long they have been away', async () => {
    const { lobbyOf, setState, prune, startWithEveryone, humans } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    const started = await startWithEveryone(id, [host, ann]);
    assert.equal(started.status, 'started');
    await setState(id, ann, 'cleared', 600);
    await setState(id, host, 'cleared', 600);
    const out = await prune();
    assert.equal(out.removed, 0);
    assert.equal((await humans(id)).length, 2);
  });

  test('a private lobby is not touched', async () => {
    const { lobbyOf, db, setState, prune, humans } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    await db.query(`UPDATE public.drafts SET lobby_visibility = 'private' WHERE id = $1`, [id]);
    await setState(id, ann, 'cleared', 600);
    await setState(id, host, 'cleared', 600);
    const out = await prune();
    assert.equal(out.removed, 0);
    assert.equal((await humans(id)).length, 2);
  });

  test('a seat held for an invited friend is kept', async () => {
    const { lobbyOf, call, setState, prune, people } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    await call(host, 'invite_to_draft', id, ['friend@example.test']);
    await setState(id, ann, 'cleared', 10);
    await prune();
    const rows = await people(id);
    assert.ok(rows.some((p) => p.status === 'invited'), 'the held seat is still there');
    assert.ok(!rows.some((p) => p.user_id === ann.id), 'while the player who left is gone');
  });

  test('a held seat for a registered friend (status invited, tied to their account) is kept', async () => {
    const { lobbyOf, mk, db, setState, prune, people } = await fresh();
    const { players: [host], id } = await lobbyOf(1);
    const friend = await mk('Friend');
    await db.query(`SELECT set_config('app.public_seat', '1', false)`);
    await db.query(`INSERT INTO public.draft_participants (draft_id, user_id, participant_name, status, is_ai, joined_at)
                    VALUES ($1, $2, 'Friend', 'invited', false, now() - interval '3 hours')`, [id, friend.id]);
    await db.query(`SELECT set_config('app.public_seat', '', false)`);
    await prune();
    assert.ok((await people(id)).some((p) => p.user_id === friend.id), 'the held seat stays');
    assert.ok(host);
  });

  test('a seat that is not a signed-in player (no account behind it) is left alone', async () => {
    const { lobbyOf, uuidOf, db, prune, people } = await fresh();
    const { id } = await lobbyOf(1);
    await db.query(`SELECT set_config('app.public_seat', '1', false)`);
    await db.query(`INSERT INTO public.draft_participants (draft_id, guest_participant_id, participant_name, status, is_ai, joined_at)
                    VALUES ($1, $2, 'Walk-in', 'joined', false, now() - interval '3 hours')`, [id, uuidOf()]);
    await db.query(`SELECT set_config('app.public_seat', '', false)`);
    await prune();
    assert.ok((await people(id)).some((p) => p.participant_name === 'Walk-in'));
  });

  test('a bot is never removed, even one that looks idle', async () => {
    const { lobbyOf, mk, db, prune, people } = await fresh();
    const { id } = await lobbyOf(2);
    const owner = await mk('BotOwner');
    await db.query(`SELECT set_config('app.public_seat', '1', false)`);
    await db.query(`INSERT INTO public.draft_participants (draft_id, user_id, participant_name, status, is_ai, joined_at)
                    VALUES ($1, $2, 'Bot 9', 'joined', true, now() - interval '3 hours')`, [id, owner.id]);
    await db.query(`SELECT set_config('app.public_seat', '', false)`);
    await prune();
    assert.equal((await people(id)).filter((p) => p.is_ai).length, 1, 'the bot row is still there');
  });

  test('a lobby with a start time is left alone', async () => {
    const { mk, call, db, prune, humans, setState } = await fresh();
    const host = await mk('Sched');
    const id = (await call(host, 'create_public_table', 'Tomorrow', 'year', '1999', CATS, 4, 60, true, inHours(30))).draft_id;
    await setState(id, host, 'cleared', 600);
    const out = await prune();
    assert.equal(out.removed, 0);
    assert.equal((await humans(id)).length, 1);
    assert.equal((await db.query(`SELECT cancelled_at FROM public.drafts WHERE id = $1`, [id])).rows[0].cancelled_at, null);
  });

  test('a lobby in the middle of a ready check is left alone', async () => {
    const { lobbyOf, db, setState, prune, humans } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    await db.query(`UPDATE public.drafts SET ready_check_expires_at = now() + interval '10 seconds' WHERE id = $1`, [id]);
    await setState(id, ann, 'cleared', 60);
    await setState(id, host, 'cleared', 60);
    const out = await prune();
    assert.equal(out.removed, 0);
    assert.equal((await humans(id)).length, 2);
  });
});

describe('slow lobbies', () => {
  test('the allowance is 5 minutes for a live lobby and 24 hours for a slow one', async () => {
    const { db, mk, lobbyOf, slowTable } = await fresh();
    const { id: liveId } = await lobbyOf(1);
    const slowId = await slowTable(await mk('SlowHost'));
    const grace = async (id) => (await db.query(
      `SELECT public._lobby_idle_grace(d)::text AS g FROM public.drafts d WHERE d.id = $1`, [id])).rows[0].g;
    assert.equal(await grace(liveId), '00:05:00');
    assert.equal(await grace(slowId), '24:00:00');
  });

  test('a slow lobby keeps someone away for hours, and lets them go after a day', async () => {
    const { mk, call, slowTable, setState, prune, humans } = await fresh();
    const host = await mk('SlowHost');
    const id = await slowTable(host);
    const guest = await mk('SlowGuest');
    await call(guest, 'join_public_table', id);
    await setState(id, guest, 'cleared', 6 * 60);       // 6 hours
    await setState(id, host, 'here');
    assert.equal((await prune()).removed, 0);
    assert.equal((await humans(id)).length, 2);

    await setState(id, guest, 'cleared', 25 * 60);      // 25 hours
    assert.equal((await prune()).removed, 1);
    assert.deepEqual((await humans(id)).map((p) => p.user_id), [host.id]);
  });
});

describe('presence bookkeeping', () => {
  test('clearing a page stamps when it happened, and clearing twice keeps the first time', async () => {
    const { lobbyOf, db, call } = await fresh();
    const { players: [, ann], id } = await lobbyOf(2);
    const read = async () => (await db.query(
      `SELECT last_seen_at, away_since FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [id, ann.id])).rows[0];

    await call(ann, 'clear_draft_presence', id, ann.id);
    const first = await read();
    assert.equal(first.last_seen_at, null);
    assert.ok(first.away_since, 'the moment is recorded');

    await db.query(`UPDATE public.draft_participants SET away_since = now() - interval '3 minutes' WHERE draft_id = $1 AND user_id = $2`, [id, ann.id]);
    await call(ann, 'clear_draft_presence', id, ann.id);
    const second = await read();
    const ageMin = (Date.now() - new Date(second.away_since).getTime()) / 60000;
    assert.ok(ageMin > 2.5, `the first time is kept (was ${ageMin.toFixed(1)} minutes ago)`);
  });

  test('check-in brings back someone whose page was cleared', async () => {
    const { lobbyOf, db, call } = await fresh();
    const { players: [, ann], id } = await lobbyOf(2);
    await call(ann, 'clear_draft_presence', id, ann.id);
    await call(ann, 'lobby_checkin', id);
    const row = (await db.query(`SELECT last_seen_at FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [id, ann.id])).rows[0];
    assert.ok(row.last_seen_at, 'they are here again');
  });

  test('check-in only ever touches the caller\'s own seat', async () => {
    const { lobbyOf, db, call } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    await db.query(`UPDATE public.draft_participants SET last_seen_at = NULL, away_since = now() WHERE draft_id = $1`, [id]);
    await call(ann, 'lobby_checkin', id);
    const rows = (await db.query(`SELECT user_id, last_seen_at FROM public.draft_participants WHERE draft_id = $1`, [id])).rows;
    assert.ok(rows.find((r) => r.user_id === ann.id).last_seen_at);
    assert.equal(rows.find((r) => r.user_id === host.id).last_seen_at, null);
  });

  test('check-in is a no-op for someone who is not seated, and once the draft has started', async () => {
    const { lobbyOf, db, call, mk, startWithEveryone } = await fresh();
    const { players: [host, ann], id } = await lobbyOf(2);
    const stranger = await mk('Stranger');
    await call(stranger, 'lobby_checkin', id);
    assert.equal((await db.query(`SELECT count(*)::int AS c FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [id, stranger.id])).rows[0].c, 0);

    await startWithEveryone(id, [host, ann]);
    await db.query(`UPDATE public.draft_participants SET last_seen_at = NULL WHERE draft_id = $1 AND user_id = $2`, [id, ann.id]);
    await call(ann, 'lobby_checkin', id);
    const row = (await db.query(`SELECT last_seen_at FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [id, ann.id])).rows[0];
    assert.equal(row.last_seen_at, null, 'a started draft has its own presence rules');
  });

  test('check-in does not rewrite a check-in that is only seconds old', async () => {
    const { lobbyOf, db, call } = await fresh();
    const { players: [, ann], id } = await lobbyOf(2);
    const stamp = new Date(Date.now() - 5000).toISOString();
    await db.query(`UPDATE public.draft_participants SET last_seen_at = $3 WHERE draft_id = $1 AND user_id = $2`, [id, ann.id, stamp]);
    await call(ann, 'lobby_checkin', id);
    const row = (await db.query(`SELECT last_seen_at FROM public.draft_participants WHERE draft_id = $1 AND user_id = $2`, [id, ann.id])).rows[0];
    assert.equal(new Date(row.last_seen_at).toISOString(), stamp);
  });
});

describe('who may call what', () => {
  test('the signed-out role cannot check in, and nobody but the server can run the removal', async () => {
    const { db, lobbyOf } = await fresh();
    const { id } = await lobbyOf(1);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      try {
        await assert.rejects(db.query(`SELECT public.referee_prune_lobbies()`), /permission denied/, `${role} may not prune`);
        if (role === 'anon') {
          await assert.rejects(db.query(`SELECT public.lobby_checkin($1)`, [id]), /permission denied/);
        }
      } finally {
        await db.exec('RESET ROLE');
      }
    }
  });

  test('running the migration again is harmless and keeps working', async () => {
    const { db, lobbyOf, setState, prune, humans } = await fresh();
    await db.exec(readMigration('20261207100000_remove_absent_players.sql'));
    const { players: [, ann], id } = await lobbyOf(2);
    await setState(id, ann, 'cleared', 6);
    await prune();
    assert.equal((await humans(id)).length, 1);
  });
});
