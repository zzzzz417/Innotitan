/** Assemble the same P1 elasticity coefficients in CSR for the larger recovered meshes.
 * Symmetric Gauss-Seidel preconditioning preserves the SPD operator needed by CG. */
export function sparseStiffness(
  tetrahedra: number[][],
  templates: Array<{ k: Float64Array }>,
  diagonal: Float64Array,
  fixed: Uint8Array
) {
  const ndof = diagonal.length,
    nodes = ndof / 3;
  const neighbors = Array.from({ length: nodes }, () => new Set<number>());
  for (const tet of tetrahedra) for (const a of tet) for (const b of tet) neighbors[a].add(b);
  const columns = neighbors.map((set) => [...set].sort((a, b) => a - b));
  const offsets = new Uint32Array(ndof + 1);
  for (let i = 0; i < ndof; i++)
    offsets[i + 1] = offsets[i] + 3 * columns[Math.floor(i / 3)].length;
  if (offsets[ndof] > 6_000_000)
    throw new Error('Stiffness memory budget exceeded / 刚度矩阵内存超出预算');
  const indices = new Uint32Array(offsets[ndof]),
    values = new Float64Array(indices.length);
  for (let i = 0; i < ndof; i++) {
    let n = offsets[i];
    for (const node of columns[Math.floor(i / 3)])
      for (let a = 0; a < 3; a++) indices[n++] = 3 * node + a;
  }
  for (let e = 0; e < tetrahedra.length; e++) {
    const tet = tetrahedra[e],
      k = templates[e].k;
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        const list = columns[tet[i]];
        let lo = 0,
          hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (list[mid] < tet[j]) lo = mid + 1;
          else hi = mid;
        }
        for (let a = 0; a < 3; a++)
          for (let b = 0; b < 3; b++)
            values[offsets[3 * tet[i] + a] + 3 * lo + b] += k[(3 * i + a) * 12 + 3 * j + b];
      }
  }
  const forward = new Float64Array(ndof);
  return {
    multiply(x: Float64Array, out: Float64Array, constrain = true) {
      for (let i = 0; i < ndof; i++) {
        if (constrain && fixed[i]) {
          out[i] = x[i];
          continue;
        }
        let value = 0;
        for (let n = offsets[i]; n < offsets[i + 1]; n++) value += values[n] * x[indices[n]];
        out[i] = value;
      }
    },
    precondition(r: Float64Array, z: Float64Array) {
      for (let i = 0; i < ndof; i++) {
        if (fixed[i]) {
          forward[i] = 0;
          continue;
        }
        let value = r[i];
        for (let n = offsets[i]; n < offsets[i + 1] && indices[n] < i; n++)
          value -= values[n] * forward[indices[n]];
        forward[i] = value / diagonal[i];
      }
      for (let i = ndof - 1; i >= 0; i--) {
        if (fixed[i]) {
          z[i] = 0;
          continue;
        }
        let value = 0;
        for (let n = offsets[i + 1] - 1; n >= offsets[i] && indices[n] > i; n--)
          value += values[n] * z[indices[n]];
        z[i] = forward[i] - value / diagonal[i];
      }
    },
  };
}
