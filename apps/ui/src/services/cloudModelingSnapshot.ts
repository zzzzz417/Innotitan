import {
  validateCloudModelingTree,
  checkCloudModelingBudget,
  type ModelingSourceTree,
} from './cloudModelingContract';
export type { ModelingSourceTree } from './cloudModelingContract';
import {
  cloudReferenceSchema,
  projectSnapshotCapabilities,
  type CloudOriginal,
  type ProjectModeling,
} from '../../../../packages/shared/src/projectModeling';
import type { ModelingDraft } from './modeling/contracts';
import {
  assertCloudAssetContext,
  cadOriginalFormat,
  cadOriginalSha256,
  downloadCadOriginal,
  getCloudSnapshotCapabilities,
  uploadCadOriginal,
  type CloudAssetContext,
} from './cloudCadAssets';
import {
  checkRestoredSources,
  portableReferenceInput,
  validatePortableReference,
  verifyReferenceHashes,
  type PortableReference,
} from './referenceAssets/portable';
import {
  createReferenceRecord,
  emptyReferenceDocument,
  initialReferencePlacement,
  validateReferenceManifest,
  referenceWorldBounds,
  type ReferenceDocument,
} from './referenceAssets/document';
import { readReferenceAsset } from './referenceAssets/job';

export interface CapturedCloudModeling {
  schemaVersion: 1;
  files: Record<
    string,
    {
      review?: ModelingDraft;
      references?: Array<PortableReference & { id: string }>;
    }
  >;
}
export interface PreparedCloudModeling {
  reviews: Record<string, ModelingDraft>;
  references: Record<string, ReferenceDocument>;
}

/** Offline preflight shared by durable admission and upload. Never mutates caller buffers. */
export async function preflightCapturedCloudModeling(
  sourceTree: ModelingSourceTree,
  sourceCapture: CapturedCloudModeling,
  context: CloudAssetContext
): Promise<{
  tree: ModelingSourceTree;
  modeling: ProjectModeling;
  originals: Map<string, { name: string; bytes: Uint8Array; sha256: string }>;
}> {
  assertCloudAssetContext(context);
  const tree = structuredClone(sourceTree);
  const capture = structuredClone(sourceCapture);
  validateCloudModelingTree(tree, {
    schemaVersion: capture.schemaVersion,
    files: Object.fromEntries(Object.keys(capture.files).map((id) => [id, {}])),
  });
  if (capture.schemaVersion !== 1) throw new Error('不支持的建模记录版本');
  const model: ProjectModeling = { schemaVersion: 1, files: {} };
  const unique = new Map<string, { name: string; bytes: Uint8Array; sha256: string }>();
  const placeholders = new Map<string, string>();
  for (const [fileId, file] of Object.entries(capture.files)) {
    const refs = [];
    for (const local of file.references ?? []) {
      // Freeze external caller buffers before the first await that can yield control to edits.
      const reference = validatePortableReference({
        ...local,
        originals: local.originals.map((original) => ({
          ...original,
          bytes: original.bytes.slice(),
        })),
      });
      await verifyReferenceHashes(reference, context.signal);
      assertCloudAssetContext(context);
      const originals: CloudOriginal[] = [];
      for (const original of reference.originals) {
        const format = cadOriginalFormat(original.name);
        const key = `${format}:${original.sha256}`;
        let placeholder = placeholders.get(key);
        if (!placeholder) {
          placeholder = await cadOriginalSha256(new TextEncoder().encode(key));
          placeholders.set(key, placeholder);
          unique.set(placeholder, original);
        }
        originals.push({
          assetId: placeholder,
          name: original.name,
          sha256: original.sha256,
          format,
          sizeBytes: original.byteLength,
        });
      }
      refs.push(
        cloudReferenceSchema.parse({
          id: local.id,
          ...reference.placement,
          ...(reference.unit ? { unit: reference.unit } : {}),
          parser: reference.parser,
          originals,
        })
      );
    }
    model.files[fileId] = {
      ...(file.review ? { review: file.review } : {}),
      ...(file.references ? { references: refs } : {}),
    };
  }
  const validated = validateCloudModelingTree(tree, model);
  checkCloudModelingBudget(tree, validated, projectSnapshotCapabilities);
  assertCloudAssetContext(context);
  return { tree, modeling: validated, originals: unique };
}

