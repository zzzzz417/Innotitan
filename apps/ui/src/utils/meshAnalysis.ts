/**
 * Deterministic mesh evidence for the AI copilot's inspect_geometry tool.
 *
 * Parses the OFF preview model produced by OpenSCAD renders and computes
 * geometry facts (bounding box, volume, shells, watertightness) without any
 * rendering, so the agent can verify a model instead of judging screenshots.
 */

export interface MeshBounds {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
}

export interface MeshShellReport {
  triangleCount: number;
  bounds: MeshBounds;
  /** Absolute enclosed volume in model units³ (0 for open shells). */
  volume: number;
  surfaceArea: number;
  watertight: boolean;
  boundaryEdgeCount: number;
  nonManifoldEdgeCount: number;
  /** True when the signed volume is negative (faces point inward). */
  invertedOrientation: boolean;
  /**
   * Axis-aligned gap to the nearest other shell in model units.
   * 0 when bounding boxes touch or overlap; null for single-shell models.
   */
  minGapToOtherShells: number | null;
  /**
   * Nearest surface distance to another shell, capped at SURFACE_GAP_SEARCH; any value within
   * SURFACE_CONTACT_TOLERANCE only means "touching". Computed only when bounding boxes overlap
   * (where the box gap says nothing); undefined when not computed.
   */
  surfaceGapToOtherShells?: number;
}

export interface GeometryReport {
  vertexCount: number;
  triangleCount: number;
  bounds: MeshBounds;
  totalVolume: number;
  totalSurfaceArea: number;
  shellCount: number;
  shells: MeshShellReport[];
  watertight: boolean;
  warnings: string[];
}

export interface ParsedOffMesh {
  positions: number[];
  triangles: number[];
}

class DisjointSet {
  private parent: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index);
  }

  find(index: number): number {
    let root = index;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    while (this.parent[index] !== root) {
      const next = this.parent[index];
      this.parent[index] = root;
      index = next;
    }
    return root;
  }

  union(a: number, b: number) {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA !== rootB) {
      this.parent[rootB] = rootA;
    }
  }
}

export function parseOffMesh(content: string): ParsedOffMesh {
  const lines = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (lines.length === 0) {
    throw new Error('OFF mesh is empty.');
  }

  let countsLine = '';
  let cursor = 0;
  if (lines[0] === 'OFF' && lines.length > 1) {
    countsLine = lines[1];
    cursor = 2;
  } else if (lines[0].startsWith('OFF')) {
    countsLine = lines[0].slice(3).trim();
    cursor = 1;
  } else {
    throw new Error('Invalid OFF mesh: missing OFF header.');
  }

  const [vertexCount, faceCount] = countsLine.split(/\s+/).map(Number);
  if (
    !Number.isSafeInteger(vertexCount) ||
    !Number.isSafeInteger(faceCount) ||
    vertexCount < 0 ||
    faceCount < 0
  ) {
    throw new Error('Invalid OFF mesh: bad vertex or face counts.');
  }
  if (cursor + vertexCount + faceCount > lines.length) {
    throw new Error('Invalid OFF mesh: file ended before all vertices/faces were read.');
  }

  const positions: number[] = [];
  for (let i = 0; i < vertexCount; i += 1) {
    const parts = lines[cursor + i].split(/\s+/).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((value) => !Number.isFinite(value))) {
      throw new Error(`Invalid OFF mesh: bad vertex on entry ${i + 1}.`);
    }
    positions.push(parts[0], parts[1], parts[2]);
  }

  const triangles: number[] = [];
  const faceStart = cursor + vertexCount;
  for (let i = 0; i < faceCount; i += 1) {
    const parts = lines[faceStart + i].split(/\s+/).map(Number);
    const faceVertexCount = parts[0];
    if (
      !Number.isSafeInteger(faceVertexCount) ||
      faceVertexCount < 3 ||
      parts.length < faceVertexCount + 1
    ) {
      throw new Error(`Invalid OFF mesh: bad face on entry ${i + 1}.`);
    }
    const faceVertices = parts.slice(1, faceVertexCount + 1);
    if (
      faceVertices.some((index) => !Number.isInteger(index) || index < 0 || index >= vertexCount)
    ) {
      throw new Error(`Invalid OFF mesh: face ${i + 1} references a missing vertex.`);
    }
    // Fan triangulation is volume-exact for the planar faces OpenSCAD emits.
    for (let corner = 1; corner < faceVertices.length - 1; corner += 1) {
      triangles.push(faceVertices[0], faceVertices[corner], faceVertices[corner + 1]);
    }
  }

  return { positions, triangles };
}

