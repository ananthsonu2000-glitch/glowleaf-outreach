# Glowleaf creator outreach

Upload a campaign roster (XLSX) → the system emails each creator the standard fee → reads replies → negotiates
strictly inside the approved limits → escalates anything the brief doesn't cover → sends the manager **one**
`Creator outreach summary` within two hours of upload.

TypeScript · Node 22 · Postgres (Neon in production, in-process PGlite locally and in tests) · ExcelJS ·
nodemailer (SMTP) · imapflow + mailparser (IMAP) · Gemini REST structured output · vanilla HTML console.
No build step. Runs locally with `npm start` or on Vercel (see **Deploy on Vercel**).

## Quick start (no credentials)

```powershell
npm install
npm test                 # 97 tests on in-process Postgres: upload → worker → mail receiver → policy → sent messages
npm run demo             # scripted SYNTHETIC four-invite run, prints every send and the final summary
npm run demo official    # the official one-row workbook: 12k ask → offer → "Yes, agreed" → summary
npm start                # console at http://localhost:3000 (local mailbox, fixture interpreter, live clock)
npm run samples          # writes samples/*.xlsx (official, SYNTHETIC four-invite, INVALID)
```

Requires Node ≥ 22.13. Without `DATABASE_URL` the data lives in a local Postgres folder (`data/pglite`, git-ignored).
`npm run migrate:sqlite` copies an older SQLite database (`data/glowleaf.db`) into the configured database once.

## Adapters (each independently selectable in `.env`)

| Setting | Values | Notes |
| --- | --- | --- |
| `MAIL_MODE` | `local` (default) / `gmail` / `real` | `local` = database-backed practice mailbox + reply composer in the UI. `gmail` = real email from the Gmail account you connect with Google sign-in (OAuth). `real` = SMTP/IMAP with an app password. Both live modes send over SMTP, read over IMAP and reconcile against the Sent folder. |
| `AI_MODE` | `fixture` (default) / `gemini` | `fixture` = deterministic rules. `gemini` = `GEMINI_MODEL` (default `gemini-3.8-flash`) via `generateContent` with a JSON `responseSchema`, falling back best-first through other Flash models (see below). |
| `CLOCK_MODE` | `system` (default) / `simulated` | `system` = live time: reminder 60 real minutes after upload, cutoff at 115. `simulated` = demo time that persists in the DB and moves only via the console's +5m/+15m/+60m/Next due buttons (`npm run demo` always uses it). |

The active modes are labelled in the console header. To demo **real AI against the local mailbox**:
`AI_MODE=gemini`, `GEMINI_API_KEY=…`, `MAIL_MODE=local`, then `npm start`. `npm run smoke:gemini` is the live
provider smoke test (calls Gemini, sends no email); the unit tests use a mocked transport and never call it.

Tests force local adapters and `RealMailTransport` refuses to construct under tests; samples use `example.com`.

## Architecture

```
upload (trusted manager) ─► workbook.ts  parse + validate EVERYTHING ─► invalid: one diagnostic email, zero creator sends
                                         │
                                         ▼ valid (one campaign, one manager per upload)
                            Postgres: campaigns · invites · outbound · inbound · interpretations · suppressions · events
                                         ▲
 worker tick (engine.ts, serialized):    │
   1 ingest   transport.fetchInbound → inbound (UNIQUE provider_id = dedupe) → ack (\Seen) only after stored
   2 process  strip quotes/signature → auto-reply filter → match (thread ids + sender, else unique [tag] + sender)
              → interpreter (fixture | Gemini) → validate evidence + amounts (code) → policy.ts decide() → apply in a
              versioned transaction → queue outbound with a unique action key
   3 timers   T+60 one reminder (no human reply yet) · T+115 close: NO_RESPONSE / DECLINED(offer_expired_without_assent)
   4 summary  all invites terminal → exactly one "Creator outreach summary" (unique key SUMMARY:<campaign>)
   5 dispatch re-check suppression + invite state/version → send → SENT / retry with backoff (bounded by deadline)
              timeouts → UNCERTAIN → reconcile by stable Message-ID; never blind-resend
```

* **Code owns all commercial sentences** (`templates.ts`) and every decision (`policy.ts`). The model only fills
  a strict extraction schema; it has no tools and never chooses recipient, subject, status or offer.
