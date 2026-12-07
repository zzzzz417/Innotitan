import { z } from 'zod';
import { Box3, Euler, Matrix4, Vector3 } from 'three';
import {
  ASSET_LIMITS,
  validateReferenceScene,
  type ParsedReferenceAsset,
  type ReferenceAssetInput,
  type Vec3,
} from './types';
import { validateReferenceInput } from './input';

const vector = z.tuple([
  z.number().finite().min(-1e9).max(1e9),
  z.number().finite().min(-1e9).max(1e9),
  z.number().finite().min(-1e9).max(1e9),
]);
export const referencePlacementSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(512),
  visible: z.boolean(),
  position: vector,
  rotation: vector,
  sourceBytes: z.number().int().nonnegative(),
  triangles: z.number().int().nonnegative(),
});
export type ReferencePlacement = z.infer<typeof referencePlacementSchema>;
export const referenceManifestSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  /** Changes only when the immutable originals/display records change, not for placement edits. */
  assetSetId: z.string().uuid().optional(),
  items: z.array(referencePlacementSchema).max(32),
});
export type ReferenceManifest = z.infer<typeof referenceManifestSchema>;
export interface ReferenceOriginal {
  name: string;
  bytes: Uint8Array;
}
export interface ReferenceRecord {
  id: string;
  addedAt: string;
  /** Parser recorded in the first portable package; parsed.parser describes this local cache. */
  originParser?: string;
  parsed: ParsedReferenceAsset;
  originals: ReferenceOriginal[];
}
export interface ReferenceDocument extends ReferenceManifest {
  records: Record<string, ReferenceRecord>;
}
export const emptyReferenceDocument = (): ReferenceDocument => ({
  schemaVersion: 1,
  revision: 0,
  items: [],
  records: {},
});

export function createReferenceRecord(
  id: string,
  input: ReferenceAssetInput,
  parsed: ParsedReferenceAsset
): ReferenceRecord {
  return {
    id,
    addedAt: new Date().toISOString(),
    parsed,
    originals: [
      { name: input.name, bytes: input.bytes.slice() },
      ...(input.companions ?? []).map((f) => ({ name: f.name, bytes: f.bytes.slice() })),
    ],
  };
}
export function initialReferencePlacement(record: ReferenceRecord): ReferencePlacement {
  return {
    id: record.id,
    name: record.parsed.name,
    visible: true,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    sourceBytes: record.originals.reduce((n, f) => n + f.bytes.byteLength, 0),
    triangles: record.parsed.triangleCount,
  };
}
export function validateReferenceManifest(manifest: ReferenceManifest) {
  const result = referenceManifestSchema.parse(manifest),
    ids = new Set<string>();
  let bytes = 0,
    triangles = 0;
  for (const item of result.items) {
    if (ids.has(item.id)) throw new Error('Duplicate reference asset identity');
    ids.add(item.id);
    bytes += item.sourceBytes;
    triangles += item.triangles;
  }
  if (bytes > 50 * 1024 * 1024 || triangles > ASSET_LIMITS.renderedTriangles)
    throw new Error(
      'Model reference budget exceeded (50 MiB originals / 500,000 triangles) / 当前模型参考数据超出限制'
    );
  return result;
}
export function referencePlacementMatrix(
  placement: Pick<ReferencePlacement, 'position' | 'rotation'>
) {
  return new Matrix4()
    .makeTranslation(...placement.position)
    .multiply(
      new Matrix4().makeRotationFromEuler(
        new Euler(...(placement.rotation.map((n) => (n * Math.PI) / 180) as Vec3), 'ZYX')
      )
    );
}
/** Real vertices, including all source instances; never transform only the old AABB. */
export function referenceWorldBounds(record: ReferenceRecord, placement: ReferencePlacement) {
  const box = new Box3(),
    point = new Vector3(),
    parent = referencePlacementMatrix(placement);
  const meshes = new Map(record.parsed.meshes.map((mesh) => [mesh.id, mesh]));
  for (const instance of record.parsed.instances) {
    const mesh = meshes.get(instance.meshId);
    if (!mesh) throw new Error('Missing reference instance geometry');
    const matrix = parent.clone().multiply(new Matrix4().fromArray(instance.matrix));
    for (const index of mesh.indices) {
      point.fromArray(mesh.positions, index * 3).applyMatrix4(matrix);
      if (
        ![point.x, point.y, point.z].every(
          (n) => Number.isFinite(n) && Math.abs(n) <= ASSET_LIMITS.coordinate
        )
      )
        throw new Error('Placed reference is outside supported coordinates');
      box.expandByPoint(point);
    }
  }
  return box;
}

