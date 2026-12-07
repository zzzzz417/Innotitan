import * as THREE from 'three';
import type { LoadedPreviewModel } from '../components/three-viewer/types';

export type PrintStrategy = 'balanced' | 'support' | 'surface';
export type PrintIssue =
  | 'auto'
  | 'support-removal'
  | 'extrusion'
  | 'stringing'
  | 'warping'
  | 'layer-split'
  | 'bridging'
  | 'surface'
  | 'tolerance';

export type PrinterId = 'p1-series' | 'a2l' | 'h2c-single' | 'h2c-union' | 'a1' | 'x2d' | 'a1-mini';
export type MaterialId = 'pla' | 'petg' | 'abs' | 'tpu';

export interface PrintEnvironment {
  printerId: PrinterId;
  nozzleMm: number;
  materialId: MaterialId;
  layerHeightMm: number;
}

export interface PrinterPreset {
  id: PrinterId;
  nameZh: string;
  nameEn: string;
  buildVolumeMm: [number, number, number];
}

export interface MaterialPreset {
  id: MaterialId;
  name: string;
  densityGPerCm3: number;
  defaultSpoolPrice: number;
}

export const PRINTER_PRESETS: Record<PrinterId, PrinterPreset> = {
  'p1-series': {
    id: 'p1-series',
    nameZh: 'P1S / P1P / X1 系列',
    nameEn: 'P1S / P1P / X1 series',
    buildVolumeMm: [256, 256, 256],
  },
  a2l: {
    id: 'a2l',
    nameZh: 'A2L',
    nameEn: 'A2L',
    buildVolumeMm: [330, 320, 325],
  },
  'h2c-single': {
    id: 'h2c-single',
    nameZh: 'H2C 单喷嘴',
    nameEn: 'H2C single nozzle',
    buildVolumeMm: [325, 320, 320],
  },
  'h2c-union': {
    id: 'h2c-union',
    nameZh: 'H2C 双喷嘴并集',
    nameEn: 'H2C dual-nozzle union',
    buildVolumeMm: [330, 320, 325],
  },
  a1: {
    id: 'a1',
    nameZh: 'A1',
    nameEn: 'A1',
    buildVolumeMm: [256, 256, 256],
  },
  x2d: {
    id: 'x2d',
    nameZh: 'X2D 主热端',
    nameEn: 'X2D primary hotend',
    buildVolumeMm: [256, 256, 260],
  },
  'a1-mini': {
    id: 'a1-mini',
    nameZh: 'A1 mini',
    nameEn: 'A1 mini',
    buildVolumeMm: [180, 180, 180],
  },
};

export const MATERIAL_PRESETS: Record<MaterialId, MaterialPreset> = {
  pla: { id: 'pla', name: 'PLA', densityGPerCm3: 1.24, defaultSpoolPrice: 60 },
  petg: { id: 'petg', name: 'PETG', densityGPerCm3: 1.27, defaultSpoolPrice: 70 },
  abs: { id: 'abs', name: 'ABS', densityGPerCm3: 1.04, defaultSpoolPrice: 65 },
  tpu: { id: 'tpu', name: 'TPU', densityGPerCm3: 1.21, defaultSpoolPrice: 90 },
};

export const DEFAULT_PRINT_ENVIRONMENT: PrintEnvironment = {
  printerId: 'a1',
  nozzleMm: 0.4,
  materialId: 'pla',
  layerHeightMm: 0.16,
};

export type PrintRiskCode =
  | 'mesh-integrity'
  | 'overhang'
  | 'bed-contact'
  | 'build-volume'
  | 'thin-feature'
  | 'tall-model';

export interface PrintRisk {
  code: PrintRiskCode;
  severity: 'warning' | 'error' | 'pass';
  value?: number;
}

export type PrintSuggestionCode =
  | 'mesh-repair'
  | 'support'
  | 'layer-height'
  | 'adhesion'
  | 'orientation'
  | 'temperature'
  | 'retraction'
  | 'flow'
  | 'bridge-speed'
  | 'wall-compensation';

export interface PrintSuggestion {
  code: PrintSuggestionCode;
  current: string;
  recommended: string;
}

