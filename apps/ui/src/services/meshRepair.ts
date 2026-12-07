import * as THREE from 'three';
import type { LoadedPreviewModel } from '../components/three-viewer/types';
import { convertOffTo3mf } from './offTo3mf';
import { analyzeMeshIntegrity, type MeshIntegrityResult } from './printAnalysis';

type TriangleIndexes = [number, number, number];

interface RepairTriangle {
  indexes: TriangleIndexes;
  sourceIndex: number | null;
  addedByRepair: boolean;
  materialIndex: number;
  sourceNormals: [THREE.Vector3, THREE.Vector3, THREE.Vector3] | null;
}

interface EdgeReference {
  triangleIndex: number;
  from: number;
  to: number;
  direction: 1 | -1;
}

interface WorldTriangle {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  materialIndex: number;
  normals: [THREE.Vector3, THREE.Vector3, THREE.Vector3] | null;
}

export type MeshRepairUnsafeReason = 'shape-change' | 'no-improvement';

export interface MeshRepairReport {
  before: MeshIntegrityResult;
  after: MeshIntegrityResult;
  sourceTriangleCount: number;
  outputTriangleCount: number;
  weldedVertexCount: number;
  removedInvalidTriangleCount: number;
  removedDegenerateTriangleCount: number;
  removedDuplicateTriangleCount: number;
  reorientedTriangleCount: number;
  filledHoleCount: number;
  addedTriangleCount: number;
  addedSurfaceAreaMm2: number;
  addedSurfaceAreaRatio: number;
  skippedUnsafeHoleCount: number;
  changed: boolean;
  safeToApply: boolean;
  unsafeReason: MeshRepairUnsafeReason | null;
  fullyRepaired: boolean;
}

export interface MeshRepairResult {
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  report: MeshRepairReport;
}

const MIN_WELD_TOLERANCE_MM = 1e-5;
const MAX_PLANAR_HOLE_VERTICES = 512;
const DEGENERATE_CROSS_LENGTH_SQ = 1e-12;
const PREVIEW_CREASE_ANGLE_RADIANS = Math.PI / 3;
const MAX_AUTOMATIC_HOLE_AREA_RATIO = 0.01;
const MAX_AUTOMATIC_HOLE_DIAGONAL_RATIO = 0.2;

function isFiniteVector(point: THREE.Vector3) {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function edgeKey(first: number, second: number) {
  return first < second ? `${first}|${second}` : `${second}|${first}`;
}

function spatialCellKey(point: THREE.Vector3, tolerance: number) {
  return `${Math.floor(point.x / tolerance)},${Math.floor(point.y / tolerance)},${Math.floor(
    point.z / tolerance
  )}`;
}

function collectWorldTriangles(model: LoadedPreviewModel): {
  triangles: Array<WorldTriangle | null>;
  bounds: THREE.Box3;
  materials: THREE.Material[];
} {
  model.root.updateMatrixWorld(true);
  const triangles: Array<WorldTriangle | null> = [];
  const bounds = new THREE.Box3();
  const materials: THREE.Material[] = [];
  const materialIndexes = new Map<string, number>();

  const getMaterialIndex = (material: THREE.Material) => {
    const existing = materialIndexes.get(material.uuid);
    if (existing !== undefined) return existing;
    const index = materials.length;
    materials.push(material);
    materialIndexes.set(material.uuid, index);
    return index;
  };

  for (const mesh of model.meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;

    const index = mesh.geometry.index;
    const normal = mesh.geometry.getAttribute('normal');
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const meshMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const triangleCount = index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
      const offset = triangleIndex * 3;
      const indexes = [
        index ? index.getX(offset) : offset,
        index ? index.getX(offset + 1) : offset + 1,
        index ? index.getX(offset + 2) : offset + 2,
      ];
      const points = indexes.map((vertexIndex) =>
        new THREE.Vector3()
          .fromBufferAttribute(position, vertexIndex)
          .applyMatrix4(mesh.matrixWorld)
      ) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];

      if (!points.every(isFiniteVector)) {
        triangles.push(null);
        continue;
      }

      points.forEach((point) => bounds.expandByPoint(point));
      const group = mesh.geometry.groups.find(
        (candidate) => offset >= candidate.start && offset < candidate.start + candidate.count
      );
      const material = meshMaterials[group?.materialIndex ?? 0] ?? meshMaterials[0];
      triangles.push({
        a: points[0],
        b: points[1],
        c: points[2],
        materialIndex: getMaterialIndex(material),
        normals: normal
          ? (indexes.map((vertexIndex) =>
              new THREE.Vector3()
                .fromBufferAttribute(normal, vertexIndex)
                .applyNormalMatrix(normalMatrix)
                .normalize()
            ) as [THREE.Vector3, THREE.Vector3, THREE.Vector3])
          : null,
      });
    }
  }

  return { triangles, bounds, materials };
}

