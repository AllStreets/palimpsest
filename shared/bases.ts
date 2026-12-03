/**
 * The school's base models (the breeding spec, sections 1.2 and 1.3): open
 * weights downloaded once, then changed only here. Each is pinned to the
 * exact Hugging Face repo, the commit it was read at and its licence, as
 * checked on the model card on Dec 3, 2026. A download fetches that revision
 * and no other, and the manifest written beside the weights repeats these
 * fields, so the provenance of every bred agent can be traced to them.
 *
 * Pure: no engine import, so the app and the engine read the same values.
 */

export type BaseId = 'a' | 'b' | 'c' | 'd';

/** How a family writes its tool calls, which `mlx.ts` reads back. */
export type ToolFormat = 'qwen' | 'mistral' | 'json';

export interface BaseSpec {
  id: BaseId;
  /** The model family: adapters cross only within one base, never across families. */
  family: 'qwen2.5-coder' | 'devstral' | 'seed-coder';
  /** A short name for the screens. */
  label: string;
  repo: string;
  /** The commit sha the base is pinned to. */
  revision: string | null;
  /** The upstream model it was converted from. */
  upstream: string;
  licence: 'apache-2.0' | 'mit';
  /** Billions of parameters. */
  params: number;
  /** The quantisation bits of the MLX conversion. */
  bits: 4 | 6;
  /** Size on disk in GB, as the Hub lists the files. */
  gb: number;
  /** The longest sequence it trains at: C at 4096 until a measured peak allows more. */
  maxSeq: number;
  /** Heavy: unload Ollama's models before training it (only when no local run is live). */
  heavy: boolean;
  tools: ToolFormat;
}

export const BASES: readonly BaseSpec[] = [
  {
    id: 'a',
    family: 'qwen2.5-coder',
    label: 'Qwen2.5 Coder 7B',
    repo: 'mlx-community/Qwen2.5-Coder-7B-Instruct-4bit',
    // downloaded Nov 15 before pinning, unpinned: the hub cache's refs/main read this sha, and the repo has not changed since 2024-09-18
    revision: '019cc73c45c770444708a6dd8690c66243cc5c80',
    upstream: 'Qwen/Qwen2.5-Coder-7B-Instruct',
    licence: 'apache-2.0',
    params: 7,
    bits: 4,
    gb: 4.3,
    maxSeq: 8192,
    heavy: false,
    tools: 'qwen',
  },
  {
    id: 'b',
    family: 'qwen2.5-coder',
    label: 'Qwen2.5 Coder 14B',
    repo: 'mlx-community/Qwen2.5-Coder-14B-Instruct-4bit',
    revision: '29efdbab55a161237ab1e432a3abaf6c7ae2b477',
    upstream: 'Qwen/Qwen2.5-Coder-14B-Instruct',
    licence: 'apache-2.0',
    params: 14,
    bits: 4,
    gb: 8.3,
    maxSeq: 8192,
    heavy: true,
    tools: 'qwen',
  },
  {
    id: 'c',
    family: 'devstral',
    label: 'Devstral Small 2 24B',
    repo: 'mlx-community/Devstral-Small-2-24B-Instruct-2512-4bit',
    revision: '97228558fcbdd1adefd39d515155db3a894b37f7',
    upstream: 'mistralai/Devstral-Small-2-24B-Instruct-2512',
    licence: 'apache-2.0',
    params: 24,
    bits: 4,
    gb: 15.1,
    maxSeq: 4096,
    heavy: true,
    tools: 'mistral',
  },
  {
    id: 'd',
    family: 'seed-coder',
    label: 'Seed Coder 8B',
    // mlx-community has no 4-bit conversion of the instruct model; 6-bit is its smallest
    repo: 'mlx-community/Seed-Coder-8B-Instruct-6bit',
    revision: 'ace08505476334dfd7bcace07ac61d074ad70431',
    upstream: 'ByteDance-Seed/Seed-Coder-8B-Instruct',
    licence: 'mit',
    params: 8,
    bits: 6,
    gb: 6.7,
    maxSeq: 8192,
    heavy: false,
    tools: 'json',
  },
];

export function baseSpec(id: string): BaseSpec | null {
  return BASES.find((b) => b.id === id) ?? null;
}

/** The bases a night may train, in rotation order: A first, so the line that trains tonight stays first. */
export const ROTATION: readonly BaseId[] = ['a', 'b', 'd', 'c'];