export interface PrintAnalysisResult {
  dimensionsMm: { width: number; depth: number; height: number };
  volumeMm3: number;
  surfaceAreaMm2: number;
  triangleCount: number;
  bottomContactAreaMm2: number;
  bottomContactRatio: number;
  overhangAreaMm2: number;
  overhangRatio: number;
  upwardAreaRatio: number;
  fitsBuildVolume: boolean;
  meshIntegrity: MeshIntegrityResult;
  score: number;
  risks: PrintRisk[];
  suggestions: PrintSuggestion[];
}

export interface MeshIntegrityResult {
  triangleCount: number;
  edgeCount: number;
  boundaryEdgeCount: number;
  nonManifoldEdgeCount: number;
  degenerateTriangleCount: number;
  duplicateTriangleCount: number;
  invalidVertexCount: number;
  shellCount: number;
  affectedTriangleCount: number;
  isWatertight: boolean;
  isManufacturingClosed: boolean;
}

interface TriangleSample {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  normal: THREE.Vector3;
  area: number;
}

export interface RecommendedPrintOrientation {
  id: 'original' | 'front' | 'back' | 'left' | 'right' | 'inverted';
  delta: THREE.Quaternion;
  score: number;
}

const OVERHANG_ANGLE_DEGREES = 45;
const OVERHANG_NORMAL_LIMIT = -Math.cos(THREE.MathUtils.degToRad(OVERHANG_ANGLE_DEGREES));
const UPWARD_NORMAL_LIMIT = Math.cos(THREE.MathUtils.degToRad(35));
const TOPOLOGY_VERTEX_TOLERANCE_MM = 1e-5;
const DEGENERATE_CROSS_LENGTH_SQ = 1e-12;

interface TopologyTriangle {
  points: [THREE.Vector3, THREE.Vector3, THREE.Vector3] | null;
}

interface MeshTopologyAnalysis {
  result: MeshIntegrityResult;
  affectedTriangleIndexes: ReadonlySet<number>;
  triangles: TopologyTriangle[];
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function isFiniteVector(vector: THREE.Vector3) {
  return Number.isFinite(vector.x) && Number.isFinite(vector.y) && Number.isFinite(vector.z);
}

function quantizeVertex(vector: THREE.Vector3) {
  return [vector.x, vector.y, vector.z]
    .map((coordinate) => Math.round(coordinate / TOPOLOGY_VERTEX_TOLERANCE_MM))
    .join(',');
}

function createEdgeKey(first: string, second: string) {
  return first < second ? `${first}|${second}` : `${second}|${first}`;
}

function findCollapsedBoundaryEdges(
  edgeTriangles: ReadonlyMap<string, number[]>,
  vertexPositions: ReadonlyMap<string, THREE.Vector3>
) {
  const adjacency = new Map<string, Array<{ vertexKey: string; edgeKey: string }>>();

  edgeTriangles.forEach((incidentTriangles, edgeKey) => {
    if (incidentTriangles.length !== 1) return;
    const [first, second] = edgeKey.split('|');
    if (!first || !second || first === second) return;
    const firstNeighbors = adjacency.get(first) ?? [];
    firstNeighbors.push({ vertexKey: second, edgeKey });
    adjacency.set(first, firstNeighbors);
    const secondNeighbors = adjacency.get(second) ?? [];
    secondNeighbors.push({ vertexKey: first, edgeKey });
    adjacency.set(second, secondNeighbors);
  });

  const collapsedEdges = new Set<string>();
  const visitedVertices = new Set<string>();
  adjacency.forEach((_, startVertex) => {
    if (visitedVertices.has(startVertex)) return;

    const componentVertices: string[] = [];
    const componentEdges = new Set<string>();
    const queue = [startVertex];
    visitedVertices.add(startVertex);
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const vertexKey = queue[cursor];
      componentVertices.push(vertexKey);
      for (const neighbor of adjacency.get(vertexKey) ?? []) {
        componentEdges.add(neighbor.edgeKey);
        if (!visitedVertices.has(neighbor.vertexKey)) {
          visitedVertices.add(neighbor.vertexKey);
          queue.push(neighbor.vertexKey);
        }
      }
    }

    const isClosedLoop =
      componentVertices.length >= 3 &&
      componentEdges.size === componentVertices.length &&
      componentVertices.every((vertexKey) => adjacency.get(vertexKey)?.length === 2);
    if (!isClosedLoop) return;

    const points = componentVertices
      .map((vertexKey) => vertexPositions.get(vertexKey))
      .filter((point): point is THREE.Vector3 => Boolean(point));
    if (points.length !== componentVertices.length) return;

    const origin = points[0];
    const farthest = points.reduce((candidate, point) =>
      point.distanceToSquared(origin) > candidate.distanceToSquared(origin) ? point : candidate
    );
    const direction = farthest.clone().sub(origin);
    const directionLength = direction.length();
    const isCollapsed =
      directionLength <= TOPOLOGY_VERTEX_TOLERANCE_MM ||
      points.every(
        (point) =>
          direction.clone().cross(point.clone().sub(origin)).length() / directionLength <=
          TOPOLOGY_VERTEX_TOLERANCE_MM
      );
    if (isCollapsed) {
      componentEdges.forEach((edgeKey) => collapsedEdges.add(edgeKey));
    }
  });

