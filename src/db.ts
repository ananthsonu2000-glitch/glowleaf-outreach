// SQLite persistence via Node's built-in node:sqlite (no native build step).
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncT } from 'node:sqlite';

const require = createRequire(import.meta.url);
// Loaded at runtime so bundlers/test runners don't try to resolve it.
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: typeof DatabaseSyncT };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = any;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at INTEGER NOT NULL,
  uploader_email TEXT NOT NULL,
  filename TEXT,
  sha256 TEXT NOT NULL,
  result TEXT NOT NULL,              -- VALID | INVALID | DUPLICATE
  campaign_id INTEGER,
  errors_json TEXT
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_key TEXT NOT NULL UNIQUE, -- normalized campaign name + manager email
  name TEXT NOT NULL,
  manager_email TEXT NOT NULL,
  product TEXT,
  terms_json TEXT NOT NULL,          -- snapshot of manager-approved terms
  upload_at INTEGER NOT NULL,        -- T (ms since epoch, UTC)
  remind_at INTEGER NOT NULL,
  cutoff_at INTEGER NOT NULL,
  summary_due_at INTEGER NOT NULL,
  status TEXT NOT NULL,              -- ACTIVE | COMPLETE
  summary_queued_at INTEGER,
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS invites (
  pk INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  invite_id TEXT NOT NULL,
  row_order INTEGER NOT NULL,
  creator_id TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  creator_email TEXT NOT NULL,       -- normalized lower-case
  niche TEXT,
  standard_fee_paise INTEGER NOT NULL,
  max_fee_paise INTEGER NOT NULL,
  deliverables TEXT NOT NULL,
  post_deadline TEXT NOT NULL,       -- YYYY-MM-DD
  state TEXT NOT NULL,               -- AWAITING_REPLY | NEGOTIATING | CONFIRMED | DECLINED | NO_RESPONSE | ESCALATED
  version INTEGER NOT NULL DEFAULT 0,
  last_offer_paise INTEGER,
  last_offer_kind TEXT,
  cap_counter_used INTEGER NOT NULL DEFAULT 0,
  unclear_count INTEGER NOT NULL DEFAULT 0,
  clarification_sent INTEGER NOT NULL DEFAULT 0,
  reminder_queued INTEGER NOT NULL DEFAULT 0,
  human_replied INTEGER NOT NULL DEFAULT 0,
  terminal_reason TEXT,
  agreed_fee_paise INTEGER,
  consent_evidence TEXT,
  consent_message_id TEXT,
  closed_at INTEGER,
  UNIQUE (campaign_id, invite_id)
);
CREATE INDEX IF NOT EXISTS invites_email ON invites(creator_email);

CREATE TABLE IF NOT EXISTS suppressions (
  email TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  source_inbound_id INTEGER,
  evidence TEXT
);

CREATE TABLE IF NOT EXISTS outbound (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_key TEXT NOT NULL UNIQUE,
  campaign_id INTEGER,
  invite_pk INTEGER,
  kind TEXT NOT NULL,
  audience TEXT NOT NULL,            -- CREATOR | MANAGER
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  in_reply_to TEXT,
  references_hdr TEXT,
  expected_version INTEGER,
  status TEXT NOT NULL,              -- QUEUED | SENDING | UNCERTAIN | SENT | FAILED | CANCELLED
  status_detail TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  deadline_at INTEGER,
  offer_paise INTEGER,
  rule TEXT,
  provider_receipt TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  seq INTEGER
);

CREATE TABLE IF NOT EXISTS inbound (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL UNIQUE,  -- Message-ID (or provider uid) for dedupe
  from_addr TEXT NOT NULL,
  to_addr TEXT,
  subject TEXT,
  in_reply_to TEXT,
  references_hdr TEXT,
  headers_json TEXT,
  body TEXT NOT NULL,
  fresh_text TEXT,
  received_at INTEGER NOT NULL,
  ingested_at INTEGER NOT NULL,
  status TEXT NOT NULL,              -- PENDING | PROCESSED | IGNORED
  match_method TEXT,
  invite_pk INTEGER,
  note TEXT,
  seq INTEGER
);

CREATE TABLE IF NOT EXISTS interpretations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inbound_id INTEGER NOT NULL,
  invite_pk INTEGER,
  adapter TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  raw_json TEXT,
  validated_json TEXT,
  error TEXT,
  rule TEXT,
  decision_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  campaign_id INTEGER,
  invite_pk INTEGER,
  type TEXT NOT NULL,
  detail_json TEXT,
  seq INTEGER
);

-- Local mailbox adapter storage (demo / tests). Real mode never touches this.
CREATE TABLE IF NOT EXISTS local_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  direction TEXT NOT NULL,           -- OUT (system -> world) | IN (world -> system)
  from_addr TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  in_reply_to TEXT,
  references_hdr TEXT,
  headers_json TEXT,
  date_ms INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0
);
`;

export class Db {
  readonly raw: DatabaseSyncT;
  private depth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec(SCHEMA);
    // Added after first release: where the summary and escalations go (defaults to manager_email).
    if (!this.all(`PRAGMA table_info(campaigns)`).some(c => c.name === 'report_email'))
      this.raw.exec(`ALTER TABLE campaigns ADD COLUMN report_email TEXT`);
  }

  all(sql: string, ...params: any[]): Row[] {
    return this.raw.prepare(sql).all(...params) as Row[];
  }
  get(sql: string, ...params: any[]): Row | undefined {
    return this.raw.prepare(sql).get(...params) as Row | undefined;
  }
  run(sql: string, ...params: any[]): { changes: number; lastInsertRowid: number } {
    const r = this.raw.prepare(sql).run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  /** Atomic unit of work. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try { return fn(); } finally { this.depth--; }
    }
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  private seqN: number | null = null;
  /** Global monotonic sequence: orders events across tables when the simulated clock shows the same instant. */
  seq(): number {
    if (this.seqN === null) this.seqN = Math.max(0, ...['inbound', 'outbound', 'events'].map(t => Number(this.get(`SELECT MAX(seq) m FROM ${t}`)?.m ?? 0)));
    return ++this.seqN;
  }

  getSetting(key: string): string | undefined {
    return this.get('SELECT value FROM settings WHERE key = ?', key)?.value;
  }
  setSetting(key: string, value: string) {
    this.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  event(at: number, type: string, detail: unknown, campaignId?: number | null, invitePk?: number | null) {
    this.run('INSERT INTO events(at, campaign_id, invite_pk, type, detail_json, seq) VALUES(?,?,?,?,?,?)',
      at, campaignId ?? null, invitePk ?? null, type, JSON.stringify(detail ?? {}), this.seq());
  }

  close() { this.raw.close(); }
}