function createVertexWelder(tolerance: number) {
  const vertices: THREE.Vector3[] = [];
  const cells = new Map<string, number[]>();
  const toleranceSq = tolerance * tolerance;
  let nearCoincidentMergeCount = 0;

  const add = (point: THREE.Vector3) => {
    const x = Math.floor(point.x / tolerance);
    const y = Math.floor(point.y / tolerance);
    const z = Math.floor(point.z / tolerance);

    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const candidates = cells.get(`${x + dx},${y + dy},${z + dz}`);
          if (!candidates) continue;
          for (const candidateIndex of candidates) {
            const distanceSq = vertices[candidateIndex].distanceToSquared(point);
            if (distanceSq <= toleranceSq) {
              if (distanceSq > Number.EPSILON * Number.EPSILON) {
                nearCoincidentMergeCount += 1;
              }
              return candidateIndex;
            }
          }
        }
      }
    }

    const index = vertices.length;
    vertices.push(point.clone());
    const key = spatialCellKey(point, tolerance);
    const bucket = cells.get(key);
    if (bucket) bucket.push(index);
    else cells.set(key, [index]);
    return index;
  };

  return {
    vertices,
    add,
    getNearCoincidentMergeCount: () => nearCoincidentMergeCount,
  };
}

function buildEdgeMap(triangles: RepairTriangle[]) {
  const edges = new Map<string, EdgeReference[]>();
  triangles.forEach((triangle, triangleIndex) => {
    const [a, b, c] = triangle.indexes;
    const directedEdges: Array<[number, number]> = [
      [a, b],
      [b, c],
      [c, a],
    ];
    directedEdges.forEach(([from, to]) => {
      const key = edgeKey(from, to);
      const direction: 1 | -1 = from < to ? 1 : -1;
      const references = edges.get(key);
      const reference = { triangleIndex, from, to, direction };
      if (references) references.push(reference);
      else edges.set(key, [reference]);
    });
  });
  return edges;
}