  return collapsedEdges;
}

function analyzeMeshTopology(
  model: LoadedPreviewModel,
  includeTrianglePoints = false
): MeshTopologyAnalysis {
  model.root.updateMatrixWorld(true);

  const triangles: TopologyTriangle[] = [];
  const affectedTriangleIndexes = new Set<number>();
  const edgeTriangles = new Map<string, number[]>();
  const vertexPositions = new Map<string, THREE.Vector3>();
  const firstTriangleByFace = new Map<string, number>();
  const topologyTriangleIndexes = new Set<number>();
  const parents: number[] = [];
  let degenerateTriangleCount = 0;
  let duplicateTriangleCount = 0;
  let invalidVertexCount = 0;
  let totalTriangleCount = 0;

  const findRoot = (index: number): number => {
    const parent = parents[index];
    if (parent === index) return index;
    parents[index] = findRoot(parent);
    return parents[index];
  };
  const union = (first: number, second: number) => {
    const firstRoot = findRoot(first);
    const secondRoot = findRoot(second);
    if (firstRoot !== secondRoot) parents[secondRoot] = firstRoot;
  };

  for (const mesh of model.meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;

    const index = mesh.geometry.index;
    const meshTriangleCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);

    for (
      let localTriangleIndex = 0;
      localTriangleIndex < meshTriangleCount;
      localTriangleIndex += 1
    ) {
      const triangleIndex = totalTriangleCount;
      totalTriangleCount += 1;
      parents[triangleIndex] = triangleIndex;
      const offset = localTriangleIndex * 3;
      const vertexIndexes = [
        index ? index.getX(offset) : offset,
        index ? index.getX(offset + 1) : offset + 1,
        index ? index.getX(offset + 2) : offset + 2,
      ];
      const points = vertexIndexes.map((vertexIndex) =>
        new THREE.Vector3()
          .fromBufferAttribute(position, vertexIndex)
          .applyMatrix4(mesh.matrixWorld)
      ) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
      const invalidVertices = points.filter((point) => !isFiniteVector(point)).length;

      invalidVertexCount += invalidVertices;
      if (invalidVertices > 0) {
        affectedTriangleIndexes.add(triangleIndex);
        if (includeTrianglePoints) triangles[triangleIndex] = { points: null };
        continue;
      }

      if (includeTrianglePoints) triangles[triangleIndex] = { points };
      const vertexKeys = points.map(quantizeVertex) as [string, string, string];
      vertexKeys.forEach((vertexKey, index) => {
        if (!vertexPositions.has(vertexKey)) vertexPositions.set(vertexKey, points[index].clone());
      });
      const uniqueVertexCount = new Set(vertexKeys).size;
      const crossLengthSq = new THREE.Vector3()
        .subVectors(points[1], points[0])
        .cross(new THREE.Vector3().subVectors(points[2], points[0]))
        .lengthSq();

      if (uniqueVertexCount < 3 || crossLengthSq <= DEGENERATE_CROSS_LENGTH_SQ) {
        degenerateTriangleCount += 1;
        affectedTriangleIndexes.add(triangleIndex);
        continue;
      }

      const faceKey = [...vertexKeys].sort().join('|');
      const duplicateOf = firstTriangleByFace.get(faceKey);
      if (duplicateOf !== undefined) {
        duplicateTriangleCount += 1;
        affectedTriangleIndexes.add(duplicateOf);
        affectedTriangleIndexes.add(triangleIndex);
        continue;
      }
      firstTriangleByFace.set(faceKey, triangleIndex);
      topologyTriangleIndexes.add(triangleIndex);

      const edges: Array<[string, string]> = [
        [vertexKeys[0], vertexKeys[1]],
        [vertexKeys[1], vertexKeys[2]],
        [vertexKeys[2], vertexKeys[0]],
      ];
      for (const [first, second] of edges) {
        const edgeKey = createEdgeKey(first, second);
        const incidentTriangles = edgeTriangles.get(edgeKey);
        if (incidentTriangles) {
          incidentTriangles.push(triangleIndex);
        } else {
          edgeTriangles.set(edgeKey, [triangleIndex]);
        }
      }
    }
  }

  const collapsedBoundaryEdges = findCollapsedBoundaryEdges(edgeTriangles, vertexPositions);
  let boundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  for (const [edgeKey, incidentTriangles] of edgeTriangles) {
    if (incidentTriangles.length === 1) {
      if (collapsedBoundaryEdges.has(edgeKey)) continue;
      boundaryEdgeCount += 1;
      affectedTriangleIndexes.add(incidentTriangles[0]);
    } else {
      const first = incidentTriangles[0];
      for (let index = 1; index < incidentTriangles.length; index += 1) {
        union(first, incidentTriangles[index]);
      }
      if (incidentTriangles.length > 2) {
        nonManifoldEdgeCount += 1;
        incidentTriangles.forEach((triangleIndex) => affectedTriangleIndexes.add(triangleIndex));
      }
    }
  }

  const shellCount = new Set(
    [...topologyTriangleIndexes].map((triangleIndex) => findRoot(triangleIndex))
  ).size;
  const isWatertight =
    topologyTriangleIndexes.size > 0 && boundaryEdgeCount === 0 && nonManifoldEdgeCount === 0;
  const isManufacturingClosed =
    isWatertight &&
    degenerateTriangleCount === 0 &&
    duplicateTriangleCount === 0 &&
    invalidVertexCount === 0;

  return {
    result: {
      triangleCount: totalTriangleCount,
      edgeCount: edgeTriangles.size,
      boundaryEdgeCount,
      nonManifoldEdgeCount,
      degenerateTriangleCount,
      duplicateTriangleCount,
      invalidVertexCount,
      shellCount,
      affectedTriangleCount: affectedTriangleIndexes.size,
      isWatertight,
      isManufacturingClosed,
    },
    affectedTriangleIndexes,
    triangles,
  };
}

