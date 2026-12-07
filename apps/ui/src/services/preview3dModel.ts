import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshBVH, type SerializedBVH } from 'three-mesh-bvh';
import type { PreviewSceneStyle } from './previewSceneConfig';
import { buildModelFrameFromSourceBox, type ModelFrame } from './previewFraming';
import {
  buildGeometryBoundsTree,
  disposeGeometryBoundsTree,
  ensureThreeMeshBvhInstalled,
} from './threeMeshBvh';
import { getPreviewRenderRequestRevision, recordPreviewTiming } from './renderTiming';

export interface PreviewMeshGroupData {
  key: string;
  geometry: THREE.BufferGeometry;
  color: THREE.Color;
  opacity: number;
  transparent: boolean;
}

export interface ParsedPreview3dModel {
  frame: ModelFrame;
  groups: PreviewMeshGroupData[];
  dispose: () => void;
}

interface SerializedPreview3dFrame {
  boxMin: [number, number, number];
  boxMax: [number, number, number];
  center: [number, number, number];
  size: [number, number, number];
  maxDim: number;
  version: string;
}

export interface SerializedPreview3dModel {
  frame: SerializedPreview3dFrame;
  groups: Array<{
    key: string;
    positions: ArrayBuffer;
    normals: ArrayBuffer;
    boundsTree: SerializedBVH;
    boxMin: [number, number, number];
    boxMax: [number, number, number];
    sphereCenter: [number, number, number];
    sphereRadius: number;
    color: [number, number, number];
    opacity: number;
    transparent: boolean;
  }>;
}

export interface PreviewWorkerResponse {
  type: 'preview' | 'complete';
  result?: SerializedPreview3dModel;
  error?: string;
}

export interface BuiltPreview3dObject {
  root: THREE.Group;
  meshes: THREE.Mesh[];
  dispose: () => void;
}

interface MutableGroupData {
  color: [number, number, number, number];
  positions: number[];
  indices: number[];
  vertexMap: Map<number, number>;
}

const DEFAULT_CREASE_ANGLE = Math.PI / 3;
export const HIGH_FACE_TRIANGLE_THRESHOLD = 50_000;
export const LOW_POLY_TRIANGLE_TARGET = 15_000;
// Avoid installing a transient proxy when the complete model is already close
// behind it. Keep slow loads progressive without delaying their final result.
const PROGRESSIVE_PREVIEW_GRACE_MS = 75;

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function normalizeColorChannel(value: number, isAlpha: boolean) {
  if (!Number.isFinite(value)) {
    return isAlpha ? 1 : 0;
  }

  if (value >= 0 && value <= 1) {
    return clamp01(value);
  }

  return clamp01(value / 255);
}

function parseFaceColor(
  values: number[],
  fallbackColor: [number, number, number, number]
): [number, number, number, number] {
  if (values.length < 3) {
    return fallbackColor;
  }

  // OpenSCAD writes "0 0 0 0" for faces with no assigned color (and emits
  // "Invalid color in OFF export" warnings). Treat fully-zero RGBA as
  // "no color" and use the fallback instead of rendering invisible faces.
  if (
    values.length >= 4 &&
    values[0] === 0 &&
    values[1] === 0 &&
    values[2] === 0 &&
    values[3] === 0
  ) {
    return fallbackColor;
  }

  return [
    normalizeColorChannel(values[0], false),
    normalizeColorChannel(values[1], false),
    normalizeColorChannel(values[2], false),
    normalizeColorChannel(values[3] ?? 1, true),
  ];
}

function buildFanTriangles(faceVertices: number[]) {
  const triangles: Array<[number, number, number]> = [];

  for (let triangleIndex = 1; triangleIndex < faceVertices.length - 1; triangleIndex += 1) {
    triangles.push([faceVertices[0], faceVertices[triangleIndex], faceVertices[triangleIndex + 1]]);
  }

  return triangles;
}

