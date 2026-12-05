import type { Agent, FirmView, Grant, ProviderUsage, Settings, UsageWindow } from '../../../shared/types';
import { pctFor } from '../../../shared/credits';
import { api, type EngineEvent, type UsageState } from '../api';
import { cleanText } from './board';
import { AUDIT_CREDITS_RANGE, AUDIT_MODEL_SHAPE } from '../../../shared/market-rules';
import {
  API_DAILY_NOTE,
  API_NEEDS_KEY,
  apiControlsOff,
  governorMarks,
  governorModel,
  governorRun,
  governorSlots,
  HOOK_NOTE,
  KEYCHAIN_NOTE,
  NUMBERS,
  type GovernorField,
  type NumberKey,
  pairRest,
  pairTargets,
  PRIVACY,
  PROVIDER_HOW,
  providerReadouts,
  QUALITIES,
  qualityNote,
  SETTINGS_LINES,
  SETTINGS_WEIGHT,
  type SettingsControl,
  settingsFigures,
  settingsWindow,
  windowSentence,
} from './settings-words';
import { ago, el, latestWins, markBusy, plural, type Switch } from './controls';
import { grantsAside, grantsBlock } from './autonomy';
import { osField, osKey, osRadios, osSwitch } from './os/control';
import type { OsCity } from './os/pins';
import { figure as headFigure, rangefinder, readoutRow, tickStrip, type Readout } from './os/readout';
import { marksModel } from './os/readout-model';
import { mountScreen } from './os/screen';
import { TONE_INK } from './os/tokens';
import { relabel, schoolSettings } from './settings-school';
import { coalesce } from './pages';
import { resetWords } from './time-words';
import './settings.css';

export interface SettingsScreen {
  show(): void;
  hide(): void;
}

export interface SettingsOptions {
  listen(fn: (e: EngineEvent) => void): () => void;
  onDismiss(): void;
  onStopped(stopped: boolean): void;
  /** What the city draws at now, and the frame rate it stepped down at when it did so by itself (null otherwise). */
  drawn(): { quality: Settings['quality']; drop: { fps: number | null } | null };
  /** The city under the pins: with it, each autonomy pair is pinned on its repo's district. */
  city?: OsCity;
}

const ORDER: Array<ProviderUsage['provider']> = ['claude', 'anthropic-api', 'ollama', 'openai', 'gemini', 'mlx'];

/** The caps that stand under the governor's marks, in the order the fields are drawn. */
const GOVERNED: readonly GovernorField[] = ['dayCapPct', 'nightCapPct', 'hardStopPct'];
/** The two that sit at the governor's end, each a strip of four. */
const AT_ONCE: readonly NumberKey[] = ['claudeConcurrency', 'localConcurrency'];

/** The provider a model reference runs on, as Settings groups agents. */
function backendOf(model: string): ProviderUsage['provider'] | null {
  if (model.startsWith('claude:')) return 'claude';
  if (model.startsWith('anthropic:')) return 'anthropic-api';
  if (model.startsWith('ollama:')) return 'ollama';
  if (model.startsWith('mlx:')) return 'mlx';
  return null;
}

