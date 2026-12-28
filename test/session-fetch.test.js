import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Script normal del navegador (sin export), como releases.js.
const ctx = { Headers, Response };
vm.runInNewContext(readFileSync(new URL('../session-fetch.js', import.meta.url), 'utf8'), ctx);

const KEY = 'clave-publica';
function setup() {
  const sent = [];
  const f = ctx.createSessionFetch(KEY, async (url) => { sent.push(url); return new Response('[]'); });
  return { f, sent };
}
const REST = 'https://x.supabase.co/rest/v1/tracked_games';

test('consulta con la sesión del usuario: pasa', async () => {
  const { f, sent } = setup();
  assert.equal((await f(REST, { headers: { Authorization: 'Bearer token-del-usuario' } })).status, 200);
  assert.equal(sent.length, 1);
});

test('consulta con la clave pública o sin autorización: error y no sale a la red', async () => {
  const { f, sent } = setup();
  for (const init of [{ headers: { Authorization: `Bearer ${KEY}` } }, { headers: { apikey: KEY } }, undefined]) {
    const res = await f(REST, init);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, 'NO_SESSION');
  }
  assert.equal(sent.length, 0);
});

test('el login (auth) no se toca: todavía no hay sesión', async () => {
  const { f, sent } = setup();
  await f('https://x.supabase.co/auth/v1/token', { headers: { Authorization: `Bearer ${KEY}` } });
  assert.equal(sent.length, 1);
});
