/**
 * Settings' School section (Phase 4 Task 32): the school's switch, its
 * hours, the idle wait, Low Power, the gate as it reads now with "Train
 * now", what it may spend on Claude each day, the designer's model, his
 * commits and his taste, the base model's download and the trainer.
 *
 * Every field is sent as typed through `PATCH /api/settings { school }` and
 * checked there (engine/school/api.ts): a refusal stands under the field in
 * the engine's own sentence, and nothing refused is kept. The base model
 * comes down only through `POST /api/school/download-base`, on his click.
 *
 * On the screens' layer since stage 5 Task 11: each switch an osSwitch, each
 * field an osField, each button an osKey, at Task 10's weights
 * (settings-words SETTINGS_WEIGHT; the six settings that are neither the
 * switch nor the credits share `schoolOther`). Every sentence that says what
 * a row does waits behind the section's Why (`.set-why`); the gate, the
 * refusals and the states stand in the open.
 */
import type { SchoolSettings } from '../../../shared/types';
import { api, ApiError, type SchoolView } from '../api';
import { cleanText } from './board';
import { el, markBusy, type Switch } from './controls';
import { osField, osKey, osSwitch } from './os/control';
import { refusal } from './pages';
import { SCHOOL_LINES, SETTINGS_WEIGHT, type SettingsControl } from './settings-words';
import { baseButton, dailyCreditsText, downloadLine, gateLine, lowPowerNote, trainerLine, trainNowHeld, untilLine } from './school-words';

type Row = { row: HTMLElement; main: HTMLElement; side: HTMLElement };
type SchoolPatch = Partial<Pick<SchoolSettings, 'enabled' | 'window' | 'idleMinutes' | 'allowLowPower' | 'claudeCreditsPerDay' | 'designer' | 'understudy' | 'commitsAsWork'>>;

export interface SchoolSettingsBlock {
  /** Fills every row from the school's view, or says the engine did not answer. */
  fill(v: SchoolView | null): void;
  /** True while the base model is coming down, so the page reads the school again soon. */
  readonly downloading: boolean;
}

/** The engine's sentence from a refused call, as it wrote it. */
const said = (err: unknown): string => (err instanceof ApiError || err instanceof Error ? err.message : String(err));

/** Marks a control with its name in Task 10's table and the weight the table gives it. */
function weigh<E extends HTMLElement>(node: E, control: SettingsControl): E {
  node.dataset.setting = control;
  node.dataset.weight = SETTINGS_WEIGHT[control];
  return node;
}

/** Sets a key's words, leaving its reticle and seal in place. */
export function relabel(key: HTMLElement, text: string): void {
  const label = key.querySelector('.os-key-label');
  if (label) label.textContent = text;
  else key.textContent = text;
}

/** A sentence that waits behind its section's Why. */
const whyText = (text: string, cls = ''): HTMLElement => el('p', `set-why${cls ? ` ${cls}` : ''}`, text);

/** "1:00" as "01:00", so a time typed without its leading zero reaches the engine as it reads times. */
const padTime = (s: string): string => (/^\d:\d\d$/.test(s.trim()) ? `0${s.trim()}` : s.trim());