export function analyzeMeshIntegrity(model: LoadedPreviewModel): MeshIntegrityResult {
  return analyzeMeshTopology(model).result;
}

function forEachWorldTriangle(
  model: LoadedPreviewModel,
  callback: (triangle: TriangleSample) => void
) {
  model.root.updateMatrixWorld(true);

  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const cross = new THREE.Vector3();

  for (const mesh of model.meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;

    const index = mesh.geometry.index;
    const triangleCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);

    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
      const offset = triangleIndex * 3;
      const ai = index ? index.getX(offset) : offset;
      const bi = index ? index.getX(offset + 1) : offset + 1;
      const ci = index ? index.getX(offset + 2) : offset + 2;

      a.fromBufferAttribute(position, ai).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(position, bi).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(position, ci).applyMatrix4(mesh.matrixWorld);

      if (!isFiniteVector(a) || !isFiniteVector(b) || !isFiniteVector(c)) continue;

      ab.subVectors(b, a);
      ac.subVectors(c, a);
      cross.crossVectors(ab, ac);
      const doubleArea = cross.length();
      if (doubleArea <= Number.EPSILON) continue;

      callback({
        a: a.clone(),
        b: b.clone(),
        c: c.clone(),
        normal: cross.clone().divideScalar(doubleArea),
        area: doubleArea / 2,
      });
    }
  }
}

function collectTriangles(model: LoadedPreviewModel): TriangleSample[] {
  const triangles: TriangleSample[] = [];
  forEachWorldTriangle(model, (triangle) => triangles.push(triangle));
  return triangles;
}

function transformTriangles(
  triangles: TriangleSample[],
  delta?: THREE.Quaternion
): TriangleSample[] {
  if (!delta || delta.equals(new THREE.Quaternion())) {
    return triangles;
  }

  const bounds = new THREE.Box3();
  for (const triangle of triangles) {
    bounds.expandByPoint(triangle.a);
    bounds.expandByPoint(triangle.b);
    bounds.expandByPoint(triangle.c);
  }
  const center = bounds.getCenter(new THREE.Vector3());

  return triangles.map((triangle) => ({
    a: triangle.a.clone().sub(center).applyQuaternion(delta).add(center),
    b: triangle.b.clone().sub(center).applyQuaternion(delta).add(center),
    c: triangle.c.clone().sub(center).applyQuaternion(delta).add(center),
    normal: triangle.normal.clone().applyQuaternion(delta).normalize(),
    area: triangle.area,
  }));
}

