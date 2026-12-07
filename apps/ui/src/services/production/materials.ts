/** Approximate room-temperature trial values, not grade- or process-certified properties.
 * E is in MPa. Plastic Poisson ratios are isotropic modeling assumptions.
 * Printed infill, orientation, temperature and brand require measured inputs.
 * TPU E: UltiMaker TPU 95A TDS v2.01 (2025), XY tensile modulus 67 MPa.
 * Its nearly incompressible ν deliberately remains outside the current solver's range.
 */
export const SIMULATION_MATERIALS = [
  { id: 'pla', zh: 'PLA', en: 'PLA', young: 3000, poisson: 0.36 },
  { id: 'abs', zh: 'ABS', en: 'ABS', young: 2100, poisson: 0.35 },
  { id: 'petg', zh: 'PETG', en: 'PETG', young: 2200, poisson: 0.38 },
  { id: 'tpu95a', zh: 'TPU 95A（柔性）', en: 'TPU 95A (flexible)', young: 67, poisson: 0.49 },
  { id: 'aluminum6061', zh: '铝合金 6061', en: 'Aluminum 6061', young: 69000, poisson: 0.33 },
  { id: 'carbonSteel', zh: '碳钢', en: 'Carbon steel', young: 200000, poisson: 0.3 },
  { id: 'stainless304', zh: '不锈钢 304', en: 'Stainless steel 304', young: 193000, poisson: 0.29 },
] as const;