export function schoolSettings(sec: HTMLElement, aside: HTMLElement, row: (label: string, sub?: string) => Row, changed: () => void): SchoolSettingsBlock {
  let view: SchoolView | null = null;
  let saved: SchoolSettings | null = null;

  /** Sends one part of the school's settings; the engine's answer is kept, or its refusal shown under `why`. */
  async function send(part: SchoolPatch, why: HTMLElement, field?: HTMLElement): Promise<boolean> {
    try {
      const s = await api.patchSettings({ school: part });
      saved = s.school;
      why.hidden = true;
      why.textContent = '';
      field?.removeAttribute('aria-invalid');
      return true;
    } catch (err) {
      why.textContent = said(err);
      why.hidden = false;
      field?.setAttribute('aria-invalid', 'true');
      return false;
    } finally {
      changed();
    }
  }

  const whyLine = (cls: string): HTMLElement => {
    const p = el('p', `set-error ${cls}`);
    p.id = cls;
    p.setAttribute('role', 'alert');
    p.hidden = true;
    return p;
  };

  /** A switch row: the label on the left, the switch on the right, what it does behind Why. */
  function switchRow(key: 'enabled' | 'allowLowPower' | 'commitsAsWork' | 'understudy', label: string, text: string | null, cls: string): { sw: Switch; main: HTMLElement; note: HTMLElement } {
    const r = row(label);
    r.row.classList.add('set-school', cls);
    const why = whyLine(`${cls}-why`);
    const sw = osSwitch(cls, label, SETTINGS_WEIGHT[key === 'enabled' ? 'schoolEnabled' : 'schoolOther'], (on) => {
      sw.set(on);
      markBusy(sw.el, true);
      void send({ [key]: on }, why).then((ok) => {
        markBusy(sw.el, false);
        if (!ok && saved) sw.set(saved[key]);
      });
    });
    sw.el.dataset.setting = key === 'enabled' ? 'schoolEnabled' : 'schoolOther';
    // A state of the Mac's, said where it holds (Low Power now): in the open, beside the switch.
    const note = el('p', 'set-state');
    if (text) r.main.append(whyText(text));
    r.main.append(note, why);
    r.side.append(sw.el);
    sw.el.hidden = true;
    return { sw, main: r.main, note };
  }

  /** A typed field in a readout well, as Caps and Analysis set theirs: sent on Enter or on leaving it, Escape puts it back. */
  function field(cls: string, aria: string, label: string, control: SettingsControl, o: { maxLength: number; numeric?: boolean; left?: boolean }): { wrap: HTMLElement; input: HTMLInputElement } {
    const input = el('input', `school-cap ${cls}`);
    input.type = 'text';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.maxLength = o.maxLength;
    if (o.numeric) input.inputMode = 'numeric';
    if (o.left) input.classList.add('is-left');
    input.setAttribute('aria-label', aria);
    weigh(input, control);
    const wrap = osField(input, label);
    wrap.classList.add('school-field', `${cls}-field`);
    return { wrap, input };
  }

  /** Wires a field: `value()` is what it would send; `back()` puts the saved value back. */
  function wire(inputs: HTMLInputElement[], why: HTMLElement, o: { part(): SchoolPatch | null; same(): boolean; back(): void }): void {
    let refusedAs: string | null = null;
    const key = () => inputs.map((i) => i.value.trim()).join(' ');
    const commit = (): void => {
      if (o.same()) {
        why.hidden = true;
        for (const i of inputs) i.removeAttribute('aria-invalid');
        return;
      }
      // The same refused value is not sent again until he changes it.
      if (refusedAs === key()) return;
      const part = o.part();
      if (!part) return;
      const sent = key();
      void send(part, why, inputs[0]).then((ok) => {
        refusedAs = ok ? null : sent;
        for (const i of inputs) {
          if (ok) i.removeAttribute('aria-invalid');
          else i.setAttribute('aria-invalid', 'true');
        }
        if (ok) o.back();
      });
    };
    for (const input of inputs) {
      input.setAttribute('aria-describedby', why.id);
      input.addEventListener('input', () => {
        refusedAs = null;
        input.removeAttribute('aria-invalid');
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          o.back();
          why.hidden = true;
          refusedAs = null;
          for (const i of inputs) i.removeAttribute('aria-invalid');
          input.blur();
        }
      });
      input.addEventListener('blur', () => {
        // Moving from one end of the window to the other is not leaving the field.
        requestAnimationFrame(() => {
          if (!inputs.includes(document.activeElement as HTMLInputElement)) commit();
        });
      });
    }
  }

  // ---------------------------------------------------------------- the switch

  const run = switchRow('enabled', SCHOOL_LINES.run, SCHOOL_LINES.runText, 'school-on');

  // ---------------------------------------------------------------- the window and the idle wait

  const winRow = row(SCHOOL_LINES.window);
  winRow.row.classList.add('set-school', 'school-window-row');
  const from = field('school-from', 'Training window from, as HH:MM', 'from', 'schoolOther', { maxLength: 5 });
  const to = field('school-to', 'Training window to, as HH:MM', 'to', 'schoolOther', { maxLength: 5 });
  const winWhy = whyLine('school-window-why');
  const winLine = el('div', 'school-window');
  winLine.append(from.wrap, to.wrap);
  winRow.side.append(winLine);
  winRow.main.append(whyText(SCHOOL_LINES.windowOf), winWhy);
  wire([from.input, to.input], winWhy, {
    part: () => ({ window: { from: padTime(from.input.value), to: padTime(to.input.value) } }),
    same: () => !!saved && padTime(from.input.value) === saved.window.from && padTime(to.input.value) === saved.window.to,
    back: () => {
      if (!saved) return;
      from.input.value = saved.window.from;
      to.input.value = saved.window.to;
    },
  });

  const idleRow = row(SCHOOL_LINES.idle);
  idleRow.row.classList.add('set-school', 'school-idle-row');
  const idle = field('school-idle', 'Idle minutes before heavy training, 5 to 120', 'minutes', 'schoolOther', { maxLength: 3, numeric: true });
  const idleWhy = whyLine('school-idle-why');
  idleRow.side.append(idle.wrap);
  idleRow.main.append(whyText(SCHOOL_LINES.idleOf), idleWhy);
  wire([idle.input], idleWhy, {
    part: () => {
      const raw = idle.input.value.trim();
      // Sent as he typed it: a whole number goes as a number, anything else as he wrote it, for the engine to answer.
      return { idleMinutes: (/^\d+$/.test(raw) ? Number(raw) : raw) as number };
    },
    same: () => !!saved && idle.input.value.trim() === String(saved.idleMinutes),
    back: () => {
      if (saved) idle.input.value = String(saved.idleMinutes);
    },
  });

  // ---------------------------------------------------------------- Low Power

  const low = switchRow('allowLowPower', SCHOOL_LINES.lowPower, null, 'school-lowpower');

  // ---------------------------------------------------------------- the gate and Train now

  const nowRow = row(SCHOOL_LINES.now);
  nowRow.row.classList.add('set-school', 'school-now-row');
  const gateP = el('p', 'set-state school-gate');
  gateP.setAttribute('aria-live', 'polite');
  const heldP = el('p', 'set-state school-held');
  heldP.id = 'school-held';
  const nowNote = whyText(SCHOOL_LINES.nowNote);
  const nowWhy = whyLine('school-now-why');
  nowRow.main.append(gateP, heldP, nowNote, nowWhy);
  const trainNow = weigh(osKey(SCHOOL_LINES.now, SETTINGS_WEIGHT.trainNow, () => void pressTrainNow(), { className: 'school-train-now' }), 'trainNow');
  const until = el('span', 'school-until os-figs');
  const stopNow = weigh(osKey('Stop', SETTINGS_WEIGHT.stopTraining, () => void pressStop(), { className: 'school-stop' }), 'stopTraining');
  const nowSide = el('div', 'school-now-side');
  nowSide.append(trainNow, until, stopNow);
  nowRow.side.append(nowSide);
  trainNow.hidden = true;
  until.hidden = true;
  stopNow.hidden = true;
  let pressing = false;

  async function pressTrainNow(): Promise<void> {
    if (pressing || trainNow.getAttribute('aria-disabled') === 'true') return;
    pressing = true;
    markBusy(trainNow, true);
    nowWhy.hidden = true;
    try {
      await api.trainNow();
    } catch (err) {
      nowWhy.textContent = refusal(SCHOOL_LINES.now, err);
      nowWhy.hidden = false;
    } finally {
      pressing = false;
      markBusy(trainNow, false);
      changed();
    }
  }

  async function pressStop(): Promise<void> {
    if (pressing) return;
    pressing = true;
    nowWhy.hidden = true;
    try {
      await api.stopTrainNow();
    } catch (err) {
      nowWhy.textContent = refusal('Stop', err);
      nowWhy.hidden = false;
    } finally {
      pressing = false;
      changed();
    }
  }

  // ---------------------------------------------------------------- Claude, the designer

  const creditsRow = row(SCHOOL_LINES.credits);
  creditsRow.row.classList.add('set-school', 'school-credits-row');
  const credits = field('school-credits', 'Credits the Institute may spend on Claude each day, 0 to 100', 'credits a day', 'schoolCredits', { maxLength: 3, numeric: true });
  const creditsOf = el('span', 'set-state school-credits-of os-figs');
  const creditsWhy = whyLine('school-credits-why');
  creditsRow.side.append(credits.wrap);
  creditsRow.main.append(creditsOf, whyText(SCHOOL_LINES.creditsNote), creditsWhy);
  wire([credits.input], creditsWhy, {
    part: () => {
      const raw = credits.input.value.trim();
      return { claudeCreditsPerDay: (/^\d+$/.test(raw) ? Number(raw) : raw) as number };
    },
    same: () => !!saved && credits.input.value.trim() === String(saved.claudeCreditsPerDay),
    back: () => {
      if (!saved) return;
      credits.input.value = String(saved.claudeCreditsPerDay);
      creditsOf.textContent = dailyCreditsText(saved.claudeCreditsPerDay);
    },
  });

  const designRow = row(SCHOOL_LINES.designer);
  designRow.row.classList.add('set-school', 'school-designer-row');
  const designer = field('school-designer', 'Model that designs agents: ollama:name or claude:name', 'model', 'schoolOther', { maxLength: 130, left: true });
  const designWhy = whyLine('school-designer-why');
  designRow.side.append(designer.wrap);
  designRow.main.append(whyText(SCHOOL_LINES.designerNote), designWhy);
  wire([designer.input], designWhy, {
    part: () => ({ designer: designer.input.value.trim() as SchoolSettings['designer'] }),
    same: () => !!saved && designer.input.value.trim() === saved.designer,
    back: () => {
      if (saved) designer.input.value = saved.designer;
    },
  });

  // ---------------------------------------------------------------- his commits, his taste

  const commits = switchRow('commitsAsWork', SCHOOL_LINES.commits, SCHOOL_LINES.commitsText, 'school-commits');
  const taste = switchRow('understudy', SCHOOL_LINES.taste, SCHOOL_LINES.tasteText, 'school-understudy');

  // ---------------------------------------------------------------- the base model and the trainer

  const baseRow = row(SCHOOL_LINES.base);
  baseRow.row.classList.add('set-school', 'school-base-row');
  const baseState = el('p', 'set-state school-base-state');
  baseState.setAttribute('aria-live', 'polite');
  const baseWhy = whyLine('school-base-why');
  baseRow.main.append(baseState, whyText(SCHOOL_LINES.baseNote), baseWhy);
  const download = weigh(osKey('Download, about 4.3 GB', SETTINGS_WEIGHT.downloadBase, () => void pressDownload(), { className: 'school-download' }), 'downloadBase');
  const ready = el('span', 'school-ready os-figs', 'Ready');
  baseRow.side.append(download, ready);
  download.hidden = true;
  ready.hidden = true;
  let asking = false;

  async function pressDownload(): Promise<void> {
    if (asking || download.getAttribute('aria-disabled') === 'true') return;
    asking = true;
    baseWhy.hidden = true;
    markBusy(download, true);
    try {
      await api.downloadBase();
    } catch (err) {
      baseWhy.textContent = refusal('The download', err);
      baseWhy.hidden = false;
    } finally {
      asking = false;
      markBusy(download, false);
      changed();
    }
  }

  // A trained adapter whose sealed race stopped too often waits for his ask (Dec 4): the reason, and the key that asks.
  const raceRow = row('Sealed race');
  raceRow.row.classList.add('set-school', 'school-race-row');
  const raceState = el('p', 'set-state school-race-state');
  raceState.setAttribute('aria-live', 'polite');
  const raceWhy = whyLine('school-race-why');
  raceRow.main.append(raceState, raceWhy);
  const raceKey = osKey('Race it again', SETTINGS_WEIGHT.downloadBase, () => void pressRace(), { className: 'school-race' });
  raceRow.side.append(raceKey);
  raceRow.row.hidden = true;
  let racing = false;

  async function pressRace(): Promise<void> {
    const waiting = view?.lora.held;
    if (racing || !waiting) return;
    racing = true;
    raceWhy.hidden = true;
    markBusy(raceKey, true);
    try {
      await api.raceAgain(waiting.loraId);
      raceState.textContent = 'Asked. It races at the next night window.';
    } catch (err) {
      raceWhy.textContent = refusal('The ask', err);
      raceWhy.hidden = false;
    } finally {
      racing = false;
      markBusy(raceKey, false);
      changed();
    }
  }

  const trainerRow = row(SCHOOL_LINES.trainer);
  trainerRow.row.classList.add('set-school', 'school-trainer-row');
  const trainerP = el('p', 'set-state school-trainer');
  trainerRow.main.append(trainerP, whyText(SCHOOL_LINES.trainerNote));

  sec.append(whyText(SCHOOL_LINES.foot, 'set-foot'));

  // ---------------------------------------------------------------- fill

  const typing = (i: HTMLInputElement): boolean => document.activeElement === i || i.getAttribute('aria-invalid') === 'true';

  function fill(v: SchoolView | null): void {
    view = v;
    if (!v) {
      aside.textContent = '';
      gateP.textContent = 'The engine did not answer.';
      for (const s of [run, low, commits, taste]) s.sw.el.hidden = true;
      for (const f of [from, to, idle, credits, designer]) f.wrap.hidden = true;
      trainNow.hidden = true;
      until.hidden = true;
      stopNow.hidden = true;
      download.hidden = true;
      ready.hidden = true;
      baseState.textContent = '';
      trainerP.textContent = '';
      return;
    }
    const s = v.settings;
    saved = s;
    aside.textContent = s.enabled ? 'on' : 'off';
    for (const [w, k] of [[run, 'enabled'], [low, 'allowLowPower'], [commits, 'commitsAsWork'], [taste, 'understudy']] as const) {
      if (w.sw.el.getAttribute('aria-busy') !== 'true') w.sw.set(s[k]);
      w.sw.el.hidden = false;
    }
    if (!typing(from.input) && !typing(to.input)) {
      from.input.value = s.window.from;
      to.input.value = s.window.to;
    }
    if (!typing(idle.input)) idle.input.value = String(s.idleMinutes);
    if (!typing(credits.input)) {
      credits.input.value = String(s.claudeCreditsPerDay);
      creditsOf.textContent = dailyCreditsText(s.claudeCreditsPerDay);
    }
    if (!typing(designer.input)) designer.input.value = s.designer;
    for (const f of [from, to, idle, credits, designer]) f.wrap.hidden = false;

    const g = v.gate.heavy;
    const lp = lowPowerNote(g);
    low.note.textContent = lp ?? SCHOOL_LINES.lowPowerOff;
    // Low Power now is a state of the Mac's, in the open; the default is a sentence, behind Why.
    low.note.className = lp !== null ? 'set-state school-lowpower-now' : 'set-why';

    gateP.textContent = gateLine(g, s.window);
    const live = g.trainNowUntil;
    const held = trainNowHeld(g);
    if (live) {
      trainNow.hidden = true;
      until.hidden = false;
      until.textContent = untilLine(live);
      stopNow.hidden = false;
      heldP.hidden = true;
    } else {
      trainNow.hidden = false;
      until.hidden = true;
      stopNow.hidden = true;
      if (held) {
        trainNow.setAttribute('aria-disabled', 'true');
        trainNow.setAttribute('aria-describedby', heldP.id);
        heldP.textContent = `Train now waits: ${held}.`;
        heldP.hidden = false;
      } else {
        trainNow.removeAttribute('aria-disabled');
        trainNow.removeAttribute('aria-describedby');
        heldP.hidden = true;
      }
    }

    const b = baseButton(v.lora);
    // The model's name never breaks at its hyphens.
    baseState.textContent = downloadLine(v.lora, cleanText(s.baseModel, 80).replace(/-/g, '\u2011'));
    download.hidden = b.state === 'ready';
    ready.hidden = b.state !== 'ready';
    relabel(download, b.label);
    if (b.state === 'running') download.setAttribute('aria-disabled', 'true');
    else download.removeAttribute('aria-disabled');
    download.dataset.state = b.state;
    trainerP.textContent = trainerLine(v.trainer);
    const asked = v.lora.held;
    raceRow.row.hidden = !asked;
    if (asked) raceState.textContent = `${cleanText(asked.loraId, 40)}: ${cleanText(asked.reason, 300)}.`;
  }

  return {
    fill,
    get downloading() {
      return !!view?.lora.download?.running;
    },
  };
}