/** Upload a frozen capture; no workspace lookup may substitute newer source or metadata here. */
export async function prepareCloudProjectUpload(
  sourceTree: ModelingSourceTree,
  sourceCapture: CapturedCloudModeling,
  context: CloudAssetContext
): Promise<ModelingSourceTree & { modeling: ProjectModeling }> {
  const {
    tree,
    modeling: validated,
    originals: unique,
  } = await preflightCapturedCloudModeling(sourceTree, sourceCapture, context);
  const caps = await getCloudSnapshotCapabilities(context);
  checkCloudModelingBudget(tree, validated, caps);
  assertCloudAssetContext(context);
  // All shape/budget/hash checks complete before the first upload. Server remains authoritative.
  const ready = new Map<string, CloudOriginal>();
  for (const [placeholder, original] of unique) {
    const asset = await uploadCadOriginal(original, context);
    assertCloudAssetContext(context);
    ready.set(placeholder, asset);
  }
  for (const file of Object.values(validated.files)) {
    for (const reference of file.references ?? []) {
      reference.originals = reference.originals.map((original) => ({
        ...original,
        assetId: ready.get(original.assetId)!.assetId,
      }));
    }
  }
  const result = validateCloudModelingTree(tree, validated);
  checkCloudModelingBudget(tree, result, caps);
  return { ...tree, modeling: result };
}

/** Prepare everything before any local write; callers stage/commit under their own revision guard. */
export async function prepareCloudModelingRestore(
  tree: ModelingSourceTree,
  value: unknown,
  context: CloudAssetContext
): Promise<PreparedCloudModeling> {
  assertCloudAssetContext(context);
  const modeling = validateCloudModelingTree(tree, value);
  checkCloudModelingBudget(tree, modeling, projectSnapshotCapabilities);
  const result: PreparedCloudModeling = { reviews: {}, references: {} };
  // One source may appear under different names/instances. Share bytes, never rename OBJ/MTL links.
  const originals = new Map<string, Uint8Array>();
  for (const [fileId, file] of Object.entries(modeling.files)) {
    if (file.review)
      result.reviews[fileId] = {
        ...file.review,
        report: file.review.report ? { ...file.review.report, requiresReview: true } : null,
      };
    const document = emptyReferenceDocument();
    for (const reference of file.references ?? []) {
      const inputs = [];
      for (const descriptor of reference.originals) {
        let bytes = originals.get(descriptor.assetId);
        if (!bytes) {
          bytes = await downloadCadOriginal(descriptor, context);
          assertCloudAssetContext(context);
          originals.set(descriptor.assetId, bytes);
        }
        inputs.push({
          name: descriptor.name,
          byteLength: descriptor.sizeBytes,
          sha256: descriptor.sha256,
          bytes,
        });
      }
      const { id, name, visible, position, rotation, parser, unit } = reference;
      const portable: PortableReference = {
        placement: { name, visible, position, rotation },
        parser,
        ...(unit ? { unit } : {}),
        originals: inputs,
      };
      const input = portableReferenceInput(validatePortableReference(portable));
      const parsed = await readReferenceAsset(input, context.signal);
      assertCloudAssetContext(context);
      const record = createReferenceRecord(id, input, parsed);
      record.originParser = parser;
      checkRestoredSources(record, portable);
      const placement = { ...initialReferencePlacement(record), ...portable.placement };
      document.items.push(placement);
      document.records[id] = record;
      validateReferenceManifest(document);
      referenceWorldBounds(record, placement);
    }
    if (file.references !== undefined) result.references[fileId] = document;
  }
  assertCloudAssetContext(context);
  return result;
}