/** Validate persisted caches before using them as display geometry. Originals remain authoritative. */
export function validateReferenceRecord(record: ReferenceRecord) {
  if (
    !record ||
    typeof record.id !== 'string' ||
    !record.id ||
    record.id.length > 128 ||
    !Array.isArray(record.originals) ||
    !record.originals.length ||
    !record.parsed
  )
    throw new Error('Invalid reference record / 参考记录无效');
  const [main, ...companions] = record.originals;
  validateReferenceInput({ name: main.name, bytes: main.bytes, companions });
  const parsed = record.parsed;
  if (
    parsed.schemaVersion !== 1 ||
    parsed.outputUnit !== 'mm' ||
    parsed.name !== main.name ||
    parsed.byteLength !== main.bytes.byteLength ||
    !Array.isArray(parsed.sources) ||
    parsed.sources.length !== record.originals.length ||
    parsed.sha256 !== parsed.sources[0]?.sha256
  )
    throw new Error('Reference originals do not match metadata / 参考原件与元数据不一致');
  parsed.sources.forEach((source, i) => {
    const original = record.originals[i];
    if (
      source.name !== original.name ||
      source.byteLength !== original.bytes.byteLength ||
      !/^[a-f0-9]{64}$/.test(source.sha256)
    )
      throw new Error('Invalid reference source metadata');
  });
  for (const mesh of parsed.meshes) {
    if (
      !(
        ArrayBuffer.isView(mesh.positions) &&
        Object.prototype.toString.call(mesh.positions) === '[object Float64Array]'
      ) ||
      !(
        ArrayBuffer.isView(mesh.indices) &&
        Object.prototype.toString.call(mesh.indices) === '[object Uint32Array]'
      ) ||
      (mesh.colors &&
        !(
          ArrayBuffer.isView(mesh.colors) &&
          Object.prototype.toString.call(mesh.colors) === '[object Float32Array]'
        ))
    )
      throw new Error('Invalid cached mesh buffers');
  }
  const geometry = validateReferenceScene(parsed);
  if (geometry.triangleCount !== parsed.triangleCount)
    throw new Error('Invalid reference triangle count');
  return record;
}

/** A persisted document must have exactly the records named by its manifest. */
export function validateReferenceDocument(document: ReferenceDocument): ReferenceDocument {
  const manifest = validateReferenceManifest(document);
  if (!document.records || Object.keys(document.records).length !== manifest.items.length)
    throw new Error('Reference record set does not match manifest');
  const records: Record<string, ReferenceRecord> = {};
  for (const item of manifest.items) {
    if (!Object.prototype.hasOwnProperty.call(document.records, item.id))
      throw new Error('Missing reference record');
    const record = validateReferenceRecord(document.records[item.id]);
    const counts = initialReferencePlacement(record);
    if (
      record.id !== item.id ||
      counts.sourceBytes !== item.sourceBytes ||
      counts.triangles !== item.triangles
    )
      throw new Error('Reference document counts do not match originals');
    referenceWorldBounds(record, item);
    Object.defineProperty(records, item.id, { value: record, enumerable: true });
  }
  return { ...manifest, records };
}
