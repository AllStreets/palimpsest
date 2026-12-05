import './kit-setup.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as quarterModule from '../app/src/city/quarters.js';

import * as THREE from 'three';

import { batchPieces, drawnMeshes } from '../app/src/city/batch.js';
import { ambientCap, COURT_APRON } from '../app/src/city/collar.js';
import { standingLots } from '../app/src/city/lots.js';
import { occupancy, plazasOf } from '../app/src/city/occupancy.js';
import { readFileSync } from 'node:fs';
import { lightsOutAt, quarterZones } from '../app/src/city/lightsout.js';
import * as lightsoutModule from '../app/src/city/lightsout.js';
import { agentLook, DARKEN_S, DORMANT_LIT, LANTERN_GLASS, LANTERN_TOP, quarterBuildKey, quarterCenterpiece, quarterLooks, quarterShow, QUARTER_OFFSETS, RECLAD } from '../app/src/city/quarters.js';
import { AGENT_FLOOR_WIDTH } from '../app/src/city/tower/build.js';
import type { TowerMaterials } from '../app/src/city/tower/kit.js';
import { type Look, lookKey } from '../app/src/city/tower/variants.js';
import { DISTRICT_PITCH, districtOrigin, QUARTER_COURT } from '../shared/district-layout.js';
import { agentRootHeight, layoutTower, ROOT_HEIGHT } from '../shared/tower-layout.js';
import type { Era, Floor, Quarter, RootStyle, Silhouette, TowerSpec } from '../shared/types.js';

/** Plain materials, one per key, named by key, so the quarter builds in Node. */
function plainMaterials(): TowerMaterials {
  const made = new Map<string | symbol, THREE.Material>();
  return new Proxy({} as TowerMaterials, {
    get(_, key) {
      let m = made.get(key);
      if (!m) made.set(key, (m = new THREE.MeshStandardMaterial({ name: String(key) })));
      return m;
    },
  });
}

function floor(agentId: string, firmId: string, i: number, era: Era): Floor {
  return {
    id: `agent:${agentId}#job-${i}`,
    repo: 'acme/widgets',
    kind: 'pr',
    refs: [],
    title: `change ${i}`,
    at: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
    era,
    size: 'medium',
    lines: 10,
    claude: false,
    founding: false,
    url: null,
    earned: { jobId: `job-${i}`, runId: `run-${i}`, agentId, firmId, state: 'lit', reverted: false },
  };
}

function tower(agentId: string, firmId: string, root: RootStyle, silhouette: Silhouette, n: number, towerIndex: number, era: Era = 'glass'): TowerSpec {
  return {
    id: `agent:${agentId}`,
    repo: '',
    kind: 'agent',
    root,
    floors: Array.from({ length: n }, (_, i) => floor(agentId, firmId, i, era)),
    datumIndex: 0,
    firmId,
    agentId,
    silhouette,
    towerIndex,
  };
}

/** A firm's quarter of four towers at the tallest an agent of the sample economy stands (14 floors). */
function fullQuarter(root: RootStyle, silhouette: Silhouette, slot = 7): Quarter {
  const firmId = `firm-${root}`;
  return {
    firmId,
    slot,
    origin: districtOrigin(slot),
    root,
    dark: false,
    towers: [0, 1, 2, 3].map((i) => tower(`${root}-${silhouette}-${i}`, firmId, root, silhouette, 14, i)),
  };
}

/** The plan of every visible mesh under `o` except the quarter's own court pieces, in the quarter's frame. */
function planOf(o: THREE.Object3D): THREE.Box3 {
  o.updateMatrixWorld(true);
  const box = new THREE.Box3();
  o.traverseVisible((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) box.expandByObject(m, true);
  });
  return box;
}

const PITCH = DISTRICT_PITCH / 3;