function orientConnectedTriangles(triangles: RepairTriangle[]) {
  const edges = buildEdgeMap(triangles);
  const neighbors = new Map<number, Array<{ index: number; sameDirection: boolean }>>();
  const parents = triangles.map((_, index) => index);
  const find = (index: number): number => {
    if (parents[index] === index) return index;
    parents[index] = find(parents[index]);
    return parents[index];
  };
  const union = (first: number, second: number) => {
    const firstRoot = find(first);
    const secondRoot = find(second);
    if (firstRoot !== secondRoot) parents[secondRoot] = firstRoot;
  };

  for (const references of edges.values()) {
    if (references.length !== 2) continue;
    const [first, second] = references;
    union(first.triangleIndex, second.triangleIndex);
    const sameDirection = first.direction === second.direction;
    const firstNeighbors = neighbors.get(first.triangleIndex) ?? [];
    firstNeighbors.push({ index: second.triangleIndex, sameDirection });
    neighbors.set(first.triangleIndex, firstNeighbors);
    const secondNeighbors = neighbors.get(second.triangleIndex) ?? [];
    secondNeighbors.push({ index: first.triangleIndex, sameDirection });
    neighbors.set(second.triangleIndex, secondNeighbors);
  }

  const closedComponents = new Map<number, boolean>();
  triangles.forEach((_, triangleIndex) => closedComponents.set(find(triangleIndex), true));
  edges.forEach((references) => {
    references.forEach((reference) => {
      const root = find(reference.triangleIndex);
      const belongsToClosedPair =
        references.length === 2 &&
        references.every((candidate) => find(candidate.triangleIndex) === root);
      if (!belongsToClosedPair) closedComponents.set(root, false);
    });
  });

  const flipState = new Map<number, boolean>();
  for (let start = 0; start < triangles.length; start += 1) {
    if (flipState.has(start)) continue;
    flipState.set(start, false);
    const queue = [start];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const current = queue[cursor];
      const currentFlip = flipState.get(current) ?? false;
      for (const neighbor of neighbors.get(current) ?? []) {
        const expectedFlip = currentFlip !== neighbor.sameDirection;
        if (!flipState.has(neighbor.index)) {
          flipState.set(neighbor.index, expectedFlip);
          queue.push(neighbor.index);
        }
      }
    }
  }

  let flippedCount = 0;
  flipState.forEach((shouldFlip, triangleIndex) => {
    if (!shouldFlip || !closedComponents.get(find(triangleIndex))) return;
    const triangle = triangles[triangleIndex];
    triangle.indexes = [triangle.indexes[0], triangle.indexes[2], triangle.indexes[1]];
    triangle.sourceNormals = null;
    flippedCount += 1;
  });
  return flippedCount;
}

function projectLoop(vertices: THREE.Vector3[], normal: THREE.Vector3) {
  const axis =
    Math.abs(normal.x) >= Math.abs(normal.y) && Math.abs(normal.x) >= Math.abs(normal.z)
      ? 'x'
      : Math.abs(normal.y) >= Math.abs(normal.z)
        ? 'y'
        : 'z';

  return vertices.map((point) => {
    if (axis === 'x') return new THREE.Vector2(point.y, point.z);
    if (axis === 'y') return new THREE.Vector2(point.x, point.z);
    return new THREE.Vector2(point.x, point.y);
  });
}

function signedArea2d(points: THREE.Vector2[]) {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = (index + 1) % points.length;
    area += points[index].x * points[next].y - points[next].x * points[index].y;
  }
  return area / 2;
}

function orientation2d(a: THREE.Vector2, b: THREE.Vector2, c: THREE.Vector2) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function isSimpleLoop(points: THREE.Vector2[]) {
  const epsilon = 1e-10;
  for (let first = 0; first < points.length; first += 1) {
    const firstNext = (first + 1) % points.length;
    for (let second = first + 1; second < points.length; second += 1) {
      const secondNext = (second + 1) % points.length;
      if (first === second || firstNext === second || secondNext === first) continue;
      if (first === 0 && secondNext === 0) continue;

      const a = points[first];
      const b = points[firstNext];
      const c = points[second];
      const d = points[secondNext];
      const firstSide = orientation2d(a, b, c);
      const secondSide = orientation2d(a, b, d);
      const thirdSide = orientation2d(c, d, a);
      const fourthSide = orientation2d(c, d, b);
      if (firstSide * secondSide < -epsilon && thirdSide * fourthSide < -epsilon) {
        return false;
      }
    }
  }
  return true;
}

function calculateNewellNormal(points: THREE.Vector3[]) {
  const normal = new THREE.Vector3();
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    normal.x += (current.y - next.y) * (current.z + next.z);
    normal.y += (current.z - next.z) * (current.x + next.x);
    normal.z += (current.x - next.x) * (current.y + next.y);
  }
  return normal;
}

function triangleArea(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
  return (
    new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() / 2
  );
}

function repairSurfaceArea(vertices: THREE.Vector3[], triangles: RepairTriangle[]) {
  return triangles.reduce((area, triangle) => {
    const [a, b, c] = triangle.indexes.map((vertexIndex) => vertices[vertexIndex]);
    return area + triangleArea(a, b, c);
  }, 0);
}