/** Merge vertices at identical coordinates so shell connectivity survives duplicated vertices. */
function weldVertices(positions: number[]): number[] {
  const canonicalByKey = new Map<string, number>();
  const canonical = new Array<number>(positions.length / 3);
  for (let i = 0; i < positions.length / 3; i += 1) {
    const key = `${positions[i * 3]}|${positions[i * 3 + 1]}|${positions[i * 3 + 2]}`;
    const existing = canonicalByKey.get(key);
    if (existing !== undefined) {
      canonical[i] = existing;
    } else {
      canonicalByKey.set(key, i);
      canonical[i] = i;
    }
  }
  return canonical;
}

function emptyBounds(): { min: number[]; max: number[] } {
  return {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
}

function expandBounds(
  bounds: { min: number[]; max: number[] },
  positions: number[],
  vertex: number
) {
  for (let axis = 0; axis < 3; axis += 1) {
    const value = positions[vertex * 3 + axis];
    if (value < bounds.min[axis]) bounds.min[axis] = value;
    if (value > bounds.max[axis]) bounds.max[axis] = value;
  }
}

function finalizeBounds(bounds: { min: number[]; max: number[] }): MeshBounds {
  const min = bounds.min.map((value) => (Number.isFinite(value) ? value : 0)) as [
    number,
    number,
    number,
  ];
  const max = bounds.max.map((value) => (Number.isFinite(value) ? value : 0)) as [
    number,
    number,
    number,
  ];
  return {
    min,
    max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

function boundsGap(a: MeshBounds, b: MeshBounds): number {
  let squared = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const gap = Math.max(0, Math.max(a.min[axis] - b.max[axis], b.min[axis] - a.max[axis]));
    squared += gap * gap;
  }
  return Math.sqrt(squared);
}

/** Assembly parts closer than this (pin in a clearance hole, part resting on a face) touch. */
const SURFACE_CONTACT_TOLERANCE = 1;
/** Surface distances are only resolved up to this many model units. */
const SURFACE_GAP_SEARCH = 5;
/** Larger meshes skip the surface check so every edit result stays fast. */
const SURFACE_GAP_TRIANGLE_LIMIT = 300_000;

function closestPointDistanceSquared(
  px: number,
  py: number,
  pz: number,
  positions: number[],
  a: number,
  b: number,
  c: number
): number {
  // Ericson, Real-Time Collision Detection §5.1.5.
  const ax = positions[a * 3];
  const ay = positions[a * 3 + 1];
  const az = positions[a * 3 + 2];
  const abx = positions[b * 3] - ax;
  const aby = positions[b * 3 + 1] - ay;
  const abz = positions[b * 3 + 2] - az;
  const acx = positions[c * 3] - ax;
  const acy = positions[c * 3 + 1] - ay;
  const acz = positions[c * 3 + 2] - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  const at = (u: number, v: number) => {
    const qx = ax + abx * u + acx * v - px;
    const qy = ay + aby * u + acy * v - py;
    const qz = az + abz * u + acz * v - pz;
    return qx * qx + qy * qy + qz * qz;
  };
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = apx - abx;
  const bpy = apy - aby;
  const bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cpx = apx - acx;
  const cpy = apy - acy;
  const cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const denom = 1 / (va + vb + vc);
  return at(vb * denom, vc * denom);
}

/**
 * Nearest distance (capped at `limit`) from the vertices and centroids of `source` triangles to
 * any `target` triangle. Sampling both directions catches a face resting on another face. Stops
 * as soon as a distance within `contact` is found: below that only "touching" matters.
 */
function surfaceGap(
  positions: number[],
  triangles: number[],
  source: number[],
  target: number[],
  limit: number,
  contact: number
): number {
  const cell = limit;
  // Per-triangle boxes let most candidates be rejected without the exact distance test.
  const boxes = new Float64Array(target.length * 6);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  target.forEach((t, index) => {
    for (let axis = 0; axis < 3; axis += 1) {
      let min = Infinity;
      let max = -Infinity;
      for (let corner = 0; corner < 3; corner += 1) {
        const value = positions[triangles[t * 3 + corner] * 3 + axis];
        if (value < min) min = value;
        if (value > max) max = value;
      }
      boxes[index * 6 + axis] = min;
      boxes[index * 6 + 3 + axis] = max;
      lo[axis] = Math.min(lo[axis], Math.floor(min / cell));
      hi[axis] = Math.max(hi[axis], Math.floor(max / cell));
    }
  });
  if (target.length === 0) return limit;
  const ny = hi[1] - lo[1] + 1;
  const nz = hi[2] - lo[2] + 1;
  const index = (x: number, y: number, z: number) =>
    ((x - lo[0]) * ny + (y - lo[1])) * nz + (z - lo[2]);
  const grid = new Map<number, number[]>();
  for (let candidate = 0; candidate < target.length; candidate += 1) {
    const x0 = Math.floor(boxes[candidate * 6] / cell);
    const y0 = Math.floor(boxes[candidate * 6 + 1] / cell);
    const z0 = Math.floor(boxes[candidate * 6 + 2] / cell);
    const x1 = Math.floor(boxes[candidate * 6 + 3] / cell);
    const y1 = Math.floor(boxes[candidate * 6 + 4] / cell);
    const z1 = Math.floor(boxes[candidate * 6 + 5] / cell);
    for (let x = x0; x <= x1; x += 1)
      for (let y = y0; y <= y1; y += 1)
        for (let z = z0; z <= z1; z += 1) {
          const id = index(x, y, z);
          const bucket = grid.get(id);
          if (bucket) bucket.push(candidate);
          else grid.set(id, [candidate]);
        }
  }

  let best = limit * limit;
  const visit = (px: number, py: number, pz: number) => {
    const cx = Math.floor(px / cell);
    const cy = Math.floor(py / cell);
    const cz = Math.floor(pz / cell);
    for (let x = Math.max(cx - 1, lo[0]); x <= Math.min(cx + 1, hi[0]); x += 1)
      for (let y = Math.max(cy - 1, lo[1]); y <= Math.min(cy + 1, hi[1]); y += 1)
        for (let z = Math.max(cz - 1, lo[2]); z <= Math.min(cz + 1, hi[2]); z += 1) {
          const bucket = grid.get(index(x, y, z));
          if (!bucket) continue;
          for (const candidate of bucket) {
            const box = candidate * 6;
            const dx = Math.max(boxes[box] - px, 0, px - boxes[box + 3]);
            const dy = Math.max(boxes[box + 1] - py, 0, py - boxes[box + 4]);
            const dz = Math.max(boxes[box + 2] - pz, 0, pz - boxes[box + 5]);
            if (dx * dx + dy * dy + dz * dz >= best) continue;
            const t = target[candidate];
            const distance = closestPointDistanceSquared(
              px,
              py,
              pz,
              positions,
              triangles[t * 3],
              triangles[t * 3 + 1],
              triangles[t * 3 + 2]
            );
            if (distance < best) best = distance;
          }
        }
  };
  for (const t of source) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = triangles[t * 3 + corner];
      const x = positions[vertex * 3];
      const y = positions[vertex * 3 + 1];
      const z = positions[vertex * 3 + 2];
      visit(x, y, z);
      sx += x;
      sy += y;
      sz += z;
    }
    visit(sx / 3, sy / 3, sz / 3);
    if (best <= contact * contact) break;
  }
  return Math.sqrt(best);
}