test('quarter offsets keep four 16 m towers clear of each other, their cantilevers and the collar', () => {
  assert.deepEqual(QUARTER_OFFSETS, [
    { x: -52, z: -52 },
    { x: 52, z: -52 },
    { x: -52, z: 52 },
    { x: 52, z: 52 },
  ]);
  assert.equal(AGENT_FLOOR_WIDTH, 16);
  for (const root of ['beauxarts', 'roman', 'gothic', 'pagoda', 'chicago'] as const) {
    for (const silhouette of ['cantilever', 'lens', 'needle', 'plain'] as const) {
      const q = { ...fullQuarter(root, silhouette), origin: { x: 0, z: 0 } };
      const piece = quarterCenterpiece(q, 'high', (t) => quarterLooks(q).get(t.id)!, { name: 'Firm', materials: plainMaterials });
      const towers = q.towers.map((t) => piece.object.getObjectByName(`tower:${t.id}`));
      assert.ok(towers.every(Boolean), `${root} ${silhouette}: each agent stands as its own tower`);
      const plans = towers.map((t) => planOf(t!));
      plans.forEach((p, i) => {
        const at = QUARTER_OFFSETS[i];
        // Centred on its offset (a cantilever steps out either way, so the plan stays centred).
        assert.ok(Math.abs((p.min.x + p.max.x) / 2 - at.x) < 2 && Math.abs((p.min.z + p.max.z) / 2 - at.z) < 2, `${root} ${silhouette} tower ${i} stands on its plot`);
        // Inside the court with a walkway round it.
        const reach = Math.max(Math.abs(p.min.x), Math.abs(p.max.x), Math.abs(p.min.z), Math.abs(p.max.z));
        assert.ok(reach <= QUARTER_COURT - 6, `${root} ${silhouette} tower ${i} reaches ${reach.toFixed(1)} m, inside the ${QUARTER_COURT} m court with room to walk round`);
      });
      for (let a = 0; a < 4; a++) {
        for (let b = a + 1; b < 4; b++) {
          const gx = Math.max(plans[a].min.x - plans[b].max.x, plans[b].min.x - plans[a].max.x);
          const gz = Math.max(plans[a].min.z - plans[b].max.z, plans[b].min.z - plans[a].max.z);
          assert.ok(Math.max(gx, gz) >= 40, `${root} ${silhouette} towers ${a} and ${b} stand ${Math.max(gx, gz).toFixed(1)} m apart, room for the covered walk`);
        }
      }
      piece.dispose?.();
    }
  }

  // The collar: no ambient building stands on the court or its apron, and the blocks round it stay under the lowest root.
  const q = fullQuarter('chicago', 'cantilever');
  const plazas = plazasOf(occupancy([], [], [q]));
  const ci = Math.round(q.origin.x / PITCH);
  const cj = Math.round(q.origin.z / PITCH);
  for (let i = ci - 3; i <= ci + 3; i++) {
    for (let j = cj - 3; j <= cj + 3; j++) {
      for (const lot of standingLots(i, j, [{ x: 0, z: 0 }, ...plazas])) {
        const dx = Math.max(Math.abs(lot.x - q.origin.x) - lot.w / 2, 0);
        const dz = Math.max(Math.abs(lot.z - q.origin.z) - lot.d / 2, 0);
        assert.ok(Math.max(dx, dz) >= QUARTER_COURT + COURT_APRON, `lot at ${lot.x},${lot.z} keeps off the court`);
      }
    }
  }
  const low = Math.min(...q.towers.map((t) => layoutTower(t).rootHeight));
  assert.equal(low, agentRootHeight('chicago'));
  assert.ok(ambientCap(q.origin.x + QUARTER_COURT + 20, q.origin.z, plazas) < low, 'beside the court the blocks stay under the roots');
});

