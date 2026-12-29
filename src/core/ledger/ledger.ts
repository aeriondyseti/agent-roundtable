import { DatabaseSync } from 'node:sqlite';
import { closeSync, fsyncSync, mkdirSync, openSync, readSync, renameSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { legacyReview } from './inbox.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Delivery, DeliveryAttempt, MessageWithDeliveries, ParticipantRegistration, ParticipantState, RoomMessage, RoomState, Sender, TargetSnapshot, WaitingReason } from '../../contracts/domain.js';
import { HUMAN } from '../../contracts/domain.js';
import { loadConfig } from '../config.js';
import type { WithdrawOutcome, WithdrawDisposition } from '../../contracts/crossing.js';
import type { KickProposal } from '../../contracts/lifecycle.js';
import type { EndRoomOutcome, PairingSession, SessionSummary } from '../../contracts/session.js';
import { RoomError } from '../../contracts/errors.js';

export interface EnqueueInput {
  sender: Sender;
  /** Native identity (harness + session id), or human; never just the mutable participant name. */
  senderScope: string;
  body: string;
  /** Original addressing intent, before expanding the registry; stable across retries/rebinds. */
  requestedRecipients: string[] | null;
  /** Null target means the reserved human recipient only; offline agents retain their native target. */
  recipients: { name: string; target: TargetSnapshot | null; waiting?: WaitingReason }[];
  addressing: 'broadcast' | 'direct';
  replyTo?: string | null;
  kind?: RoomMessage['kind'];
  clientMessageId?: string | null;
  held?: boolean;
  holdMs?: number;
  batchHeld?: boolean;
  batchMaxHoldMs?: number;
  crossing?: RoomMessage['crossing'];
}
export interface UsageCursor { source: string; offset: number; identity: string; updatedAt: string }
/** A human removal survives a crash between the registry CAS and delivery tombstones. */
export interface HumanKickIntent { id:string; target:ParticipantRegistration; reason:string; createdAt:string }
/** Kevin's decision to end the open pairing session; it survives a crash, and the end is finished from it (ADR-0024). */
export interface SessionEndIntent { session:string; requestedAt:string; agents:string[]; farewellId:string|null }
interface MessageRow { seq: number; id: string; payload: string; fingerprint: string }
interface DeliveryRow { payload: string }

function upgradeError(context: string, cause: unknown): RoomError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new RoomError(cause instanceof RoomError ? cause.code : 'internal', `${context} ${detail}`,
    cause instanceof RoomError ? cause.hint : undefined);
}

const SCHEMA_VERSION = 4;
/** The open pairing session's id. At most one session is open; none is when the room is closed, and then nothing matches. */
const CURRENT = '(SELECT id FROM pairing_sessions WHERE ended_at IS NULL)';
/** Binds a session's id, or SQL NULL for the open one. Only reading history names another session. */
const NAMED = `COALESCE(?,${CURRENT})`;
const SESSION = "s.seq,s.id,s.started_at AS startedAt,json_extract(e.intent,'$.requestedAt') AS endRequestedAt,s.ended_at AS endedAt,s.ended_by AS endedBy";
const SESSIONS = 'pairing_sessions s LEFT JOIN session_ends e ON e.session=s.id';
/** For reads that start from the deliveries: the `+` keeps SQLite from walking the whole session's messages instead. */
const IN_CURRENT = `+m.pairing_session=${CURRENT}`;
const messagesTable = (name: string): string => `CREATE TABLE IF NOT EXISTS ${name} (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
          pairing_session TEXT NOT NULL REFERENCES pairing_sessions(id),
          sender_scope TEXT NOT NULL, client_key TEXT, fingerprint TEXT NOT NULL, payload TEXT NOT NULL,
          UNIQUE(pairing_session, sender_scope, client_key)
        );`;
const crossingTable = (name: string): string => `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, pairing_session TEXT NOT NULL REFERENCES pairing_sessions(id), scope TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);`;
const SESSIONS_TABLE = `CREATE TABLE IF NOT EXISTS pairing_sessions (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, started_at TEXT NOT NULL, ended_at TEXT, ended_by TEXT);
        CREATE UNIQUE INDEX IF NOT EXISTS pairing_session_open ON pairing_sessions(ended_at IS NULL) WHERE ended_at IS NULL;`;

