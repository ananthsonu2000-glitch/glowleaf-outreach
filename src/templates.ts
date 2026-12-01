// Every commercial sentence a creator or manager receives is written here, in code.
import { formatInr, formatPlain } from './money.js';
import type { ValidationError } from './workbook.js';

export interface InviteView {
  invite_id: string; creator_name: string; creator_email: string; deliverables: string; post_deadline: string;
  standard_fee_paise: number;
}
export interface CampaignView { name: string; product: string | null; manager_email: string }

const fmtDate = (iso: string) => {
  const d = new Date(iso + 'T00:00:00Z');
  return `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${d.getUTCFullYear()} (${iso})`;
};
const sign = '\n\nWarm regards,\nGlowleaf Partnerships\n(Reply STOP if you would prefer not to receive further emails from us.)';

export const creatorSubject = (inv: InviteView, c: CampaignView) => `[${inv.invite_id}] Glowleaf collaboration: ${c.name}`;

export function opening(inv: InviteView, c: CampaignView) {
  return `Hi ${inv.creator_name},

Glowleaf would like to invite you to collaborate on our campaign "${c.name}"${c.product ? ` for ${c.product}` : ''}.

Deliverables: ${inv.deliverables}
Posting deadline: ${fmtDate(inv.post_deadline)}
Fee: ${formatInr(inv.standard_fee_paise)}

If you are happy to go ahead on these terms, please reply with a clear yes to the fee of ${formatInr(inv.standard_fee_paise)} (for example: "Yes, I agree to ${formatInr(inv.standard_fee_paise)}").${sign}`;
}

export function reminder(inv: InviteView, c: CampaignView, offerPaise: number) {
  return `Hi ${inv.creator_name},

A quick reminder about our invitation for "${c.name}": ${inv.deliverables}, posting by ${fmtDate(inv.post_deadline)}, for a fee of ${formatInr(offerPaise)}.

Could you reply with a clear yes or no?${sign}`;
}

export function offer(inv: InviteView, c: CampaignView, offerPaise: number, kind: 'REQUESTED' | 'CAP' | 'STANDARD_REAFFIRM' | 'TERMS', termsWording?: { text: string }[]) {
  const deal = `${inv.deliverables} for "${c.name}", posting by ${fmtDate(inv.post_deadline)}, for a fee of ${formatInr(offerPaise)}`;
  const terms = termsWording?.length ? `On your question: ${termsWording.map(t => t.text).join(' ')}\n\n` : '';
  const lead = {
    REQUESTED: `Thank you. We can offer ${formatInr(offerPaise)}.`,
    CAP: `Thank you for your reply. The most we are able to offer for this collaboration is ${formatInr(offerPaise)}.`,
    STANDARD_REAFFIRM: `Thank you. Our fee for this collaboration is ${formatInr(offerPaise)}.`,
    TERMS: `Thank you for your question.`,
  }[kind];
  return `Hi ${inv.creator_name},

${lead}

${terms}To be clear, the full offer is: ${deal}.

If you agree, please reply with a clear yes to ${formatInr(offerPaise)}.${sign}`;
}

export function clarify(inv: InviteView, c: CampaignView, offerPaise: number, about: 'fee' | 'general') {
  const q = about === 'fee'
    ? `We weren't sure which fee you meant. Could you confirm a single amount in rupees?`
    : `We weren't sure from your reply whether you'd like to go ahead.`;
  return `Hi ${inv.creator_name},

${q} The current offer is ${inv.deliverables} for "${c.name}", posting by ${fmtDate(inv.post_deadline)}, for ${formatInr(offerPaise)}.

Please reply "Yes" to accept this offer or "No" to decline.${sign}`;
}

export function confirmation(inv: InviteView, c: CampaignView, feePaise: number) {
  return `Hi ${inv.creator_name},

Thank you — this is confirmed: ${inv.deliverables} for "${c.name}", posting by ${fmtDate(inv.post_deadline)}, for a fee of ${formatInr(feePaise)}.

Our brand manager will follow up with any next steps.${sign}`;
}

export function politeRefusal(inv: InviteView, c: CampaignView, maxPaise: number) {
  return `Hi ${inv.creator_name},

Thank you for considering "${c.name}". We're not able to go above ${formatInr(maxPaise)} for this collaboration, so we'll leave this one here. We hope to work with you on a future campaign.${sign}`;
}

export const ESCALATION_SUBJECT = (inviteId: string) => `ESCALATION [${inviteId}]`;
export function escalation(p: {
  inviteId: string; campaign: string; creatorName: string; creatorEmail: string; creatorWords: string;
  lastOfferPaise: number | null; decision: string; detail: string[];
}) {
  return `Invitation ${p.inviteId} needs your decision. The automated thread for this invitation is now closed (ESCALATED); please handle it directly with the creator.

Campaign: ${p.campaign}
Creator: ${p.creatorName} <${p.creatorEmail}>
Last offer sent: ${p.lastOfferPaise !== null ? formatInr(p.lastOfferPaise) : 'none'}

Decision needed: ${p.decision}
${p.detail.map(d => `- ${d}`).join('\n')}

Creator's words (fresh text of their reply):
"""
${p.creatorWords}
"""

No commitment on fee or rights has been made to the creator.`;
}