* **Private limits stay private**: the model sees the creator's fresh text, campaign, deliverables and the
  offer already sent to that creator. The max fee only ever appears in a creator email as the one cap counter.
* **Evidence must be verbatim**: each evidence span is checked against the fresh reply text; amounts are parsed
  by code (`12k`, `₹12,000`, `12 thousand`, `1.2 lakh`). Mixed currencies or missing evidence never authorize a fee.
  Deterministic backstops can only *add* opt-outs or conditions, never consent.
* **Fees are read in context, not counted**: the model labels every amount in a reply by what it means (our offer
  quoted back, the creator's usual rate, their ask, the lowest they'd accept, or not a fee). "I usually charge
  15,000 but the least I can do is 13,000" is one position: 13,000. Code checks each label quotes the reply, that
  "our offer" really was offered, and that every amount is explained, then derives the position itself. Two
  different asks, an unexplained number or a bare range still get one clarifying email.
* **Model fallback**: models are tried best-first (`gemini-3.8-flash`, then 3.7, 3.6, 3.5 Flash, `gemini-flash-latest`,
  then the Flash-Lite models; override with `GEMINI_FALLBACK_MODELS`). A model that is busy (503/500), out of quota
  (429), timing out, retired (404) or rejecting the request is left at once for the next one, and busy models are
  skipped for a short cool-down so later replies start at the best model that is working. A garbled or
  schema-invalid answer is retried, then handed to the next model. Only an invalid API key (401/403) stops the
  chain. The model that actually read each reply is recorded (e.g. `gemini:gemini-3.6-flash`) and shown in the thread.
* **Model failure** (every model failed) → `ESCALATED` with reason `technical:interpretation_failed`. It is never
  recorded as a creator yes or no.

### Policy (priority order, `src/policy.ts`)

1. Stop/unsubscribe → global suppression by address, cancel queued contact everywhere, close active invites
   `DECLINED` (`opt_out`), no acknowledgement. Honoured even after closure or without an invite match.
2. Unconditional refusal → one courteous check-in ("is it the fee or the timing?") and the invitation stays open;
   a second no → `DECLINED` with a thank-you; no answer → `DECLINED` (`creator_declined`) at the cutoff.
