// D3Q19; opposite pairs are adjacent after rest. f buffers contain post-collision populations.
export const C = [
  [0, 0, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
  [1, 1, 0],
  [-1, -1, 0],
  [1, -1, 0],
  [-1, 1, 0],
  [1, 0, 1],
  [-1, 0, -1],
  [1, 0, -1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, -1],
  [0, 1, -1],
  [0, -1, 1],
];
export const W = C.map((_, i) => (i === 0 ? 1 / 3 : i < 7 ? 1 / 18 : 1 / 36));
export const OPP = C.map((_, i) => (i === 0 ? 0 : i % 2 ? i + 1 : i - 1));
export function equilibrium(rho: number, u: number[]): number[] {
  const u2 = u.reduce((s, v) => s + v * v, 0);
  return C.map((c, i) => {
    const cu = c.reduce((s, v, a) => s + v * u[a], 0);
    return W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * u2);
  });
}

// Weighted orthonormal moments. First 4 are conserved; next 6 span all quadratic
// moments and relax with the physical viscosity; remaining kinetic modes relax at 1.
// Projection is M^-1 S M; Gram-Schmidt is done once in double precision, not on GPU.
function makeBasis() {
  const polynomials = [
    () => 1,
    (x: number) => x,
    (_x: number, y: number) => y,
    (_x: number, _y: number, z: number) => z,
    (x: number) => x * x,
    (_x: number, y: number) => y * y,
    (_x: number, _y: number, z: number) => z * z,
    (x: number, y: number) => x * y,
    (x: number, _y: number, z: number) => x * z,
    (_x: number, y: number, z: number) => y * z,
  ];
  const rows: number[][] = [];
  for (const p of polynomials) {
    let row = C.map(([x, y, z]) => p(x, y, z));
    for (const prior of rows) {
      const dot = row.reduce((sum, v, i) => sum + W[i] * v * prior[i], 0);
      row = row.map((v, i) => v - dot * prior[i]);
    }
    const norm = Math.sqrt(row.reduce((sum, v, i) => sum + W[i] * v * v, 0));
    rows.push(row.map((v) => (Math.abs(v / norm) < 1e-12 ? 0 : v / norm)));
  }
  return rows;
}
export const MOMENTS = makeBasis();
export function collide(f: number[], tau: number, acceleration = [0, 0, 0]): number[] {
  const rho = f.reduce((a, b) => a + b, 0);
  const u = [0, 1, 2].map((a) => f.reduce((s, v, i) => s + C[i][a] * v, 0) / rho);
  const eq = equilibrium(rho, u);
  const moments = MOMENTS.slice(4).map((row) => row.reduce((s, v, i) => s + v * (f[i] - eq[i]), 0));
  const shifted = equilibrium(
    rho,
    u.map((v, i) => v + acceleration[i])
  );
  return f.map(
    (_, i) =>
      shifted[i] + W[i] * (1 - 1 / tau) * moments.reduce((s, m, k) => s + MOMENTS[k + 4][i] * m, 0)
  );
}

/** Small numerical oracle only; production never falls back to CPU simulation. */
export function referenceStep(
  input: Float32Array,
  counts: number[],
  tau: number,
  solid = new Uint32Array(input.length / 19),
  acceleration = [0, 0, 0]
) {
  const [nx, ny, nz] = counts,
    out = new Float32Array(input.length);
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const n = x + nx * (y + ny * z);
        if (solid[n]) continue;
        const f = C.map(([cx, cy, cz], q) => {
          const j = ((x - cx + nx) % nx) + nx * (((y - cy + ny) % ny) + ny * ((z - cz + nz) % nz));
          return solid[j] ? input[n * 19 + OPP[q]] : input[j * 19 + q];
        });
        out.set(collide(f, tau, acceleration), n * 19);
      }
  return out;
}