function fillSimplePlanarHoles(
  vertices: THREE.Vector3[],
  triangles: RepairTriangle[],
  planarTolerance: number,
  maxHoleArea: number,
  maxHoleDiagonal: number
) {
  const edges = buildEdgeMap(triangles);
  const boundaryReferences = [...edges.values()]
    .filter((references) => references.length === 1)
    .map((references) => references[0]);
  const outgoing = new Map<number, EdgeReference[]>();
  const incomingCount = new Map<number, number>();

  boundaryReferences.forEach((reference) => {
    const references = outgoing.get(reference.from) ?? [];
    references.push(reference);
    outgoing.set(reference.from, references);
    incomingCount.set(reference.to, (incomingCount.get(reference.to) ?? 0) + 1);
  });

  const visited = new Set<string>();
  let filledHoleCount = 0;
  let addedTriangleCount = 0;
  let addedSurfaceAreaMm2 = 0;
  let skippedUnsafeHoleCount = 0;
  for (const startReference of boundaryReferences) {
    const startKey = `${startReference.from}:${startReference.to}`;
    if (visited.has(startKey)) continue;

    const loop: number[] = [];
    const incidentTriangles = new Set<number>();
    let current = startReference;
    let closed = false;
    for (let step = 0; step <= boundaryReferences.length; step += 1) {
      const currentKey = `${current.from}:${current.to}`;
      if (visited.has(currentKey)) break;
      visited.add(currentKey);
      loop.push(current.from);
      incidentTriangles.add(current.triangleIndex);

      if (current.to === startReference.from) {
        closed = true;
        break;
      }
      const nextReferences = outgoing.get(current.to);
      if (nextReferences?.length !== 1 || incomingCount.get(current.to) !== 1) break;
      current = nextReferences[0];
    }

    if (
      !closed ||
      loop.length < 3 ||
      loop.length > MAX_PLANAR_HOLE_VERTICES ||
      incidentTriangles.size < 3 ||
      loop.some(
        (vertexIndex) =>
          (outgoing.get(vertexIndex)?.length ?? 0) !== 1 || incomingCount.get(vertexIndex) !== 1
      )
    ) {
      continue;
    }

    // Cap edges must run opposite the existing boundary direction.
    const capLoop = [...loop].reverse();
    const loopPoints = capLoop.map((vertexIndex) => vertices[vertexIndex]);
    const normal = calculateNewellNormal(loopPoints);
    if (normal.lengthSq() <= DEGENERATE_CROSS_LENGTH_SQ) continue;
    normal.normalize();

    const centroid = loopPoints
      .reduce((sum, point) => sum.add(point), new THREE.Vector3())
      .divideScalar(loopPoints.length);
    const isPlanar = loopPoints.every(
      (point) => Math.abs(point.clone().sub(centroid).dot(normal)) <= planarTolerance
    );
    if (!isPlanar) continue;

    const projected = projectLoop(loopPoints, normal);
    if (Math.abs(signedArea2d(projected)) <= 1e-12 || !isSimpleLoop(projected)) continue;
    const capTriangles = THREE.ShapeUtils.triangulateShape(projected, []);
    if (capTriangles.length !== loop.length - 2) continue;
    const capArea = capTriangles.reduce((area, [first, second, third]) => {
      const a = loopPoints[first];
      const b = loopPoints[second];
      const c = loopPoints[third];
      return area + triangleArea(a, b, c);
    }, 0);
    const capDiagonal = new THREE.Box3()
      .setFromPoints(loopPoints)
      .getSize(new THREE.Vector3())
      .length();
    if (capArea > maxHoleArea || capDiagonal > maxHoleDiagonal) {
      skippedUnsafeHoleCount += 1;
      continue;
    }

    const materialCounts = new Map<number, number>();
    incidentTriangles.forEach((triangleIndex) => {
      const materialIndex = triangles[triangleIndex]?.materialIndex ?? 0;
      materialCounts.set(materialIndex, (materialCounts.get(materialIndex) ?? 0) + 1);
    });
    const capMaterialIndex = [...materialCounts.entries()].reduce(
      (selected, candidate) => (candidate[1] > selected[1] ? candidate : selected),
      [0, -1]
    )[0];

    let loopAdded = 0;
    capTriangles.forEach(([first, second, third]) => {
      let triangleIndexes: TriangleIndexes = [capLoop[first], capLoop[second], capLoop[third]];
      const [a, b, c] = triangleIndexes.map((vertexIndex) => vertices[vertexIndex]);
      const triangleNormal = new THREE.Vector3()
        .subVectors(b, a)
        .cross(new THREE.Vector3().subVectors(c, a));
      if (triangleNormal.dot(normal) < 0) {
        triangleIndexes = [triangleIndexes[0], triangleIndexes[2], triangleIndexes[1]];
      }
      triangles.push({
        indexes: triangleIndexes,
        sourceIndex: null,
        addedByRepair: true,
        materialIndex: capMaterialIndex,
        sourceNormals: null,
      });
      loopAdded += 1;
    });
    if (loopAdded > 0) {
      filledHoleCount += 1;
      addedTriangleCount += loopAdded;
      addedSurfaceAreaMm2 += capArea;
    }
  }

  return {
    filledHoleCount,
    addedTriangleCount,
    addedSurfaceAreaMm2,
    skippedUnsafeHoleCount,
  };
}