function createProjectionBasis(normal: THREE.Vector3) {
  const tangentSeed =
    Math.abs(normal.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const tangent = new THREE.Vector3().crossVectors(tangentSeed, normal).normalize();
  const bitangent = new THREE.Vector3().crossVectors(normal, tangent).normalize();
  return { tangent, bitangent };
}

function triangulateFace(
  faceVertices: number[],
  vertices: Array<[number, number, number]>
): Array<[number, number, number]> {
  if (faceVertices.length <= 3) {
    return faceVertices.length === 3 ? [[faceVertices[0], faceVertices[1], faceVertices[2]]] : [];
  }

  const points3d = faceVertices.map((vertexIndex) => {
    const vertex = vertices[vertexIndex];
    if (!vertex) {
      throw new Error(`Invalid OFF preview: face references missing vertex ${vertexIndex}.`);
    }
    return new THREE.Vector3(vertex[0], vertex[1], vertex[2]);
  });

  const faceNormal = new THREE.Vector3();
  for (let index = 0; index < points3d.length; index += 1) {
    const current = points3d[index];
    const next = points3d[(index + 1) % points3d.length];
    faceNormal.x += (current.y - next.y) * (current.z + next.z);
    faceNormal.y += (current.z - next.z) * (current.x + next.x);
    faceNormal.z += (current.x - next.x) * (current.y + next.y);
  }

  if (faceNormal.lengthSq() <= Number.EPSILON) {
    return buildFanTriangles(faceVertices);
  }

  faceNormal.normalize();
  const origin = points3d[0];
  const { tangent, bitangent } = createProjectionBasis(faceNormal);
  const contour = points3d.map((point) => {
    const relative = point.clone().sub(origin);
    return new THREE.Vector2(relative.dot(tangent), relative.dot(bitangent));
  });

  const needsReversal = THREE.ShapeUtils.isClockWise(contour);
  const orderedContour = needsReversal ? [...contour].reverse() : contour;
  const orderedVertices = needsReversal ? [...faceVertices].reverse() : faceVertices;

  const triangles = THREE.ShapeUtils.triangulateShape(orderedContour, []);
  if (triangles.length === 0) {
    return buildFanTriangles(faceVertices);
  }

  return triangles.map(([a, b, c]) => [orderedVertices[a], orderedVertices[b], orderedVertices[c]]);
}

function parseHeaderAndCounts(lines: string[]) {
  if (lines.length === 0) {
    throw new Error('OFF preview is empty.');
  }

  let countsLine = '';
  let currentLine = 0;

  // OpenSCAD may emit either the compact `OFF v f e` header or the standard
  // two-line form (`OFF` followed by the counts). Check the bare header first:
  // `/^OFF(\s|$)/` also matches the bare form and would otherwise parse an
  // empty counts string.
  if (lines[0] === 'OFF' && lines.length > 1) {
    countsLine = lines[1].trim();
    currentLine = 2;
  } else if (lines[0].match(/^OFF\s/)) {
    countsLine = lines[0].slice(3).trim();
    currentLine = 1;
  } else {
    throw new Error('Invalid OFF preview: missing OFF header.');
  }

  const [vertexCount, faceCount] = countsLine.split(/\s+/).map(Number);
  if (!Number.isFinite(vertexCount) || !Number.isFinite(faceCount)) {
    throw new Error('Invalid OFF preview: bad vertex or face counts.');
  }

  return { currentLine, vertexCount, faceCount };
}

function createGridPreviewGeometry(source: THREE.BufferGeometry, maxTriangles: number) {
  const position = source.getAttribute('position');
  const triangleCount = Math.floor(position.count / 3);
  if (triangleCount <= maxTriangles) {
    return source.clone();
  }

  const sourceBox =
    source.boundingBox?.clone() ??
    new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute);
  const sourceSize = sourceBox.getSize(new THREE.Vector3());
  const gridResolution = Math.max(8, Math.ceil(Math.cbrt(maxTriangles * 2)));
  const cellSize = new THREE.Vector3(
    sourceSize.x > Number.EPSILON ? sourceSize.x / gridResolution : 1,
    sourceSize.y > Number.EPSILON ? sourceSize.y / gridResolution : 1,
    sourceSize.z > Number.EPSILON ? sourceSize.z / gridResolution : 1
  );
  const vertices: number[] = [];
  const vertexMap = new Map<string, number>();
  const indices: number[] = [];

  const addVertex = (offset: number) => {
    const x = position.getX(offset);
    const y = position.getY(offset);
    const z = position.getZ(offset);
    const key = [
      Math.floor((x - sourceBox.min.x) / cellSize.x),
      Math.floor((y - sourceBox.min.y) / cellSize.y),
      Math.floor((z - sourceBox.min.z) / cellSize.z),
    ].join('|');
    const existing = vertexMap.get(key);
    if (existing !== undefined) return existing;
    const next = vertices.length / 3;
    vertices.push(x, y, z);
    vertexMap.set(key, next);
    return next;
  };

  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
    const offset = triangleIndex * 3;
    const a = addVertex(offset);
    const b = addVertex(offset + 1);
    const c = addVertex(offset + 2);
    if (a === b || b === c || a === c) continue;
    indices.push(a, b, c);
  }

  const reducedIndices =
    indices.length / 3 > maxTriangles
      ? Array.from({ length: maxTriangles }, (_, targetIndex) => {
          const sourceIndex = Math.floor((targetIndex * indices.length) / maxTriangles / 3) * 3;
          return indices.slice(sourceIndex, sourceIndex + 3);
        }).flat()
      : indices;

  const preview = new THREE.BufferGeometry();
  preview.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(vertices), 3));
  preview.setIndex(
    vertices.length / 3 > 65535
      ? new THREE.Uint32BufferAttribute(new Uint32Array(reducedIndices), 1)
      : new THREE.Uint16BufferAttribute(new Uint16Array(reducedIndices), 1)
  );
  preview.computeVertexNormals();
  preview.computeBoundingBox();
  return preview;
}

