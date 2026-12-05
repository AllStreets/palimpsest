import { CHOSEN_ECONOMY, liveRules } from '../shared/economy.js';
import type { Settings } from '../shared/types.js';
import { openDb } from './db.js';
import { record } from './ledger.js';

/**
 * What turning the school off runs: `schoolOff` from school/tick.ts, which
 * installs itself when it loads (main.ts and server.ts import it). Settings
 * cannot import it directly: it sits under nearly every module, and the
 * school's imports reach back into the market, an import cycle.
 */
let onSchoolOff: ((now: number) => void) | null = null;

/** Installs what turning `school.enabled` off runs (tick.ts does, once), or `null` for nothing. */
export function setSchoolOffHook(fn: ((now: number) => void) | null): void {
  onSchoolOff = fn;
}

const DEFAULTS: Settings = {
  quality: 'high',
  dayCapPct: 50,
  nightCapPct: 20,
  hookInstalled: false,
  previousStatusLine: null,
  claudeConcurrency: 2,
  localConcurrency: 1,
  bidWindowSec: 120,
  hardStopPct: 90,
  resumeStaleUntil: null,
  keepAwake: false,
  ollamaHost: '127.0.0.1:11434',
  anthropicApi: { enabled: false, dailyUsd: 5 },
  auditOnConnect: true,
  auditModel: 'auto',
  auditMaxCredits: 40,
  todayCapPct: null,
  // Phase 4: the school is off, trains only between 01:00 and 06:00 after 15 idle minutes, and never in Low Power
  // until he answers Decision 3 (fail closed). Its designer runs on Claude at most 30 credits a day (Decision 10).
  school: {
    enabled: false,
    window: { from: '01:00', to: '06:00' },
    idleMinutes: 15,
    allowLowPower: false,
    trainNowUntil: null,
    claudeCreditsPerDay: 30,
    designer: 'claude:sonnet',
    understudy: false,
    commitsAsWork: true,
    baseModel: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
    baseModelReady: false,
  },
  // Stage 8: the tier proposals, size hints and the underpriced flag are shown only once he turns them on.
  pricingHints: false,
  // Dec 5: Connor chose the markup rule covering failures and pay by cause with a cost floor; live from the engine's next start.
  economy: CHOSEN_ECONOMY,
};

const isObject = (x: unknown): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

/** Current settings, defaults filled in for any key not yet stored. */
export function getSettings(): Settings {
  const db = openDb();
  const rows = db.prepare('SELECT key, json FROM settings').all() as Array<{ key: string; json: string }>;
  const stored: Record<string, unknown> = {};
  for (const row of rows) {
    stored[row.key] = JSON.parse(row.json);
  }
  const merged = { ...DEFAULTS, ...stored } as Settings;
  // Nested settings take their defaults key by key, so an older or partial stored value never drops one.
  const api = stored.anthropicApi;
  merged.anthropicApi = { ...DEFAULTS.anthropicApi, ...(isObject(api) ? api : {}) };
  const school = isObject(stored.school) ? stored.school : {};
  merged.school = {
    ...DEFAULTS.school,
    ...school,
    window: { ...DEFAULTS.school.window, ...(isObject(school.window) ? school.window : {}) },
  } as Settings['school'];
  // A stored economy that is not a live pair (a hand edit, an older name) falls back to the default.
  merged.economy = liveRules(stored.economy) ?? { ...DEFAULTS.economy };
  return merged;
}

/**
 * Merges `p` into the stored settings (one row per key) and returns the
 * result. Turning `school.enabled` off calls `schoolOff()` through its hook (every live train
 * paused, every voyage or arena build aborted, at once); turning it on is
 * recorded as `school.enabled { on: true }`.
 */
export function patchSettings(p: Partial<Settings>): Settings {
  const db = openDb();
  const was = p.school ? getSettings().school.enabled : null;
  const stmt = db.prepare(
    'INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json',
  );
  for (const [key, value] of Object.entries(p)) {
    stmt.run(key, JSON.stringify(value));
  }
  const next = getSettings();
  if (was === true && !next.school.enabled) onSchoolOff?.(Date.now());
  else if (was === false && next.school.enabled) record('school.enabled', { on: true, at: new Date().toISOString() });
  // The caps moved: jobs cooling off after rounds the budget may have held firms out of reopen at their next tick.
  const moved = Object.keys(p).filter((k) => BUDGET_KEYS.has(k));
  if (moved.length) record('budget.opened', { why: 'settings', keys: moved, at: new Date().toISOString() });
  return next;
}

/** The settings that open or close the budget to a bid. */
const BUDGET_KEYS = new Set(['dayCapPct', 'nightCapPct', 'todayCapPct', 'hardStopPct', 'anthropicApi', 'resumeStaleUntil']);