function orientClosedShellsOutward(vertices: THREE.Vector3[], triangles: RepairTriangle[]) {
  const edges = buildEdgeMap(triangles);
  const parents = triangles.map((_, index) => index);
  const find = (index: number): number => {
    if (parents[index] === index) return index;
    parents[index] = find(parents[index]);
    return parents[index];
  };
  const union = (first: number, second: number) => {
    const firstRoot = find(first);
    const secondRoot = find(second);
    if (firstRoot !== secondRoot) parents[secondRoot] = firstRoot;
  };
  edges.forEach((references) => {
    if (references.length < 2) return;
    for (let index = 1; index < references.length; index += 1) {
      union(references[0].triangleIndex, references[index].triangleIndex);
    }
  });

  const components = new Map<number, number[]>();
  triangles.forEach((_, triangleIndex) => {
    const root = find(triangleIndex);
    const component = components.get(root) ?? [];
    component.push(triangleIndex);
    components.set(root, component);
  });

  let flippedCount = 0;
  components.forEach((triangleIndexes) => {
    const triangleSet = new Set(triangleIndexes);
    const closed = [...edges.values()]
      .filter((references) => references.some((ref) => triangleSet.has(ref.triangleIndex)))
      .every(
        (references) =>
          references.length === 2 && references.every((ref) => triangleSet.has(ref.triangleIndex))
      );
    if (!closed) return;

    let signedVolume = 0;
    triangleIndexes.forEach((triangleIndex) => {
      const [ai, bi, ci] = triangles[triangleIndex].indexes;
      const a = vertices[ai];
      const b = vertices[bi];
      const c = vertices[ci];
      signedVolume += a.dot(new THREE.Vector3().crossVectors(b, c)) / 6;
    });
    if (signedVolume >= 0) return;

    triangleIndexes.forEach((triangleIndex) => {
      const triangle = triangles[triangleIndex];
      triangle.indexes = [triangle.indexes[0], triangle.indexes[2], triangle.indexes[1]];
      triangle.sourceNormals = null;
      flippedCount += 1;
    });
  });
  return flippedCount;
}

