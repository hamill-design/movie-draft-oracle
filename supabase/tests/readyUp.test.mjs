// Ready up on a live Quick Play lobby: permissions and the migration itself.
// (The behaviour of Ready and Start is covered with the table tests: publicTables, quickMatch, hostControls.)
// Migration under test: 20261124150000_ready_up.sql

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { newDb, makePlayer, actAs, setMode, rpcJson, readMigration } from './helpers.mjs';

let n = 0;

async function fresh() {
  const db = await newDb({ publicPlay: true });
  await setMode(db, 'on');
  const mk = (b = 'Ready') => makePlayer(db, { publicName: `${b} ${++n}` });
  const call = async (who, fn, ...args) => { await actAs(db, who); return rpcJson(db, fn, ...args); };
  const people = async (id) => (await db.query(`SELECT * FROM public.draft_participants WHERE draft_id = $1`, [id])).rows;
  return { db, mk, call, people };
}

describe('ready up', () => {
  test('only signed-in players may call set_my_ready: the signed-out role may not', async () => {
    const { db, mk, call } = await fresh();
    const host = await mk('Host');
    const { draft_id } = await call(host, 'quick_start');
    await db.exec('SET ROLE anon');
    try {
      await assert.rejects(db.query(`SELECT public.set_my_ready($1, true)`, [draft_id]), /permission denied/);
    } finally {
      await db.exec('RESET ROLE');
    }
  });

  test('set_my_ready cannot be used to change someone else: it only ever touches the caller\'s own seat', async () => {
    const { mk, call, people } = await fresh();
    const host = await mk('Host');
    const { draft_id } = await call(host, 'quick_start');
    const guest = await mk('Guest');
    await call(guest, 'quick_join');
    await call(guest, 'set_my_ready', draft_id, true);
    const rows = await people(draft_id);
    assert.ok(rows.find((p) => p.user_id === guest.id).ready_at, 'the guest is ready');
    assert.equal(rows.find((p) => p.user_id === host.id).ready_at, null, 'the host is untouched');
  });

  test('running the migration again is harmless and keeps working', async () => {
    const { db, mk, call, people } = await fresh();
    await db.exec(readMigration('20261124150000_ready_up.sql'));
    const host = await mk('Host');
    const { draft_id } = await call(host, 'quick_start');
    const guest = await mk('Guest');
    await call(guest, 'quick_join');
    await call(guest, 'set_my_ready', draft_id, true);
    const started = await call(host, 'start_public_table', draft_id, true);
    assert.equal(started.status, 'started');
    assert.equal((await people(draft_id)).filter((p) => !p.is_ai).length, 2);
  });
});
