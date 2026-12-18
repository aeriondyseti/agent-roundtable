// Test support: ledgers in states the service itself can't produce (an older version, a second pairing session).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Delivery, DeliveryState, RoomMessage } from '../../contracts/domain.js';

/** The version 2 schema exactly as released in 1.0.0. Never edit it to match later code: it stands for real ledgers. */
const VERSION_2 = `
  PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
    sender_scope TEXT NOT NULL, client_key TEXT, fingerprint TEXT NOT NULL, payload TEXT NOT NULL,
    UNIQUE(sender_scope, client_key)
  );
  CREATE TABLE deliveries (
    message_id TEXT NOT NULL REFERENCES messages(id), recipient TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','submitted','replied','failed','uncertain','withdrawn')),
    held INTEGER NOT NULL CHECK(held IN (0,1)), payload TEXT NOT NULL,
    PRIMARY KEY(message_id, recipient)
  );
  CREATE INDEX delivery_order ON deliveries(recipient,state);
  CREATE TABLE participants (name TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE participant_aliases (old_name TEXT PRIMARY KEY, native_scope TEXT NOT NULL);
  CREATE TABLE kick_proposals (id TEXT PRIMARY KEY, target_scope TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL);
  CREATE UNIQUE INDEX kick_open_target ON kick_proposals(target_scope) WHERE status='open';
  CREATE TABLE human_kick_intents (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE usage_cursors (name TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE crossing_records (id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
  CREATE TABLE crossing_display (scope TEXT PRIMARY KEY, snapshot TEXT NOT NULL, checked_at TEXT NOT NULL);
  CREATE TABLE room_state (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
  INSERT INTO room_state VALUES(1,'{"paused":false,"pausedAt":null,"stopRequestId":null}');
  PRAGMA user_version = 2;`;

export const ledgerFile = (root: string): string => path.join(root, '.roundtable', 'room.db');
const STATES: readonly DeliveryState[] = ['queued', 'submitted', 'replied', 'failed', 'uncertain', 'withdrawn'];
export const V2_TARGET = { harness: 'codex' as const, sessionId: '00000000-0000-4000-8000-000000000001' };

/** A version 2 ledger with `messages` messages to astra, one every minute, through every delivery state in turn. */
export function writeVersion2Ledger(root: string, messages: number): string {
  mkdirSync(path.join(root, '.roundtable'), { recursive: true });
  const file = ledgerFile(root);
  const db = new DatabaseSync(file);
  db.exec(VERSION_2);
  db.exec('BEGIN');
  for (let seq = 1; seq <= messages; seq++) {
    const id = `m-old-${seq}`, key = seq % 3 === 0 ? null : `key-${seq}`;
    const at = new Date(Date.parse('2026-09-28T00:00:00.000Z') + seq * 60_000).toISOString();
    const message: RoomMessage = {
      id, seq, createdAt: at, from: { name: 'human', kind: 'human', identity: { mode: 'human', source: 'tui' } }, to: ['astra'],
      addressing: 'direct', replyTo: seq > 1 ? `m-old-${seq - 1}` : null, kind: 'chat', body: `body ${seq} ✓ "quoted"\nsecond line`, clientMessageId: key,
    };
    const fingerprint = JSON.stringify({ senderKind: 'human', body: message.body, requestedRecipients: ['astra'], addressing: 'direct', replyTo: message.replyTo, kind: 'chat' });
    db.prepare('INSERT INTO messages(id,sender_scope,client_key,fingerprint,payload) VALUES(?,?,?,?,?)').run(id, 'human', key, fingerprint, JSON.stringify(message));
    const state = STATES[seq % STATES.length]!;
    const delivery: Delivery = {
      messageId: id, recipient: 'astra', target: V2_TARGET, state, held: false, waiting: null, repliedBy: null, referenced: false,
      attempts: state === 'queued' || state === 'withdrawn' ? [] : [{ n: 1, startedAt: at, finishedAt: at, outcome: state === 'failed' || state === 'uncertain' ? state : 'submitted', evidence: null, error: null }],
      updatedAt: at, ...(state === 'withdrawn' ? { withdrawnAt: at, withdrawalCause: 'sender' as const } : {}),
    };
    db.prepare('INSERT INTO deliveries(message_id,recipient,state,held,payload) VALUES(?,?,?,?,?)').run(id, 'astra', state, 0, JSON.stringify(delivery));
  }
  db.prepare('INSERT INTO crossing_records VALUES(?,?,?,?)').run('token', `codex:${V2_TARGET.sessionId}`, 'snapshot', JSON.stringify({ version: 2, parent: null, covered: ['m-old-1'], exempted: [], parts: {} }));
  db.exec('COMMIT');
  db.close();
  return file;
}

/** Every table's rows and every schema object, to compare a database before and after. */
export function dump(file: string): { version: number; schema: unknown[]; rows: Record<string, unknown[]> } {
  const db = new DatabaseSync(file);
  try {
    const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all() as { type: string; name: string }[];
    const rows: Record<string, unknown[]> = {};
    for (const { type, name } of schema) if (type === 'table') rows[name] = db.prepare(`SELECT * FROM ${name} ORDER BY 1`).all().map(r => ({ ...r }));
    return { version: (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, schema, rows };
  } finally { db.close(); }
}

/** Close the open pairing session, as ending a room does to the session row itself, and optionally open the next. */
export function turnSession(file: string, openNext: boolean): void {
  const db = new DatabaseSync(file);
  try {
    db.exec("UPDATE pairing_sessions SET ended_at='2026-12-18T00:00:00.000Z', ended_by='human' WHERE ended_at IS NULL");
    if (openNext) db.exec("INSERT INTO pairing_sessions(id,started_at) VALUES('ps-next-'||(SELECT COUNT(*) FROM pairing_sessions),'2026-12-18T01:00:00.000Z')");
  } finally { db.close(); }
}
