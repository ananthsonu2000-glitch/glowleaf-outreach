import type { Db } from './db.js';

export interface Clock {
  readonly mode: 'simulated' | 'system';
  now(): number; // ms since epoch, UTC
}

export class SystemClock implements Clock {
  readonly mode = 'system' as const;
  now() { return Date.now(); }
}

/** Simulated clock. Time only moves when advanced. Persisted so a restart resumes at the same instant. */
export class SimClock implements Clock {
  readonly mode = 'simulated' as const;
  private t: number;
  constructor(private db?: Db, start = Date.parse('2026-12-01T04:30:00Z')) {
    const saved = db?.getSetting('sim_now');
    this.t = saved ? Number(saved) : start;
    this.persist();
  }
  now() { return this.t; }
  set(t: number) { if (t > this.t) { this.t = t; this.persist(); } }
  advance(ms: number) { this.set(this.t + ms); }
  advanceMinutes(m: number) { this.advance(m * 60_000); }
  private persist() { this.db?.setSetting('sim_now', String(this.t)); }
}

export const MIN = 60_000;