3. Uncovered exclusivity / ad reuse / payment terms / other material condition → `ESCALATED` + one
   `ESCALATION [<invite_id>]` email (even if the same reply says yes or names a price). Covered terms → the
   approved wording only, restate the whole deal, require fresh clear acceptance.
   **Resolving an escalation** (the creator's page in the console, linked from the email):
   *Approve and send* emails the manager's wording and a fee in the same thread, reopens the negotiation and
   remembers that wording for this creator (so it does not escalate again; their clear yes confirms);
   *Agreed directly* records a fee the manager settled → `CONFIRMED` (`manager_agreed`);
   *Decline* → `DECLINED` (`manager_declined`) with an optional polite note. Unresolved escalations hold the
   summary until the cutoff; the dashboard counts update as soon as one is resolved.
4. Clear unconditional yes: bare "Yes, agreed" binds to the stored outstanding offer; a clear new commitment
   ("I'll do the stated package for ₹12,000") binds if within [standard, max]; below standard → reaffirm standard.
5. Request within (standard, max] → offer that exact amount and wait for acceptance (a question never binds).
6. First demand above max → counter once at max; insisting above max after that → polite refusal, `DECLINED`.
7. Needs time ("let me check my schedule and get back to you") → acknowledged once, asked roughly when they expect
   to decide, told how long the offer stays open; not counted as unclear. Saying it again sends nothing more.
8. Unclear → one focused clarification; a second unclear reply → `DECLINED` (`unclear_after_clarification`).

### Durability and exactly-once limits

Every outbound row has a unique `action_key` (e.g. `OFFER:<invite>:v3`) and a stable `Message-ID` derived from
it, so duplicate uploads, duplicate inbound events, worker restarts and racing timers cannot create a second
commercial action. A send that times out is marked `UNCERTAIN` and reconciled by looking for its Message-ID
(local mailbox, or the IMAP Sent folder in real mode); if the provider's state can't be determined it is
**not** resent and becomes `FAILED` (visible in the console) at its deadline. SMTP gives no exactly-once
guarantee: a provider can accept a message and lose the connection before replying; this design prefers a
visible "uncertain/failed" over a duplicate commercial email. Statuses distinguish `QUEUED`, `SENT` (provider
accepted, with receipt), `UNCERTAIN`, `FAILED` and `CANCELLED`. "Sent" means accepted by the provider, not
delivered to the inbox.

## Case requirements vs design choices

| From the case | Design choice made here (fills gaps in the brief) |
| --- | --- |
| Offer standard fee; agree up to max; counter once at max; polite no | Exact max is in range; below-standard figures re-affirm standard |
| Deal only on a clear yes to a specific fee | Bare yes binds only to a single outstanding offer; quoted text never counts |
| Exclusivity / ad reuse not in brief → manager | Payment terms and other material conditions escalate too; manager may pre-approve wording at upload |
| Unclear → ask once, then treat as no | Counts unclear replies per invitation |
| One reminder, then no response | Reminder at T+60; cutoff T+115; summary due T+120 (configurable) |
| Summary when all dealt with, within 2h | Sent as soon as every invite is terminal (early finish), at the latest at cutoff; escalations count as complete |
| Invalid file → tell the manager, send nothing | Whole-workbook validation; sheet/row/field/reason; one campaign + one manager per upload; anyone using the console may upload, and all email goes out from the connected mailbox |
| — | A human replied but no deal by cutoff → `DECLINED` with internal reason `offer_expired_without_assent` |
| — | Re-upload of the same campaign returns the existing run; invite IDs are scoped by campaign |
| — | Suppressed creators on a new upload are closed `DECLINED` (`opt_out_suppressed_before_upload`) with no email |

Escalation and summary subjects are exactly `ESCALATION [INV-004]` and `Creator outreach summary` (these take
precedence over the generic `[invite_id]` prefix). Creator emails use a stable subject
`[<invite_id>] Glowleaf collaboration: <campaign>`. Invalid files use a campaign-level subject.

**Who gets what:**

| Address | Comes from | Receives |
|---|---|---|
| The system mailbox | the Gmail account connected in the app (`OPERATOR_EMAIL`) | sends every email, whoever uploaded; creator replies are read here; told about rejected rosters |
| Each creator | `email` on the **Creators** tab | the offer, counters, clarification and confirmation |
| The manager | `manager_email` on the **Invitations** tab (correctable on the campaign page until the summary is sent) | the summary and any escalations |

The summary body starts with the required status lines (`INV-001 | CONFIRMED | 12000`, one per invitation in
roster order), then a **Deal details** section: campaign, product, counts, total agreed cost, and per creator the
services, posting date, agreed cost and standard fee. The private maximum fee is never included.

## Gmail with Google OAuth (real creators)

The roster's `Creators` tab already carries each influencer's `email`, `standard_fee` (the opening offer) and
`max_fee` (the private ceiling). In Gmail mode those addresses get real email from your Gmail account, and their
replies are negotiated with the same rules as the demo.

**One-time Google Cloud setup** (about 10 minutes, done by you in your own Google account):

1. In Google Cloud Console create a project, then enable the **Gmail API** (APIs & Services → Library).
2. **OAuth consent screen**: user type *External*, fill in the app name and your email. Under *Test users* add the
   Gmail address you will send from. (While the app is in *Testing* status Google expires the sign-in after
   7 days; just click **Connect Gmail** again. Publishing the app removes that limit but needs Google's review
   for the Gmail scope.)
3. **Credentials → Create credentials → OAuth client ID**, type **Web application**. Under *Authorized redirect
   URIs* add exactly `http://localhost:3000/auth/google/callback`.
4. Copy the client ID and secret into `.env`:

```
MAIL_MODE=gmail
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
OPERATOR_EMAIL=you@yourcompany.com
```

The console listens on `localhost` only, so "anyone may upload" means anyone using this computer's browser.

**Running it:** `npm start`, open http://localhost:3000, click **Connect Gmail** and sign in on Google's page.
The card then shows *Sending as you@gmail.com*. Upload your roster; opening emails go out within seconds.

* Uploads are locked until an account is connected; if access is revoked mid-campaign, queued emails wait (they
  are not marked failed) until you reconnect.
* Mail is sent **from the connected account** (display name from `SYSTEM_FROM`), because Gmail rewrites any other
  From address. Summaries and escalations go to the roster's `manager_email`.
* Only unread replies to outreach threads are read (threaded to our Message-IDs, or with the
  "Glowleaf collaboration" subject) and marked read once stored. The rest of the inbox is not touched.
* The scope requested is `https://mail.google.com/` (Gmail requires it for SMTP/IMAP). The refresh token is kept
  in the database (Neon on Vercel, `data/pglite` locally) and never sent to the browser. **Disconnect** revokes it.
* Sample workbooks are disabled in this mode (they use example.com addresses). Gmail's own sending limit
  (about 500 recipients a day for a personal account) applies.
* Test first with a roster whose creator emails are addresses you own.

## Deploy on Vercel (with Neon Postgres)

The whole app is one Vercel function (`api/index.ts`) that serves the console, the API and Google sign-in. All
state is in Postgres, so any number of instances can run at once; a short database lease makes sure only one
worker pass (read Gmail → decide → send) runs at a time.

1. **Import the GitHub repo** in Vercel (framework preset: *Other*; no build command).
2. **Storage → Create → Neon** and connect it to the project. This adds `DATABASE_URL`. Tables are created on first start.
3. **Environment variables**: `MAIL_MODE=gmail`, `AI_MODE=gemini`, `CLOCK_MODE=system`, `GEMINI_API_KEY`,
   `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OPERATOR_EMAIL`, `SYSTEM_FROM`, and a random `CRON_SECRET`.
   `GOOGLE_REDIRECT_URI` defaults to `https://<production domain>/auth/google/callback`.
4. In **Google Cloud → Credentials → your OAuth client**, add that redirect URI next to the localhost one.
5. Deploy, open the site, click **Connect Gmail** once. (Or copy an existing connection and history with
   `DATABASE_URL=… npm run migrate:sqlite`.)

**Worker schedule.** There is no always-on process on Vercel. A pass runs on every upload and reply-composer
action, every 15 s while someone has the console open, and whenever `/api/cron` is called. `vercel.json` schedules
`/api/cron` once a day, which is all the Hobby plan allows. For reminders and cutoffs to fire on time with nobody
watching, call `/api/cron` every minute: on Vercel Pro change the schedule to `* * * * *`, or point any free
scheduler (e.g. cron-job.org) at `https://<domain>/api/cron?key=<CRON_SECRET>`.

## Real email with an app password (alternative)

1. Use a dedicated test mailbox with 2-step verification and create an **app password**.
2. In `.env`: `MAIL_MODE=real`, `SMTP_USER`/`SMTP_PASS` (app password), `IMAP_HOST=imap.gmail.com`, and set
   the roster's creator emails to addresses you control. Never upload real creators' addresses for a test.
3. `npm start`. The composer is disabled in real mode; reply from the creator mailbox instead.

## Verification status

* Verified locally: the full test suite (70 tests), `npm run demo`, and the console in a browser (desktop and
  phone width) on the local mailbox + fixture interpreter + simulated clock.
* Gemini adapter: **verified live** with `npm run smoke:gemini` (7 replies, all decided correctly, including the
  prompt-injection reply). During that run 3.8 and 3.7 Flash were busy or over quota, and the chain fell back to
  3.6 and 3.5 Flash on its own. The fallback rules themselves are tested against a mocked transport.
* Gmail OAuth: the consent URL, state check, code exchange, token refresh, revoke-on-disconnect, upload lock and
  "no token reaches the browser" are tested against mocked Google endpoints (`tests/gmail.test.ts`). **Not yet
  verified against real Google** — that needs your OAuth client and sign-in.
* SMTP/IMAP adapter: type-checked, **not verified live** (no credentials). No external delivery is claimed.

## Files

`src/engine.ts` worker/state machine · `src/policy.ts` rules · `src/workbook.ts` XLSX validation ·
`src/interpret/{schema,validate,fixture,gemini}.ts` extraction · `src/mail/{local,real}.ts` adapters ·
`src/templates.ts` all email text · `src/server.ts` + `public/index.html` console · `tests/` scenarios ·
`DEMO_SCRIPT.md` five-minute walkthrough.