test('a quarter stands only the towers it has, each on its own plot by tower index, and its pieces pick as agents or the firm', () => {
  const full = fullQuarter('gothic', 'lens');
  // The second agent retired: the others keep their plots.
  const q: Quarter = { ...full, towers: [full.towers[0], full.towers[2], full.towers[3]] };
  const piece = quarterCenterpiece(q, 'medium', (t) => quarterLooks(q).get(t.id)!, { name: 'Ashlar & Vane', materials: plainMaterials });
  for (const t of q.towers) {
    const g = piece.object.getObjectByName(`tower:${t.id}`)!;
    assert.deepEqual([g.position.x, g.position.z], [QUARTER_OFFSETS[t.towerIndex!].x, QUARTER_OFFSETS[t.towerIndex!].z]);
  }
  const agents = new Set(piece.agents?.values());
  assert.deepEqual([...agents].sort(), q.towers.map((t) => t.agentId!).sort(), 'every tower picks as its agent');
  const picks = [...piece.pickables.keys()];
  assert.ok(picks.some((p) => !piece.agents?.has(p)), 'the plinth picks as the firm');
  // The walk joins neighbouring towers only: three towers on the corners 0, 2, 3 make two walks.
  assert.equal(piece.object.getObjectByName('quarter:walks')?.userData.spans, 2);
  piece.dispose?.();
});

test("a firm's towers share its material family and differ within it, and a re-clad tower takes its buyer's", () => {
  const q = fullQuarter('chicago', 'plain');
  const looks = quarterLooks(q);
  const glass = q.towers.map((t) => looks.get(t.id)!.glass.id);
  assert.equal(new Set(glass).size, 4, `each tower differs (${glass.join(', ')})`);
  // A tower bought by another firm is re-clad in that firm's look.
  const sold: Quarter = { ...q, towers: [{ ...q.towers[0], firmId: 'buyer', root: 'roman' }, ...q.towers.slice(1)] };
  const mine = quarterLooks(q).get(q.towers[0].id)!;
  const theirs = quarterLooks(sold).get(q.towers[0].id)!;
  assert.notDeepEqual(theirs, mine);
  // Deterministic: the same quarter, the same looks.
  assert.deepEqual([...quarterLooks(q)], [...quarterLooks(q)]);
});

test('an agent root is the district root at the agent scale, and its floors stand on it', () => {
  const t = tower('a', 'f', 'gothic', 'plain', 3, 0);
  const lay = layoutTower(t);
  assert.equal(lay.rootHeight, agentRootHeight('gothic'));
  assert.ok(lay.rootHeight < 34 && lay.rootHeight > 15);
  assert.equal(lay.floors[0].y0, lay.rootHeight);
});

// ---------------------------------------------------------------- batching (draw calls)

/** Plain materials as the city has them: the shared library once, each look's era slots its own. */
function cityMaterials(): (look: Look) => TowerMaterials {
  const library = new Map<string, THREE.Material>();
  const byLook = new Map<string, Map<string, THREE.Material>>();
  return (look) => {
    const key = lookKey(look);
    let own = byLook.get(key);
    if (!own) byLook.set(key, (own = new Map()));
    return new Proxy({} as TowerMaterials, {
      get(_, k) {
        const name = String(k);
        const era = /^(stone|brick|glass|titanium|scifi)(Wall|Trim|Band|Win|Face)$/.test(name);
        const map = era ? own : library;
        let m = map.get(name);
        if (!m) {
          // As in look.ts: the variant materials read vertex colours, and the window glass reads its instance matrix.
          map.set(name, (m = new THREE.MeshStandardMaterial({ name, vertexColors: era && !name.endsWith('Win') })));
          if (name === 'window' || name.endsWith('Win')) m.userData.instanceData = true;
        }
        return m;
      },
    });
  };
}

/** Triangles drawn under `o`, instances counted, an LOD counting its near level. */
function drawnTriangles(o: THREE.Object3D): number {
  let n = 0;
  const visit = (x: THREE.Object3D, top: boolean): void => {
    if ((x as THREE.LOD).isLOD) return visit((x as THREE.LOD).levels[0].object, false);
    const m = x as THREE.Mesh;
    if (m.isMesh && m.visible) {
      const tris = (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
      n += tris * ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1);
    }
    if (top || x.visible) x.children.forEach((c) => visit(c, false));
  };
  visit(o, true);
  return n;
}