function createGeometry(vertices: THREE.Vector3[], triangles: RepairTriangle[]) {
  const geometry = new THREE.BufferGeometry();
  const positions = triangles.flatMap((triangle) =>
    triangle.indexes.flatMap((vertexIndex) => {
      const point = vertices[vertexIndex];
      return [point.x, point.y, point.z];
    })
  );
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));

  const faceNormals = triangles.map((triangle) => {
    const [a, b, c] = triangle.indexes.map((vertexIndex) => vertices[vertexIndex]);
    return new THREE.Vector3()
      .subVectors(b, a)
      .cross(new THREE.Vector3().subVectors(c, a))
      .normalize();
  });
  const incidentFaces = new Map<string, number[]>();
  triangles.forEach((triangle, triangleIndex) => {
    triangle.indexes.forEach((vertexIndex) => {
      const key = `${triangle.materialIndex}:${vertexIndex}`;
      const faces = incidentFaces.get(key) ?? [];
      faces.push(triangleIndex);
      incidentFaces.set(key, faces);
    });
  });
  const creaseDot = Math.cos(PREVIEW_CREASE_ANGLE_RADIANS);
  const normals = triangles.flatMap((triangle, triangleIndex) =>
    triangle.indexes.flatMap((vertexIndex, cornerIndex) => {
      const sourceNormal = triangle.sourceNormals?.[cornerIndex];
      if (sourceNormal) return [sourceNormal.x, sourceNormal.y, sourceNormal.z];

      const faceNormal = faceNormals[triangleIndex];
      const normal = new THREE.Vector3();
      for (const incidentTriangleIndex of incidentFaces.get(
        `${triangle.materialIndex}:${vertexIndex}`
      ) ?? []) {
        const incidentNormal = faceNormals[incidentTriangleIndex];
        if (faceNormal.dot(incidentNormal) > creaseDot) normal.add(incidentNormal);
      }
      normal.normalize();
      return [normal.x, normal.y, normal.z];
    })
  );
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));

  let groupStart = 0;
  let groupMaterialIndex = triangles[0]?.materialIndex ?? 0;
  triangles.forEach((triangle, triangleIndex) => {
    if (triangle.materialIndex === groupMaterialIndex) return;
    geometry.addGroup(groupStart, triangleIndex * 3 - groupStart, groupMaterialIndex);
    groupStart = triangleIndex * 3;
    groupMaterialIndex = triangle.materialIndex;
  });
  if (triangles.length > 0) {
    geometry.addGroup(groupStart, triangles.length * 3 - groupStart, groupMaterialIndex);
  }

  // Match the normal preview's crease rule, but never blend normals between material groups.
  // Global welded vertex normals make sharp CAD edges look inflated and bleed across colored parts.
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function createLoadedModelFromGeometry(
  geometry: THREE.BufferGeometry,
  version: string,
  material?: THREE.Material | readonly THREE.Material[]
): LoadedPreviewModel {
  const sourceMaterials = material
    ? Array.isArray(material)
      ? [...material]
      : [material as THREE.Material]
    : [];
  const repairedMaterials =
    sourceMaterials.length > 0
      ? sourceMaterials.map((sourceMaterial) => sourceMaterial.clone())
      : [
          new THREE.MeshStandardMaterial({
            color: '#b6c0c8',
            roughness: 0.72,
            metalness: 0.04,
          }),
        ];
  const mesh = new THREE.Mesh(
    geometry,
    repairedMaterials.length === 1 ? repairedMaterials[0] : repairedMaterials
  );
  // Match the normal preview. Self-shadow maps create large diagonal artifacts on thin CAD solids.
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  const root = new THREE.Group();
  root.name = 'print-repaired-model';
  root.add(mesh);
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());

  return {
    root,
    meshes: [mesh],
    bounds,
    size,
    center,
    diagonal: size.length(),
    version,
  };
}

function disposeTemporaryModel(model: LoadedPreviewModel) {
  model.meshes.forEach((mesh) => {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    materials.forEach((material) => material.dispose());
  });
}

