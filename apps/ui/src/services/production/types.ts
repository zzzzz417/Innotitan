export type Vec3 = [number, number, number];
export type Axis = 0 | 1 | 2;
export interface ProductionMesh {
  positions: number[];
  triangles: number[];
  version: string;
  min: Vec3;
  max: Vec3;
  volume: number;
  closed: boolean;
  components: number;
  solidCount?: number;
  topologyIssues?: { openEdges: number; nonManifoldEdges: number; orientationConflicts: number };
}
export interface BoundaryRegion {
  mode: 'end' | 'local';
  offset: Vec3; // mm from the corresponding end-face center
  radius: number; // mm; local exterior surface patch
}
export interface MeshRefinement {
  center: Vec3; // model coordinates, mm
  radius: number; // half-width of the refinement box, mm
}
export interface SimulationInput {
  mesh: ProductionMesh;
  young: number;
  poisson: number;
  axis: Axis;
  fixedSide: 'min' | 'max';
  force: Vec3;
  resolution: number;
  fixedRegion?: BoundaryRegion;
  loadRegion?: BoundaryRegion;
  refinement?: MeshRefinement;
  /** Internal recovery mode: cap scanned space separately from actual solid elements. */
  gridBudget?: 'occupied';
}
export interface SimulationResult {
  positions: number[];
  surface: number[];
  displacement: number[];
  stress: number[];
  maxDisplacement: number;
  maxStress: number;
  residual: number;
  reaction: Vec3;
  iterations: number;
  elements: number;
  volumeError: number;
  cellSize: Vec3;
  gridCounts: Vec3;
  minCellSize?: Vec3;
  loadedArea: number;
  fixedArea?: number;
  loadCenter?: Vec3;
  fixedCenter?: Vec3;
  warnings: string[];
}
export interface BomRow {
  id: string;
  partNumber: string;
  name: string;
  quantity: number;
  material: string;
  process: string;
  revision: string;
  tolerance: string;
  finish: string;
  category?: string;
  specification?: string;
  unit?: string;
  /** Total weight of this row, including its quantity, in kg. Null means unknown. */
  weightKg?: number | null;
  weightBasis?: string;
  weightSources?: Array<{ title: string; url: string }>;
}
export type Process = 'cnc' | 'laser' | 'bend' | 'weld';
export interface ManufacturingSettings {
  process: Process;
  material: string;
  tolerance: string;
  finish: string;
  stock: Vec3;
  thickness: number;
}
export interface Finding {
  id: string;
  status: 'pass' | 'review' | 'error';
  zh: string;
  en: string;
}
