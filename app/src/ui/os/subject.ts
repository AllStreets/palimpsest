/**
 * What a pin stands on (stage 4 Task 1): a repo's district, one floor of it, a firm's tower or an agent's, or one
 * of the campus's three buildings (stage 5 Task 1), named by a key the pins carry and the city frames. A key that
 * does not parse names nothing, so it gets no pin.
 */

/** The campus's buildings a pin can stand on: the library, the observatory under its dome, the clock tower. */
export type CampusPart = 'library' | 'dome' | 'clock';
const CAMPUS_PARTS: readonly CampusPart[] = ['library', 'dome', 'clock'];
const isCampusPart = (s: string): s is CampusPart => (CAMPUS_PARTS as readonly string[]).includes(s);

export type Subject =
  | { kind: 'repo'; repo: string }
  | { kind: 'floor'; repo: string; floorId: string }
  | { kind: 'firm'; firmId: string }
  | { kind: 'agent'; agentId: string }
  | { kind: 'campus'; part: CampusPart };

/** The subject's key: 'repo:a/b', 'floor:a/b#f-12', 'firm:quickset', 'agent:ola-bergstrom' or 'campus:dome'. */
export function subjectKey(s: Subject): string {
  switch (s.kind) {
    case 'repo':
      return `repo:${s.repo}`;
    case 'floor':
      return `floor:${s.repo}#${s.floorId}`;
    case 'firm':
      return `firm:${s.firmId}`;
    case 'agent':
      return `agent:${s.agentId}`;
    case 'campus':
      return `campus:${s.part}`;
  }
}

/**
 * The subject a key names, or null for anything malformed: an unknown kind, an empty name, a floor key with no
 * repo or no floor around its first '#', or a campus key that names none of its three buildings. The floor's id is everything after that '#', so the city's own ids, which
 * carry their repo and a '#' of their own, round-trip (stage 4 Task 6 found every real floor key refused before).
 */
export function parseSubject(key: string): Subject | null {
  const colon = key.indexOf(':');
  if (colon < 0) return null;
  const kind = key.slice(0, colon);
  const rest = key.slice(colon + 1);
  if (!rest) return null;
  switch (kind) {
    case 'repo':
      return { kind, repo: rest };
    case 'floor': {
      // The repo ends at the first '#': a GitHub owner or name never holds one, and the city's own floor ids do
      // ('hoshi/kumo#job-…', 'acme/widgets#founding'), so everything after it is the floor's id, whole.
      const at = rest.indexOf('#');
      if (at <= 0 || at === rest.length - 1) return null;
      return { kind, repo: rest.slice(0, at), floorId: rest.slice(at + 1) };
    }
    case 'firm':
      return { kind, firmId: rest };
    case 'agent':
      return { kind, agentId: rest };
    case 'campus':
      return isCampusPart(rest) ? { kind, part: rest } : null;
    default:
      return null;
  }
}