export function repairMesh(model: LoadedPreviewModel): MeshRepairResult {
  const before = analyzeMeshIntegrity(model);
  const { triangles: sourceTriangles, bounds, materials } = collectWorldTriangles(model);
  const diagonal = bounds.isEmpty() ? model.diagonal : bounds.getSize(new THREE.Vector3()).length();
  const weldTolerance = Math.max(MIN_WELD_TOLERANCE_MM, diagonal * 1e-7);
  const planarTolerance = Math.max(weldTolerance * 4, diagonal * 1e-6);
  const welder = createVertexWelder(weldTolerance);
  const triangles: RepairTriangle[] = [];
  const firstTriangleByFace = new Map<string, number>();
  let removedInvalidTriangleCount = 0;
  let removedDegenerateTriangleCount = 0;
  let removedDuplicateTriangleCount = 0;

  sourceTriangles.forEach((sourceTriangle, sourceIndex) => {
    if (!sourceTriangle) {
      removedInvalidTriangleCount += 1;
      return;
    }
    const indexes = [
      welder.add(sourceTriangle.a),
      welder.add(sourceTriangle.b),
      welder.add(sourceTriangle.c),
    ] as TriangleIndexes;
    const [a, b, c] = indexes.map((index) => welder.vertices[index]);
    const crossLengthSq = new THREE.Vector3()
      .subVectors(b, a)
      .cross(new THREE.Vector3().subVectors(c, a))
      .lengthSq();
    if (new Set(indexes).size < 3 || crossLengthSq <= DEGENERATE_CROSS_LENGTH_SQ) {
      removedDegenerateTriangleCount += 1;
      return;
    }

    const faceKey = `${sourceTriangle.materialIndex}:${[...indexes]
      .sort((first, second) => first - second)
      .join('|')}`;
    if (firstTriangleByFace.has(faceKey)) {
      removedDuplicateTriangleCount += 1;
      return;
    }
    firstTriangleByFace.set(faceKey, triangles.length);
    triangles.push({
      indexes,
      sourceIndex,
      addedByRepair: false,
      materialIndex: sourceTriangle.materialIndex,
      sourceNormals: sourceTriangle.normals,
    });
  });

  if (triangles.length === 0) {
    throw new Error('The preview does not contain any valid triangles that can be repaired.');
  }

  const sourceSurfaceArea = repairSurfaceArea(welder.vertices, triangles);
  const maxHoleArea = Math.max(
    planarTolerance * planarTolerance,
    sourceSurfaceArea * MAX_AUTOMATIC_HOLE_AREA_RATIO
  );
  const maxHoleDiagonal = Math.max(
    planarTolerance * 4,
    diagonal * MAX_AUTOMATIC_HOLE_DIAGONAL_RATIO
  );

  let reorientedTriangleCount = orientConnectedTriangles(triangles);
  const { filledHoleCount, addedTriangleCount, addedSurfaceAreaMm2, skippedUnsafeHoleCount } =
    fillSimplePlanarHoles(
      welder.vertices,
      triangles,
      planarTolerance,
      maxHoleArea,
      maxHoleDiagonal
    );
  reorientedTriangleCount += orientConnectedTriangles(triangles);
  reorientedTriangleCount += orientClosedShellsOutward(welder.vertices, triangles);

  const geometry = createGeometry(welder.vertices, triangles);
  const temporaryModel = createLoadedModelFromGeometry(
    geometry,
    `${model.version}:repair-analysis`
  );
  const after = analyzeMeshIntegrity(temporaryModel);
  disposeTemporaryModel(temporaryModel);
  const changed =
    welder.getNearCoincidentMergeCount() > 0 ||
    removedInvalidTriangleCount > 0 ||
    removedDegenerateTriangleCount > 0 ||
    removedDuplicateTriangleCount > 0 ||
    reorientedTriangleCount > 0 ||
    addedTriangleCount > 0;
  const issueCount = (integrity: MeshIntegrityResult) =>
    integrity.boundaryEdgeCount +
    integrity.nonManifoldEdgeCount +
    integrity.degenerateTriangleCount +
    integrity.duplicateTriangleCount +
    integrity.invalidVertexCount;
  const topologyRegressed =
    after.boundaryEdgeCount > before.boundaryEdgeCount ||
    after.nonManifoldEdgeCount > before.nonManifoldEdgeCount ||
    after.degenerateTriangleCount > before.degenerateTriangleCount ||
    after.duplicateTriangleCount > before.duplicateTriangleCount ||
    after.invalidVertexCount > before.invalidVertexCount;
  const improved = issueCount(after) < issueCount(before);
  const shapeChangeRisk = skippedUnsafeHoleCount > 0;
  const safeToApply =
    changed &&
    !shapeChangeRisk &&
    !topologyRegressed &&
    (after.isManufacturingClosed || improved || before.isManufacturingClosed);
  const unsafeReason: MeshRepairUnsafeReason | null = safeToApply
    ? null
    : shapeChangeRisk
      ? 'shape-change'
      : 'no-improvement';

  return {
    geometry,
    materials,
    report: {
      before,
      after,
      sourceTriangleCount: sourceTriangles.length,
      outputTriangleCount: triangles.length,
      weldedVertexCount: welder.getNearCoincidentMergeCount(),
      removedInvalidTriangleCount,
      removedDegenerateTriangleCount,
      removedDuplicateTriangleCount,
      reorientedTriangleCount,
      filledHoleCount,
      addedTriangleCount,
      addedSurfaceAreaMm2,
      addedSurfaceAreaRatio:
        sourceSurfaceArea > Number.EPSILON ? addedSurfaceAreaMm2 / sourceSurfaceArea : 0,
      skippedUnsafeHoleCount,
      changed,
      safeToApply,
      unsafeReason,
      fullyRepaired: after.isManufacturingClosed,
    },
  };
}