export function parseOffPreviewModel(args: {
  content: string;
  fallbackColor: string;
  version: string;
  buildBvh?: boolean;
}): ParsedPreview3dModel {
  const lines = args.content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  const { currentLine: vertexStart, vertexCount, faceCount } = parseHeaderAndCounts(lines);

  if (vertexStart + vertexCount + faceCount > lines.length) {
    throw new Error('Invalid OFF preview: file ended before all vertices/faces were read.');
  }

  const fallback = new THREE.Color(args.fallbackColor);
  const fallbackColor: [number, number, number, number] = [fallback.r, fallback.g, fallback.b, 1];
  const vertices: Array<[number, number, number]> = [];
  const sourceBox = new THREE.Box3();

  for (let i = 0; i < vertexCount; i += 1) {
    const parts = lines[vertexStart + i].split(/\s+/).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((value) => !Number.isFinite(value))) {
      throw new Error(`Invalid OFF preview: bad vertex on line ${vertexStart + i + 1}.`);
    }

    const vertex: [number, number, number] = [parts[0], parts[1], parts[2]];
    vertices.push(vertex);
    sourceBox.expandByPoint(new THREE.Vector3(...vertex));
  }

  const groupedFaces = new Map<string, MutableGroupData>();
  const faceStart = vertexStart + vertexCount;

  for (let i = 0; i < faceCount; i += 1) {
    const parts = lines[faceStart + i].split(/\s+/).map(Number);
    const vertexTotal = parts[0];

    if (!Number.isFinite(vertexTotal) || vertexTotal < 3) {
      throw new Error(`Invalid OFF preview: bad face on line ${faceStart + i + 1}.`);
    }

    const faceVertices = parts.slice(1, vertexTotal + 1);
    const faceColor = parseFaceColor(parts.slice(vertexTotal + 1), fallbackColor);
    const key = faceColor.map((value) => value.toFixed(4)).join('|');
    let group = groupedFaces.get(key);

    if (!group) {
      group = {
        color: faceColor,
        positions: [],
        indices: [],
        vertexMap: new Map<number, number>(),
      };
      groupedFaces.set(key, group);
    }

    const addVertex = (vertexIndex: number) => {
      const existing = group.vertexMap.get(vertexIndex);
      if (existing !== undefined) {
        return existing;
      }

      const vertex = vertices[vertexIndex];
      if (!vertex) {
        throw new Error(`Invalid OFF preview: face references missing vertex ${vertexIndex}.`);
      }

      const nextIndex = group.positions.length / 3;
      group.positions.push(vertex[0], vertex[1], vertex[2]);
      group.vertexMap.set(vertexIndex, nextIndex);
      return nextIndex;
    };

    const triangles = triangulateFace(faceVertices, vertices);
    for (const [a, b, c] of triangles) {
      group.indices.push(addVertex(a), addVertex(b), addVertex(c));
    }
  }

  const groups = Array.from(groupedFaces.entries()).map(([key, group]) => {
    const indexedGeometry = new THREE.BufferGeometry();
    indexedGeometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(new Float32Array(group.positions), 3)
    );
    indexedGeometry.setIndex(
      group.positions.length / 3 > 65535
        ? new THREE.Uint32BufferAttribute(new Uint32Array(group.indices), 1)
        : new THREE.Uint16BufferAttribute(new Uint16Array(group.indices), 1)
    );
    indexedGeometry.computeBoundingBox();

    const geometry = toCreasedNormals(indexedGeometry, DEFAULT_CREASE_ANGLE);
    if (geometry !== indexedGeometry) {
      indexedGeometry.dispose();
    }
    geometry.computeBoundingBox();
    if (args.buildBvh !== false) {
      buildGeometryBoundsTree(geometry);
    }

    const color = new THREE.Color(group.color[0], group.color[1], group.color[2]);
    const opacity = group.color[3];

    return {
      key,
      geometry,
      color,
      opacity,
      transparent: opacity < 1,
    };
  });

  const frame = buildModelFrameFromSourceBox(sourceBox, args.version);

  return {
    frame,
    groups,
    dispose: () => {
      for (const group of groups) {
        disposeGeometryBoundsTree(group.geometry);
        group.geometry.dispose();
      }
    },
  };
}

