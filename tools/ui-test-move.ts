/**
 * Moving round the city from the keyboard and by double-click (city/locomotion.ts),
 * after Chicago-Open-World: an arrow held glides the view forward and eases to a
 * stop, Shift with W glides faster, keys typed in the Cmd+K palette never move
 * the camera, a double-click on a tower travels there and frames it, one on the
 * ground travels there from no further than 700 m, and with reduced motion the
 * travel is a jump. tools/ui-test.ts runs these in the full run and alone under
 * UI_ONLY=move.
 */
import { join } from 'node:path';

import type { Page } from 'playwright';

import { layoutTower } from '../shared/tower-layout.js';
import type { District } from '../shared/types.js';

type Check = (ok: boolean, what: string) => void;

interface MoveDebug {
  view(e: number[], t: number[]): void;
  camera(): number[];
  cameraTarget(): number[];
  moving(): { keys: boolean; travel: boolean };
  project(p: number[]): number[];
  lastTravel: string | null;
}

const d = <T>(page: Page, read: (h: MoveDebug) => T): Promise<T> => page.evaluate(`(${read.toString()})(window.__palimpsest)`) as Promise<T>;
const eye = (page: Page): Promise<number[]> => d(page, (h) => h.camera());
const centre = (page: Page): Promise<number[]> => d(page, (h) => h.cameraTarget());
const dist = (a: number[], b: number[]): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

async function setView(page: Page, e: number[], t: number[]): Promise<void> {
  await page.evaluate(([a, b]) => (window as unknown as { __palimpsest: MoveDebug }).__palimpsest.view(a, b), [e, t]);
  await page.waitForTimeout(600);
}

async function within(page: Page, ms: number, ok: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await ok().catch(() => false)) return true;
    await page.waitForTimeout(60);
  }
  return false;
}

