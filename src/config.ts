import fs from 'node:fs';
import path from 'node:path';

/** Minimal .env loader (no dependency). Real secrets stay server-side; nothing here is sent to the browser except mode labels. */
export function loadDotEnv(file = path.resolve('.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    const v = /^["']/.test(m[2]) ? m[2].replace(/^["'](.*)["'].*$/, '$1') : m[2].replace(/\s+#.*$/, '').trim();
    process.env[m[1]] = v;
  }
}

export interface Config {
  port: number;
  dbPath: string;
  mailMode: 'local' | 'real' | 'gmail';
  google: { clientId?: string; clientSecret?: string; redirectUri: string };
  aiMode: 'fixture' | 'gemini';
  clockMode: 'simulated' | 'system';
  operatorEmail: string;
  systemFrom: string;
  mailDomain: string;
  workerIntervalMs: number;
  timing: { remindMin: number; cutoffMin: number; summaryMin: number };
  gemini: { apiKey?: string; model: string; fallbacks?: string[]; timeoutMs: number; maxAttempts: number };
  smtp: { host?: string; port: number; secure: boolean; user?: string; pass?: string };
  imap: { host?: string; port: number; secure: boolean; user?: string; pass?: string; mailbox: string; sentMailbox: string };
}

export function readConfig(env = process.env): Config {
  const list = (s?: string) => (s ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const operator = (env.OPERATOR_EMAIL ?? 'manager@example.com').trim().toLowerCase();
  return {
    port: Number(env.PORT ?? 3000),
    dbPath: env.DB_PATH ?? 'data/glowleaf.db',
    mailMode: env.MAIL_MODE === 'real' ? 'real' : env.MAIL_MODE === 'gmail' ? 'gmail' : 'local',
    google: {
      clientId: env.GOOGLE_CLIENT_ID || undefined,
      clientSecret: env.GOOGLE_CLIENT_SECRET || undefined,
      redirectUri: env.GOOGLE_REDIRECT_URI || `http://localhost:${Number(env.PORT ?? 3000)}/auth/google/callback`,
    },
    aiMode: env.AI_MODE === 'gemini' ? 'gemini' : 'fixture',
    clockMode: env.CLOCK_MODE === 'simulated' ? 'simulated' : 'system', // live clock by default
    operatorEmail: operator,
    systemFrom: env.SYSTEM_FROM ?? 'Glowleaf Partnerships <partnerships@glowleaf.local>',
    mailDomain: env.MAIL_DOMAIN ?? 'glowleaf.local',
    workerIntervalMs: Number(env.WORKER_INTERVAL_MS ?? 2000),
    timing: {
      remindMin: Number(env.REMIND_AFTER_MIN ?? 60),
      cutoffMin: Number(env.CUTOFF_AFTER_MIN ?? 115),
      summaryMin: Number(env.SUMMARY_DUE_MIN ?? 120),
    },
    gemini: {
      apiKey: env.GEMINI_API_KEY || undefined,
      model: env.GEMINI_MODEL || 'gemini-3.8-flash',
      fallbacks: env.GEMINI_FALLBACK_MODELS ? env.GEMINI_FALLBACK_MODELS.split(',').map(s => s.trim()).filter(Boolean) : undefined,
      timeoutMs: Number(env.GEMINI_TIMEOUT_MS ?? 20000),
      maxAttempts: Number(env.GEMINI_MAX_ATTEMPTS ?? 2), // per model, before moving to the next one
    },
    smtp: {
      host: env.SMTP_HOST, port: Number(env.SMTP_PORT ?? 465), secure: (env.SMTP_SECURE ?? 'true') === 'true',
      user: env.SMTP_USER, pass: env.SMTP_PASS,
    },
    imap: {
      host: env.IMAP_HOST, port: Number(env.IMAP_PORT ?? 993), secure: (env.IMAP_SECURE ?? 'true') === 'true',
      user: env.IMAP_USER ?? env.SMTP_USER, pass: env.IMAP_PASS ?? env.SMTP_PASS,
      mailbox: env.IMAP_MAILBOX ?? 'INBOX', sentMailbox: env.IMAP_SENT_MAILBOX ?? '[Gmail]/Sent Mail',
    },
  };
}