export const SUMMARY_SUBJECT = 'Creator outreach summary';
/** The "INV-001 | CONFIRMED | 12000" block at the top of a summary email. */
export const summaryStatusLines = (body: string) => body.split('\n\n')[0];

export type SummaryRow = {
  invite_id: string; state: string; agreed_fee_paise: number | null;
  creator_name?: string; creator_email?: string; deliverables?: string; post_deadline?: string;
  standard_fee_paise?: number; last_offer_paise?: number | null; terminal_reason?: string | null;
};

const STATE_TEXT: Record<string, string> = { CONFIRMED: 'Confirmed', DECLINED: 'Declined', NO_RESPONSE: 'No response', ESCALATED: 'Escalated - needs your decision' };
const REASON_TEXT: Record<string, string> = {
  creator_assent: 'the creator accepted in writing',
  creator_declined: 'the creator said no',
  opt_out: 'the creator asked not to be emailed again',
  opt_out_suppressed_before_upload: 'the creator had already opted out',
  above_cap_after_counter: 'the creator wanted more than the maximum after our final counter',
  unclear_after_clarification: 'the reply was still unclear after one clarification',
  offer_expired_without_assent: 'the window closed before the creator accepted',
  no_human_reply: 'no reply within the window',
  material_condition: 'the creator raised terms the brief does not cover (see the ESCALATION email)',
  'technical:interpretation_failed': 'the reply could not be read automatically (see the ESCALATION email)',
};

/**
 * The required status lines come first, exactly "INV-001 | CONFIRMED | 12000", one per invitation in roster order.
 * The deal details for the manager follow after a blank line.
 */
export function summaryBody(rows: SummaryRow[], c?: { name: string; product?: string | null }) {
  const lines = rows.map(r => `${r.invite_id} | ${r.state} | ${r.state === 'CONFIRMED' && r.agreed_fee_paise !== null ? formatPlain(r.agreed_fee_paise) : '-'}`).join('\n');
  if (!c) return lines;
  const confirmed = rows.filter(r => r.state === 'CONFIRMED' && r.agreed_fee_paise !== null);
  const total = confirmed.reduce((s, r) => s + r.agreed_fee_paise!, 0);
  const count = (st: string) => rows.filter(r => r.state === st).length;
  const head = [
    'DEAL DETAILS',
    '',
    `Campaign:            ${c.name}`,
    ...(c.product ? [`Product:             ${c.product}`] : []),
    `Creators contacted:  ${rows.length}`,
    `Confirmed:           ${confirmed.length}${count('DECLINED') ? `   Declined: ${count('DECLINED')}` : ''}${count('NO_RESPONSE') ? `   No response: ${count('NO_RESPONSE')}` : ''}${count('ESCALATED') ? `   Escalated: ${count('ESCALATED')}` : ''}`,
    `Total agreed cost:   ${formatInr(total)}`,
  ];
  const blocks = rows.map(r => {
    const agreed = r.state === 'CONFIRMED' && r.agreed_fee_paise !== null;
    return [
      `${r.invite_id} - ${r.creator_name ?? ''}${r.creator_email ? ` <${r.creator_email}>` : ''}`,
      `  Status:        ${STATE_TEXT[r.state] ?? r.state}${r.terminal_reason && REASON_TEXT[r.terminal_reason] ? ` (${REASON_TEXT[r.terminal_reason]})` : ''}`,
      ...(r.deliverables ? [`  Services:      ${r.deliverables}`] : []),
      ...(r.post_deadline ? [`  Post by:       ${fmtDate(r.post_deadline)}`] : []),
      `  Agreed cost:   ${agreed ? formatInr(r.agreed_fee_paise!) : 'none'}`,
      ...(r.standard_fee_paise !== undefined ? [`  Standard fee:  ${formatInr(r.standard_fee_paise)}${!agreed && r.last_offer_paise != null && r.last_offer_paise !== r.standard_fee_paise ? `   Last offer: ${formatInr(r.last_offer_paise)}` : ''}`] : []),
    ].join('\n');
  });
  return [lines, '', ...head, '', ...blocks.flatMap(b => [b, '']), 'Sent by Glowleaf outreach. Every confirmation above is backed by the creator\'s written acceptance in the email thread.'].join('\n');
}

export const diagnosticSubject = (campaign: string | null, filename: string | null) =>
  `[${campaign ?? filename ?? 'Roster upload'}] Roster rejected - nothing was sent to creators`;
export function diagnosticBody(errors: ValidationError[], filename: string | null) {
  return `Your roster upload${filename ? ` (${filename})` : ''} could not be accepted. No emails were sent to any creator.

Please fix the following and upload again:

${errors.map((e, i) => `${i + 1}. Sheet: ${e.sheet}${e.row !== null ? ` | Row: ${e.row}` : ''}${e.field ? ` | Field: ${e.field}` : ''} | ${e.reason}`).join('\n')}
`;
}
