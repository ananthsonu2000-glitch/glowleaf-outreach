// Writes a filled-in copy of the roster template for a live end-to-end test.
// Usage: npx tsx src/cli/makeTestRoster.ts <creator email> <manager email> [out.xlsx]
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkbook, templateSpec } from '../samples.js';

const [creator, manager, out = 'demo/test-roster.xlsx'] = process.argv.slice(2);
if (!creator || !manager) { console.error('Usage: makeTestRoster <creator email> <manager email> [out.xlsx]'); process.exit(1); }
const spec = templateSpec();
spec.sheets[1].rows[1] = ['C001', 'Ananth Test', creator, 'Skincare', 10000, 14000];
spec.sheets[2].rows[1][5] = manager;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, await buildWorkbook(spec));
console.log(`wrote ${out}: creator ${creator}, manager ${manager}, standard ₹10,000, max ₹14,000`);
