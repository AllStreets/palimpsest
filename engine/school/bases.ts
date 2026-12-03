/**
 * The school's bases on disk (the breeding spec, 1.2 and 1.3): where each
 * lives, its download on his click, and the manifest written beside its
 * weights once the download is whole.
 *
 * Base A stays where it always lived (`loraBaseDir()`, `school/lora/base`),
 * so tonight's train of it is untouched. The others live beside it in
 * `school/lora/bases/<id>`. Each comes down through the same fenced
 * `download_base` as A (`fetchModel`): its own trainer profile, a
 * per-download egress proxy for the Hugging Face hosts alone, never his
 * login, and at the revision `shared/bases.ts` pins, never a moving branch.
 *
 * The manifest (`manifest.json`) records the repo, revision, upstream,
 * licence, parameters and bits, each file's size and sha256, and the
 * tokenizer's hash, so a genome's `base` can be pinned to it. It is written
 * last; a base is on disk only when it and `config.json` are both there.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BASES, baseSpec, type BaseId, type BaseSpec } from '../../shared/bases.js';
import { paths } from '../home.js';
import { query, record } from '../ledger.js';
import { fetchModel, loraBaseDir, type DownloadResult } from './lora.js';

export interface BaseManifest {
  id: BaseId;
  family: BaseSpec['family'];
  repo: string;
  /** The commit downloaded. */
  revision: string | null;
  upstream: string;
  licence: BaseSpec['licence'];
  params: number;
  bits: number;
  /** sha256 of tokenizer.json (or tekken.json when there is none). */
  tokenizerHash: string | null;
  files: Array<{ name: string; bytes: number; sha256: string }>;
  /** When the manifest was written. */
  at: string;
}

export const MANIFEST = 'manifest.json';

/** Where base `id` lives on disk. */
export function baseDir(id: BaseId): string {
  return id === 'a' ? loraBaseDir() : join(paths().school, 'lora', 'bases', id);
}

/** The manifest of base `id`, or null when there is none (or it cannot be read). */
export function readManifest(id: BaseId): BaseManifest | null {
  try {
    const m = JSON.parse(readFileSync(join(baseDir(id), MANIFEST), 'utf8')) as BaseManifest;
    return m && m.id === id && typeof m.repo === 'string' ? m : null;
  } catch {
    return null;
  }
}

/** Whether base `id` is whole on disk: its config and its manifest. */
export function baseOnDisk(id: BaseId): boolean {
  return existsSync(join(baseDir(id), 'config.json')) && readManifest(id) !== null;
}

/** A file's sha256, read as a stream so hashing a 15 GB base never holds the engine's event loop. */
async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path, { highWaterMark: 8 * 1024 * 1024 })) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Writes base `id`'s manifest from the files in its folder (regular files only, never a link or a dot file). */
export async function writeManifest(id: BaseId, now: number = Date.now()): Promise<BaseManifest> {
  const spec = baseSpec(id);
  if (!spec) throw new Error(`no base ${id}`);
  const dir = baseDir(id);
  const files: BaseManifest['files'] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || name === MANIFEST || name === `${MANIFEST}.tmp`) continue;
    const st = lstatSync(join(dir, name));
    if (!st.isFile()) continue;
    files.push({ name, bytes: st.size, sha256: await sha256File(join(dir, name)) });
  }
  const tok = files.find((f) => f.name === 'tokenizer.json') ?? files.find((f) => f.name === 'tekken.json') ?? null;
  const manifest: BaseManifest = {
    id,
    family: spec.family,
    repo: spec.repo,
    revision: spec.revision,
    upstream: spec.upstream,
    licence: spec.licence,
    params: spec.params,
    bits: spec.bits,
    tokenizerHash: tok?.sha256 ?? null,
    files,
    at: new Date(now).toISOString(),
  };
  const tmp = join(dir, `${MANIFEST}.tmp`);
  writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  renameSync(tmp, join(dir, MANIFEST));
  return manifest;
}