function buildSuggestions(
  issue: PrintIssue,
  environment: PrintEnvironment,
  overhangRatio: number,
  bottomContactRatio: number,
  meshIntegrity: MeshIntegrityResult
): PrintSuggestion[] {
  const suggestions: PrintSuggestion[] = [];

  if (!meshIntegrity.isManufacturingClosed) {
    suggestions.push({ code: 'mesh-repair', current: 'detected', recommended: 'repair' });
  }
  if (overhangRatio >= 0.02 || issue === 'support-removal' || issue === 'bridging') {
    suggestions.push({ code: 'support', current: 'off', recommended: 'critical' });
  }
  suggestions.push({
    code: 'layer-height',
    current: `${environment.layerHeightMm.toFixed(2)} mm`,
    recommended:
      issue === 'surface' && environment.layerHeightMm > 0.12
        ? `${Math.max(0.08, environment.layerHeightMm - 0.04).toFixed(2)} mm`
        : 'keep',
  });
  if (bottomContactRatio < 0.04 || issue === 'warping') {
    suggestions.push({ code: 'adhesion', current: 'skirt', recommended: 'brim' });
  }
  if (overhangRatio >= 0.08) {
    suggestions.push({ code: 'orientation', current: 'current', recommended: 'recommended' });
  }

  const issueSuggestion: Partial<Record<PrintIssue, PrintSuggestion>> = {
    extrusion: { code: 'flow', current: '100%', recommended: 'calibrate' },
    stringing: { code: 'retraction', current: 'default', recommended: 'tune' },
    'layer-split': { code: 'temperature', current: 'default', recommended: '+5–10 °C' },
    bridging: { code: 'bridge-speed', current: 'default', recommended: '20–30 mm/s' },
    tolerance: { code: 'wall-compensation', current: '0.00 mm', recommended: 'calibrate' },
  };
  const targetedSuggestion = issueSuggestion[issue];
  if (targetedSuggestion && !suggestions.some((item) => item.code === targetedSuggestion.code)) {
    suggestions.push(targetedSuggestion);
  }

  return suggestions.slice(0, 4);
}