/** "Mack Quickset, Priya Rao and 3 more", for the agents that work on a provider. */
function agentNames(agents: Agent[]): string {
  const names = agents.map((a) => cleanText(a.name, 60));
  if (names.length === 2) return names.join(' and ');
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/** Marks a control with its name in Task 10's table and the weight the table gives it. */
function weigh<E extends HTMLElement>(node: E, control: SettingsControl): E {
  node.dataset.setting = control;
  node.dataset.weight = SETTINGS_WEIGHT[control];
  return node;
}

/** A key of its control's weight, marked with the control. */
const key = (label: string, control: SettingsControl, onClick: () => void, className: string): HTMLButtonElement =>
  weigh(osKey(label, SETTINGS_WEIGHT[control], onClick, { className }), control);

/** A switch of its control's weight, marked with the control. */
function toggle(className: string, label: string, control: SettingsControl, onChange: (on: boolean) => void): Switch {
  const sw = osSwitch(className, label, SETTINGS_WEIGHT[control], onChange);
  sw.el.dataset.setting = control;
  return sw;
}

/** A field in its readout well, its input marked with the control and its weight. */
function field(input: HTMLInputElement, label: string, control: SettingsControl, unit?: string): HTMLElement {
  weigh(input, control);
  const f = osField(input, label);
  if (unit) f.querySelector('.os-field-well')?.append(el('span', 'set-unit os-figs', unit));
  return f;
}

/** A sentence that waits behind its section's Why. */
const whyText = (text: string, cls = ''): HTMLElement => el('p', `set-why${cls ? ` ${cls}` : ''}`, text);

/** A text input as Settings' numbers take them. */
function textInput(cls: string, aria: string, maxLength: number, numeric = true): HTMLInputElement {
  const input = el('input', cls);
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.maxLength = maxLength;
  if (numeric) input.inputMode = 'numeric';
  input.setAttribute('aria-label', aria);
  return input;
}

/**
 * Settings (#/settings) on the screens' shell (screens redesign stage 5,
 * Task 11). The head: the title and the figures (the city running or
 * stopped, By day, the hard stop, the grants standing). The signature is the
 * governor: one usage scale across the screen, the live reading's run on it,
 * By day and By night as marks, today's limit when he set one, and the hard
 * stop as a bracket the run cannot pass; under each mark its field, so a
 * value typed moves its mark when the engine answers. The marks are drawn,
 * never dragged. Claude at once and Local at once sit at its end as strips
 * of four. Under it, the authority column: one row per autonomy pair, its
 * kind, its repo, its agreement and its move, the standing grant's
 * designator in red. Then analysis, the school, quality, the kill switch and
 * the privacy promises. Every control is a key, switch, field or radios at
 * Task 10's weight; every sentence but a privacy promise waits behind its
 * section's Why. The pairs are pinned on their districts; no other row has
 * a subject.
 *
 * Every write is the old screen's, to the byte (tools/fixtures/
 * settings-act-calls.json): each number's commit rules, latestWins on every
 * switch, the key form and its focus, the school's refusals and the moves.
 */
export function createSettings(parent: HTMLElement, opts: SettingsOptions): SettingsScreen {
  const screen = mountScreen(parent, 'settings', { title: 'Settings', onDismiss: opts.onDismiss, city: opts.city, quietPins: false, cap: 20 });
  const { head, list: body, sheet } = screen;
  let unlisten: (() => void) | null = null;
  let gateTimer: ReturnType<typeof setInterval> | null = null;

  // ---------------------------------------------------------------- the head
  const figs = el('div', 'settings-figs');
  const slim = el('div', 'settings-slim');
  slim.setAttribute('aria-hidden', 'true');
  const slimFigs = el('span', 'settings-slim-figs os-figs');
  slim.append(el('span', 'settings-slim-title', 'Settings'), slimFigs);
  head.append(figs, slim);
  const trouble = el('p', 'settings-trouble set-error');
  trouble.hidden = true;
  body.append(trouble);

  /** What the head and the stream read: the settings as the engine last answered, whether the city is stopped, the pairs, the providers. */
  let current: Settings | null = null;
  let stoppedNow: boolean | null = null;
  let grantsNow: Grant[] = [];
  let providersNow: ProviderUsage[] | null = null;
  let usageNow: UsageState | null = null;

  function drawHead(): void {
    if (!current) {
      figs.replaceChildren();
      slimFigs.replaceChildren();
      return;
    }
    const f = settingsFigures(current, stoppedNow ?? false, grantsNow);
    const sig = JSON.stringify(f);
    if (figs.dataset.sig !== sig) {
      figs.dataset.sig = sig;
      figs.replaceChildren(...f.map((x) => headFigure(x.value, x.label, x.tone)));
      // As the stream says them: a count leads its words, any other figure follows its label.
      slimFigs.replaceChildren(
        ...f.map((x) => {
          const s = el('span', `settings-slim-fig${x.tone ? ` tone-${x.tone}` : ''}`);
          if (/^\d+$/.test(x.value)) s.append(el('b', '', x.value), document.createTextNode(` ${x.label}`));
          else s.append(document.createTextNode(`${x.label} `), el('b', '', x.value));
          return s;
        }),
      );
    }
  }

  // ---------------------------------------------------------------- sections and rows

  interface Section {
    sec: HTMLElement;
    count: HTMLElement;
  }

  /** A section: its name, a count, and the Why that opens every sentence in it. Privacy has no Why: its promises stand open. */
  function section(name: string, cls: string, why = true): Section {
    const sec = el('section', `set-sec ${cls}`);
    sec.dataset.sec = cls;
    sec.id = `set-${cls}`;
    sec.dataset.open = 'false';
    const h = el('h2', 'set-sec-head');
    h.id = `set-sec-${cls}`;
    sec.setAttribute('aria-labelledby', h.id);
    const count = el('span', 'set-sec-count os-figs');
    h.append(el('span', 'set-sec-name', name), count);
    if (why) {
      const k = osKey('Why', 'look', () => {
        const on = sec.dataset.open !== 'true';
        sec.dataset.open = String(on);
        k.setAttribute('aria-expanded', String(on));
      }, { className: 'set-why-key' });
      k.setAttribute('aria-expanded', 'false');
      k.setAttribute('aria-controls', sec.id);
      k.setAttribute('aria-label', `Why: ${name}`);
      h.append(k);
    }
    sec.append(h);
    body.append(sec);
    return { sec, count };
  }

  /** A row: its name on the left, what it reads in the middle, its control on the right. */
  function row(sec: HTMLElement, label: string, cls?: string): { row: HTMLElement; main: HTMLElement; side: HTMLElement } {
    const r = el('div', `set-row${cls ? ` ${cls}` : ''}`);
    const main = el('div', 'set-main');
    const side = el('div', 'set-side');
    r.append(el('span', 'set-label-name', label), main, side);
    sec.append(r);
    return { row: r, main, side };
  }

  // ---------------------------------------------------------------- providers

  const providers = section('Providers', 'providers');

  interface Entry {
    el: HTMLElement;
    reads: HTMLElement;
    stateLine: HTMLElement;
    state: HTMLElement;
    keys: HTMLElement;
    more: HTMLElement;
    agents: HTMLElement;
  }

  /** One provider: its name and how it reaches its models; what it reads now as readouts; its keys; a line of state. */
  function provEntry(id: ProviderUsage['provider']): Entry {
    const [name, how] = PROVIDER_HOW[id];
    const p = el('div', 'prov');
    p.dataset.provider = id;
    const label = el('div', 'prov-label');
    label.append(el('span', 'prov-name', name));
    const reads = el('div', 'prov-reads');
    const keys = el('div', 'prov-keys');
    const stateLine = el('p', 'prov-state-line');
    const state = el('span', 'prov-state');
    stateLine.append(state);
    const more = el('div', 'prov-more');
    // How it reaches its models, and who works on it: behind Why.
    more.append(whyText(`${name}, ${how}.`, 'prov-how'));
    const agents = el('p', 'set-why prov-agents');
    agents.hidden = true;
    p.append(label, reads, keys, stateLine, more);
    providers.sec.append(p);
    return { el: p, reads, stateLine, state, keys, more, agents };
  }

  /**
   * A provider's state in words. Its readouts already say ready, off or not found, so the sentence waits behind Why,
   * unless it says what the readouts cannot: where Ollama answers, what went wrong, what held when the trend failed.
   */
  function setState(e: Entry, status: ProviderUsage['status'], text: string, open = status === 'unknown'): void {
    e.el.dataset.status = status;
    e.state.textContent = text;
    e.stateLine.classList.toggle('set-why', !open);
  }

  /** A provider's readouts, drawn again only when they change. */
  function setReads(e: Entry, rs: Readout[]): void {
    const sig = JSON.stringify(rs);
    if (e.reads.dataset.sig === sig) return;
    e.reads.dataset.sig = sig;
    const line = readoutRow(rs);
    e.reads.replaceChildren(...(line ? [line] : []));
  }

  /** The agents working on a provider now, by name: behind Why. */
  function fillAgents(e: Entry, id: ProviderUsage['provider'], firms: FirmView[] | null): void {
    if (!firms) {
      e.agents.hidden = true;
      return;
    }
    const using = firms.flatMap((f) => (f.status === 'bankrupt' ? [] : f.agents.filter((a) => !a.retired && backendOf(a.model) === id)));
    e.agents.hidden = false;
    e.agents.replaceChildren();
    if (!using.length) {
      e.agents.append(el('span', 'prov-agents-word', 'No agent works on it yet.'));
      return;
    }
    e.agents.append(el('span', 'prov-agents-word', `${plural(using.length, 'agent')} work on it: `), document.createTextNode(`${agentNames(using)}.`));
  }

  // Claude, through his own Claude Code: the two windows the usage hook reads, and the hook itself.
  const claude = provEntry('claude');
  /** What could not be read while the percentages held (the transcripts trend), on its own wrapped line. */
  const claudeTrouble = el('p', 'prov-trouble');
  claudeTrouble.hidden = true;
  /** When his newest statusline reading was taken, for the state line when the trend fails. */
  let readAt: number | null = null;
  const usageFoot = whyText('', 'usage-foot');
  const usageDown = el('p', 'set-error usage-down', 'The engine did not answer.');
  usageDown.hidden = true;
  // Its key says what it would do; whether it is installed is said behind Why.
  const hookState = el('span', 'set-why hook-state');
  const hookError = el('p', 'set-error');
  hookError.hidden = true;
  const install = key('Install the hook', 'hook', () => void setHook(true), 'hook-install');
  const remove = key('Remove the hook', 'hook', () => void setHook(false), 'hook-remove');
  // Neither key shows until the engine says which state the hook is in.
  install.hidden = true;
  remove.hidden = true;
  claude.keys.append(install, remove);
  claude.more.append(claudeTrouble, hookState, hookError, usageDown, whyText(HOOK_NOTE), usageFoot, claude.agents);

  // The Anthropic API, on his own key: off until he turns it on.
  const apiP = provEntry('anthropic-api');
  const keyState = el('span', 'apikey-state');
  keyState.setAttribute('aria-live', 'polite');
  const keyClear = key('Remove the key', 'keyRemove', () => void clearKey(), 'apikey-clear');
  keyClear.hidden = true;
  // One line: whether a key is stored, and the form that stores one.
  const keyRow = el('div', 'apikey-row');
  const keyForm = el('form', 'apikey-form');
  const keyInput = el('input', 'apikey-input');
  keyInput.type = 'password';
  keyInput.autocomplete = 'off';
  keyInput.spellcheck = false;
  keyInput.placeholder = 'sk-ant-…';
  keyInput.setAttribute('aria-label', 'Anthropic API key');
  // Password managers are told to leave it alone: the key is for the keychain, not for a vault's form filler.
  keyInput.setAttribute('data-1p-ignore', '');
  keyInput.setAttribute('data-lpignore', 'true');
  // The form sends; the key's own click does nothing more than submit it.
  const keySave = key('Store in keychain', 'keyStore', () => {}, 'apikey-save');
  keySave.type = 'submit';
  keyForm.append(osField(keyInput, 'Paste a key'), keySave);
  keyRow.append(keyState, keyForm);
  const keyError = el('p', 'set-error apikey-error');
  keyError.setAttribute('aria-live', 'polite');
  keyError.hidden = true;
  const apiControls = el('div', 'apikey-controls');
  const enable = toggle('apikey-enable', 'Let firms work on the Anthropic API', 'apiEnabled', (on) => apiSync.set({ enabled: on }));
  const enableWrap = el('div', 'apikey-enable-wrap');
  // What the switch does waits behind Why with the row's other sentences; the switch and its limit stand on one line.
  const enableText = el('span', 'set-why apikey-enable-text', 'The switch lets firms work on the API, on your key.');
  enableText.addEventListener('click', () => enable.el.click());
  enableWrap.append(enable.el, enableText);
  const daily = textInput('apikey-daily', 'Daily dollar limit for the Anthropic API', 6, false);
  daily.inputMode = 'decimal';
  const dailyField = field(daily, 'Daily limit', 'apiDaily');
  dailyField.querySelector('.os-field-well')?.prepend(el('span', 'set-unit os-figs', '$'));
  dailyField.querySelector('.os-field-well')?.append(el('span', 'set-unit apikey-daily-of os-figs', 'a day'));
  const needsKey = el('p', 'set-state apikey-needs-key', API_NEEDS_KEY);
  apiControls.append(enableWrap, dailyField, needsKey);
  apiP.keys.append(keyClear);
  apiP.more.append(keyRow, keyError, apiControls, whyText("Spends your API key's dollars, not your Claude plan.", 'prov-line'), whyText(KEYCHAIN_NOTE), whyText(API_DAILY_NOTE), apiP.agents);
  let savedDaily = 0;
  const apiSync = latestWins<Partial<Settings['anthropicApi']>>(
    async (v) => {
      const s = await api.patchSettings({ anthropicApi: v });
      fillApiSettings(s);
      took(s);
    },
    (busy) => markBusy(enable.el, busy),
  );
  const commitDaily = (): void => {
    const n = Number(daily.value.replace(/^\$/, ''));
    if (daily.value.trim() === '' || !Number.isFinite(n)) {
      daily.value = String(savedDaily);
      return;
    }
    const v = Math.max(0, Math.min(100, Math.round(n * 100) / 100));
    daily.value = String(v);
    if (v !== savedDaily) apiSync.set({ dailyUsd: v });
  };
  daily.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDaily();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      daily.value = String(savedDaily);
      daily.blur();
    }
  });
  daily.addEventListener('blur', commitDaily);
  keyForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void storeKey();
  });

  function fillApiSettings(st: Settings): void {
    enable.set(apiSync.want?.enabled ?? st.anthropicApi.enabled);
    savedDaily = st.anthropicApi.dailyUsd;
    if (document.activeElement !== daily) daily.value = String(savedDaily);
  }

  function fillKey(set: boolean | null): void {
    keyState.textContent = set === null ? 'The keychain could not be asked.' : set ? 'A key is stored in your keychain.' : 'No key stored.';
    keyState.dataset.set = String(set);
    keyClear.hidden = !set;
    const off = apiControlsOff(set);
    apiControls.classList.toggle('needs-key', off);
    enable.setDisabled(off);
    daily.disabled = off;
    daily.readOnly = off;
    daily.title = off ? API_NEEDS_KEY : '';
    enableWrap.title = off ? API_NEEDS_KEY : '';
    needsKey.hidden = !off;
    relabel(keySave, set ? 'Replace' : 'Store in keychain');
  }

  async function storeKey(): Promise<void> {
    const k = keyInput.value.trim();
    keyError.hidden = true;
    if (!k) {
      keyInput.focus();
      return;
    }
    // The key leaves the page at once: the field is emptied before the request settles.
    keyInput.value = '';
    keySave.disabled = true;
    try {
      await api.setApiKey(k);
    } catch (err) {
      keyError.textContent = err instanceof Error ? err.message : String(err);
      keyError.hidden = false;
    } finally {
      keySave.disabled = false;
    }
    fillKey((await api.apiKeySet().catch(() => null))?.set ?? null);
  }

  async function clearKey(): Promise<void> {
    keyError.hidden = true;
    keyClear.disabled = true;
    try {
      await api.removeApiKey();
    } catch (err) {
      keyError.textContent = err instanceof Error ? err.message : String(err);
      keyError.hidden = false;
    } finally {
      keyClear.disabled = false;
    }
    fillKey((await api.apiKeySet().catch(() => null))?.set ?? null);
    keyInput.focus({ preventScroll: true });
  }

  // Ollama, the two CLIs, and MLX.
  const ollama = provEntry('ollama');
  // The models by name, behind Why: the readouts count them.
  const ollamaModels = el('ul', 'prov-models set-why');
  ollamaModels.setAttribute('aria-label', 'Installed models');
  ollama.more.append(ollamaModels, ollama.agents);
  const openai = provEntry('openai');
  const gemini = provEntry('gemini');
  const mlx = provEntry('mlx');
  mlx.more.append(mlx.agents);
  const entries: Record<ProviderUsage['provider'], Entry> = { claude, 'anthropic-api': apiP, ollama, openai, gemini, mlx };

  /** Claude's last answer from GET /api/providers, kept so a newer usage reading can redraw its state line. */
  let lastClaude: ProviderUsage | null = null;

  /** Claude's state line: what failed (the transcripts trend) apart from what held (the statusline percentages, and when they were read). */
  function fillClaudeState(): void {
    const c = lastClaude;
    const t = c?.trouble ? cleanText(c.trouble, 400) : '';
    claudeTrouble.textContent = t ? `${t}${/[.!?]$/.test(t) ? '' : '.'}` : '';
    claudeTrouble.hidden = !t;
    if (!c || c.status === 'unknown') return;
    const held = `The statusline percentages held${readAt ? `, read ${ago(readAt)}` : ''}.`;
    // The engine sets the credits as every screen does (shared creditsText); they are shown as they come.
    setState(claude, c.status, c.status !== 'ready' ? 'No usage reading yet.' : t ? held : `${cleanText(c.detail, 160)}.`, c.status !== 'ready' || !!t);
  }

  /** What each provider reads now, from GET /api/providers, and who works on it. */
  function fillProviders(list: ProviderUsage[] | null, firms: FirmView[] | null): void {
    providersNow = list;
    const by = new Map((list ?? []).map((p) => [p.provider, p] as const));
    for (const id of ORDER) {
      const p = by.get(id);
      if (!p) setState(entries[id], 'unknown', list ? 'Not read.' : 'The engine did not answer.');
      else if (p.status === 'unknown') setState(entries[id], 'unknown', cleanText(p.detail, 400));
      // Claude's windows are read from GET /api/usage, as the brief reads them (fillUsage).
      if (id !== 'claude') setReads(entries[id], p ? providerReadouts(p) : [{ v: 'not read', tone: 'warn' }]);
    }

    lastClaude = by.get('claude') ?? null;
    fillClaudeState();
    fillClaudeReads();
    fillAgents(claude, 'claude', firms);

    const a = by.get('anthropic-api');
    if (a && a.status !== 'unknown') setState(apiP, a.status, a.status === 'off' ? 'Off until you turn it on.' : a.spendUsd ? 'On, on your key.' : 'On.');
    fillAgents(apiP, 'anthropic-api', firms);

    const o = by.get('ollama');
    ollamaModels.replaceChildren();
    ollamaModels.hidden = true;
    if (o && o.status !== 'unknown') {
      const host = o.host ?? '';
      setState(ollama, o.status, o.status === 'ready' ? `Reachable at ${host}` : `Not reachable${host ? ` at ${host}` : ''}. Local agents wait until it answers.`, true);
      for (const m of o.models ?? []) ollamaModels.append(el('li', 'prov-model os-figs', cleanText(m, 80)));
      if (o.status === 'ready' && !(o.models ?? []).length) ollamaModels.append(el('li', 'prov-none', 'No models installed.'));
      ollamaModels.hidden = ollamaModels.childElementCount === 0;
    }
    fillAgents(ollama, 'ollama', firms);

    const x = by.get('openai');
    if (x && x.status !== 'unknown') setState(openai, x.status, x.status === 'not-found' ? 'Codex CLI not found on this Mac' : `${cleanText(x.detail, 120).replace(/^Plan windows from the latest Codex session$/, 'Your plan, from your latest Codex session')}.`);

    const g = by.get('gemini');
    if (g && g.status !== 'unknown') setState(gemini, g.status, g.status === 'not-found' ? 'Gemini CLI not found on this Mac' : 'Tokens only: the Gemini CLI reports no plan percentages.');

    const m = by.get('mlx');
    if (m && m.status !== 'unknown') setState(mlx, m.status, `${cleanText(m.detail, 160)}.`);
    fillAgents(mlx, 'mlx', firms);
    drawHead();
  }

  /** One of Claude's windows as a readout: its figure as it stands now, the window, and when it resets. */
  function usageCell(cls: string, name: string, w: UsageWindow | null | undefined, now: number | null | undefined): HTMLElement {
    const cell = el('span', `os-readout ${cls}`);
    const shown = settingsWindow(now, w);
    if (!w || !shown) {
      const v = el('span', 'os-readout-v os-figs usage-none', 'unread');
      v.style.color = `var(--os-${TONE_INK.quiet})`;
      cell.append(v, el('span', 'os-readout-k', name));
      return cell;
    }
    cell.append(el('span', 'os-readout-v os-figs usage-pct', `${shown.pct}%`), el('span', 'os-readout-k', name));
    const reset = resetWords(w.resetsAt, Date.now());
    if (reset) cell.append(el('span', 'usage-reset os-figs', reset));
    // The whole line, as the treasury says it, on the cell's hover.
    cell.title = windowSentence(shown, reset);
    return cell;
  }

  /** Claude's readouts: its state, its two windows as they stand now, and a stale reading said as one. */
  function fillClaudeReads(): void {
    const u = usageNow;
    const c = lastClaude;
    const state = readoutRow([(c && providerReadouts(c)[0]) || { v: 'not read', tone: 'warn' }]);
    const cells: HTMLElement[] = [];
    if (state) cells.push(...([...state.children] as HTMLElement[]));
    cells.push(usageCell('usage-five', 'five hours', u?.reading?.fiveHour, u?.now?.fiveHour), usageCell('usage-week', 'week', u?.reading?.sevenDay, u?.now?.sevenDay));
    if (u?.reading && u.stale) {
      const stale = el('span', 'os-readout usage-stale');
      const v = el('span', 'os-readout-v os-figs', 'stale');
      v.style.color = `var(--os-${TONE_INK.warn})`;
      stale.append(v, el('span', 'os-readout-k', `read ${ago(u.reading.at)}`));
      stale.title = `Last reading ${ago(u.reading.at)}, so these numbers may be out of date. Claude Code sends a new one while you use it.`;
      cells.push(stale);
    }
    const line = el('div', 'os-readouts');
    line.append(...cells);
    claude.reads.replaceChildren(line);
  }

  function fillUsage(u: UsageState | null): void {
    usageNow = u;
    readAt = u?.reading?.at ?? null;
    if (lastClaude) fillClaudeState();
    fillClaudeReads();
    usageDown.hidden = !!u;
    usageFoot.textContent = !u
      ? ''
      : !u.reading
        ? u.hookInstalled
          ? 'No reading yet. Use Claude Code once and it arrives here.'
          : 'No reading yet. Install the hook, then use Claude Code once.'
        : `Your last reading came ${ago(u.reading.at)} from your Claude Code statusline; the brief and the treasury show the same figures.`;
    drawGovernor();
  }

  // Claude's two windows stand from the first frame, unread until GET /api/usage answers.
  fillClaudeReads();

  // ---------------------------------------------------------------- caps: the governor

  const caps = section('Caps', 'caps');
  const gov = el('div', 'settings-governor');
  gov.setAttribute('role', 'group');
  gov.setAttribute('aria-label', 'The governor: how much of your plan the city may spend');
  const govMain = el('div', 'gov-main');
  const rangeHost = el('div', 'gov-range');
  const govFields = el('div', 'gov-fields');
  govMain.append(rangeHost, govFields);
  const govEnd = el('div', 'gov-end');
  gov.append(govMain, govEnd);
  caps.sec.append(gov);
  const capsDown = el('p', 'set-error caps-down', 'The engine did not answer.');
  capsDown.hidden = true;
  caps.sec.append(capsDown);
  const govWraps = new Map<NumberKey, HTMLElement>();
  const govTicks = new Map<NumberKey, HTMLElement>();
  const capFields = new Map<NumberKey, { setSaved(v: number): void; hide(): void }>();
  const bidRow = row(caps.sec, 'Bid window', 'bid-row');
  for (const n of NUMBERS) capFields.set(n.key, numberRow(n));
  for (const n of NUMBERS) caps.sec.append(whyText(`${n.label}, ${n.why}.`));
  const awakeRow = row(caps.sec, 'Keep awake', 'awake-row');
  const awake = toggle('awake', 'Keep the Mac awake while the city is working', 'keepAwake', (on) => awakeSync.set(on));
  const awakeSync = latestWins<boolean>(
    async (on) => {
      awake.set((await api.patchSettings({ keepAwake: on })).keepAwake);
    },
    (busy) => markBusy(awake.el, busy),
  );
  awakeRow.main.append(whyText(SETTINGS_LINES.awake, 'awake-text'), whyText(SETTINGS_LINES.awakeNote));
  awakeRow.side.append(awake.el);
  awake.el.hidden = true;
  caps.sec.append(whyText(SETTINGS_LINES.capsFoot, 'set-foot'));

  /** The settings as the engine last answered a write: the governor and the head follow at once. */
  function took(s: Settings): void {
    current = s;
    drawGovernor();
    drawHead();
  }

  /** The governor's scale and the places of its fields, from the settings as the engine has them. Its fields are never redrawn. */
  function drawGovernor(): void {
    const s = current;
    if (!s) {
      rangeHost.replaceChildren();
      delete rangeHost.dataset.sig;
      return;
    }
    const u = usageNow;
    const five = settingsWindow(u?.now?.fiveHour, u?.reading?.fiveHour)?.pct ?? null;
    const week = settingsWindow(u?.now?.sevenDay, u?.reading?.sevenDay)?.pct ?? null;
    const g = governorModel(s, { fiveHour: five, sevenDay: week });
    const marks = governorMarks(g);
    const run = governorRun(g);
    const sig = JSON.stringify([g, run]);
    if (rangeHost.dataset.sig !== sig) {
      rangeHost.dataset.sig = sig;
      const range = rangefinder('usage', g.now, null, marksModel(marks));
      // Each mark knows its cap, so a field and its mark are found together.
      const keyOf = new Map(marks.map((m) => [m.label, m.key]));
      for (const mk of range.querySelectorAll<HTMLElement>('.os-range-mark')) {
        const k = keyOf.get(mk.textContent ?? '');
        if (k) mk.dataset.key = k;
      }
      // The run stops at the hard stop's bracket; the figure still says how far the window has gone.
      range.style.setProperty('--os-run', String(run / 100));
      if (g.now !== null) range.style.setProperty('--os-head', `${run}%`);
      range.classList.toggle('is-held', g.over);
      rangeHost.replaceChildren(range);
    }
    for (const slot of governorSlots(GOVERNED.map((k) => ({ key: k, at: s[k] })))) {
      const w = govWraps.get(slot.key);
      if (!w) continue;
      w.style.setProperty('--at', `${slot.at}%`);
      w.dataset.lane = String(slot.lane);
      w.dataset.anchor = slot.anchor;
    }
    for (const k of AT_ONCE) {
      const host = govTicks.get(k);
      if (!host) continue;
      const n = s[k];
      if (host.dataset.n === String(n)) continue;
      host.dataset.n = String(n);
      host.replaceChildren(tickStrip(n, 4, 'gov-ticks'));
    }
  }

  /** A number field: type a number and press Enter (or leave it), or step with the arrow keys; held to its range. */
  function numberRow(n: (typeof NUMBERS)[number]): { setSaved(v: number): void; hide(): void } {
    const input = textInput(n.cls, n.aria, String(n.hi).length);
    input.style.setProperty('--chars', String(String(n.hi).length));
    const governed = (GOVERNED as readonly string[]).includes(n.key);
    const f = field(input, governed || (AT_ONCE as readonly string[]).includes(n.key) ? n.label : n.of, n.key, n.unit || undefined);
    let wrap: HTMLElement = f;
    if (governed) {
      // Under its mark on the scale: drawGovernor sets where.
      wrap = el('div', 'gov-field');
      wrap.dataset.key = n.key;
      wrap.append(f);
      govFields.append(wrap);
      govWraps.set(n.key, wrap);
    } else if ((AT_ONCE as readonly string[]).includes(n.key)) {
      wrap = el('div', 'gov-conc');
      wrap.dataset.key = n.key;
      const ticks = el('span', 'gov-ticks-host');
      wrap.append(f, ticks);
      govEnd.append(wrap);
      govTicks.set(n.key, ticks);
    } else bidRow.side.append(f);
    let saved = 0;
    // One PATCH at a time, the last value typed winning; a value already saved or already on its way is not sent again.
    const sync = latestWins<number>(
      async (v) => {
        const s = await api.patchSettings({ [n.key]: v });
        saved = s[n.key];
        took(s);
      },
      (busy) => {
        if (!busy) input.value = String(saved);
      },
    );
    const commit = (value: number): void => {
      const v = Math.max(n.lo, Math.min(n.hi, Math.round(value)));
      input.value = String(v);
      if (sync.busy ? v === sync.want : v === saved) return;
      sync.set(v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const now = Number(input.value) || 0;
        commit(e.key === 'ArrowUp' ? Math.floor(now / n.step) * n.step + n.step : Math.ceil(now / n.step) * n.step - n.step);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const v = Number(input.value);
        if (input.value.trim() === '' || !Number.isFinite(v)) input.value = String(saved);
        else commit(v);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        input.value = String(saved);
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      const v = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(v)) input.value = String(saved);
      else commit(v);
    });
    wrap.hidden = true;
    return {
      setSaved(v) {
        saved = v;
        // A field he is typing in, or one with a value on its way, keeps what it shows (Review Focus 1).
        if (document.activeElement !== input && !sync.busy) input.value = String(v);
        wrap.hidden = false;
      },
      hide() {
        wrap.hidden = true;
      },
    };
  }

  // ---------------------------------------------------------------- the authority column (Phase 4 Task 31)

  const autonomy = section('Autonomy', 'autonomy');
  const grants = grantsBlock({ where: 'settings', changed: () => readSchool() });
  /** A school switched off asks for nothing: say so, with the way to its switch in the open (Task 7's minor). */
  const offLine = el('p', 'set-state autonomy-off');
  const toSchool = osKey('Run the Institute', 'look', () => {
    const sw = sheet.root.querySelector<HTMLElement>('[role="switch"].school-on');
    sw?.scrollIntoView({ block: 'center' });
    sw?.focus({ preventScroll: true });
  }, { className: 'autonomy-to-school' });
  offLine.append(el('span', 'autonomy-off-word', 'The Institute is off.'), toSchool);
  offLine.hidden = true;
  autonomy.sec.append(grants.el, offLine, whyText(SETTINGS_LINES.autonomyFoot, 'set-foot'));

  // ---------------------------------------------------------------- analysis

  const analysis = section('Analysis', 'analysis');
  const auditRow = row(analysis.sec, 'Audit on connect', 'audit-on-row');
  const auditOn = toggle('audit-on', SETTINGS_LINES.audit, 'auditOnConnect', (on) => auditSync.set(on));
  const auditSync = latestWins<boolean>(
    async (on) => {
      auditOn.set((await api.patchSettings({ auditOnConnect: on })).auditOnConnect);
    },
    (busy) => markBusy(auditOn.el, busy),
  );
  auditRow.main.append(whyText(SETTINGS_LINES.audit, 'audit-on-text'), whyText(SETTINGS_LINES.auditNote));
  auditRow.side.append(auditOn.el);
  auditOn.el.hidden = true;

  // Stage 8: the pricing hints, off until he turns them on; they show, they never change a value or a price.
  const pricingRow = row(analysis.sec, 'Pricing hints', 'pricing-hints-row');
  const pricingOn = toggle('pricing-hints', SETTINGS_LINES.pricing, 'pricingHints', (on) => pricingSync.set(on));
  const pricingSync = latestWins<boolean>(
    async (on) => {
      pricingOn.set((await api.patchSettings({ pricingHints: on })).pricingHints);
    },
    (busy) => markBusy(pricingOn.el, busy),
  );
  pricingRow.main.append(whyText(SETTINGS_LINES.pricing, 'pricing-hints-text'), whyText(SETTINGS_LINES.pricingNote));
  pricingRow.side.append(pricingOn.el);
  pricingOn.el.hidden = true;

  const modelRow = row(analysis.sec, 'Audit with', 'audit-model-row');
  const modelInput = textInput('audit-model', 'Model for audits: auto, or ollama:name or claude:name', 130, false);
  const modelField = field(modelInput, 'model', 'auditModel');
  modelField.classList.add('audit-model-field');
  const modelWhy = el('p', 'set-error audit-model-why');
  modelWhy.setAttribute('aria-live', 'polite');
  modelWhy.hidden = true;
  modelInput.setAttribute('aria-describedby', (modelWhy.id = 'audit-model-why'));
  // The audit's two fields stand in one column, the model over the credits.
  modelRow.main.append(modelField, modelWhy, whyText(SETTINGS_LINES.auditModelNote));
  let savedModel = 'auto';
  const modelSync = latestWins<string>(
    async (v) => {
      savedModel = (await api.patchSettings({ auditModel: v as Settings['auditModel'] })).auditModel;
    },
    (busy) => {
      if (!busy) modelInput.value = savedModel;
    },
  );
  const commitModel = (): void => {
    const v = modelInput.value.trim() === '' ? 'auto' : modelInput.value.trim();
    if (v !== 'auto' && !AUDIT_MODEL_SHAPE.test(v)) {
      modelInput.value = modelSync.busy ? (modelSync.want ?? savedModel) : savedModel;
      modelInput.setAttribute('aria-invalid', 'true');
      modelWhy.textContent = 'Say auto, or a model as ollama:<name> or claude:<name>.';
      modelWhy.hidden = false;
      return;
    }
    modelInput.removeAttribute('aria-invalid');
    modelWhy.hidden = true;
    modelInput.value = v;
    if (modelSync.busy ? v === modelSync.want : v === savedModel) return;
    modelSync.set(v);
  };
  modelInput.addEventListener('input', () => {
    modelInput.removeAttribute('aria-invalid');
    modelWhy.hidden = true;
  });
  modelInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitModel();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      modelInput.value = savedModel;
      modelWhy.hidden = true;
      modelInput.removeAttribute('aria-invalid');
      modelInput.blur();
    }
  });
  modelInput.addEventListener('blur', commitModel);
  modelField.hidden = true;

  const creditsRow = row(analysis.sec, 'An audit may spend', 'audit-credits-row');
  const creditsInput = textInput('audit-credits', `Credits an audit may spend, ${AUDIT_CREDITS_RANGE.lo} to ${AUDIT_CREDITS_RANGE.hi}`, String(AUDIT_CREDITS_RANGE.hi).length);
  const creditsField = field(creditsInput, 'credits', 'auditMaxCredits');
  creditsField.classList.add('audit-credits-field');
  const creditsOf = el('span', 'set-state audit-credits-of os-figs');
  const creditsWhy = el('p', 'set-error audit-credits-why');
  creditsWhy.setAttribute('aria-live', 'polite');
  creditsWhy.hidden = true;
  creditsInput.setAttribute('aria-describedby', (creditsWhy.id = 'audit-credits-why'));
  const creditsLine = el('div', 'audit-credits-line');
  creditsLine.append(creditsField, creditsOf);
  creditsRow.main.append(creditsLine, creditsWhy);
  let savedCredits = 0;
  const creditsText = (n: number): string => `${n} credits, ${Math.round(pctFor(n) * 10) / 10}% of a window`;
  const creditsSync = latestWins<number>(
    async (v) => {
      savedCredits = (await api.patchSettings({ auditMaxCredits: v })).auditMaxCredits;
    },
    (busy) => {
      if (!busy) {
        creditsInput.value = String(savedCredits);
        creditsOf.textContent = creditsText(savedCredits);
      }
    },
  );
  const commitCredits = (): void => {
    const raw = creditsInput.value.trim();
    const v = Number(raw);
    if (!/^\d+$/.test(raw) || v < AUDIT_CREDITS_RANGE.lo || v > AUDIT_CREDITS_RANGE.hi) {
      creditsInput.value = String(creditsSync.busy ? (creditsSync.want ?? savedCredits) : savedCredits);
      creditsInput.setAttribute('aria-invalid', 'true');
      creditsWhy.textContent = `An audit may spend ${AUDIT_CREDITS_RANGE.lo} to ${AUDIT_CREDITS_RANGE.hi} credits.`;
      creditsWhy.hidden = false;
      return;
    }
    creditsInput.removeAttribute('aria-invalid');
    creditsWhy.hidden = true;
    creditsOf.textContent = creditsText(v);
    if (creditsSync.busy ? v === creditsSync.want : v === savedCredits) return;
    creditsSync.set(v);
  };
  creditsInput.addEventListener('input', () => {
    creditsInput.removeAttribute('aria-invalid');
    creditsWhy.hidden = true;
  });
  creditsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitCredits();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      creditsInput.value = String(savedCredits);
      creditsOf.textContent = creditsText(savedCredits);
      creditsWhy.hidden = true;
      creditsInput.removeAttribute('aria-invalid');
      creditsInput.blur();
    }
  });
  creditsInput.addEventListener('blur', commitCredits);
  creditsField.hidden = true;
  analysis.sec.append(whyText(SETTINGS_LINES.analysisFoot, 'set-foot'));

  // ---------------------------------------------------------------- the school (Phase 4 Task 32)

  const schoolSec = section('Institute for Machine Judgment', 'school');
  const school = schoolSettings(schoolSec.sec, schoolSec.count, (label) => row(schoolSec.sec, label), () => readSchool());

  /** While the base model comes down, the school is read again every two seconds, so Ready shows when it lands. */
  let downloadPoll: ReturnType<typeof setTimeout> | null = null;
  const readSchool = coalesce(async () => {
    try {
      const v = await api.school();
      school.fill(v);
      if (downloadPoll) clearTimeout(downloadPoll);
      downloadPoll = school.downloading && screen.shown ? setTimeout(() => readSchool(), 2000) : null;
      autonomy.count.textContent = grantsAside(v.grants);
      grants.set({ grants: v.grants, agreements: v.agreements }, v.settings.enabled ? SETTINGS_LINES.autonomyNone : SETTINGS_LINES.autonomyOff);
      offLine.hidden = v.settings.enabled;
      grantsNow = v.grants;
      // The pairs are Settings' one kind of subject: each on its district, the standing grant locked in red.
      const targets = pairTargets(v.grants);
      screen.setTargets(targets, pairRest(targets));
    } catch {
      school.fill(null);
      autonomy.count.textContent = '';
      grants.set(null, 'The engine did not answer.');
      offLine.hidden = true;
      grantsNow = [];
      screen.setTargets([], null);
    }
    drawHead();
  });

  // ---------------------------------------------------------------- quality

  const quality = section('Quality', 'quality');
  const qRow = row(quality.sec, 'The city', 'quality-row');
  const qPicker = osRadios<Settings['quality']>('Rendering quality', QUALITIES.map(([value, name]) => ({ value, text: name })), 'high', (q) => void pickQuality(q), 'quality-picker');
  weigh(qPicker.root, 'quality');
  const qNote = el('p', 'set-state quality-note');
  qRow.side.append(qPicker.root);
  qRow.main.append(qNote, ...QUALITIES.map(([, name, what]) => whyText(`${name}: ${what}.`)));

  /** The quality as the engine last confirmed it, and how many picks are on their way. */
  let qSaved: Settings['quality'] = 'high';
  let qSending = 0;
  async function pickQuality(q: Settings['quality']): Promise<void> {
    qSending++;
    try {
      const s = await api.patchSettings({ quality: q });
      qSaved = s.quality;
      fillQualityNote(s.quality);
    } catch {
      // Refused or unanswered: the radio goes back to what the engine holds, so a second click tries again.
      qPicker.set(qSaved);
    } finally {
      qSending--;
    }
  }

  /** The city reads quality once when it opens: say what it draws at now, and offer to reopen it when that differs from the stored choice. */
  function fillQualityNote(stored: Settings['quality']): void {
    const live = opts.drawn();
    const n = qualityNote({ stored, drawn: live.quality, drop: live.drop });
    qNote.replaceChildren();
    qNote.append(document.createTextNode(n.text));
    if (n.button) qNote.append(document.createTextNode(' '), osKey(n.button, 'look', () => location.reload(), { className: 'quality-reload' }));
    if (n.line) qNote.append(el('span', 'quality-keeps', n.line));
  }

  // ---------------------------------------------------------------- kill switch

  const stop = section('Kill switch', 'stop');
  const stopRow = row(stop.sec, 'Stop everything', 'stop-row');
  const stopState = el('div', 'stop-state');
  stopState.setAttribute('aria-live', 'polite');
  stopRow.main.append(stopState, whyText(SETTINGS_LINES.killNote));
  const kill = toggle('kill', 'Stop everything', 'kill', (on) => killSync.set(on));
  const killSync = latestWins<boolean>(setStopped, (busy) => markBusy(kill.el, busy));
  stopRow.side.append(kill.el);

  function fillStop(stopped: boolean): void {
    // While a request is in flight the switch keeps showing what the user last asked for.
    kill.set(killSync.want ?? stopped);
    stopRow.row.classList.toggle('stopped', stopped);
    // Stopped is a fail readout, here and in the head (preflight F9).
    const line = readoutRow([stopped ? { v: 'stopped', k: 'the stop file is in place', tone: 'fail' } : { v: 'running', tone: 'ok' }]);
    stopState.replaceChildren(...(line ? [...line.children] : []));
    stoppedNow = stopped;
    drawHead();
    opts.onStopped(stopped);
  }

  async function setStopped(on: boolean): Promise<void> {
    try {
      fillStop((await api.stop(on)).stopped);
    } catch {
      const h = await api.health().catch(() => null);
      fillStop(h?.stopped ?? !on);
    }
  }

  // ---------------------------------------------------------------- privacy: his promises, word for word, in the open

  const privacy = section('Privacy', 'privacy', false);
  privacy.sec.classList.add('settings-privacy');
  // The signature first, so the governor and the authority column stand on the first screen (ruling, Task 11 fix
  // round 1): the governor, the authority column, then the providers and the rest in their order.
  body.append(trouble, caps.sec, autonomy.sec, providers.sec, analysis.sec, schoolSec.sec, quality.sec, stop.sec, privacy.sec);
  const DATA_PATH = '~/Library/Application Support/Palimpsest';
  for (const [label, text] of PRIVACY) {
    const p = el('p', 'set-text');
    // The data folder's path never breaks across lines.
    const [before, after] = text.split(DATA_PATH);
    p.append(before);
    if (after !== undefined) p.append(el('span', 'set-path', DATA_PATH), after);
    const r = row(privacy.sec, label);
    r.row.dataset.privacy = label;
    r.main.append(p);
  }

  // ---------------------------------------------------------------- hook

  function fillHook(installed: boolean): void {
    hookState.textContent = installed ? 'Usage hook installed' : 'Usage hook not installed';
    hookState.dataset.on = String(installed);
    install.hidden = installed;
    remove.hidden = !installed;
  }

  async function setHook(on: boolean): Promise<void> {
    hookError.hidden = true;
    const pressed = on ? install : remove;
    pressed.disabled = true;
    try {
      const r = on ? await api.installHook() : await api.uninstallHook();
      fillHook(r.hookInstalled);
      (r.hookInstalled ? remove : install).focus({ preventScroll: true });
      fillUsage(await api.usage().catch(() => null));
    } catch (err) {
      hookError.textContent = err instanceof Error ? err.message : String(err);
      hookError.hidden = false;
    } finally {
      pressed.disabled = false;
    }
  }

  // ---------------------------------------------------------------- load

  /** The settings into every control that shows them; a field he is typing in keeps his typing. */
  function fillSettings(s: Settings | null): void {
    if (!s) return fillUnavailable();
    current = s;
    fillHook(s.hookInstalled);
    for (const n of NUMBERS) capFields.get(n.key)?.setSaved(s[n.key]);
    awake.set(awakeSync.want ?? s.keepAwake);
    awake.el.hidden = false;
    auditOn.set(auditSync.want ?? s.auditOnConnect);
    auditOn.el.hidden = false;
    pricingOn.set(pricingSync.want ?? s.pricingHints === true);
    pricingOn.el.hidden = false;
    savedModel = s.auditModel;
    if (document.activeElement !== modelInput && !modelSync.busy) modelInput.value = savedModel;
    modelField.hidden = false;
    savedCredits = s.auditMaxCredits;
    if (document.activeElement !== creditsInput && !creditsSync.busy) {
      creditsInput.value = String(savedCredits);
      creditsOf.textContent = creditsText(savedCredits);
    }
    creditsField.hidden = false;
    fillApiSettings(s);
    apiControls.hidden = false;
    // A pick on its way keeps what it shows until the engine answers it (Review Focus 1).
    qSaved = s.quality;
    if (!qSending) {
      qPicker.set(s.quality);
      fillQualityNote(s.quality);
    }
    qPicker.root.hidden = false;
    capsDown.hidden = true;
    trouble.hidden = true;
    drawGovernor();
    drawHead();
  }

  async function load(): Promise<void> {
    const [s, u, h, ps, k, firms] = await Promise.all([
      api.settings().catch(() => null),
      api.usage().catch(() => null),
      api.health().catch(() => null),
      api.providers().catch(() => null),
      api.apiKeySet().catch(() => null),
      api.firms().catch(() => null),
    ]);
    fillSettings(s);
    fillUsage(u);
    fillProviders(ps, firms);
    fillKey(k ? k.set : null);
    if (h) fillStop(h.stopped);
  }

  /** Read again on an engine event and on the half-minute: the settings, the windows and the stop. Nothing is written. */
  const readLive = coalesce(async () => {
    const [s, u, h] = await Promise.all([api.settings().catch(() => null), api.usage().catch(() => null), api.health().catch(() => null)]);
    if (s) fillSettings(s);
    fillUsage(u);
    if (h) fillStop(h.stopped);
  });

  /** Settings could not be read: say so where the values would be, rather than show empty fields. */
  function fillUnavailable(): void {
    current = null;
    hookState.textContent = 'The engine did not answer.';
    hookState.dataset.on = 'false';
    install.hidden = true;
    remove.hidden = true;
    capsDown.hidden = false;
    qNote.replaceChildren(el('span', 'set-error', 'The engine did not answer.'));
    trouble.textContent = 'The engine did not answer. Settings shows nothing it could not read.';
    trouble.hidden = false;
    qPicker.root.hidden = true;
    awake.el.hidden = true;
    auditOn.el.hidden = true;
    modelField.hidden = true;
    creditsField.hidden = true;
    apiControls.hidden = true;
    for (const f of capFields.values()) f.hide();
    drawGovernor();
    drawHead();
  }

  function onEvent(e: EngineEvent): void {
    if (e.type === 'engine.stopped' || e.type === 'engine.resumed') fillStop(e.type === 'engine.stopped');
    // A grant moved from the brief or a district page, an ask, a suspension or a revert: the pairs read again.
    // ... and the school's own: a train starting or ending moves the gate, a graduate wakes MLX.
    if (/^(autonomy\.|brief\.action|decision\.resolved|settings\.|engine\.reconnected|train\.(started|ended|paused)$|graduate\.)/.test(e.type)) readSchool();
    // Today's limit set from the Brief, or the stream back after a drop: the governor reads again.
    if (/^(brief\.action|engine\.reconnected)$/.test(e.type)) readLive();
  }

  return {
    show() {
      if (screen.shown) return;
      screen.show();
      unlisten = opts.listen(onEvent);
      void load();
      readSchool();
      // The gate reads the Mac (power, idle, the hour), and the windows move: read again every half minute while Settings is open.
      gateTimer = setInterval(() => {
        readSchool();
        readLive();
      }, 30_000);
    },
    hide() {
      screen.hide();
      unlisten?.();
      unlisten = null;
      if (gateTimer) clearInterval(gateTimer);
      gateTimer = null;
      if (downloadPoll) clearTimeout(downloadPoll);
      downloadPoll = null;
    },
  };
}