test("the city's quarters draw in a bounded number of batches, and draw the same triangles where they stood", () => {
  const materials = cityMaterials();
  const roots: RootStyle[] = ['gothic', 'chicago', 'beauxarts', 'roman', 'pagoda', 'beauxarts'];
  const sils: Silhouette[] = ['lens', 'cantilever', 'needle', 'plain'];
  const eras: Era[] = ['glass', 'titanium', 'scifi', 'brick'];
  const pieces = roots.map((root, k) => {
    const firmId = `firm-${k}`;
    const q: Quarter = {
      firmId,
      slot: 6 + k,
      origin: districtOrigin(6 + k),
      root,
      dark: k === 5,
      towers: [0, 1, 2, 3].map((i) => tower(`${firmId}-${i}`, firmId, root, sils[(i + k) % 4], 3 + ((i * 5 + k * 3) % 12), i, eras[(i + k) % 4])),
    };
    const looks = quarterLooks(q);
    const piece = quarterCenterpiece(q, 'high', (t) => looks.get(t.id)!, { name: q.firmId, materials });
    piece.object.position.set(q.origin.x, 0, q.origin.z);
    return piece;
  });
  const unbatched = pieces.reduce((n, p) => n + drawnMeshes(p.object), 0);
  const triangles = pieces.reduce((n, p) => n + drawnTriangles(p.object), 0);
  const bounds = new THREE.Box3();
  for (const p of pieces) bounds.union(planOf(p.object));
  const batched = batchPieces(pieces.map((p) => p.object));
  const calls = drawnMeshes(batched.group);
  const perQuarter = calls / pieces.length;
  assert.ok(perQuarter <= 26, `six full quarters draw in ${calls} batches (${perQuarter.toFixed(1)} a quarter, from ${unbatched} meshes)`);
  assert.ok(calls < unbatched / 2, `batching at least halves the meshes (${unbatched} to ${calls})`);
  assert.equal(drawnTriangles(batched.group), triangles, 'every triangle still drawn');
  const after = planOf(batched.group);
  assert.ok(after.min.distanceTo(bounds.min) < 1e-3 && after.max.distanceTo(bounds.max) < 1e-3, 'and where it stood');
  batched.dispose();
  for (const p of pieces) p.dispose();
});

// ---------------------------------------------------------------- dark towers and the buyer's re-clad (Task 28)

/** Lodestar as the sample economy leaves it between its bankruptcy and the sale: one dark tower, its court dark. */
function bankruptQuarter(): Quarter {
  const q = fullQuarter('beauxarts', 'plain', 9);
  const firmId = 'lodestar';
  return { ...q, firmId, dark: true, towers: q.towers.slice(0, 2).map((t) => ({ ...t, firmId, dark: true })) };
}

test('a dark quarter has no lit panes', () => {
  const q = bankruptQuarter();
  // Settled (no clock: the bankruptcy is long over): every window out, the court's lamps out, the plate bankrupt.
  const settled = quarterShow(q);
  assert.equal(settled.plate, 'bankrupt');
  assert.equal(settled.court, 0, "the court's lamps are dark");
  assert.ok(settled.towers.every((t) => t.lit === 0 && t.scaffold === 0), 'no tower has a lit pane');
  // Every point of every tower and of the court is in the dark (the shader's term, in JS).
  const zones = quarterZones(q.origin, settled);
  for (const t of q.towers) {
    const at = QUARTER_OFFSETS[t.towerIndex!];
    assert.equal(lightsOutAt(zones, q.origin.x + at.x + 5, q.origin.z + at.z - 3), 1, `${t.id} is dark`);
  }
  assert.equal(lightsOutAt(zones, q.origin.x, q.origin.z + 40), 1, 'the court is dark');
  // Next door is not.
  assert.equal(lightsOutAt(zones, q.origin.x + DISTRICT_PITCH, q.origin.z), 0, 'the next plot keeps its lights');

  // The windows go out over DARKEN_S from the event, evenly, never coming back.
  const at = (s: number) => quarterShow(q, { bankrupt: s });
  assert.equal(at(0).towers[0].lit, 1);
  const mid = at(DARKEN_S / 2).towers[0].lit;
  assert.ok(mid > 0 && mid < 1, `half way the panes are dimming (${mid})`);
  assert.equal(at(DARKEN_S).towers[0].lit, 0);
  let last = 1;
  for (let s = 0; s <= DARKEN_S + 1; s += 0.1) {
    const lit = at(s).towers[0].lit;
    assert.ok(lit <= last + 1e-9, 'never relighting');
    last = lit;
  }
  // Going dark never rebuilds the quarter: its build is the same lit or dark, and the light is a uniform.
  const lit: Quarter = { ...q, dark: false, towers: q.towers.map((t) => ({ ...t, dark: false })) };
  assert.equal(quarterBuildKey(settled.quarter), quarterBuildKey(quarterShow(lit).quarter));
});

