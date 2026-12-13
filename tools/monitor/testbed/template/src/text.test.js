import { test } from 'node:test';
import assert from 'node:assert/strict';
import { squish } from './text.js';

test('squish collapses inner whitespace and trims the ends', () => {
  assert.equal(squish('  a \n\t b  '), 'a b');
});
