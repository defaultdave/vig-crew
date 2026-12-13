import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countWords } from './words.js';

test('countWords counts whitespace-separated words', () => {
  for (const [text, n] of [['one two  three', 3], ['   ', 0], ['', 0]]) assert.equal(countWords(text), n);
});