test("a dormant firm's lights burn low, not out, and dimming never rebuilds the quarter", () => {
  const q = fullQuarter('beauxarts', 'plain', 9);
  const lit = quarterShow(q);
  const dim = quarterShow({ ...q, dormant: true });
  assert.equal(dim.plate, 'active');
  assert.equal(dim.court, DORMANT_LIT);
  assert.ok(dim.towers.every((t) => t.lit === DORMANT_LIT && t.phase === 'dim'), 'every own tower is dim');
  assert.ok(DORMANT_LIT > 0 && DORMANT_LIT < 1);
  assert.ok(lit.towers.every((t) => t.lit === 1));
  assert.equal(quarterBuildKey(dim.quarter), quarterBuildKey(lit.quarter));
  // a tower another firm bought keeps its buyer's lights
  const bought = { ...q, dormant: true, towers: q.towers.map((t, i) => (i === 0 ? { ...t, firmId: 'buyer' } : t)) };
  assert.equal(quarterShow(bought).towers[0].lit, 1);
  // a dissolved firm's quarter is dark like a bankrupt one's, and its plate says dissolved
  const gone = quarterShow({ ...q, dark: true, dissolved: true });
  assert.equal(gone.plate, 'dissolved');
  assert.equal(gone.court, 0);
  assert.equal(quarterBuildKey(gone.quarter), quarterBuildKey(lit.quarter));
});

test('a dark tower shows no lit window', () => {
  // Read through the module, so a build without the dead building's panes fails this test alone.
  const lo = lightsoutModule as unknown as {
    deadPane?: (seed: number, y: number, stair: boolean) => { room: number; exit: number; boarded: boolean };
    DEAD_GLASS?: THREE.Color;
    DEAD_CROWN?: THREE.Color;
  };
  assert.equal(typeof lo.deadPane, 'function', 'a dead pane is worked out in JS as the shader does');
  // Every pane of a 30 floor tower's faces, the stair column's and the rest: no room is lit.
  let n = 0;
  let exits = 0;
  let stairExits = 0;
  for (let i = 0; i < 40; i++) {
    const seed = (i * 0.618034) % 1;
    for (let y = 2.1; y < 130; y += 4.2) {
      for (const stair of [false, true]) {
        const p = lo.deadPane!(seed, y, stair);
        assert.equal(p.room, 0, `no lit window (seed ${seed.toFixed(3)}, ${y.toFixed(1)} m${stair ? ', the stair' : ''})`);
        if (y < 6) assert.ok(p.boarded && p.exit === 0, 'the ground floor boarded');
        n++;
        if (p.exit > 0) {
          exits++;
          if (stair) stairExits++;
        }
      }
    }
  }
  // A few emergency exit lights: now and then off the stair (whose column is one bay of a face's eight or so), and
  // on the stair at one landing in four, never a lit face.
  const odd = exits - stairExits;
  assert.ok(odd > 0 && odd / (n / 2) < 0.05, `a few exit signs off the stair (${odd} of ${n / 2} panes)`);
  assert.ok(stairExits / (n / 2) > 0.15 && stairExits / (n / 2) < 0.35, `the stair keeps one at a landing in four (${stairExits} of ${n / 2})`);
  // Darker glass than a live tower's dusty film, and a crown gone cold rather than black.
  const lum = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  assert.ok(lo.DEAD_GLASS && lum(lo.DEAD_GLASS) < 0.05, 'the dead glass is dark');
  assert.ok(lo.DEAD_CROWN && lo.DEAD_CROWN.b > lo.DEAD_CROWN.r * 1.3 && lum(lo.DEAD_CROWN) < 0.04, 'the crown is cold and unlit');
});

