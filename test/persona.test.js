import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PERSONA, MAX_PERSONA, personaProblem } from '../core/persona.js';

test('personaProblem accepts empty and bounds the length', () => {
  assert.equal(personaProblem(''), null);
  assert.equal(personaProblem('  '), null);
  assert.equal(personaProblem('x'.repeat(MAX_PERSONA)), null);
  assert.match(personaProblem('x'.repeat(MAX_PERSONA + 1)) ?? '', /too long/);
  assert.match(personaProblem(42) ?? '', /text/);
});
