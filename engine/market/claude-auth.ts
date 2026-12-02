/**
 * Claude's sign-in, as the city sees it (Dec 2). On Dec 2 run-07818832c569
 * ended crashed with "claude ended with success": the CLI's OAuth token had
 * expired mid-session (two `api_retry` lines with error_status 401,
 * `authentication_failed`, then a result reading "Failed to authenticate.
 * API Error: 401 OAuth access token has expired"), while his other sessions
 * on the same login kept working: a refresh race, not a logout. It cost the
 * job an attempt and Meridian a place on it.
 *
 * Now a session that cannot sign in is the engine's failure (claude.ts):
 * no attempt, no scar, no strike, nothing on the firm's or agent's record,
 * and the job goes back on the board. Each such failure holds new Claude
 * work (runs, plan calls, reviews, the school's Claude turns) for
 * AUTH_HOLD_MS, a soft hold like the budget's caps that aborts nothing
 * under way (budget.ts gate). AUTH_STRIKES failures within AUTH_WINDOW_MS
 * read as a real logout, which only he can fix: Claude work stays held,
 * one call at a time tries again every SIGN_IN_RETRY_MS, and the brief
 * asks him to sign in (brief.ts). Local models are never held.
 *
 * The record is in memory: a restart tries again at once, which is what a
 * fresh sign-in wants anyway.
 */

/** How long one sign-in failure holds new Claude work. */
export const AUTH_HOLD_MS = 2 * 60_000;
/** The window AUTH_STRIKES failures must fall in to read as a real logout. */
export const AUTH_WINDOW_MS = 30 * 60_000;
export const AUTH_STRIKES = 3;
/** After a real logout, how long Claude work waits between tries, one call at a time. */
export const SIGN_IN_RETRY_MS = 10 * 60_000;

/** The run's plain reason. */
export const AUTH_FAILED = 'Claude could not sign in; the city will try again';
/** The brief's line for him. */
export const SIGN_IN_TITLE = 'Claude needs you to sign in again: run claude in a terminal';

/** What the CLI says in a result or a message when its login does not work. */
const AUTH_MARKERS = ['Failed to authenticate', 'OAuth access token has expired'];

/**
 * Whether one stream-json line says the session could not sign in: an
 * `api_retry` for a 401 or `authentication_failed`, or a result in error
 * (claude 2.1 reports it as subtype `success` with `is_error`) whose text
 * says the login failed.
 */
export function authFailureIn(e: Record<string, unknown>): boolean {
  if (e.type === 'system' && e.subtype === 'api_retry') return e.error_status === 401 || e.error === 'authentication_failed';
  if (e.type === 'result') {
    const text = typeof e.result === 'string' ? e.result : '';
    if (!AUTH_MARKERS.some((m) => text.includes(m))) return false;
    // A model's own summary may name these words; the CLI's failure is an error result, or opens with them.
    return e.is_error === true || e.subtype !== 'success' || AUTH_MARKERS.some((m) => text.trimStart().startsWith(m));
  }
  return false;
}

let failures: number[] = [];

/** Notes one session that could not sign in. */
export function noteAuthFailure(now: number = Date.now()): void {
  failures = [...failures.filter((t) => now - t < AUTH_WINDOW_MS), now];
}

/** A session signed in and finished: the login works, and the record of failures is cleared. */
export function noteAuthOk(): void {
  failures = [];
}

/** Clears the record. For tests. */
export function resetClaudeAuth(): void {
  failures = [];
}

function recent(now: number): number[] {
  return failures.filter((t) => now - t < AUTH_WINDOW_MS && t <= now);
}

/** Whether the failures read as a real logout: AUTH_STRIKES or more within AUTH_WINDOW_MS. */
export function signInNeeded(now: number = Date.now()): boolean {
  return recent(now).length >= AUTH_STRIKES;
}

/**
 * The hold on new Claude work now, or null. After a real logout (`signIn`)
 * the hold stands until he signs in; once `until` has passed, the budget's
 * gate lets one call out at a time to see whether he has.
 */
export function claudeAuthHold(now: number = Date.now()): { detail: string; until: number; signIn: boolean } | null {
  const r = recent(now);
  if (!r.length) return null;
  const last = r[r.length - 1];
  const signIn = r.length >= AUTH_STRIKES;
  const until = last + (signIn ? SIGN_IN_RETRY_MS : AUTH_HOLD_MS);
  if (signIn) {
    return { detail: `${SIGN_IN_TITLE}. Claude work waits; local models carry on.`, until, signIn };
  }
  if (now >= until) return null;
  return { detail: `${AUTH_FAILED}. Claude work waits two minutes; local models carry on.`, until, signIn };
}