/** Back to the plain city: no sheet, no palette, no inspector, the focus on the page. */
async function plainCity(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
  await page.evaluate(() => {
    if (location.hash && location.hash !== '#/') location.hash = '#/';
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  await page.waitForTimeout(500);
}

/** Holds a key down for `ms`, then lets go and waits for the view to come to rest. */
async function hold(page: Page, key: string, ms: number, shift = false): Promise<void> {
  if (shift) await page.keyboard.down('Shift');
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
  if (shift) await page.keyboard.up('Shift');
  await within(page, 4000, async () => !(await d(page, (h) => h.moving().keys)));
}

export async function moveChecks(page: Page, check: Check, shots: string): Promise<void> {
  await plainCity(page);
  const city = (await page.evaluate(() => fetch('/api/city').then((r) => r.json()))) as District[];
  const tower = city.find((x) => x.tower.floors.length > 0) ?? city[0];
  const top = layoutTower(tower.tower).top;
  const o = tower.origin;

  // ---- the arrow keys glide the view forward, eased in and out
  await setView(page, [o.x + 500, 260, o.z + 500], [o.x, 20, o.z]);
  const e0 = await eye(page);
  const c0 = await centre(page);
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(80);
  const early = await d(page, (h) => h.moving().keys);
  await page.waitForTimeout(620);
  await page.keyboard.up('ArrowUp');
  const coasting = await d(page, (h) => h.moving().keys);
  await within(page, 4000, async () => !(await d(page, (h) => h.moving().keys)));
  const c1 = await centre(page);
  const e1 = await eye(page);
  const look = [c0[0] - e0[0], c0[2] - e0[2]];
  const went = [c1[0] - c0[0], c1[2] - c0[2]];
  const lookLen = Math.hypot(look[0], look[1]);
  const wentLen = Math.hypot(went[0], went[1]);
  const along = wentLen > 0 ? (look[0] * went[0] + look[1] * went[1]) / (lookLen * wentLen) : 0;
  check(early, 'an arrow key held moves the view at once');
  check(wentLen > 30, `holding the up arrow glides the view (${wentLen.toFixed(1)} m)`);
  check(along > 0.99, `forward is the way the eye looks (${along.toFixed(3)})`);
  check(Math.abs(dist(e1, c1) - dist(e0, c0)) < 0.5, 'the glide keeps the eye\'s distance from what it looks at');
  check(coasting, 'let go, the view glides on a moment before it stops (damping)');

  // ---- Shift with W is faster than W alone
  await setView(page, [o.x + 500, 260, o.z + 500], [o.x, 20, o.z]);
  let a = await centre(page);
  await hold(page, 'KeyW', 500);
  const plain = dist(await centre(page), a);
  await setView(page, [o.x + 500, 260, o.z + 500], [o.x, 20, o.z]);
  a = await centre(page);
  await hold(page, 'KeyW', 500, true);
  const fast = dist(await centre(page), a);
  check(fast > plain * 1.8, `Shift with W glides faster (${plain.toFixed(0)} m, then ${fast.toFixed(0)} m)`);

  // ---- typed in the palette, the keys stay the palette's
  await setView(page, [o.x + 500, 260, o.z + 500], [o.x, 20, o.z]);
  const before = await eye(page);
  await page.keyboard.press('Meta+k');
  const opened = await within(page, 2000, () => page.evaluate(() => !document.querySelector<HTMLElement>('.palette')!.hidden));
  check(opened, 'Cmd+K opens the palette over the city');
  await page.keyboard.type('wasd harbor');
  for (const k of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'Minus']) await page.keyboard.press(k);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(400);
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(400);
  const after = await eye(page);
  check(dist(before, after) < 0.01, `typing in the palette leaves the camera where it was (moved ${dist(before, after).toFixed(3)} m)`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // ---- a double-click on a tower travels there and frames it
  await plainCity(page);
  await setView(page, [o.x + 900, 420, o.z + 900], [o.x, 20, o.z]);
  const aim = [o.x, Math.min(top * 0.4, 40), o.z];
  const ndc = await page.evaluate((p) => (window as unknown as { __palimpsest: MoveDebug }).__palimpsest.project(p), aim);
  const vp = page.viewportSize()!;
  const px = ((ndc[0] + 1) / 2) * vp.width;
  const py = ((1 - ndc[1]) / 2) * vp.height;
  await page.evaluate(() => {
    (window as unknown as { __palimpsest: MoveDebug }).__palimpsest.lastTravel = null;
  });
  const from = await eye(page);
  await page.mouse.dblclick(px, py);
  await page.waitForTimeout(250);
  const mid = await d(page, (h) => h.moving().travel);
  check(mid, 'a double-click on a tower starts a travel, not a jump');
  await within(page, 6000, async () => !(await d(page, (h) => h.moving().travel)));
  const landed = await eye(page);
  const framed = Math.max(160, top * 2.3);
  const centreOf = [o.x, top / 2, o.z];
  check((await d(page, (h) => h.lastTravel)) === 'tower', `the double-click landed on the tower (${await d(page, (h) => h.lastTravel)})`);
  check(dist(landed, from) > 200, `the camera travelled (${dist(landed, from).toFixed(0)} m)`);
  check(Math.hypot(landed[0] - o.x, landed[2] - o.z) < framed + 30, `and ends near the tower (${Math.hypot(landed[0] - o.x, landed[2] - o.z).toFixed(0)} m from its root, framed at ${framed.toFixed(0)})`);
  check(dist(await centre(page), centreOf) < top / 2 + 30, 'looking at the tower');
  await page.screenshot({ path: join(shots, 'move-doubleclick-tower.png') });

  // ---- a double-click on the ground travels there, no further out than 700 m
  await plainCity(page);
  await setView(page, [o.x - 1200, 1400, o.z + 1700], [o.x - 300, 0, o.z + 300]);
  await page.evaluate(() => {
    (window as unknown as { __palimpsest: MoveDebug }).__palimpsest.lastTravel = null;
  });
  await page.mouse.dblclick(vp.width / 2, vp.height * 0.6);
  await within(page, 300, async () => (await d(page, (h) => h.lastTravel)) !== null);
  await within(page, 6000, async () => !(await d(page, (h) => h.moving().travel)));
  const kind = await d(page, (h) => h.lastTravel);
  const groundEye = await eye(page);
  const groundAt = await centre(page);
  check(kind !== null, `a double-click on the city travels (${kind})`);
  if (kind === 'ground') check(dist(groundEye, groundAt) <= 701, `the ground is framed from no further than 700 m (${dist(groundEye, groundAt).toFixed(0)} m)`);

  // ---- with reduced motion the travel is a jump
  await plainCity(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setView(page, [o.x + 900, 420, o.z + 900], [o.x, 20, o.z]);
  await page.mouse.dblclick(px, py);
  await page.waitForTimeout(120);
  const jumped = await eye(page);
  check(!(await d(page, (h) => h.moving().travel)) && Math.hypot(jumped[0] - o.x, jumped[2] - o.z) < framed + 30, 'with reduced motion a double-click goes there at once');
  await page.emulateMedia({ reducedMotion: null });
  await plainCity(page);
}
