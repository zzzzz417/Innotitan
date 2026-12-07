import type { ProductionMesh, Vec3 } from '../../production/types';

export interface AeroSettings {
  speed: number;
  direction: Vec3;
  density: number;
  viscosity: number;
  temperature: number;
  resolution: number;
  upstream: number;
  downstream: number;
  lateral: number;
  steps: number;
  referenceArea: number; // m²; zero selects the voxel projected union
}
export const DEFAULT_AERO_SETTINGS: AeroSettings = {
  speed: 0.01,
  direction: [1, 0, 0],
  density: 1.225,
  viscosity: 1.5e-5,
  temperature: 20,
  resolution: 8,
  upstream: 3,
  downstream: 6,
  lateral: 3,
  steps: 1600,
  referenceArea: 0,
};
export interface AeroGrid {
  counts: Vec3;
  cells: number;
  dx: number;
  dt: number;
  tau: number;
  latticeSpeed: number;
  reynolds: number;
  mach: number;
  length: number;
  min: Vec3; // flow coordinates, m
  basis: [Vec3, Vec3, Vec3]; // flow axes expressed in model coordinates
  bodyMin: Vec3;
  bodyMax: Vec3;
  estimatedBytes: number;
  flowThroughSteps: number;
}
export interface AeroDomain {
  grid: AeroGrid;
  solid: Uint32Array;
  referenceArea: number;
  volumeError: number;
  solidCells: number;
  meshReport?: AeroMeshReport;
}
export interface AeroMeshReport {
  requestedResolution: number;
  resolvedResolution: number;
  ignoredCavityShells: number;
  attempts: Array<{ resolution: number; reason: string }>;
}
export interface AeroDiagnostics {
  step: number;
  seconds: number;
  force: Vec3; // flow coordinates, N
  cd: number;
  cl: number;
  mass: number;
  maxMach: number;
  densityMin: number;
  densityMax: number;
  relativeChange: number;
  stable: boolean;
}
export interface AeroSample {
  grid: AeroGrid;
  velocity: Float32Array; // xyz m/s + gauge pressure Pa, every cell
  solid: Uint32Array;
  diagnostics: AeroDiagnostics;
  referenceArea: number;
  volumeError: number;
  history: AeroDiagnostics[];
  meshReport?: AeroMeshReport;
}
export interface AeroVisualization {
  kind: 'aerodynamics';
  version: string;
  mesh: ProductionMesh;
  grid: AeroGrid;
  sample: AeroSample | null;
  field: 'velocity' | 'pressure';
  slice: number;
  streamlines: boolean;
  focus: number;
}
export type AeroCommand =
  | { type: 'start'; jobId: string; meshes: ProductionMesh[]; settings: AeroSettings }
  | { type: 'pause' | 'resume' | 'cancel'; jobId: string };
export type AeroEvent =
  | { type: 'stage'; jobId: string; stage: string }
  | { type: 'sample' | 'completed'; jobId: string; sample: AeroSample }
  | { type: 'paused'; jobId: string }
  | { type: 'mesh'; jobId: string; grid: AeroGrid; report: AeroMeshReport }
  | { type: 'error'; jobId: string; error: string; bodyIndex?: number };