test("a sold school tower stood on the collegiate root before its sale, and the seller's spec keeps it", () => {
  const before = bankruptQuarter();
  const sold = { ...before.towers[0], school: true, root: 'collegiate' as const };
  const after: Quarter = { ...before, towers: [{ ...sold, firmId: 'quickset', root: 'chicago', dark: false }, before.towers[1]] };
  const rising = quarterShow(after, { sold: new Map([[sold.agentId!, RECLAD.rise / 2]]) }).towers[0];
  assert.equal(rising.spec.root, 'collegiate', "behind the rising scaffold the graduate's tower stands on the Institute's root, not the seller firm's");
  assert.equal(rising.spec.firmId, 'lodestar');
  const rebuilt = quarterShow(after, { sold: new Map([[sold.agentId!, RECLAD.rise + 0.1]]) }).towers[0];
  assert.equal(rebuilt.spec.root, 'chicago', "re-clad in the buyer's root");
});

test("a sold tower rebuilds with the buyer's look and root", () => {
  const before = bankruptQuarter();
  const sold = before.towers[0];
  // The engine's quarter after the sale: the tower stays on its plot, its firm and root the buyer's, its lights on.
  const after: Quarter = { ...before, towers: [{ ...sold, firmId: 'quickset', root: 'chicago', dark: false }, before.towers[1]] };
  const clocks = (s: number) => ({ sold: new Map([[sold.agentId!, s]]) });
  const drawn = (s: number) => quarterShow(after, clocks(s));

  // The scaffold rises up the old dark tower over RECLAD.rise: the seller's root and look stand behind it, dark.
  const rising = drawn(RECLAD.rise / 2).towers[0];
  assert.ok(rising.scaffold > 0.3 && rising.scaffold < 0.7, `the scaffold is half way up (${rising.scaffold})`);
  assert.equal(rising.spec.root, 'beauxarts');
  assert.equal(rising.spec.firmId, 'lodestar');
  assert.equal(rising.lit, 0);

  // Wrapped to the top, the floors are rebuilt behind it in the buyer's root and look, with the agent's own silhouette.
  const rebuilt = drawn(RECLAD.rise + 0.1);
  const t = rebuilt.towers[0];
  assert.equal(t.scaffold, 1);
  assert.equal(t.spec.root, 'chicago');
  assert.equal(t.spec.firmId, 'quickset');
  assert.equal(t.spec.silhouette, sold.silhouette);
  assert.deepEqual(quarterLooks(rebuilt.quarter).get(sold.id), agentLook('quickset', sold.towerIndex!));
  assert.equal(t.lit, 0, 'still dark under the scaffold');

  // The scaffold comes down, then the windows relight; the seller's other tower and its court stay dark.
  const striking = drawn(RECLAD.rise + RECLAD.rebuild + RECLAD.strike / 2).towers[0];
  assert.ok(striking.scaffold > 0 && striking.scaffold < 1 && striking.lit === 0, 'the scaffold comes down before the lights');
  const end = quarterShow(after);
  assert.equal(end.towers[0].scaffold, 0);
  assert.equal(end.towers[0].lit, 1, 'the windows relight');
  assert.equal(end.towers[0].spec.root, 'chicago');
  assert.equal(end.towers[1].lit, 0);
  assert.equal(end.plate, 'bankrupt');
  const zones = quarterZones(after.origin, end);
  const plot = (i: number) => QUARTER_OFFSETS[after.towers[i].towerIndex!];
  assert.equal(lightsOutAt(zones, after.origin.x + plot(0).x, after.origin.z + plot(0).z), 0, "the buyer's tower is lit in the dark court");
  assert.equal(lightsOutAt(zones, after.origin.x + plot(1).x, after.origin.z + plot(1).z), 1);
  // The rebuild happens once, at the top of the rise: the drawn quarter is the same before it and the same after.
  assert.equal(quarterBuildKey(drawn(0.5).quarter), quarterBuildKey(drawn(RECLAD.rise - 0.1).quarter));
  assert.equal(quarterBuildKey(drawn(RECLAD.rise + 0.1).quarter), quarterBuildKey(end.quarter));
  assert.notEqual(quarterBuildKey(drawn(0.5).quarter), quarterBuildKey(end.quarter));
});