/** The download before the next: each waits for the one before it to end. */
let lane: Promise<void> = Promise.resolve();
const downloads = new Map<BaseId, { promise: Promise<DownloadResult>; kill: (() => void) | null }>();

/** Stops every base download in progress (the engine stopping); each resumes from its partial files at the next click. */
export function stopBaseDownloads(): void {
  for (const d of downloads.values()) d.kill?.();
}

/** Whether base `id` is downloading now. */
export function baseDownloading(id: BaseId): boolean {
  return downloads.has(id);
}

/**
 * Downloads base `id` (not A, whose click is `downloadBase`) at its pinned
 * revision, on his click only, then writes its manifest and records
 * `base.downloaded`. A second click while it runs waits on the same download.
 */
export function downloadBaseOf(id: BaseId, o: { record?: boolean } = {}): Promise<DownloadResult> {
  const spec = baseSpec(id);
  if (!spec || id === 'a') return Promise.resolve({ status: 'failed', reason: `no base to download as ${id}` });
  if (baseOnDisk(id)) return Promise.resolve({ status: 'ready', reason: null });
  const running = downloads.get(id);
  if (running) return running.promise;
  let stopped = false;
  const entry: { promise: Promise<DownloadResult>; kill: (() => void) | null } = {
    promise: Promise.resolve({ status: 'failed', reason: null }),
    kill: () => {
      stopped = true;
    },
  };
  // One download at a time: each writes the same download profile (`trainer-download.sb`) with its own proxy port,
  // so a second started beside the first could launch on the first's port and be refused (Dec 3, base C).
  const turn = lane;
  entry.promise = (async (): Promise<DownloadResult> => {
    await turn;
    if (stopped) return { status: 'failed', reason: 'The download was stopped before it began' };
    const dir = baseDir(id);
    mkdirSync(dir, { recursive: true });
    const got = await fetchModel({ repo: spec.repo, revision: spec.revision, dir }, (kill) => {
      entry.kill = kill;
    });
    if (got.status !== 'ready') return got;
    await writeManifest(id);
    if (o.record !== false) recordBases();
    return got;
  })().finally(() => {
    if (downloads.get(id) === entry) downloads.delete(id);
  });
  lane = entry.promise.then(
    () => undefined,
    () => undefined,
  );
  downloads.set(id, entry);
  return entry.promise;
}

/**
 * Records `base.downloaded` once for each base whose manifest is on disk and
 * not yet in the ledger (a base fetched by the download tool while the engine
 * ran is recorded at the engine's next school tick). Returns the bases recorded.
 */
export function recordBases(): BaseId[] {
  const seen = new Set(query({ kind: 'base.downloaded' }).map((e) => (e.data as { base?: string }).base));
  const out: BaseId[] = [];
  for (const b of BASES) {
    if (b.id === 'a' || seen.has(b.id)) continue;
    const m = readManifest(b.id);
    if (!m || !existsSync(join(baseDir(b.id), 'config.json'))) continue;
    record('base.downloaded', { base: b.id, repo: m.repo, revision: m.revision, licence: m.licence, bytes: m.files.reduce((s, f) => s + f.bytes, 0), tokenizerHash: m.tokenizerHash });
    out.push(b.id);
  }
  return out;
}

/** Every base, as the school view shows it: on disk or not, downloading, and its manifest's pins. */
export function basesView(): Array<{ id: BaseId; label: string; family: string; repo: string; revision: string | null; licence: string; params: number; bits: number; gb: number; maxSeq: number; onDisk: boolean; downloading: boolean }> {
  return BASES.map((b) => {
    const m = readManifest(b.id);
    const onDisk = b.id === 'a' ? existsSync(join(baseDir('a'), 'config.json')) : baseOnDisk(b.id);
    return { id: b.id, label: b.label, family: b.family, repo: b.repo, revision: m?.revision ?? b.revision, licence: b.licence, params: b.params, bits: b.bits, gb: b.gb, maxSeq: b.maxSeq, onDisk, downloading: downloads.has(b.id) };
  });
}