function boundsContain(outer: MeshBounds, inner: MeshBounds): boolean {
  for (let axis = 0; axis < 3; axis += 1) {
    if (inner.min[axis] < outer.min[axis] || inner.max[axis] > outer.max[axis]) return false;
  }
  return true;
}

export function analyzeMesh(positions: number[], triangles: number[]): GeometryReport {
  const vertexTotal = positions.length / 3;
  const canonical = weldVertices(positions);
  const disjointSet = new DisjointSet(vertexTotal);
  const triangleCount = triangles.length / 3;

  for (let t = 0; t < triangleCount; t += 1) {
    const a = canonical[triangles[t * 3]];
    const b = canonical[triangles[t * 3 + 1]];
    const c = canonical[triangles[t * 3 + 2]];
    disjointSet.union(a, b);
    disjointSet.union(a, c);
  }

  interface MutableShell {
    triangleCount: number;
    bounds: { min: number[]; max: number[] };
    signedVolume: number;
    surfaceArea: number;
    edgeUse: Map<string, number>;
    triangles: number[];
  }

  const shellsByRoot = new Map<number, MutableShell>();
  const globalBounds = emptyBounds();
  const usedVertices = new Set<number>();

  for (let t = 0; t < triangleCount; t += 1) {
    const rawA = triangles[t * 3];
    const rawB = triangles[t * 3 + 1];
    const rawC = triangles[t * 3 + 2];
    const a = canonical[rawA];
    const b = canonical[rawB];
    const c = canonical[rawC];
    if (a === b || b === c || a === c) {
      continue; // degenerate triangle
    }

    const root = disjointSet.find(a);
    let shell = shellsByRoot.get(root);
    if (!shell) {
      shell = {
        triangleCount: 0,
        bounds: emptyBounds(),
        signedVolume: 0,
        surfaceArea: 0,
        edgeUse: new Map(),
        triangles: [],
      };
      shellsByRoot.set(root, shell);
    }
    shell.triangleCount += 1;
    shell.triangles.push(t);

    for (const vertex of [rawA, rawB, rawC]) {
      expandBounds(shell.bounds, positions, vertex);
      expandBounds(globalBounds, positions, vertex);
      usedVertices.add(canonical[vertex]);
    }

    const ax = positions[rawA * 3];
    const ay = positions[rawA * 3 + 1];
    const az = positions[rawA * 3 + 2];
    const bx = positions[rawB * 3];
    const by = positions[rawB * 3 + 1];
    const bz = positions[rawB * 3 + 2];
    const cx = positions[rawC * 3];
    const cy = positions[rawC * 3 + 1];
    const cz = positions[rawC * 3 + 2];

    // Signed tetrahedron volume against the origin (divergence theorem).
    shell.signedVolume +=
      (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const crossX = uy * vz - uz * vy;
    const crossY = uz * vx - ux * vz;
    const crossZ = ux * vy - uy * vx;
    shell.surfaceArea += Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ) / 2;

    for (const [e0, e1] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const key = e0 < e1 ? `${e0}|${e1}` : `${e1}|${e0}`;
      shell.edgeUse.set(key, (shell.edgeUse.get(key) ?? 0) + 1);
    }
  }

  const shellEntries = [...shellsByRoot.values()]
    .map((shell) => {
      let boundaryEdgeCount = 0;
      let nonManifoldEdgeCount = 0;
      for (const useCount of shell.edgeUse.values()) {
        if (useCount === 1) boundaryEdgeCount += 1;
        else if (useCount > 2) nonManifoldEdgeCount += 1;
      }
      const watertight = boundaryEdgeCount === 0;
      const report: MeshShellReport = {
        triangleCount: shell.triangleCount,
        bounds: finalizeBounds(shell.bounds),
        volume: watertight ? Math.abs(shell.signedVolume) : 0,
        surfaceArea: shell.surfaceArea,
        watertight,
        boundaryEdgeCount,
        nonManifoldEdgeCount,
        invertedOrientation: watertight && shell.signedVolume < 0,
        minGapToOtherShells: null,
      };
      return { report, triangles: shell.triangles };
    })
    .sort(
      (a, b) => b.report.volume - a.report.volume || b.report.surfaceArea - a.report.surfaceArea
    );
  const shellReports = shellEntries.map((entry) => entry.report);

  if (shellReports.length > 1) {
    for (const shell of shellReports) {
      let minGap = Infinity;
      for (const other of shellReports) {
        if (other === shell) continue;
        minGap = Math.min(minGap, boundsGap(shell.bounds, other.bounds));
      }
      shell.minGapToOtherShells = minGap;
    }

    // Overlapping boxes say nothing about contact: an assembly arm can share a box with its base
    // while hanging centimetres away from the hinge. Resolve real surface distance there.
    if (triangleCount <= SURFACE_GAP_TRIANGLE_LIMIT) {
      const solids = shellEntries.filter((entry) => !entry.report.invertedOrientation);
      for (const entry of solids) {
        if (entry.report.minGapToOtherShells !== 0) continue;
        const neighbours = solids.filter(
          (other) =>
            other !== entry &&
            boundsGap(entry.report.bounds, other.report.bounds) <= SURFACE_GAP_SEARCH
        );
        if (neighbours.length === 0) continue;
        const target = neighbours.flatMap((other) => other.triangles);
        let gap = surfaceGap(
          positions,
          triangles,
          entry.triangles,
          target,
          SURFACE_GAP_SEARCH,
          SURFACE_CONTACT_TOLERANCE
        );
        if (gap > SURFACE_CONTACT_TOLERANCE)
          for (const other of neighbours) {
            gap = Math.min(
              gap,
              surfaceGap(
                positions,
                triangles,
                other.triangles,
                entry.triangles,
                SURFACE_GAP_SEARCH,
                SURFACE_CONTACT_TOLERANCE
              )
            );
          }
        entry.report.surfaceGapToOtherShells = gap;
      }
    }
  }

  const warnings: string[] = [];
  if (shellReports.length > 1) {
    warnings.push(
      `${shellReports.length} disconnected shells detected. Verify each is intentional; parts meant to be joined must overlap, not just touch.`
    );
  }
  shellReports.forEach((shell, index) => {
    const label = `Shell ${index + 1}`;
    if (!shell.watertight) {
      warnings.push(
        `${label} is not watertight (${shell.boundaryEdgeCount} boundary edges). Open surfaces break STL export and 3D printing.`
      );
    }
    if (shell.nonManifoldEdgeCount > 0) {
      warnings.push(
        `${label} has ${shell.nonManifoldEdgeCount} non-manifold edges (an edge shared by more than 2 faces). ` +
          'Common causes: faces that coincide or only touch across a boolean, or a polyhedron() whose faces are wound inward; render a custom polyhedron alone to check its orientation.'
      );
    }
    if (shell.invertedOrientation) {
      // An enclosed void inside another shell is reported inverted too; tell the two apart so
      // the fix is not guessed.
      const enclosed = shellReports.some(
        (other) =>
          other !== shell && !other.invertedOrientation && boundsContain(other.bounds, shell.bounds)
      );
      warnings.push(
        enclosed
          ? `${label} has inward-facing normals (inverted orientation) and lies inside another shell: it is likely a sealed internal void. If it should connect to a neighbouring cavity, extend the cut so it overlaps that cavity.`
          : `${label} has inward-facing normals (inverted orientation). A polyhedron() with every face wound inward does this; reverse each face's vertex order. Booleans with such a solid produce non-manifold edges.`
      );
    }
    if ((shell.surfaceGapToOtherShells ?? 0) > SURFACE_CONTACT_TOLERANCE) {
      const distance =
        shell.surfaceGapToOtherShells! >= SURFACE_GAP_SEARCH
          ? `more than ${SURFACE_GAP_SEARCH}`
          : formatNumber(shell.surfaceGapToOtherShells!);
      warnings.push(
        `${label} overlaps another shell's bounding box, but its surface stays ${distance} units from every other shell. In an assembly, a part meant to sit on a joint (pin in a hole, arm on a hinge, part on a base) is likely detached; check its placement transform.`
      );
    }
    if ((shell.minGapToOtherShells ?? 0) > 0) {
      warnings.push(
        `${label} floats ${formatNumber(shell.minGapToOtherShells ?? 0)} units away from every other shell.`
      );
    }
  });

  return {
    vertexCount: usedVertices.size,
    triangleCount,
    bounds: finalizeBounds(globalBounds),
    totalVolume: shellReports.reduce((sum, shell) => sum + shell.volume, 0),
    totalSurfaceArea: shellReports.reduce((sum, shell) => sum + shell.surfaceArea, 0),
    shellCount: shellReports.length,
    shells: shellReports,
    watertight: shellReports.length > 0 && shellReports.every((shell) => shell.watertight),
    warnings,
  };
}

