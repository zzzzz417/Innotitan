import { z } from 'zod';
import { referencePlacementSchema, type ReferenceDocument, type ReferenceRecord } from './document';
import { validateReferenceInput } from './input';
import { requireUnit, type AssetUnit, type ReferenceAssetInput } from './types';

export const portablePlacementSchema = referencePlacementSchema.omit({
  id: true,
  sourceBytes: true,
  triangles: true,
});
export const originalDescriptorSchema = z.object({
  name: z.string().min(1).max(512),
  byteLength: z
    .number()
    .int()
    .positive()
    .max(25 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const portableReferenceMetadataSchema = z.object({
  placement: portablePlacementSchema,
  unit: z.enum(['mm', 'cm', 'm', 'in', 'ft']).optional(),
  parser: z.string().min(1).max(256),
});
export interface PortableReference extends z.infer<typeof portableReferenceMetadataSchema> {
  originals: Array<z.infer<typeof originalDescriptorSchema> & { bytes: Uint8Array }>;
}

/** Portable identities are their array positions; account/file/asset IDs never leave this device. */
export function portableReferences(document: ReferenceDocument): PortableReference[] {
  return document.items.map((placement) => {
    const record = document.records[placement.id];
    return validatePortableReference({
      placement: portablePlacementSchema.parse(placement),
      ...(record.parsed.unitBasis === 'user'
        ? { unit: record.parsed.sourceUnit as AssetUnit }
        : {}),
      parser: record.originParser ?? record.parsed.parser,
      originals: record.originals.map((original, index) => ({
        ...record.parsed.sources[index],
        bytes: original.bytes,
      })),
    });
  });
}

export function portableReferenceInput(reference: PortableReference): ReferenceAssetInput {
  const [main, ...companions] = reference.originals;
  return { name: main.name, bytes: main.bytes, unit: reference.unit, companions };
}

/** Structural checks are synchronous; byte hashes are checked at the async package boundary. */
export function validatePortableReference(value: PortableReference): PortableReference {
  const metadata = portableReferenceMetadataSchema.parse(value);
  if (!Array.isArray(value.originals) || !value.originals.length || value.originals.length > 33)
    throw new Error('Invalid packaged originals / 项目包原件清单无效');
  const originals = value.originals.map((original) => {
    const descriptor = originalDescriptorSchema.parse(original);
    if (descriptor.byteLength !== original.bytes?.byteLength)
      throw new Error('Original size mismatch / 原件大小不一致');
    return { ...descriptor, bytes: original.bytes };
  });
  const reference = { ...metadata, originals };
  const format = validateReferenceInput(portableReferenceInput(reference));
  if (format === 'stl' || format === 'obj') requireUnit(metadata.unit);
  else if (metadata.unit !== undefined)
    throw new Error('File/kernel units cannot be overridden / 文件单位不可覆盖');
  return reference;
}

export async function verifyReferenceHashes(reference: PortableReference, signal?: AbortSignal) {
  for (const original of validatePortableReference(reference).originals) {
    signal?.throwIfAborted();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', original.bytes))]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
    signal?.throwIfAborted();
    if (hash !== original.sha256)
      throw new Error('Original SHA-256 mismatch / 原件哈希不一致: ' + original.name);
  }
}

export function checkRestoredSources(record: ReferenceRecord, reference: PortableReference) {
  if (
    record.parsed.sources.length !== reference.originals.length ||
    record.parsed.sources.some((source, index) => {
      const original = reference.originals[index];
      return (
        source.name !== original.name ||
        source.byteLength !== original.byteLength ||
        source.sha256 !== original.sha256
      );
    })
  )
    throw new Error('Restored originals changed / 恢复后的原件不一致');
}
