import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Prueba lib/igdb.js entero contra un Supabase y un IGDB de mentira: el cliente
// real de supabase-js usa el fetch global, que aquí sustituimos.
process.env.SUPABASE_URL = 'https://prueba.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
process.env.TWITCH_CLIENT_ID = 'x';
process.env.TWITCH_CLIENT_SECRET = 'x';

const PK = {
  games_cache: 'igdb_game_id', release_dates: 'igdb_release_id', cache_meta: 'cache_key',
  game_details: 'igdb_game_id', igdb_token: 'id',
};
const db = {};
const igdb = { releases: [], ttbStatus: 200, ttb: [], calls: 0 };
const json = (body, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Lo justo de PostgREST para las consultas de lib/igdb.js
function supabaseFetch(url, { method = 'GET', body } = {}) {
  const table = url.pathname.split('/').pop();
  const rows = db[table];
  if (method === 'POST') {
    for (const row of [JSON.parse(body)].flat()) {
      const key = String(row[PK[table]]);
      rows.set(key, { ...rows.get(key), ...row });
    }
    return json(null, 201);
  }
  const filters = [...url.searchParams].filter(([k]) => !['select', 'order', 'offset', 'limit'].includes(k));
  const matches = (row) => filters.every(([col, expr]) => {
    const [, op, arg] = expr.match(/^(\w+)\.(.*)$/);
    const value = String(row[col]);
    if (op === 'eq') return value === arg;
    if (op === 'in') return arg.slice(1, -1).split(',').map((x) => x.replaceAll('"', '')).includes(value);
    if (op === 'gte') return row[col] != null && value >= arg;
    if (op === 'lt') return row[col] != null && value < arg;
    throw new Error(`Filtro sin implementar: ${op}`);
  });
  const found = [...rows].filter(([, row]) => matches(row));
  if (method === 'DELETE') {
    found.forEach(([key]) => rows.delete(key));
    return json(null, 204);
  }
  return json(found.map(([, row]) =>
    (table === 'release_dates' ? { ...row, games_cache: db.games_cache.get(String(row.igdb_game_id)) } : row)));
}

function igdbFetch(url, { body }) {
  igdb.calls++;
  if (url.pathname.endsWith('/game_time_to_beats')) return json(igdb.ttb, igdb.ttbStatus);
  if (url.pathname.endsWith('/games')) return json([{ id: 1, summary: 'Resumen' }]);
  const month = body.match(/date >= (\d+) & date < (\d+)/);
  const ids = body.match(/game = \(([\d,]+)\)/)?.[1].split(',').map(Number);
  return json(igdb.releases.filter((r) => (month
    ? r.date >= Number(month[1]) && r.date < Number(month[2]) && r.game.hypes >= 1
    : ids.includes(r.game.id))));
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.hostname === 'prueba.supabase.co') return supabaseFetch(url, init);
  if (url.hostname === 'api.igdb.com') return igdbFetch(url, init);
  throw new Error(`Petición inesperada: ${url}`);
};

const { getCalendar, getGamesByIds, getGameDetails } = await import('../lib/igdb.js');

const release = (id, game, iso) => ({
  id, game, platform: 6, release_region: 8, date: Date.parse(`${iso}T00:00:00Z`) / 1000,
  human: new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
});
const datesOf = async (id) => (await getGamesByIds([id]))[0]?.releases.map((r) => r.date) ?? null;
const expire = (table, key) => { db[table].get(key).fetched_at = '2020-01-01T00:00:00Z'; };

const other = release(20, { id: 2, name: 'Otro', hypes: 9 }, '2027-02-10');
let game;
beforeEach(() => {
  for (const table of Object.keys(PK)) db[table] = new Map();
  db.igdb_token.set('1', { id: 1, access_token: 't', expires_at: '2099-01-01T00:00:00Z' });
  game = { id: 1, name: 'Seguido', hypes: 50 };
  Object.assign(igdb, { releases: [release(10, game, '2027-02-20'), other], ttbStatus: 200, ttb: [], calls: 0 });
});

for (const [name, newId] of [['con el mismo id', 10], ['con un id nuevo', 11]]) {
  test(`un juego seguido que se retrasa a otro mes (${name}) no se queda sin fecha`, async () => {
    await getCalendar('2027-02');
    assert.deepEqual(await datesOf(1), ['2027-02-20']); // queda como recién comprobado
    igdb.releases = [release(newId, game, '2027-05-20'), other];
    expire('cache_meta', '2027-02');
    const feb = await getCalendar('2027-02');
    assert.deepEqual(feb.games.map((g) => g.igdbId), [2]);
    assert.deepEqual(await datesOf(1), ['2027-05-20']);
  });
}

test('un juego seguido que se queda sin hype sale del calendario, pero no de Mi lista', async () => {
  await getCalendar('2027-02');
  await datesOf(1);
  game.hypes = 0;
  expire('cache_meta', '2027-02');
  assert.deepEqual((await getCalendar('2027-02')).games.map((g) => g.igdbId), [2]);
  assert.deepEqual(await datesOf(1), ['2027-02-20']);
});

test('un juego sin cambios no se vuelve a pedir a IGDB al refrescar su mes', async () => {
  await getCalendar('2027-02');
  await datesOf(1);
  expire('cache_meta', '2027-02');
  await getCalendar('2027-02');
  const calls = igdb.calls;
  await datesOf(1);
  assert.equal(igdb.calls, calls);
});

test('si falla la duración, se mantiene la que había y se reintenta', async () => {
  await getCalendar('2027-02');
  igdb.ttb = [{ normally: 36000, count: 5 }];
  assert.equal((await getGameDetails(1)).timeToBeat.normally, 10);

  expire('game_details', '1');
  igdb.ttbStatus = 429;
  assert.equal((await getGameDetails(1)).timeToBeat.normally, 10);

  igdb.ttbStatus = 200;
  igdb.ttb = [{ normally: 72000, count: 6 }];
  assert.equal((await getGameDetails(1)).timeToBeat.normally, 20);
});