export function createLowPolyPreviewModel(parsed: ParsedPreview3dModel): ParsedPreview3dModel {
  const groups = parsed.groups.map((group) => ({
    key: group.key,
    geometry: createGridPreviewGeometry(group.geometry, LOW_POLY_TRIANGLE_TARGET),
    color: group.color.clone(),
    opacity: group.opacity,
    transparent: group.transparent,
  }));

  return {
    frame: {
      box: parsed.frame.box.clone(),
      center: parsed.frame.center.clone(),
      size: parsed.frame.size.clone(),
      maxDim: parsed.frame.maxDim,
      version: parsed.frame.version,
    },
    groups,
    dispose: () => {
      for (const group of groups) {
        disposeGeometryBoundsTree(group.geometry);
        group.geometry.dispose();
      }
    },
  };
}

function vectorToTuple(vector: THREE.Vector3): [number, number, number] {
  return [vector.x, vector.y, vector.z];
}

export function serializeParsedPreview3dModel(
  parsed: ParsedPreview3dModel
): SerializedPreview3dModel {
  return {
    frame: {
      boxMin: vectorToTuple(parsed.frame.box.min),
      boxMax: vectorToTuple(parsed.frame.box.max),
      center: vectorToTuple(parsed.frame.center),
      size: vectorToTuple(parsed.frame.size),
      maxDim: parsed.frame.maxDim,
      version: parsed.frame.version,
    },
    groups: parsed.groups.map((group) => {
      const { geometry } = group;
      // Prepare all vertex-dependent work in the parsing worker. Rebuilding the
      // BVH or scanning bounds on receipt stalls the UI even when OFF parsing
      // itself ran off-thread. The serialized BVH also preserves indexed proxies.
      if (!geometry.boundsTree) buildGeometryBoundsTree(geometry);
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const positions = geometry.getAttribute('position');
      const normals = geometry.getAttribute('normal');
      return {
        key: group.key,
        positions: positions.array.slice().buffer,
        normals: normals.array.slice().buffer,
        boundsTree: MeshBVH.serialize(geometry.boundsTree!),
        boxMin: vectorToTuple(geometry.boundingBox!.min),
        boxMax: vectorToTuple(geometry.boundingBox!.max),
        sphereCenter: vectorToTuple(geometry.boundingSphere!.center),
        sphereRadius: geometry.boundingSphere!.radius,
        color: [group.color.r, group.color.g, group.color.b],
        opacity: group.opacity,
        transparent: group.transparent,
      };
    }),
  };
}