test("the court's lantern stands over every agent root and under the lowest district tower, its glass as built", () => {
  const roots = Object.keys(ROOT_HEIGHT) as RootStyle[];
  const agentRoof = Math.max(...roots.map(agentRootHeight));
  // The collegiate root is the school's, for agent towers alone (engine/repos.ts ROOTS): no district stands on it.
  const lowestDistrict = Math.min(...roots.filter((r) => r !== 'collegiate').map((r) => ROOT_HEIGHT[r]));
  assert.ok(LANTERN_TOP > agentRoof && LANTERN_TOP < lowestDistrict, `its top ${LANTERN_TOP} m is between ${agentRoof.toFixed(1)} and ${lowestDistrict} m`);
  // The glass burns over the agents' roofs, inside the cage.
  assert.ok(LANTERN_GLASS.y > agentRoof, `the glass's centre ${LANTERN_GLASS.y} m clears every agent root`);
  assert.ok(LANTERN_GLASS.y + LANTERN_GLASS.height / 2 < LANTERN_TOP);
  // And the build agrees: the court's tallest piece at the centre, and the lit glass where the glare is drawn.
  for (const root of roots) {
    const q = fullQuarter(root, 'plain');
    const piece = quarterCenterpiece(q, 'high', (t) => quarterLooks(q).get(t.id)!, { name: 'Firm', materials: plainMaterials });
    const court = piece.object.getObjectByName('quarter:walks')!;
    court.updateMatrixWorld(true);
    const top = new THREE.Box3();
    const glass = new THREE.Box3();
    court.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const pos = m.geometry.attributes.position as THREE.BufferAttribute;
      const v = new THREE.Vector3();
      const im = o as THREE.InstancedMesh;
      const n = im.isInstancedMesh ? im.count : 1;
      const mm = new THREE.Matrix4();
      for (let k = 0; k < n; k++) {
        if (im.isInstancedMesh) im.getMatrixAt(k, mm);
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i);
          if (im.isInstancedMesh) v.applyMatrix4(mm);
          v.applyMatrix4(m.matrixWorld);
          if (Math.abs(v.x) > 3 || Math.abs(v.z) > 3) continue;
          top.expandByPoint(v);
          if ((m.material as THREE.Material).name === 'vent') glass.expandByPoint(v);
        }
      }
    });
    assert.ok(Math.abs(top.max.y - LANTERN_TOP) < 0.05, `${root}: the finial tops out at LANTERN_TOP (${top.max.y.toFixed(2)})`);
    assert.ok(Math.abs((glass.min.y + glass.max.y) / 2 - LANTERN_GLASS.y) < 0.05, `${root}: the glass's centre is where the glare burns (${glass.min.y.toFixed(2)} to ${glass.max.y.toFixed(2)})`);
    piece.dispose();
  }
});