/** Synchronous storage owned by one service. No harness code or delivery side effects live here. */
export class Ledger {
  private readonly db: DatabaseSync;
  readonly file: string;
  private transactionDepth = 0;
  constructor(root: string) {
    mkdirSync(path.join(root, '.roundtable'), { recursive: true });
    this.file = path.join(root, '.roundtable', 'room.db');
    this.db = new DatabaseSync(this.file);
    try {
      const waitMs = loadConfig().sqliteBusyTimeoutMs;
      if (!Number.isSafeInteger(waitMs) || waitMs > 2_147_483_647) throw new RoomError('bad_request', 'SQLite busy timeout exceeds its supported range.');
      this.db.exec(`PRAGMA busy_timeout = ${waitMs}`);
      const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
      if (version.user_version > SCHEMA_VERSION) throw new RoomError('unsupported_version', 'Room database was created by a newer version.');
      this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
      // Older upgrades rebuild referenced tables. SQLite only allows this switch outside a transaction.
      const rebuild = version.user_version < 3 && this.hasTable('messages');
      if (rebuild) this.db.exec('PRAGMA foreign_keys = OFF');
      this.transaction(() => {
        const locked = this.db.prepare('PRAGMA user_version').get()!.user_version;
        if (locked !== version.user_version) throw new RoomError('invalid_state', 'The ledger changed during startup. Retry.');
        const upgrade = version.user_version < SCHEMA_VERSION && this.hasTable('messages');
        const backup = upgrade ? this.backupBeforeUpgrade(version.user_version) : null;
        try {
          this.initialize(version.user_version);
          if (upgrade) {
            // Keep old tokens usable, but never promote an unconfirmed envelope to review.
            this.db.exec(`INSERT INTO inbox_reviews(pairing_session,scope,snapshot)
              SELECT c.pairing_session,d.scope,d.snapshot FROM crossing_display d
              JOIN crossing_records c ON c.id=d.snapshot AND c.scope=d.scope AND c.kind='snapshot'
              WHERE c.pairing_session=${CURRENT}`);
            const rows = this.db.prepare(`SELECT scope,snapshot FROM inbox_reviews WHERE pairing_session=${CURRENT}`).all();
            for (const row of rows) {
              if (typeof row.scope !== 'string' || typeof row.snapshot !== 'string') throw new Error('Invalid review entry.');
              const seed = legacyReview(this, row.scope, row.snapshot);
              if (seed !== row.snapshot) {
                this.setReviewedToken(row.scope, seed);
                this.db.prepare('UPDATE crossing_display SET snapshot=? WHERE scope=?').run(seed, row.scope);
              }
            }
            if (this.db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Invalid ledger references.');
          }
        } catch (error) {
          if (!backup) throw error;
          throw upgradeError(`Ledger upgrade failed. The pre-upgrade backup is at ${backup}.`, error);
        }
      });
      if (rebuild) this.db.exec('PRAGMA foreign_keys = ON');
    } catch (error) { this.db.close(); throw error; }
  }

  // The writer holds BEGIN IMMEDIATE. A separate reader sees every committed page, including the WAL.
  private backupBeforeUpgrade(version: number): string {
    const dir = path.join(path.dirname(this.file), 'backups');
    const pending = path.join(dir, `room-v${version}-${randomUUID()}.partial`);
    try {
      mkdirSync(dir, { recursive: true });
      const reader = new DatabaseSync(this.file, { readOnly: true });
      try { reader.prepare('VACUUM INTO ?').run(pending); } finally { reader.close(); }
      const copy = new DatabaseSync(pending, { readOnly: true });
      try {
        if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
            copy.prepare('PRAGMA user_version').get()?.user_version !== version)
          throw new Error('The ledger backup could not be verified.');
      } finally { copy.close(); }
      const fd = openSync(pending, 'r+');
      // An unchanged ledger must not leave another full copy on each automatic startup retry.
      const digest = createHash('sha256');
      try {
        fsyncSync(fd);
        const block = Buffer.alloc(64 * 1024);
        for (;;) {
          const bytes = readSync(fd, block);
          if (!bytes) break;
          digest.update(block.subarray(0, bytes));
        }
      } finally { closeSync(fd); }
      const backup = path.join(dir, `room-v${version}-${digest.digest('hex')}.db`);
      renameSync(pending, backup);
      return backup;
    } catch (error) {
      try { rmSync(pending, { force: true }); } catch (cleanup) {
        throw upgradeError(`Could not remove unfinished backup ${pending}. ${String(cleanup)}. Could not back up ledger.`, error);
      }
      throw upgradeError(`Could not back up the ledger in ${dir}. Upgrade cancelled.`, error);
    }
  }