export function deserializeParsedPreview3dModel(
  serialized: SerializedPreview3dModel
): ParsedPreview3dModel {
  ensureThreeMeshBvhInstalled();
  const frame = serialized.frame;
  const groups = serialized.groups.map((group) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(group.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(group.normals, 3));
    geometry.boundingBox = new THREE.Box3(
      new THREE.Vector3(...group.boxMin),
      new THREE.Vector3(...group.boxMax)
    );
    geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(...group.sphereCenter),
      group.sphereRadius
    );
    geometry.boundsTree = MeshBVH.deserialize(group.boundsTree, geometry);

    return {
      key: group.key,
      geometry,
      color: new THREE.Color(group.color[0], group.color[1], group.color[2]),
      opacity: group.opacity,
      transparent: group.transparent,
    };
  });

  return {
    frame: {
      box: new THREE.Box3(new THREE.Vector3(...frame.boxMin), new THREE.Vector3(...frame.boxMax)),
      center: new THREE.Vector3(...frame.center),
      size: new THREE.Vector3(...frame.size),
      maxDim: frame.maxDim,
      version: frame.version,
    },
    groups,
    dispose: () => {
      for (const group of groups) {
        disposeGeometryBoundsTree(group.geometry);
        group.geometry.dispose();
      }
    },
  };
}

export async function loadOffPreviewModelFromUrl(args: {
  url: string;
  fallbackColor: string;
  version: string;
  signal?: AbortSignal;
  onPreview?: (model: ParsedPreview3dModel) => void;
}): Promise<ParsedPreview3dModel> {
  const requestRevision = getPreviewRenderRequestRevision(args.url);
  const loadStartedAt = performance.now();
  const response = await fetch(args.url, { signal: args.signal });
  if ('ok' in response && response.ok === false) {
    throw new Error(`Failed to load preview model (${response.status}).`);
  }

  const content = await response.text();
  args.signal?.throwIfAborted();

  if (typeof Worker === 'undefined') {
    const parsed = parseOffPreviewModel({
      content,
      fallbackColor: args.fallbackColor,
      version: args.version,
    });
    recordPreviewTiming(args.url, 'offParseMs', performance.now() - loadStartedAt, requestRevision);
    return parsed;
  }

  const parsed = await parseOffPreviewModelInWorker({
    content,
    fallbackColor: args.fallbackColor,
    version: args.version,
    signal: args.signal,
    onPreview: args.onPreview,
  });
  recordPreviewTiming(args.url, 'offParseMs', performance.now() - loadStartedAt, requestRevision);
  return parsed;
}