test("from a quarter's court the city's quarter batches draw only the clusters in view", () => {
  const materials = cityMaterials();
  const pieces = [6, 7, 8, 9, 10, 11].map((slot, k) => {
    const firmId = `firm-${k}`;
    const q: Quarter = { firmId, slot, origin: districtOrigin(slot), root: 'chicago', dark: false, towers: [0, 1, 2, 3].map((i) => tower(`${firmId}-${i}`, firmId, 'chicago', 'plain', 6, i)) };
    const looks = quarterLooks(q);
    const piece = quarterCenterpiece(q, 'high', (t) => looks.get(t.id)!, { name: q.firmId, materials });
    piece.object.position.set(q.origin.x, 0, q.origin.z);
    return piece;
  });
  const batched = batchPieces(pieces.map((p) => p.object));
  // From the pavement of the first quarter's court, looking across it (as tools/perf.ts frames quarter-court).
  const o = districtOrigin(6);
  const cam = new THREE.PerspectiveCamera(50, 1.7, 0.5, 6000);
  cam.position.set(o.x + 30, 1.7, o.z + 100);
  cam.lookAt(o.x - 30, 14, o.z - 40);
  cam.updateMatrixWorld(true);
  type C = THREE.Mesh & { clusters?: unknown[]; visibleRanges(c: THREE.Camera): Array<[number, number]> };
  let all = 0;
  let drawn = 0;
  batched.group.traverse((x) => {
    const m = x as C;
    if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh) return;
    assert.ok(Array.isArray(m.clusters), 'every merged mesh is laid out in clusters');
    all += m.geometry.index!.count;
    drawn += m.visibleRanges(cam).reduce((n, [, k]) => n + k, 0);
  });
  assert.ok(all > 0 && drawn < all * 0.6, `the quarters out of view are not drawn (${((drawn / all) * 100).toFixed(0)}% drawn)`);
  batched.dispose();
  for (const p of pieces) p.dispose();
});

test('hires in a burst rebatch once', () => {
  // Three hires in one second: each asks for the quarter's rebuild; it starts once, 1.5 s after the last, with the last.
  const wait = quarterModule.rebuildDebounce<string>();
  assert.equal(quarterModule.QUARTER_DEBOUNCE_S, 1.5);
  const started: string[] = [];
  const tick = (t: number): void => {
    const w = wait.take(t);
    if (w) started.push(w);
  };
  wait.touch(0, 'first hire');
  tick(0.4);
  wait.touch(0.45, 'second hire');
  tick(0.9);
  wait.touch(0.9, 'third hire');
  for (let t = 1; t < 2.39; t += 1 / 60) tick(t);
  assert.deepEqual(started, [], 'nothing starts while the burst goes on, nor until 1.5 s after its last');
  tick(2.41);
  tick(3);
  tick(10);
  assert.deepEqual(started, ['third hire'], 'one rebuild, with the quarters as the last hire left them');
  // A change that needs no rebuild lets the waiting one go.
  wait.touch(11, 'a fourth');
  wait.clear();
  tick(20);
  assert.deepEqual(started, ['third hire']);
});

test("a dead tower's landings wash their stairwell panes enough to read from home, and stay under the bloom (Task 15a)", async () => {
  const lo = lightsoutModule as unknown as { DEAD_EXIT_SPILL?: number };
  const { BLOOM_THRESHOLD, EXPOSURE } = await import('../app/src/city/post.js');
  assert.ok((lo.DEAD_EXIT_SPILL ?? 0.16) >= 0.4, `the landing's spill ${lo.DEAD_EXIT_SPILL ?? 0.16}`);
  // The brightest a landing's pane draws (its sign's green over the spill's peak), after the exposure.
  const peak = (0.8 * 0.8 + 0.6 * (lo.DEAD_EXIT_SPILL ?? 0) * 1.5) * EXPOSURE;
  assert.ok(peak < BLOOM_THRESHOLD, `a landing's light ${peak.toFixed(2)} stays under the bloom threshold`);
  const look = readFileSync(new URL('../app/src/city/tower/look.ts', import.meta.url), 'utf8');
  assert.match(look, /DEAD_EXIT_SPILL\.toFixed/, 'the shader draws the landings at that spill');
});
