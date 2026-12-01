// Small HTTP server: manager/operator UI + JSON API + in-process persistent worker loop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, type App } from './app.js';
import { loadDotEnv, readConfig } from './config.js';
import { SimClock, MIN } from './clock.js';
import { LocalMailbox } from './mail/local.js';
import { buildWorkbook, officialSpec, syntheticFourSpec, invalidSpec, templateSpec } from './samples.js';
import { stateView, campaignView, inviteView, mailboxView } from './views.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.join(here, '..', 'public', 'index.html');

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 15 * 1024 * 1024) throw new Error('payload too large'); chunks.push(c as Buffer); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

export function createServer(app: App) {
  return http.createServer(async (req, res) => {
    const send = (code: number, body: unknown, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body as any);
    };
    try {
      const url = new URL(req.url ?? '/', 'http://local');
      const p = url.pathname;
      if (req.method === 'GET' && p === '/') return send(200, fs.readFileSync(INDEX), 'text/html; charset=utf-8');
      if (req.method === 'GET' && p === '/api/state') return send(200, stateView(app));
      if (req.method === 'GET' && p === '/auth/google') {
        if (!app.oauth) return send(400, { error: 'Set MAIL_MODE=gmail to use Google sign-in' });
        if (!app.oauth.configured) return send(400, { error: 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env' });
        res.writeHead(302, { location: app.oauth.authUrl(), 'cache-control': 'no-store' });
        return res.end();
      }
      if (req.method === 'GET' && p === '/auth/google/callback') {
        if (!app.oauth) return send(404, { error: 'not found' });
        let target = '/?gmail=connected';
        try { const acct = await app.oauth.handleCallback(url.searchParams); app.db.event(app.clock.now(), 'gmail_connected', { account: acct }); }
        catch (e) { target = `/?gmail_error=${encodeURIComponent((e as Error).message)}`; }
        res.writeHead(302, { location: target, 'cache-control': 'no-store' });
        return res.end();
      }
      if (req.method === 'GET' && p.startsWith('/api/campaigns/')) return send(200, campaignView(app, Number(p.split('/')[3])));
      if (req.method === 'GET' && p.startsWith('/api/invites/')) { const v = inviteView(app, Number(p.split('/')[3])); return v ? send(200, v) : send(404, { error: 'not found' }); }
      if (req.method === 'GET' && p === '/api/mailbox') return send(200, app.transport instanceof LocalMailbox ? mailboxView(app) : []);
      if (req.method === 'GET' && p.startsWith('/samples/')) {
        const name = p.split('/')[2];
        const spec = name === 'official.xlsx' ? officialSpec() : name === 'synthetic.xlsx' ? syntheticFourSpec() : name === 'invalid.xlsx' ? invalidSpec()
          : name === 'glowleaf_roster_template.xlsx' ? templateSpec() : null;
        if (!spec) return send(404, { error: 'unknown sample' });
        res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${name}"` });
        return res.end(await buildWorkbook(spec));
      }
      if (req.method !== 'POST') return send(404, { error: 'not found' });
      const b = await readJson(req);

      if (p === '/api/gmail/disconnect') {
        if (!app.oauth) return send(400, { error: 'Not in Gmail mode' });
        const acct = app.oauth.account;
        await app.oauth.disconnect();
        app.db.event(app.clock.now(), 'gmail_disconnected', { account: acct });
        return send(200, { ok: true });
      }
      if (p === '/api/upload' || p === '/api/upload-sample') {
        if (app.transport.ready && !app.transport.ready()) return send(409, { error: 'Connect a Gmail account before uploading a roster. Nothing was parsed or sent.' });
        if (p === '/api/upload-sample' && !(app.transport instanceof LocalMailbox)) return send(400, { error: 'Sample workbooks use example.com addresses and are only for the local mailbox. Upload your own roster.' });
        let buffer: Buffer, filename: string;
        if (p === '/api/upload-sample') {
          const spec = b.name === 'official' ? officialSpec() : b.name === 'synthetic' ? syntheticFourSpec() : b.name === 'invalid' ? invalidSpec() : null;
          if (!spec) return send(400, { error: 'unknown sample' });
          buffer = await buildWorkbook(spec); filename = `${b.name}.xlsx`;
        } else {
          if (!b.fileBase64) return send(400, { error: 'fileBase64 required' });
          buffer = Buffer.from(b.fileBase64, 'base64'); filename = String(b.filename ?? 'roster.xlsx');
        }
        // Anyone may upload; outreach always goes out from the system mailbox.
        const r = await app.engine.upload({ buffer, filename, uploaderEmail: app.cfg.operatorEmail, product: b.product, terms: b.terms });
        await app.engine.tick();
        return send(200, r);
      }
      const rep = p.match(/^\/api\/campaigns\/(\d+)\/report-email$/);
      if (rep) {
        const r = app.engine.setReportEmail(Number(rep[1]), String(b.email ?? ''));
        return r.ok ? send(200, r) : send(400, { error: r.error });
      }
      if (p === '/api/compose') {
        if (!(app.transport instanceof LocalMailbox)) return send(400, { error: 'Composer is only available with MAIL_MODE=local. Real creators reply by email.' });
        const v = inviteView(app, Number(b.invitePk));
        if (!v) return send(404, { error: 'invite not found' });
        const last = v.lastCreatorFacing;
        let body = String(b.body ?? '');
        if (b.includeQuote && last) {
          const quoted = app.db.get(`SELECT body FROM outbound WHERE message_id = ?`, last.message_id)?.body ?? '';
          body += `\n\nOn ${new Date(app.clock.now()).toUTCString()}, Glowleaf Partnerships wrote:\n` + quoted.split('\n').map((l: string) => '> ' + l).join('\n');
        }
        const headers: Record<string, string> = b.autoReply ? { 'auto-submitted': 'auto-replied' } : {};
        const id = app.transport.deliverInbound({
          from: b.from?.trim() || `${v.invite.creator} <${v.invite.email}>`,
          subject: b.subject?.trim() || `Re: ${last?.subject ?? `[${v.invite.inviteId}]`}`,
          body, inReplyTo: b.noThread ? null : last?.message_id, references: b.noThread ? null : last?.message_id, headers,
        });
        await app.engine.tick();
        return send(200, { delivered: id });
      }
      if (p === '/api/clock/advance') {
        if (!(app.clock instanceof SimClock)) return send(400, { error: 'CLOCK_MODE=system: time cannot be advanced' });
        if (b.toNextDue) { const t = app.engine.nextDueAt(); if (t) app.clock.set(t); }
        else app.clock.advance(Math.max(0, Number(b.minutes ?? 0)) * MIN);
        await app.engine.tick();
        return send(200, { now: new Date(app.clock.now()).toISOString() });
      }
      if (p === '/api/reset') {
        if (!(app.transport instanceof LocalMailbox)) return send(400, { error: 'Reset is only available in local demo mode' });
        app.db.tx(() => { for (const t of ['interpretations', 'inbound', 'outbound', 'events', 'invites', 'uploads', 'campaigns', 'suppressions', 'local_mail']) app.db.run(`DELETE FROM ${t}`); });
        return send(200, { ok: true });
      }
      if (p === '/api/tick') { await app.engine.tick(); return send(200, { ok: true }); }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(500, { error: (e as Error).message });
    }
  });
}

export function startWorkerLoop(app: App) {
  const t = setInterval(() => { app.engine.tick().catch(e => console.error('[worker]', e)); }, app.cfg.workerIntervalMs);
  return () => clearInterval(t);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadDotEnv();
  const cfg = readConfig();
  const app = createApp(cfg);
  createServer(app).listen(cfg.port, 'localhost', () => {
    console.log(`Glowleaf outreach on http://localhost:${cfg.port}`);
    if (app.oauth) console.log(`  gmail: ${app.oauth.connected ? `connected as ${app.oauth.account}` : 'not connected — open the console and click Connect Gmail'}   redirect URI: ${cfg.google.redirectUri}`);
    console.log(`  mail:  ${app.transport.label}`);
    console.log(`  AI:    ${app.interpreter.label}`);
    console.log(`  clock: ${app.clock.mode}   db: ${cfg.dbPath}   uploads: open to anyone using this console`);
  });
  startWorkerLoop(app);
}