function collectExportTriangles(model: LoadedPreviewModel) {
  return collectWorldTriangles(model).triangles.filter(
    (triangle): triangle is WorldTriangle => triangle !== null
  );
}

function encodeBinaryStl(triangles: WorldTriangle[]) {
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const bytes = new Uint8Array(buffer);
  const header = new TextEncoder().encode('InnoCAD Studio repaired mesh');
  bytes.set(header.slice(0, 80), 0);
  const view = new DataView(buffer);
  view.setUint32(80, triangles.length, true);
  let offset = 84;

  triangles.forEach((triangle) => {
    const normal = new THREE.Vector3()
      .subVectors(triangle.b, triangle.a)
      .cross(new THREE.Vector3().subVectors(triangle.c, triangle.a))
      .normalize();
    [normal, triangle.a, triangle.b, triangle.c].forEach((point) => {
      view.setFloat32(offset, point.x, true);
      view.setFloat32(offset + 4, point.y, true);
      view.setFloat32(offset + 8, point.z, true);
      offset += 12;
    });
    view.setUint16(offset, 0, true);
    offset += 2;
  });
  return bytes;
}

function encodeModelOnly3mf(triangles: WorldTriangle[]) {
  const vertices: THREE.Vector3[] = [];
  const vertexMap = new Map<string, number>();
  const faces: TriangleIndexes[] = [];
  const getVertexIndex = (point: THREE.Vector3) => {
    const key = `${point.x.toPrecision(15)},${point.y.toPrecision(15)},${point.z.toPrecision(15)}`;
    const existing = vertexMap.get(key);
    if (existing !== undefined) return existing;
    const index = vertices.length;
    vertices.push(point);
    vertexMap.set(key, index);
    return index;
  };

  triangles.forEach((triangle) => {
    faces.push([
      getVertexIndex(triangle.a),
      getVertexIndex(triangle.b),
      getVertexIndex(triangle.c),
    ]);
  });
  const lines = [
    'OFF',
    `${vertices.length} ${faces.length} 0`,
    ...vertices.map((point) => `${point.x} ${point.y} ${point.z}`),
    ...faces.map(([a, b, c]) => `3 ${a} ${b} ${c}`),
  ];
  return convertOffTo3mf(lines.join('\n'));
}

export function exportRepairedModel(model: LoadedPreviewModel, format: 'stl' | '3mf') {
  const triangles = collectExportTriangles(model);
  if (triangles.length === 0) {
    throw new Error('The repaired mesh does not contain any exportable triangles.');
  }
  return format === 'stl' ? encodeBinaryStl(triangles) : encodeModelOnly3mf(triangles);
}
