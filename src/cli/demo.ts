// Scripted end-to-end demo on an isolated database: local mailbox, simulated clock, and either the fixture
// interpreter (default) or Gemini when AI_MODE=gemini and GEMINI_API_KEY are set. Never sends real email.
import fs from 'node:fs';
import { createApp } from '../app.js';
import { loadDotEnv, readConfig } from '../config.js';
import { SimClock } from '../clock.js';
import { LocalMailbox } from '../mail/local.js';
import { Db } from '../db.js';
import { buildWorkbook, officialSpec, syntheticFourSpec } from '../samples.js';

loadDotEnv();
const which = process.argv[2] === 'official' ? 'official' : 'synthetic';
const dbPath = `data/demo-${which}.db`;
fs.mkdirSync('data', { recursive: true });
for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) fs.rmSync(f, { force: true });
const cfg = { ...readConfig(), mailMode: 'local' as const, clockMode: 'simulated' as const, dbPath };
const db = new Db(dbPath);
const clock = new SimClock(db);
const mail = new LocalMailbox(db, clock);
const app = createApp(cfg, { db, clock, transport: mail });
const T0 = clock.now();
const stamp = () => `T+${String(Math.round((clock.now() - T0) / 60000)).padStart(3)}m`;
let shown = 0;
const showSends = () => {
  for (const m of mail.sent().slice(shown)) console.log(`  ${stamp()}  SENT  -> ${m.to_addr.padEnd(26)} ${m.subject}`);
  shown = mail.sent().length;
};
const reply = async (inviteId: string, text: string) => {
  const inv = db.get('SELECT * FROM invites WHERE invite_id = ? ORDER BY pk DESC LIMIT 1', inviteId)!;
  const last = db.get(`SELECT * FROM outbound WHERE invite_pk = ? AND status='SENT' AND audience='CREATOR' ORDER BY id DESC LIMIT 1`, inv.pk)!;
  mail.deliverInbound({ from: inv.creator_email, subject: `Re: ${last.subject}`, body: text, inReplyTo: last.message_id, references: last.message_id });
  console.log(`  ${stamp()}  REPLY <- ${inv.creator_email.padEnd(26)} "${text}"`);
  await app.engine.tick();
  const now = db.get('SELECT state, last_offer_paise FROM invites WHERE pk = ?', inv.pk)!;
  const rule = db.get('SELECT rule FROM interpretations WHERE invite_pk = ? ORDER BY id DESC LIMIT 1', inv.pk)?.rule;
  console.log(`             rule: ${rule}  →  ${now.state}`);
  showSends();
};
const advance = async (min: number) => { clock.advanceMinutes(min); await app.engine.tick(); console.log(`  ${stamp()}  clock advanced ${min}m`); showSends(); };

console.log(`Glowleaf demo (${which}) | mail: ${app.transport.label} | AI: ${app.interpreter.label} | clock: simulated | db: ${dbPath}\n`);
const spec = which === 'official' ? officialSpec() : syntheticFourSpec();
const r = await app.engine.upload({ buffer: await buildWorkbook(spec), filename: `${which}.xlsx`, uploaderEmail: cfg.operatorEmail });
console.log(`  ${stamp()}  UPLOAD ${r.status}`);
await app.engine.tick(); showSends();

if (which === 'official') {
  await advance(5);
  await reply('INV-001', 'Could you do 12k?');
  await advance(5);
  await reply('INV-001', 'Yes, agreed');
} else {
  await advance(3);
  await reply('INV-001', 'Could you do 12k?');
  await reply('INV-002', 'Thanks, but I am not interested.');
  await reply('INV-004', '₹15k works if you also want ad rights');
  await advance(5);
  await reply('INV-001', 'Yes, agreed');
  await advance(52); // T+60 reminder for the silent creator
  await advance(55); // T+115 cutoff → NO_RESPONSE, summary
}
const summary = mail.sent().filter(m => m.subject === 'Creator outreach summary');
console.log(`\nSummary emails sent: ${summary.length}${summary[0] ? ` at T+${Math.round((summary[0].date_ms - T0) / 60000)}m` : ''}`);
if (summary[0]) console.log(`Subject: ${summary[0].subject}\n${summary[0].body}`);
db.close();