function parseOffPreviewModelInWorker(args: {
  content: string;
  fallbackColor: string;
  version: string;
  signal?: AbortSignal;
  onPreview?: (model: ParsedPreview3dModel) => void;
}): Promise<ParsedPreview3dModel> {
  return new Promise((resolve, reject) => {
    let worker: Worker | null = null;
    let settled = false;
    let pendingPreview: SerializedPreview3dModel | null = null;
    let previewTimer: ReturnType<typeof setTimeout> | null = null;

    const clearPendingPreview = () => {
      if (previewTimer !== null) clearTimeout(previewTimer);
      previewTimer = null;
      pendingPreview = null;
    };

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearPendingPreview();
      args.signal?.removeEventListener('abort', abort);
      worker?.terminate();
      callback();
    };
    const abort = () =>
      finish(() => reject(args.signal?.reason ?? new DOMException('Aborted', 'AbortError')));

    const publishPendingPreview = () => {
      previewTimer = null;
      const result = pendingPreview;
      pendingPreview = null;
      if (settled || !result || !args.onPreview) return;

      let preview: ParsedPreview3dModel | null = null;
      try {
        preview = deserializeParsedPreview3dModel(result);
        args.onPreview(preview);
      } catch (error) {
        preview?.dispose();
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      }
    };

    try {
      worker = new Worker(new URL('./preview3d.worker.ts', import.meta.url), { type: 'module' });
      args.signal?.addEventListener('abort', abort, { once: true });
      if (args.signal?.aborted) {
        abort();
        return;
      }
      worker.onmessage = (event: MessageEvent<PreviewWorkerResponse>) => {
        if (settled) return;
        const data = event.data;
        const result = data?.result;
        try {
          if (result) {
            if (data.type === 'preview') {
              if (args.onPreview) {
                // Hold the transferred data before constructing Three.js objects.
                // A nearby complete result can then discard all proxy setup and
                // its scene/GPU updates, not merely hide the intermediate frame.
                pendingPreview = result;
                if (previewTimer === null) {
                  previewTimer = setTimeout(publishPendingPreview, PROGRESSIVE_PREVIEW_GRACE_MS);
                }
              }
              return;
            }
            const model = deserializeParsedPreview3dModel(result);
            finish(() => resolve(model));
          } else {
            finish(() => reject(new Error(data?.error || 'Unable to parse the OFF preview.')));
          }
        } catch (error) {
          finish(() => reject(error instanceof Error ? error : new Error(String(error))));
        }
      };
      worker.onerror = () => finish(() => reject(new Error('Unable to parse the OFF preview.')));
      worker.onmessageerror = () =>
        finish(() => reject(new Error('Unable to read the OFF preview result.')));
      worker.postMessage({
        content: args.content,
        fallbackColor: args.fallbackColor,
        version: args.version,
        progressive: Boolean(args.onPreview),
      });
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

export function buildPreview3dObject(args: {
  parsed: ParsedPreview3dModel;
  sceneStyle: PreviewSceneStyle;
  useModelColors?: boolean;
  wireframe?: boolean;
}): BuiltPreview3dObject {
  const { parsed, sceneStyle, useModelColors = true, wireframe = false } = args;
  const root = new THREE.Group();
  root.name = 'modelContainer';
  root.rotation.x = -Math.PI / 2;

  const materials: THREE.Material[] = [];
  const meshes = parsed.groups.map((group) => {
    const materialColor = useModelColors ? group.color : new THREE.Color(sceneStyle.modelColor);
    const materialOpacity = useModelColors ? group.opacity : 1;
    const materialTransparent = useModelColors ? group.transparent : false;
    const material = wireframe
      ? new THREE.MeshBasicMaterial({
          color: materialColor,
          wireframe: true,
          transparent: materialTransparent,
          opacity: materialOpacity,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshStandardMaterial({
          color: materialColor,
          metalness: sceneStyle.material.metalness,
          roughness: sceneStyle.material.roughness,
          envMapIntensity: sceneStyle.material.envMapIntensity,
          transparent: materialTransparent,
          opacity: materialOpacity,
          side: THREE.DoubleSide,
        });

    materials.push(material);

    const mesh = new THREE.Mesh(group.geometry, material);
    // Keep preview lighting stable with environment/contact shadows only.
    // Shadow-map self-shadowing on thin OpenSCAD solids creates phantom
    // silhouettes that do not match any visible geometry in the viewer.
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.name = `previewMesh:${group.key}`;
    root.add(mesh);
    return mesh;
  });
  root.updateMatrixWorld(true);

  return {
    root,
    meshes,
    dispose: () => {
      for (const material of materials) {
        material.dispose();
      }
    },
  };
}