function analyzeTriangles(
  triangles: TriangleSample[],
  environment: PrintEnvironment,
  issue: PrintIssue,
  meshIntegrity: MeshIntegrityResult
): PrintAnalysisResult {
  const bounds = new THREE.Box3();
  let surfaceAreaMm2 = 0;
  let signedVolumeMm3 = 0;

  for (const triangle of triangles) {
    bounds.expandByPoint(triangle.a);
    bounds.expandByPoint(triangle.b);
    bounds.expandByPoint(triangle.c);
    surfaceAreaMm2 += triangle.area;
    signedVolumeMm3 += triangle.a.dot(new THREE.Vector3().crossVectors(triangle.b, triangle.c)) / 6;
  }

  const size = bounds.getSize(new THREE.Vector3());
  const footprintArea = Math.max(size.x * size.z, 0.0001);
  const bottomTolerance = Math.max(environment.layerHeightMm * 0.75, size.y * 0.001, 0.01);
  let bottomContactAreaMm2 = 0;
  let overhangAreaMm2 = 0;
  let upwardAreaMm2 = 0;

  for (const triangle of triangles) {
    const isOnBed =
      Math.abs(triangle.a.y - bounds.min.y) <= bottomTolerance &&
      Math.abs(triangle.b.y - bounds.min.y) <= bottomTolerance &&
      Math.abs(triangle.c.y - bounds.min.y) <= bottomTolerance;

    if (isOnBed) {
      bottomContactAreaMm2 += triangle.area * Math.abs(triangle.normal.y);
    } else if (triangle.normal.y < OVERHANG_NORMAL_LIMIT) {
      overhangAreaMm2 += triangle.area;
    }

    if (triangle.normal.y > UPWARD_NORMAL_LIMIT) {
      upwardAreaMm2 += triangle.area;
    }
  }

  const bottomContactRatio = clamp(bottomContactAreaMm2 / footprintArea, 0, 1);
  const overhangRatio = surfaceAreaMm2 > 0 ? overhangAreaMm2 / surfaceAreaMm2 : 0;
  const upwardAreaRatio = surfaceAreaMm2 > 0 ? upwardAreaMm2 / surfaceAreaMm2 : 0;
  const printer = PRINTER_PRESETS[environment.printerId];
  const dimensionsMm = { width: size.x, depth: size.z, height: size.y };
  const fitsBuildVolume =
    dimensionsMm.width <= printer.buildVolumeMm[0] &&
    dimensionsMm.depth <= printer.buildVolumeMm[1] &&
    dimensionsMm.height <= printer.buildVolumeMm[2];
  const minDimension = Math.min(size.x, size.y, size.z);
  const footprintMin = Math.max(Math.min(size.x, size.z), 0.001);

  const risks: PrintRisk[] = [];
  risks.push({
    code: 'mesh-integrity',
    severity: meshIntegrity.isManufacturingClosed
      ? 'pass'
      : meshIntegrity.boundaryEdgeCount > 0 ||
          meshIntegrity.nonManifoldEdgeCount > 0 ||
          meshIntegrity.invalidVertexCount > 0
        ? 'error'
        : 'warning',
    value: meshIntegrity.affectedTriangleCount,
  });
  if (!fitsBuildVolume) {
    risks.push({ code: 'build-volume', severity: 'error' });
  }
  if (overhangRatio >= 0.02) {
    risks.push({ code: 'overhang', severity: 'warning', value: overhangRatio });
  } else {
    risks.push({ code: 'overhang', severity: 'pass', value: overhangRatio });
  }
  if (bottomContactRatio < 0.04) {
    risks.push({ code: 'bed-contact', severity: 'warning', value: bottomContactRatio });
  } else {
    risks.push({ code: 'bed-contact', severity: 'pass', value: bottomContactRatio });
  }
  if (minDimension < environment.nozzleMm * 2) {
    risks.push({ code: 'thin-feature', severity: 'warning', value: minDimension });
  }
  if (size.y / footprintMin > 4) {
    risks.push({ code: 'tall-model', severity: 'warning', value: size.y / footprintMin });
  }

  const issuePenalty = issue === 'auto' ? 0 : 3;
  const affectedTriangleRatio =
    meshIntegrity.triangleCount > 0
      ? meshIntegrity.affectedTriangleCount / meshIntegrity.triangleCount
      : 1;
  const meshIntegrityPenalty = meshIntegrity.isManufacturingClosed
    ? 0
    : (meshIntegrity.isWatertight ? 10 : 24) + Math.min(12, affectedTriangleRatio * 40);
  const score = Math.round(
    clamp(
      100 -
        overhangRatio * 180 -
        Math.max(0, 0.04 - bottomContactRatio) * 450 -
        (fitsBuildVolume ? 0 : 35) -
        (minDimension < environment.nozzleMm * 2 ? 12 : 0) -
        (size.y / footprintMin > 4 ? 8 : 0) -
        meshIntegrityPenalty -
        issuePenalty,
      0,
      100
    )
  );

  return {
    dimensionsMm,
    volumeMm3: Math.abs(signedVolumeMm3),
    surfaceAreaMm2,
    triangleCount: meshIntegrity.triangleCount,
    bottomContactAreaMm2,
    bottomContactRatio,
    overhangAreaMm2,
    overhangRatio,
    upwardAreaRatio,
    fitsBuildVolume,
    meshIntegrity,
    score,
    risks,
    suggestions: buildSuggestions(
      issue,
      environment,
      overhangRatio,
      bottomContactRatio,
      meshIntegrity
    ),
  };
}

export function analyzePrintability(
  model: LoadedPreviewModel,
  environment: PrintEnvironment,
  issue: PrintIssue = 'auto'
): PrintAnalysisResult {
  const meshIntegrity = analyzeMeshIntegrity(model);
  return analyzeTriangles(collectTriangles(model), environment, issue, meshIntegrity);
}

