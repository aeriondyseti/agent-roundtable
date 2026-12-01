import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeEvidence } from './validation.js';

const ID = '3563e98e-a0f7-4f51-8e2f-d8a3ee0582b0';

test('native evidence: each harness accepts only its own identity sources (agy included)', () => {
  assert.deepEqual(nativeEvidence({ harness: 'agy', sessionId: ID.toUpperCase(), source: 'agy-mcp-meta' }), { harness: 'agy', sessionId: ID, source: 'agy-mcp-meta' });
  assert.deepEqual(nativeEvidence({ harness: 'agy', sessionId: ID, source: 'agy-env' }), { harness: 'agy', sessionId: ID, source: 'agy-env' });
  assert.throws(() => nativeEvidence({ harness: 'agy', sessionId: ID, source: 'codex-env' }), /does not match the harness/);
  assert.throws(() => nativeEvidence({ harness: 'claude', sessionId: ID, source: 'agy-env' }), /does not match the harness/);
  assert.throws(() => nativeEvidence({ harness: 'codex', sessionId: ID, source: 'agy-mcp-meta' }), /does not match the harness/);
  assert.throws(() => nativeEvidence({ harness: 'gemini', sessionId: ID, source: 'agy-env' }), /supported harness/);
});