  private initialize(version: number): void {
    if(version===1){
      this.db.exec(`
        CREATE TABLE deliveries_v2 (
          message_id TEXT NOT NULL REFERENCES messages(id), recipient TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('queued','submitted','replied','failed','uncertain','withdrawn')),
          held INTEGER NOT NULL CHECK(held IN (0,1)), payload TEXT NOT NULL, PRIMARY KEY(message_id,recipient));
        INSERT INTO deliveries_v2 SELECT * FROM deliveries;
        DROP TABLE deliveries;
        ALTER TABLE deliveries_v2 RENAME TO deliveries;`);
    }
    if(version<3&&this.hasTable('messages')&&!this.hasColumn('messages','pairing_session'))this.upgradeToPairingSessions();
    this.db.exec(`
      ${SESSIONS_TABLE}
      ${messagesTable('messages')}
      CREATE INDEX IF NOT EXISTS message_session ON messages(pairing_session);
      CREATE TABLE IF NOT EXISTS deliveries (
        message_id TEXT NOT NULL REFERENCES messages(id), recipient TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','submitted','replied','failed','uncertain','withdrawn')),
        held INTEGER NOT NULL CHECK(held IN (0,1)), payload TEXT NOT NULL,
        PRIMARY KEY(message_id, recipient)
      );
      CREATE INDEX IF NOT EXISTS delivery_order ON deliveries(recipient,state);
      CREATE TABLE IF NOT EXISTS participants (name TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS participant_aliases (old_name TEXT PRIMARY KEY, native_scope TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS kick_proposals (id TEXT PRIMARY KEY, target_scope TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS kick_open_target ON kick_proposals(target_scope) WHERE status='open';
      CREATE TABLE IF NOT EXISTS human_kick_intents (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS session_ends (session TEXT PRIMARY KEY REFERENCES pairing_sessions(id), intent TEXT NOT NULL, outcome TEXT);
      CREATE TABLE IF NOT EXISTS usage_cursors (name TEXT PRIMARY KEY, payload TEXT NOT NULL);
      ${crossingTable('crossing_records')}
      CREATE TABLE IF NOT EXISTS crossing_display (scope TEXT PRIMARY KEY, snapshot TEXT NOT NULL, checked_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS inbox_reviews (
        pairing_session TEXT NOT NULL REFERENCES pairing_sessions(id), scope TEXT NOT NULL,
        snapshot TEXT NOT NULL, PRIMARY KEY(pairing_session,scope)
      );
      CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
      INSERT OR IGNORE INTO room_state VALUES(1,'{"paused":false,"pausedAt":null,"stopRequestId":null}');
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
    // Only a ledger that never had a session gets its first one here. A room whose last session ended stays closed.
    if(!this.db.prepare('SELECT 1 FROM pairing_sessions LIMIT 1').get())this.insertSession(new Date().toISOString());
  }
  close(): void { this.db.close(); }
  private hasTable(name: string): boolean { return this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name) !== undefined; }
  private hasColumn(table: string, column: string): boolean { return this.db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column) !== undefined; }
  private count(table: string): number { return (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {n: number}).n; }

  /**
   * Version 2 to 3 (ADR-0024): everything already in the ledger becomes pairing session 1. `messages` is rebuilt, since
   * its old dedup constraint can't be altered in place. One transaction: an interrupted upgrade leaves version 2 as it was.
   */
  private upgradeToPairingSessions(): void {
    const messages = this.count('messages');
    this.db.exec(SESSIONS_TABLE);
    const first = this.db.prepare("SELECT json_extract(payload,'$.createdAt') AS at FROM messages ORDER BY seq LIMIT 1").get() as {at: string}|undefined;
    const session = this.insertSession(first?.at ?? new Date().toISOString());
    this.db.exec(messagesTable('messages_v3'));
    this.db.prepare('INSERT INTO messages_v3(seq,id,pairing_session,sender_scope,client_key,fingerprint,payload) SELECT seq,id,?,sender_scope,client_key,fingerprint,payload FROM messages ORDER BY seq').run(session.id);
    if (this.count('messages_v3') !== messages) throw new RoomError('internal', 'The room database upgrade would lose messages; nothing was changed.');
    // Order numbers continue from the old table's own counter, not only from its highest surviving row.
    this.db.exec(`
      DELETE FROM sqlite_sequence WHERE name='messages_v3';
      INSERT INTO sqlite_sequence(name,seq) SELECT 'messages_v3',seq FROM sqlite_sequence WHERE name='messages';
      DROP TABLE messages;
      ALTER TABLE messages_v3 RENAME TO messages;`);
    if (this.hasTable('crossing_records')) {
      this.db.exec(crossingTable('crossing_records_v3'));
      this.db.prepare('INSERT INTO crossing_records_v3(id,pairing_session,scope,kind,payload) SELECT id,?,scope,kind,payload FROM crossing_records').run(session.id);
      this.db.exec('DROP TABLE crossing_records; ALTER TABLE crossing_records_v3 RENAME TO crossing_records;');
    }
  }
  private insertSession(startedAt: string): PairingSession {
    const id = `ps-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const inserted = this.db.prepare('INSERT INTO pairing_sessions(id,started_at) VALUES(?,?)').run(id, startedAt);
    return { seq: Number(inserted.lastInsertRowid), id, startedAt, endRequestedAt: null, endedAt: null, endedBy: null };
  }
  /** The open pairing session, or null when the room is closed. Every read below is of this session unless it says otherwise. */
  currentSession(): PairingSession | null {
    const latest = this.latestSession();
    return latest.endedAt === null ? latest : null;
  }
  /** The room is closed when this one has ended. There is always one: a new ledger opens its first. */
  latestSession(): PairingSession {
    return { ...(this.db.prepare(`SELECT ${SESSION} FROM ${SESSIONS} ORDER BY s.seq DESC LIMIT 1`).get() as unknown as PairingSession) };
  }
  /** Oldest first. */
  sessions(): SessionSummary[] {
    return (this.db.prepare(`SELECT ${SESSION},(SELECT COUNT(*) FROM messages m WHERE m.pairing_session=s.id) AS messages FROM ${SESSIONS} ORDER BY s.seq`).all() as unknown as SessionSummary[]).map(row => ({ ...row }));
  }
  /** A session by its number, for reading what was said in it. */
  session(seq: number): PairingSession {
    const row = this.db.prepare(`SELECT ${SESSION} FROM ${SESSIONS} WHERE s.seq=?`).get(seq) as unknown as PairingSession | undefined;
    if (!row) throw new RoomError('not_found', `This room has no session ${seq}.`, 'Run `roundtable sessions` for the list.');
    return { ...row };
  }
  /** A new, empty session. The unique index refuses a second open one. */
  openSession(): PairingSession { return this.insertSession(new Date().toISOString()); }
  putSessionEnd(intent: SessionEndIntent): void {
    this.db.prepare('INSERT INTO session_ends(session,intent) VALUES(?,?)').run(intent.session, JSON.stringify(intent));
  }
  /** An end that was decided and isn't finished; null when there is none. */
  unfinishedEnd(): SessionEndIntent | null {
    const row = this.db.prepare('SELECT intent FROM session_ends WHERE outcome IS NULL').get() as { intent: string } | undefined;
    return row ? JSON.parse(row.intent) as SessionEndIntent : null;
  }
  endOutcome(session: string): EndRoomOutcome | null {
    const row = this.db.prepare('SELECT outcome FROM session_ends WHERE session=? AND outcome IS NOT NULL').get(session) as { outcome: string } | undefined;
    return row ? JSON.parse(row.outcome) as EndRoomOutcome : null;
  }
  /** Kick proposals and intents have no subject left once a room is ending. */
  clearKicks(): void { this.db.exec('DELETE FROM kick_proposals; DELETE FROM human_kick_intents;'); }
  /**
   * The last step of an end, all or nothing: cancel what was never delivered, clear what belonged to this stretch of work,
   * and close the session. Messages and deliveries stay. `keepCursors` aren't about the session. Nothing may be in flight.
   * A delivery that was queued again after an uncertain attempt may have arrived, so it ends as uncertain, not as cancelled.
   */
  closeSession(intent: SessionEndIntent, keepCursors: readonly string[]): { outcome: EndRoomOutcome; settled: Delivery[] } {
    return this.transaction(() => {
      const settled = this.queued().map(d => this.updateDelivery(d.messageId, d.recipient, value => {
        value.held = false; value.waiting = null;
        if (value.attempts.some(a => a.outcome === 'uncertain')) { value.state = 'uncertain'; return; }
        value.state = 'withdrawn'; value.withdrawnAt = new Date().toISOString(); value.withdrawalCause = 'session_end';
      }));
      const farewells = intent.farewellId === null ? [] : this.deliveries(intent.farewellId).map(d => ({ name: d.recipient, state: d.state }));
      this.db.exec('DELETE FROM participants; DELETE FROM participant_aliases; DELETE FROM crossing_records; DELETE FROM crossing_display; DELETE FROM inbox_reviews;');
      this.clearKicks();
      this.db.prepare(`DELETE FROM usage_cursors WHERE name NOT IN (${keepCursors.map(() => '?').join(',')})`).run(...keepCursors);
      this.setRoomState({ paused: false, pausedAt: null, stopRequestId: null });
      this.db.prepare("UPDATE pairing_sessions SET ended_at=?,ended_by='human' WHERE id=? AND ended_at IS NULL").run(new Date().toISOString(), intent.session);
      const outcome: EndRoomOutcome = { session: this.latestSession(), removed: intent.agents, cancelled: settled.filter(d => d.state === 'withdrawn' && d.messageId !== intent.farewellId).length,
        uncertain: settled.filter(d => d.state === 'uncertain' && d.messageId !== intent.farewellId).length, farewells };
      this.db.prepare('UPDATE session_ends SET outcome=? WHERE session=?').run(JSON.stringify(outcome), intent.session);
      return { outcome, settled };
    });
  }
  private requireSession(): PairingSession {
    const session = this.currentSession();
    if (!session) throw new RoomError('room_closed', 'This room is closed.');
    return session;
  }

  /** Persisted opaque capabilities and audit entries. Scope is a native binding,
   * never a mutable display name. Issued tokens and audits are immutable. Internal pointers can change. All count
   * only in the pairing session that issued them.
   */
  putCrossing(id: string, scope: string, kind: string, value: unknown): void {
    this.db.prepare('INSERT INTO crossing_records(id,pairing_session,scope,kind,payload) VALUES(?,?,?,?,?)').run(id,this.requireSession().id,scope,kind,JSON.stringify(value));
  }
  crossing<T>(id: string, scope: string, kind: string): T | null {
    const row=this.db.prepare(`SELECT payload FROM crossing_records WHERE id=? AND scope=? AND kind=? AND pairing_session=${CURRENT}`).get(id,scope,kind) as {payload:string}|undefined;
    return row ? JSON.parse(row.payload) as T : null;
  }
  discardCrossing(id:string,scope:string,kind:string):void {
    this.db.prepare('DELETE FROM crossing_records WHERE id=? AND scope=? AND kind=?').run(id,scope,kind);
  }
  /** Addressed history follows the frozen native target even after a name rebind. */
  inbox(scope: string): MessageWithDeliveries[] {
    const rows=this.db.prepare(`SELECT DISTINCT m.id,m.seq FROM messages m JOIN deliveries d ON d.message_id=m.id
      WHERE ${IN_CURRENT} AND json_extract(d.payload,'$.target.harness') || ':' || json_extract(d.payload,'$.target.sessionId') = ? AND m.sender_scope<>? AND d.state<>'withdrawn' ORDER BY m.seq`).all(scope,scope) as {id:string;seq:number}[];
    return rows.map(row=>this.read(row.id));
  }
  reviewedToken(scope: string): string | undefined {
    const row = this.db.prepare(`SELECT snapshot FROM inbox_reviews WHERE pairing_session=${CURRENT} AND scope=?`).get(scope);
    if (!row) return undefined;
    if (typeof row.snapshot !== 'string') throw new RoomError('invalid_state', 'Invalid inbox review pointer.');
    return row.snapshot;
  }
  setReviewedToken(scope: string, token: string): void {
    this.db.prepare(`INSERT INTO inbox_reviews(pairing_session,scope,snapshot) VALUES(?,?,?)
      ON CONFLICT(pairing_session,scope) DO UPDATE SET snapshot=excluded.snapshot`).run(this.requireSession().id, scope, token);
  }
  setInboxDisplay(scope:string,snapshot:string):void {
    this.db.prepare('INSERT INTO crossing_display(scope,snapshot,checked_at) VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET snapshot=excluded.snapshot,checked_at=excluded.checked_at').run(scope,snapshot,new Date().toISOString());
  }
  inboxDisplay(scope:string):{snapshot:string;checkedAt:string}|null {
    const row=this.db.prepare('SELECT snapshot,checked_at FROM crossing_display WHERE scope=?').get(scope) as {snapshot:string;checked_at:string}|undefined;
    return row?{snapshot:row.snapshot,checkedAt:row.checked_at}:null;
  }

  /** All callbacks are synchronous. Savepoints keep caught nested failures from partially committing. */
  transaction<T>(operation: () => T): T {
    const level = this.transactionDepth++;
    const savepoint = `room_tx_${level}`;
    try {
      this.db.exec(level === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
      try {
        const result = operation();
        if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('Ledger transactions must be synchronous.');
        this.db.exec(level === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
        return result;
      } catch (error) {
        this.db.exec(level === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
        throw error;
      }
    } finally { this.transactionDepth--; }
  }

  enqueue(input: EnqueueInput): MessageWithDeliveries & { deduplicated: boolean; updatedDeliveries?:Delivery[] } {
    if (!input.senderScope || !input.body.trim()) throw new RoomError('bad_request', 'Sender scope and message body are required.');
    const key = input.clientMessageId ?? null;
    if (key !== null && !key.trim()) throw new RoomError('bad_request', 'client_message_id cannot be empty.');
    const fingerprint = this.fingerprint(input);
    return this.transaction(() => {
      const session = this.requireSession();
      if (key !== null) {
        const previous = this.db.prepare('SELECT seq,id,payload,fingerprint FROM messages WHERE pairing_session=? AND sender_scope=? AND client_key=?').get(session.id, input.senderScope, key) as unknown as MessageRow | undefined;
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw new RoomError('dedup_conflict', 'client_message_id was already used with different content.');
          return { ...this.read(previous.id), deduplicated: true };
        }
      }
      if (input.replyTo && !this.db.prepare('SELECT id FROM messages WHERE id=? AND pairing_session=?').get(input.replyTo, session.id)) throw new RoomError('not_found', 'Reply target does not exist in this room.');
      const now = new Date().toISOString();
      const message: RoomMessage = {
        id: `m-${Date.now().toString(36)}-${randomUUID()}`, seq: 0, createdAt: now,
        from: structuredClone(input.sender), to: input.recipients.map(r => r.name),
        addressing: input.addressing, replyTo: input.replyTo ?? null, kind: input.kind ?? 'chat',
        body: input.body, clientMessageId: key,
        ...(input.crossing ? {crossing:structuredClone(input.crossing)} : {}),
      };
      const inserted = this.db.prepare('INSERT INTO messages(id,pairing_session,sender_scope,client_key,fingerprint,payload) VALUES(?,?,?,?,?,?)').run(message.id, session.id, input.senderScope, key, fingerprint, JSON.stringify(message));
      message.seq = Number(inserted.lastInsertRowid);
      this.db.prepare('UPDATE messages SET payload=? WHERE id=?').run(JSON.stringify(message), message.id);
      const updatedDeliveries:Delivery[]=[];
      for (const recipient of input.recipients) {
        if (!recipient.target) {
          if (recipient.name !== HUMAN) throw new RoomError('bad_request', 'Only the human recipient may omit a native delivery target.');
          continue;
        }
        const ordinary=!input.crossing?.urgent&&(input.kind??'chat')==='chat';
        const holdMs=input.holdMs??0;
        if(!Number.isSafeInteger(holdMs)||holdMs<0||holdMs>60000)throw new RoomError('bad_request','Invalid delivery hold.');
        const maxHoldMs=input.batchMaxHoldMs??holdMs;
        if(!Number.isSafeInteger(maxHoldMs)||maxHoldMs<holdMs||maxHoldMs>60000)throw new RoomError('bad_request','Invalid batch maximum hold.');
        let burst:Delivery['burst'];
        let notBefore=ordinary&&holdMs>0?new Date(Date.parse(now)+holdMs).toISOString():undefined;
        if(ordinary&&holdMs>0&&input.batchHeld){
          // Inspect the actual last addressed row, including terminal/urgent rows:
          // a different sender or an intervening claim must end the burst.
          const row=this.db.prepare('SELECT d.payload,m.sender_scope FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.recipient=? AND m.pairing_session=? ORDER BY m.seq DESC LIMIT 1').get(recipient.name,session.id) as {payload:string;sender_scope:string}|undefined;
          const prior:Delivery|undefined=row?JSON.parse(row.payload):undefined;
          if(prior?.burst&&prior.state==='queued'&&!prior.attempts.length&&row!.sender_scope===input.senderScope&&
             prior.target.harness===recipient.target.harness&&prior.target.sessionId===recipient.target.sessionId&&
             prior.burst.holdMs===holdMs&&prior.burst.maxHoldMs===maxHoldMs&&Date.parse(prior.notBefore??'')>Date.parse(now)&&
             JSON.stringify(this.read(prior.messageId).message.from)===JSON.stringify(message.from)){
            burst=prior.burst;
            notBefore=new Date(Math.min(Date.parse(now)+holdMs,Date.parse(burst.startedAt)+maxHoldMs)).toISOString();
            for(const sibling of this.queued(recipient.name))if(sibling.burst?.id===burst.id&&!sibling.attempts.length){
              updatedDeliveries.push(this.updateDelivery(sibling.messageId,sibling.recipient,d=>{d.notBefore=notBefore;}));
            }
          }else burst={id:randomUUID(),startedAt:now,holdMs,maxHoldMs};
        }
        const delivery: Delivery = {
          messageId: message.id, recipient: recipient.name, target: structuredClone(recipient.target),
          state: 'queued', held: input.held ?? false, waiting: recipient.waiting ?? null, repliedBy: null,
          ...(notBefore?{notBefore}:{}),...(burst?{burst}:{}),
          priority:input.crossing?.urgent?'urgent':'normal',
          referenced: false, attempts: [], updatedAt: now,
        };
        this.db.prepare('INSERT INTO deliveries(message_id,recipient,state,held,payload) VALUES(?,?,?,?,?)').run(message.id, recipient.name, delivery.state, Number(delivery.held), JSON.stringify(delivery));
      }
      return { ...this.read(message.id), deduplicated: false, updatedDeliveries };
    });
  }

  private fingerprint(input: Pick<EnqueueInput, 'sender' | 'body' | 'requestedRecipients' | 'addressing' | 'replyTo' | 'kind' | 'crossing'>): string {
    return JSON.stringify({ senderKind:input.sender.kind, body:input.body,
      requestedRecipients:input.requestedRecipients===null?null:[...new Set(input.requestedRecipients)].sort(),
      addressing:input.addressing,replyTo:input.replyTo??null,kind:input.kind??'chat',...(input.crossing?.urgent?{urgent:input.crossing.urgent}:{}) });
  }
  /** Check a retry before resolving current recipients, which may have left since the original send. */
  findRetry(input: Pick<EnqueueInput, 'sender' | 'senderScope' | 'body' | 'requestedRecipients' | 'addressing' | 'replyTo' | 'kind' | 'clientMessageId' | 'crossing'>): (MessageWithDeliveries & {deduplicated:true}) | null {
    if(input.clientMessageId===null||input.clientMessageId===undefined)return null;
    const previous=this.db.prepare(`SELECT id,fingerprint FROM messages WHERE pairing_session=${CURRENT} AND sender_scope=? AND client_key=?`).get(input.senderScope,input.clientMessageId) as {id:string;fingerprint:string}|undefined;
    if(!previous)return null;
    if(previous.fingerprint!==this.fingerprint(input))throw new RoomError('dedup_conflict','client_message_id was already used with different content.');
    return {...this.read(previous.id),deduplicated:true};
  }

  /** `session`: the id of the session to read; undefined, the open one. The same in `list` and `deliveries`. */
  read(id: string, session?: string): MessageWithDeliveries {
    const row = this.db.prepare(`SELECT seq,id,payload,fingerprint FROM messages WHERE id=? AND pairing_session=${NAMED}`).get(id, session ?? null) as unknown as MessageRow | undefined;
    if (!row) throw new RoomError('not_found', 'Message not found in this room.');
    return { message: JSON.parse(row.payload) as RoomMessage, deliveries: this.deliveries(id, session) };
  }
  list(afterSeq: number | null, limit: number, session?: string): { items: MessageWithDeliveries[]; lastSeq: number; hasMore: boolean } {
    if (!Number.isSafeInteger(limit) || limit < 1 || (afterSeq !== null && (!Number.isSafeInteger(afterSeq) || afterSeq < 0))) throw new RoomError('bad_request', 'Page limit and cursor must be nonnegative integers; limit must be positive.');
    const rows = (afterSeq === null
      ? this.db.prepare(`SELECT seq,id FROM messages WHERE pairing_session=${NAMED} ORDER BY seq DESC LIMIT ?`).all(session ?? null, limit + 1)
      : this.db.prepare(`SELECT seq,id FROM messages WHERE pairing_session=${NAMED} AND seq>? ORDER BY seq ASC LIMIT ?`).all(session ?? null, afterSeq, limit + 1)) as unknown as {seq: number; id: string}[];
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit); if (afterSeq === null) page.reverse();
    return { items: page.map(row => this.read(row.id, session)), lastSeq: page.at(-1)?.seq ?? afterSeq ?? 0, hasMore };
  }
  deliveries(messageId: string, session?: string): Delivery[] {
    return (this.db.prepare(`SELECT d.payload FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.message_id=? AND m.pairing_session=${NAMED} ORDER BY d.recipient`).all(messageId, session ?? null) as unknown as DeliveryRow[]).map(row => JSON.parse(row.payload) as Delivery);
  }
  delivery(messageId: string, recipient: string): Delivery {
    const found=this.findDelivery(messageId,recipient);
    if (!found) throw new RoomError('not_found', 'Delivery not found in this room.');
    return found;
  }
  /** A rename may move a queued row while the old dispatcher worker awaits a probe. */
  findDelivery(messageId:string,recipient:string):Delivery|null {
    const row=this.db.prepare(`SELECT d.payload FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.message_id=? AND d.recipient=? AND m.pairing_session=${CURRENT}`).get(messageId,recipient) as unknown as DeliveryRow|undefined;
    return row?JSON.parse(row.payload) as Delivery:null;
  }
  /** Any pairing session: an attempt cut short is settled honestly whenever it is found. It is never queued again by this. */
  unfinishedAttempts(): Delivery[] {
    return (this.db.prepare("SELECT payload FROM deliveries WHERE json_extract(payload,'$.attempts[#-1].outcome')='in_flight'").all() as unknown as DeliveryRow[]).map(row=>JSON.parse(row.payload) as Delivery);
  }
  queued(recipient?: string): Delivery[] {
    return (this.db.prepare(`SELECT d.payload FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.state='queued' AND ${IN_CURRENT} ${recipient === undefined ? '' : 'AND d.recipient=?'} ORDER BY CASE WHEN COALESCE(json_extract(d.payload,'$.priority'),CASE WHEN json_type(m.payload,'$.crossing.urgent')='object' THEN 'urgent' ELSE 'normal' END)='urgent' THEN 0 ELSE 1 END,m.seq,d.recipient`).all(...(recipient === undefined ? [] : [recipient])) as unknown as DeliveryRow[]).map(row => JSON.parse(row.payload) as Delivery);
  }
  withdraw(scope:string,messageId:string,recipients?:string[]):WithdrawOutcome {
    return this.transaction(()=>{
      const owner=this.db.prepare(`SELECT sender_scope FROM messages WHERE id=? AND pairing_session=${CURRENT}`).get(messageId) as {sender_scope:string}|undefined;
      if(!owner)throw new RoomError('not_found','Message not found.');
      if(owner.sender_scope!==scope)throw new RoomError('identity_mismatch','Only the original sender can withdraw this message.');
      const item=this.read(messageId);
      // Delivery rows are the truth for who holds a delivery now (a relabelled row lives under its new name; 8.1);
      // the message's `to` list is history. The human has no row.
      const current=this.deliveries(messageId).map(d=>d.recipient);
      // In the message's own order, then any row relabelled to a name the message never listed.
      const known=[...item.message.to.filter(n=>n===HUMAN||current.includes(n)),...current.filter(n=>!item.message.to.includes(n))];
      const targets=recipients??known;
      if(!targets.length||new Set(targets).size!==targets.length||targets.some(n=>!known.includes(n)))throw new RoomError('bad_request',`Withdraw recipients must be distinct current recipients of this message (${known.join(', ')||'none'}).`);
      return {messageId,recipients:targets.map(recipient=>{
        let disposition:WithdrawDisposition;
        if(recipient===HUMAN)disposition='already_visible';
        else{
          const d=this.delivery(messageId,recipient);
          if(d.state==='withdrawn')disposition='already_withdrawn';
          else if(d.state==='replied')disposition='replied';
          else if(d.attempts.at(-1)?.outcome==='in_flight')disposition='already_submitting';
          else if(d.state==='submitted'||d.attempts.some(a=>a.outcome==='submitted'))disposition='submitted';
          else if(d.state==='uncertain'||d.attempts.some(a=>a.outcome==='uncertain'))disposition='uncertain';
          else{
            this.updateDelivery(messageId,recipient,value=>{value.state='withdrawn';value.withdrawnAt=new Date().toISOString();value.withdrawalCause='sender';value.held=false;value.waiting=null;});
            disposition='withdrawn';
          }
        }
        return {recipient,disposition};
      })};
    });
  }
  /**
   * 8.1/8.2: move QUEUED deliveries addressed to `from` whose target is `target` under the name `to`. The target
   * snapshot never changes (invariant 5): only the label does. A stale rebind wait is cleared, because the binding is
   * registered again under the new name. Submitted, uncertain, in-flight and terminal rows stay as history.
   *
   * Run it only while the dispatcher is stopped or the old name's worker is quiesced (8.1 calls it before the
   * dispatcher starts): a worker that has selected a queued row but not yet claimed it would find the row gone
   * (a review finding of 8.1, fixed in 8.2; 8.2's live rename must drain the old name's worker first or make that path tolerant).
   */
  relabelQueued(from:string,to:string,target:Delivery['target'],paused:boolean):Delivery[] {
    return this.transaction(()=>{
      const rows=this.queued(from).filter(d=>d.target.harness===target.harness&&d.target.sessionId===target.sessionId&&d.attempts.at(-1)?.outcome!=='in_flight');
      const moved:Delivery[]=[];
      for(const d of rows){
        if(this.db.prepare('SELECT 1 FROM deliveries WHERE message_id=? AND recipient=?').get(d.messageId,to))continue;
        const next:Delivery={...d,recipient:to,updatedAt:new Date().toISOString()};
        // A cleared rebind wait follows the pause like a fresh enqueue would, except stop requests, which pause
        // never holds.
        if(next.waiting==='rebind_needed'){next.waiting=null;next.held=paused&&this.read(d.messageId).message.kind!=='stop_request';}
        this.db.prepare('UPDATE deliveries SET recipient=?,held=?,payload=? WHERE message_id=? AND recipient=?').run(to,Number(next.held),JSON.stringify(next),d.messageId,from);
        moved.push(next);
      }
      return moved;
    });
  }
  relabelConflicts(from:string,to:string,target:Delivery['target']):string[] {
    return this.queued(from).filter(d=>d.target.harness===target.harness&&d.target.sessionId===target.sessionId&&
      d.attempts.at(-1)?.outcome!=='in_flight'&&this.findDelivery(d.messageId,to)!==null).map(d=>d.messageId);
  }
  kickQueued(target:Delivery['target']):Delivery[] {
    // A name may be reused during crash recovery. Cancel by the frozen native
    // binding across labels, never by whichever session owns the label now.
    return this.transaction(()=>this.queued().filter(d=>d.target.harness===target.harness&&d.target.sessionId===target.sessionId&&d.attempts.at(-1)?.outcome!=='in_flight')
      .map(d=>this.updateDelivery(d.messageId,d.recipient,value=>{value.state='withdrawn';value.withdrawnAt=new Date().toISOString();value.withdrawalCause='kick';value.held=false;value.waiting=null;})));
  }
  recordParticipantAlias(oldName:string,target:Delivery['target']):void {
    this.db.prepare('INSERT INTO participant_aliases(old_name,native_scope) VALUES(?,?) ON CONFLICT(old_name) DO UPDATE SET native_scope=excluded.native_scope').run(oldName,`${target.harness}:${target.sessionId}`);
  }
  participantAlias(oldName:string):string|null {
    const row=this.db.prepare('SELECT native_scope FROM participant_aliases WHERE old_name=?').get(oldName) as {native_scope:string}|undefined;
    return row?.native_scope??null;
  }
  /** Proposal records are durable; a unanimous open record can be completed after service restart. */
  putKickProposal(proposal:KickProposal):void {
    const scope=`${proposal.target.harness}:${proposal.target.sessionId}`;
    this.db.prepare('INSERT INTO kick_proposals(id,target_scope,status,payload) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,payload=excluded.payload').run(proposal.id,scope,proposal.status,JSON.stringify(proposal));
  }
  openKickProposal(target:Delivery['target']):KickProposal|null {
    const row=this.db.prepare("SELECT payload FROM kick_proposals WHERE target_scope=? AND status='open'").get(`${target.harness}:${target.sessionId}`) as {payload:string}|undefined;
    return row?JSON.parse(row.payload) as KickProposal:null;
  }
  openKickProposals():KickProposal[] {
    return (this.db.prepare("SELECT payload FROM kick_proposals WHERE status='open'").all() as {payload:string}[]).map(row=>JSON.parse(row.payload) as KickProposal);
  }
  putHumanKickIntent(intent:HumanKickIntent):void {
    this.db.prepare('INSERT INTO human_kick_intents(id,payload) VALUES(?,?)').run(intent.id,JSON.stringify(intent));
  }
  humanKickIntents():HumanKickIntent[] {
    return (this.db.prepare('SELECT payload FROM human_kick_intents').all() as {payload:string}[]).map(row=>JSON.parse(row.payload) as HumanKickIntent);
  }
  deleteHumanKickIntent(id:string):void {
    this.db.prepare('DELETE FROM human_kick_intents WHERE id=?').run(id);
  }
  /**
   * Update mutable state only; message, recipient and target snapshot cannot be replaced. Any pairing session: a native
   * attempt keeps its observed result even if its session has ended since.
   */
  updateDelivery(messageId: string, recipient: string, update: (delivery: Delivery) => void): Delivery {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT payload FROM deliveries WHERE message_id=? AND recipient=?').get(messageId, recipient) as unknown as DeliveryRow | undefined;
      if (!row) throw new RoomError('not_found', 'Delivery not found in this room.');
      const delivery = JSON.parse(row.payload) as Delivery;
      const frozen = JSON.stringify([delivery.messageId, delivery.recipient, delivery.target]);
      const oldAttempts = structuredClone(delivery.attempts);
      const withdrawn=delivery.state==='withdrawn'?JSON.stringify(delivery):null;
      update(delivery);
      if(withdrawn!==null&&JSON.stringify(delivery)!==withdrawn)throw new RoomError('invalid_state','Withdrawn deliveries are terminal.');
      if (frozen !== JSON.stringify([delivery.messageId, delivery.recipient, delivery.target])) throw new RoomError('invalid_state', 'Delivery target snapshots are immutable.');
      this.validateAttempts(oldAttempts, delivery.attempts);
      delivery.updatedAt = new Date().toISOString();
      this.db.prepare('UPDATE deliveries SET state=?,held=?,payload=? WHERE message_id=? AND recipient=?').run(delivery.state, Number(delivery.held), JSON.stringify(delivery), messageId, recipient);
      return delivery;
    });
  }
  private validateAttempts(before: DeliveryAttempt[], after: DeliveryAttempt[]): void {
    if (after.length < before.length) throw new RoomError('invalid_state', 'Attempt history cannot be removed.');
    for (let i = 0; i < after.length; i++) {
      const attempt = after[i]!; const old = before[i];
      if (attempt.n !== i + 1) throw new RoomError('invalid_state', 'Attempt numbers must be consecutive.');
      if (old && (old.n !== attempt.n || old.startedAt !== attempt.startedAt || (old.outcome !== 'in_flight' && JSON.stringify(old) !== JSON.stringify(attempt)))) throw new RoomError('invalid_state', 'Completed attempt history is immutable.');
    }
  }
  /** The stop request is reported only while the pairing session it was sent in is open. */
  roomState(): RoomState {
    const state = JSON.parse((this.db.prepare('SELECT payload FROM room_state WHERE id=1').get() as {payload: string}).payload) as RoomState;
    const live = state.stopRequestId !== null && this.db.prepare(`SELECT 1 FROM messages WHERE id=? AND pairing_session=${CURRENT}`).get(state.stopRequestId) !== undefined;
    return live ? state : { ...state, stopRequestId: null };
  }
  setRoomState(state: RoomState): void { this.db.prepare('UPDATE room_state SET payload=? WHERE id=1').run(JSON.stringify(state)); }
  putParticipant(value: ParticipantState): void { this.db.prepare('INSERT INTO participants(name,payload) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET payload=excluded.payload').run(value.name, JSON.stringify(value)); }
  participants(): ParticipantState[] { return (this.db.prepare('SELECT payload FROM participants ORDER BY name').all() as {payload: string}[]).map(row => JSON.parse(row.payload) as ParticipantState); }
  removeParticipant(name: string): void { this.db.prepare('DELETE FROM participants WHERE name=?').run(name); }
  putCursor<T = UsageCursor>(name: string, cursor: T): void { this.db.prepare('INSERT INTO usage_cursors(name,payload) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET payload=excluded.payload').run(name, JSON.stringify(cursor)); }
  /** Stored cursor payload. The caller owns its shape (the usage observer stores its own cursor list). */
  cursor<T = UsageCursor>(name: string): T | null { const row = this.db.prepare('SELECT payload FROM usage_cursors WHERE name=?').get(name) as {payload: string} | undefined; return row ? JSON.parse(row.payload) as T : null; }
}
