import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasOnlyParams } from '../lib/params.js';

test('hasOnlyParams: admite los conocidos y rechaza el resto', () => {
  assert.equal(hasOnlyParams({ month: '2026-07' }, ['month']), true);
  assert.equal(hasOnlyParams({}, ['month']), true);
  assert.equal(hasOnlyParams({ month: '2026-07', x: '1' }, ['month']), false);
});