export function recommendPrintOrientation(
  model: LoadedPreviewModel,
  environment: PrintEnvironment,
  strategy: PrintStrategy,
  issue: PrintIssue = 'auto'
): RecommendedPrintOrientation {
  const triangles = collectTriangles(model);
  const meshIntegrity = analyzeMeshIntegrity(model);
  const candidates: Array<Omit<RecommendedPrintOrientation, 'score'>> = [
    { id: 'original', delta: new THREE.Quaternion() },
    {
      id: 'front',
      delta: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2),
    },
    {
      id: 'back',
      delta: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2),
    },
    {
      id: 'left',
      delta: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2),
    },
    {
      id: 'right',
      delta: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2),
    },
    {
      id: 'inverted',
      delta: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI),
    },
  ];

  const scored = candidates.map((candidate) => {
    const analysis = analyzeTriangles(
      transformTriangles(triangles, candidate.delta),
      environment,
      issue,
      meshIntegrity
    );
    const strategyScore =
      strategy === 'support'
        ? 100 - analysis.overhangRatio * 320 + analysis.bottomContactRatio * 18
        : strategy === 'surface'
          ? analysis.score + analysis.upwardAreaRatio * 28 - analysis.overhangRatio * 80
          : analysis.score + analysis.bottomContactRatio * 10;
    return { ...candidate, score: strategyScore };
  });

  return scored.reduce((best, candidate) => (candidate.score > best.score ? candidate : best));
}

export function createOverhangOverlayGeometry(
  model: LoadedPreviewModel,
  environment: PrintEnvironment
): THREE.BufferGeometry {
  const positions: number[] = [];
  const bounds = new THREE.Box3().setFromObject(model.root);
  const size = bounds.getSize(new THREE.Vector3());
  const bottomTolerance = Math.max(environment.layerHeightMm * 0.75, size.y * 0.001, 0.01);
  const offset = Math.max(size.length() * 0.00035, 0.005);

  forEachWorldTriangle(model, (triangle) => {
    const isOnBed =
      Math.abs(triangle.a.y - bounds.min.y) <= bottomTolerance &&
      Math.abs(triangle.b.y - bounds.min.y) <= bottomTolerance &&
      Math.abs(triangle.c.y - bounds.min.y) <= bottomTolerance;
    if (isOnBed || triangle.normal.y >= OVERHANG_NORMAL_LIMIT) return;

    const normalOffset = triangle.normal.clone().multiplyScalar(offset);
    for (const point of [triangle.a, triangle.b, triangle.c]) {
      const shifted = point.clone().add(normalOffset);
      positions.push(shifted.x, shifted.y, shifted.z);
    }
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export interface MeshIssueOverlayGeometry {
  faces: THREE.BufferGeometry;
  edges: THREE.BufferGeometry;
}

export function createMeshIssueOverlayGeometry(
  model: LoadedPreviewModel
): MeshIssueOverlayGeometry {
  const { affectedTriangleIndexes, triangles } = analyzeMeshTopology(model, true);
  const bounds = new THREE.Box3().setFromObject(model.root);
  const size = bounds.getSize(new THREE.Vector3());
  const offset = Math.max(size.length() * 0.00055, 0.007);
  const facePositions: number[] = [];
  const edgePositions: number[] = [];

  affectedTriangleIndexes.forEach((triangleIndex) => {
    const triangle = triangles[triangleIndex]?.points;
    if (!triangle) return;

    const normal = new THREE.Vector3()
      .subVectors(triangle[1], triangle[0])
      .cross(new THREE.Vector3().subVectors(triangle[2], triangle[0]));
    if (normal.lengthSq() > DEGENERATE_CROSS_LENGTH_SQ) {
      normal.normalize().multiplyScalar(offset);
    } else {
      normal.set(0, 0, 0);
    }

    const shiftedTriangle = triangle.map((point) => point.clone().add(normal)) as [
      THREE.Vector3,
      THREE.Vector3,
      THREE.Vector3,
    ];
    for (const point of shiftedTriangle) facePositions.push(point.x, point.y, point.z);

    const triangleEdges: Array<[THREE.Vector3, THREE.Vector3]> = [
      [shiftedTriangle[0], shiftedTriangle[1]],
      [shiftedTriangle[1], shiftedTriangle[2]],
      [shiftedTriangle[2], shiftedTriangle[0]],
    ];
    for (const [start, end] of triangleEdges) {
      edgePositions.push(start.x, start.y, start.z, end.x, end.y, end.z);
    }
  });

  const faces = new THREE.BufferGeometry();
  faces.setAttribute('position', new THREE.Float32BufferAttribute(facePositions, 3));
  faces.computeVertexNormals();

  const edges = new THREE.BufferGeometry();
  edges.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));

  return { faces, edges };
}