export function analyzeOffMesh(content: string): GeometryReport {
  const { positions, triangles } = parseOffMesh(content);
  return analyzeMesh(positions, triangles);
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

function formatTriple(values: [number, number, number]): string {
  return `${formatNumber(values[0])} × ${formatNumber(values[1])} × ${formatNumber(values[2])}`;
}

/** Render a GeometryReport as compact text for the model context. */
export function formatGeometryReport(report: GeometryReport): string {
  const lines: string[] = [];
  lines.push(
    `Model: ${report.shellCount} shell${report.shellCount === 1 ? '' : 's'}, ` +
      `${report.triangleCount} triangles, ${report.vertexCount} vertices, ` +
      `${report.watertight ? 'watertight' : 'NOT watertight'}`
  );
  lines.push(
    `Bounding box: ${formatTriple(report.bounds.size)} units ` +
      `(x ${formatNumber(report.bounds.min[0])}..${formatNumber(report.bounds.max[0])}, ` +
      `y ${formatNumber(report.bounds.min[1])}..${formatNumber(report.bounds.max[1])}, ` +
      `z ${formatNumber(report.bounds.min[2])}..${formatNumber(report.bounds.max[2])})`
  );
  lines.push(
    `Total volume: ${formatNumber(report.totalVolume)} units³, surface area: ${formatNumber(report.totalSurfaceArea)} units²`
  );

  if (report.shellCount > 1) {
    lines.push('');
    report.shells.forEach((shell, index) => {
      const gap =
        shell.minGapToOtherShells === null
          ? ''
          : shell.minGapToOtherShells > 0
            ? `, gap to nearest shell ${formatNumber(shell.minGapToOtherShells)} units`
            : shell.surfaceGapToOtherShells === undefined
              ? ', touches/overlaps another shell bbox'
              : shell.surfaceGapToOtherShells <= SURFACE_CONTACT_TOLERANCE
                ? `, surface within ${SURFACE_CONTACT_TOLERANCE} unit of another shell`
                : `, bbox overlaps another shell but surface gap is ${
                    shell.surfaceGapToOtherShells >= SURFACE_GAP_SEARCH
                      ? `over ${SURFACE_GAP_SEARCH}`
                      : formatNumber(shell.surfaceGapToOtherShells)
                  } units`;
      lines.push(
        `Shell ${index + 1}: ${formatTriple(shell.bounds.size)} units at ` +
          `(${formatNumber(shell.bounds.min[0])}, ${formatNumber(shell.bounds.min[1])}, ${formatNumber(shell.bounds.min[2])}), ` +
          `volume ${formatNumber(shell.volume)} units³, ${shell.triangleCount} triangles, ` +
          `${shell.watertight ? 'watertight' : `open (${shell.boundaryEdgeCount} boundary edges)`}${gap}`
      );
    });
  }

  if (report.warnings.length > 0) {
    lines.push('');
    lines.push('⚠ Warnings:');
    for (const warning of report.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  return lines.join('\n');
}
