/**
 * The screens' two faces are self-hosted, credited and licensed: every woff2
 * the app ships has a CREDITS row, each new face carries its OFL beside it,
 * and os/fonts.css loads only files that exist.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FONTS = join(ROOT, 'app', 'public', 'fonts');
const CSS = join(ROOT, 'app', 'src', 'ui', 'os', 'fonts.css');

test('every bundled woff2 is credited', () => {
  const credits = readFileSync(join(ROOT, 'CREDITS.md'), 'utf8');
  const rows = credits.split('\n').filter((l) => l.startsWith('|'));
  for (const f of readdirSync(FONTS).filter((x) => x.endsWith('.woff2'))) {
    assert.ok(rows.some((r) => r.includes(`\`${f}\``)), `CREDITS.md has no row for ${f}`);
  }
});

test('the new faces carry the OFL beside them', () => {
  for (const f of ['big-shoulders-OFL.txt', 'azeret-mono-OFL.txt']) {
    const p = join(FONTS, f);
    assert.ok(existsSync(p), `${f} is missing`);
    assert.match(readFileSync(p, 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
});

test('each face is a real woff2', () => {
  for (const f of ['big-shoulders.woff2', 'azeret-mono.woff2']) {
    const p = join(FONTS, f);
    assert.ok(existsSync(p), `${f} is missing`);
    assert.equal(readFileSync(p).subarray(0, 4).toString('latin1'), 'wOF2', `${f} is not woff2`);
  }
});

test('fonts.css points only at files that exist', () => {
  assert.ok(existsSync(CSS), 'os/fonts.css is missing');
  const css = readFileSync(CSS, 'utf8');
  const urls = [...css.matchAll(/url\(\s*['"]?\/fonts\/([^'")]+)['"]?\s*\)/g)].map((m) => m[1]);
  assert.ok(urls.length > 0, 'fonts.css loads nothing');
  for (const u of urls) assert.ok(existsSync(join(FONTS, u)), `fonts.css points at a missing ${u}`);
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(faces.length, 2, 'exactly two @font-face rules');
  for (const body of faces) {
    assert.match(body, /font-weight:\s*100 900\s*;/);
    assert.match(body, /font-display:\s*swap\s*;/);
  }
});

/** style.css with its comments gone. */
const STYLE = readFileSync(join(ROOT, 'app', 'src', 'ui', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the first rule whose selector list is exactly `sel`. */
function rule(css: string, sel: string): string {
  const m = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].find((x) => x[1].trim() === sel);
  assert.ok(m, `no ${sel} rule`);
  return m[2];
}
const decl = (body: string, prop: string): string => (body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+);`)) ?? [])[1]?.trim() ?? '';

test("the sheet's variables resolve to the screens' faces", () => {
  const root = rule(STYLE, ':root');
  assert.equal(decl(root, '--serif'), 'var(--os-display)');
  assert.equal(decl(root, '--sans'), 'var(--os-mono)');
  assert.equal(decl(root, '--mono'), 'var(--os-mono)');
});

test('the window itself names neither old face', () => {
  const html = readFileSync(join(ROOT, 'app', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /IBM Plex|Newsreader/);
});

test("the city's plates keep the city's own lettering", () => {
  const root = rule(STYLE, ':root');
  assert.match(decl(root, '--city-serif'), /^'Newsreader'/);
  assert.match(decl(root, '--city-sans'), /^'IBM Plex Sans'/);
  assert.equal(decl(rule(STYLE, '.plate-name'), 'font-family'), 'var(--city-serif)');
  assert.equal(decl(rule(STYLE, '.plate-sub'), 'font-family'), 'var(--city-sans)');
});

test('every old face the app loads is one the city letters in', () => {
  const city = readdirSync(join(ROOT, 'app', 'src', 'city'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(join(ROOT, 'app', 'src', 'city', f), 'utf8'))
    .join('\n');
  const plates = `${decl(rule(STYLE, ':root'), '--city-serif')} ${decl(rule(STYLE, ':root'), '--city-sans')}`;
  const families = [...STYLE.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => (m[1].match(/font-family:\s*'([^']+)'/) ?? [])[1]);
  assert.ok(families.length > 0);
  for (const fam of families) assert.ok(city.includes(fam) || plates.includes(fam), `${fam} is loaded but the city never letters in it`);
});
