import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { z } from 'zod';
import {
  isOpenScadProjectFilePath,
  isRenderableOpenScadFilePath,
  pickOpenScadRenderTarget,
} from '../../../../packages/shared/src/openscadProjectFiles';
import { specificationSchema, modelingReportSchema } from '../services/modeling/contracts';
import {
  originalDescriptorSchema,
  portableReferenceMetadataSchema,
  validatePortableReference,
  verifyReferenceHashes,
  type PortableReference,
} from '../services/referenceAssets/portable';

const MANIFEST_FILENAME = '.innocad-studio.json';
const ASSET_DIRECTORY = '.innocad-assets/';
export const MAX_PROJECT_PACKAGE_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 512;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const portableReviewSchema = z.object({
  specification: specificationSchema,
  report: modelingReportSchema.nullable(),
});
export type PortableModelingReview = z.infer<typeof portableReviewSchema>;
const manifestV2Schema = z.object({
  version: z.literal(2),
  renderTarget: z.string().max(1024),
  modeling: z.record(portableReviewSchema).default({}),
});
const archiveReferenceSchema = portableReferenceMetadataSchema.extend({
  originals: z
    .array(
      originalDescriptorSchema.extend({ path: z.string().regex(/^\.innocad-assets\/\d+\/\d+$/) })
    )
    .min(1)
    .max(33),
});
const manifestSchema = z.discriminatedUnion('version', [
  manifestV2Schema,
  manifestV2Schema.extend({
    version: z.literal(3),
    references: z.record(z.array(archiveReferenceSchema).min(1).max(32)),
  }),
]);
export interface ProjectExportData {
  files: Record<string, string>;
  renderTargetPath: string;
  modeling?: Record<string, PortableModelingReview>;
  references?: Record<string, PortableReference[]>;
}
export type ProjectImportResult = ProjectExportData;

function assertSafePath(path: string) {
  if (
    !path ||
    path.length > 1024 ||
    /[\\:]/.test(path) ||
    [...path].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
    ) ||
    path
      .split('/')
      .some((part) => !part || ['.', '..', '__proto__', 'constructor', 'prototype'].includes(part))
  )
    throw new Error('Unsafe project archive path / 项目包路径无效: ' + path.slice(0, 120));
}
function parseReview(value: unknown): PortableModelingReview {
  const result = portableReviewSchema.parse(value);
  if (strToU8(JSON.stringify(result)).length > 512 * 1024)
    throw new Error('Modeling review exceeds 512 KiB / 规格与报告过大');
  return result;
}

/** Structural ZIP codec; async boundaries verify hashes. v3 adds original assets, never local IDs/caches. */
export function exportProjectZip(data: ProjectExportData): Blob {
  const paths = Object.keys(data.files);
  if (paths.length > MAX_FILES - 1) throw new Error('Too many project files / 项目文件过多');
  if (
    !Object.prototype.hasOwnProperty.call(data.files, data.renderTargetPath) ||
    !isRenderableOpenScadFilePath(data.renderTargetPath)
  )
    throw new Error('Invalid render target / 渲染目标无效');
  const zipData: Record<string, Uint8Array> = Object.create(null);
  let total = 0;
  for (const [path, content] of Object.entries(data.files)) {
    assertSafePath(path);
    if (path.startsWith(ASSET_DIRECTORY))
      throw new Error('Source uses reserved asset directory / 源码使用了保留的原件目录');
    if (!isOpenScadProjectFilePath(path)) throw new Error('Unsupported project source: ' + path);
    const bytes = strToU8(content);
    total += bytes.length;
    if (total > MAX_PROJECT_PACKAGE_BYTES)
      throw new Error('Project exceeds 50 MiB / 项目包超出 50 MiB');
    zipData[path] = bytes;
  }
  const modeling: Record<string, PortableModelingReview> = Object.create(null);
  for (const [path, review] of Object.entries(data.modeling ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(data.files, path))
      throw new Error('Review source is missing / 验收源码缺失');
    modeling[path] = parseReview(review);
  }
  const references: Record<string, z.infer<typeof archiveReferenceSchema>[]> = Object.create(null);
  let assetIndex = 0;
  for (const [path, entries] of Object.entries(data.references ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(data.files, path))
      throw new Error('Reference source is missing / 参考所属源码缺失');
    if (!Array.isArray(entries) || entries.length > 32)
      throw new Error('Too many reference assets / 参考原件过多');
    if (!entries.length) continue;
    references[path] = entries.map((entry) => {
      const reference = validatePortableReference(entry),
        index = assetIndex++;
      return {
        ...portableReferenceMetadataSchema.parse(reference),
        originals: reference.originals.map((original, fileIndex) => {
          const assetPath = ASSET_DIRECTORY + index + '/' + fileIndex;
          total += original.bytes.byteLength;
          if (total > MAX_PROJECT_PACKAGE_BYTES || Object.keys(zipData).length >= MAX_FILES - 1)
            throw new Error(
              'Project assets exceed package budget / 项目原件超出包容量或文件数限制'
            );
          zipData[assetPath] = original.bytes;
          return { ...originalDescriptorSchema.parse(original), path: assetPath };
        }),
      };
    });
  }
  const manifest = strToU8(
    JSON.stringify({
      version: assetIndex ? 3 : 2,
      renderTarget: data.renderTargetPath,
      modeling,
      ...(assetIndex ? { references } : {}),
    })
  );
  if (manifest.length > MAX_MANIFEST_BYTES || total + manifest.length > MAX_PROJECT_PACKAGE_BYTES)
    throw new Error('Project evidence exceeds package budget / 项目证据超出大小限制');
  zipData[MANIFEST_FILENAME] = manifest;
  const zipped = zipSync(zipData);
  if (zipped.length > MAX_PROJECT_PACKAGE_BYTES) throw new Error('Project archive exceeds 50 MiB');
  return new Blob([zipped], { type: 'application/zip' });
}

/** Called in an isolated Worker by the UI; reject declared sizes before inflation. */
export function decodeProjectZip(bytes: Uint8Array): ProjectImportResult {
  if (bytes.length > MAX_PROJECT_PACKAGE_BYTES)
    throw new Error('Project archive exceeds 50 MiB / 项目包超出 50 MiB');
  let expanded = 0,
    count = 0;
  const seen = new Set<string>();
  const unzipped = unzipSync(bytes, {
    filter(entry) {
      if (++count > MAX_FILES) throw new Error('Too many archive entries / 项目包文件过多');
      if (seen.has(entry.name)) throw new Error('Duplicate archive path / 项目包路径重复');
      seen.add(entry.name);
      expanded += entry.originalSize;
      if (expanded > MAX_PROJECT_PACKAGE_BYTES)
        throw new Error('Expanded project exceeds 50 MiB / 项目包展开后超出 50 MiB');
      if (entry.name.startsWith('__MACOSX/') || entry.name === '.DS_Store') return false;
      const path = entry.name.endsWith('/') ? entry.name.slice(0, -1) : entry.name;
      assertSafePath(path);
      if (entry.name.endsWith('/')) return false;
      if (path === MANIFEST_FILENAME && entry.originalSize > MAX_MANIFEST_BYTES)
        throw new Error('Project manifest is too large / 项目清单过大');
      return (
        path === MANIFEST_FILENAME ||
        path.startsWith(ASSET_DIRECTORY) ||
        isOpenScadProjectFilePath(path)
      );
    },
  });
  const files: Record<string, string> = Object.create(null);
  for (const [path, content] of Object.entries(unzipped)) {
    if (isOpenScadProjectFilePath(path) && !path.startsWith(ASSET_DIRECTORY))
      files[path] = strFromU8(content);
  }
  let preferred: string | null = null;
  const modeling: Record<string, PortableModelingReview> = Object.create(null);
  const references: Record<string, PortableReference[]> = Object.create(null);
  const referencedPaths = new Set<string>();
  const manifestBytes = unzipped[MANIFEST_FILENAME];
  if (manifestBytes) {
    // Malformed metadata must not silently lose a ledger. Manifest-free legacy ZIPs still work.
    const value: unknown = JSON.parse(strFromU8(manifestBytes));
    if (!value || typeof value !== 'object') throw new Error('Invalid project manifest');
    const manifest = value as Record<string, unknown>;
    if (manifest.version === 1) {
      preferred = typeof manifest.renderTarget === 'string' ? manifest.renderTarget : null;
    } else {
      const parsed = manifestSchema.parse(value);
      preferred = parsed.renderTarget;
      if (
        !Object.prototype.hasOwnProperty.call(files, preferred) ||
        !isRenderableOpenScadFilePath(preferred)
      )
        throw new Error('Invalid render target / 渲染目标无效');
      for (const [path, review] of Object.entries(parsed.modeling)) {
        if (!Object.prototype.hasOwnProperty.call(files, path))
          throw new Error('Review source is missing / 验收源码缺失');
        modeling[path] = parseReview(review);
      }
      if (parsed.version === 3) {
        for (const [path, entries] of Object.entries(parsed.references)) {
          if (!Object.prototype.hasOwnProperty.call(files, path))
            throw new Error('Reference source is missing / 参考所属源码缺失');
          references[path] = entries.map((entry) =>
            validatePortableReference({
              ...portableReferenceMetadataSchema.parse(entry),
              originals: entry.originals.map((original) => {
                if (referencedPaths.has(original.path))
                  throw new Error('Duplicate original reference / 原件引用重复');
                referencedPaths.add(original.path);
                const content = unzipped[original.path];
                if (!content)
                  throw new Error(
                    'Packaged original is missing / 项目包缺少原件: ' + original.name
                  );
                return { ...originalDescriptorSchema.parse(original), bytes: content };
              }),
            })
          );
        }
      }
    }
  }
  const renderTargetPath = pickOpenScadRenderTarget(Object.keys(files), preferred);
  if (!renderTargetPath) throw new Error('ZIP contains no renderable .scad files');
  if (
    Object.keys(unzipped).some(
      (path) => path.startsWith(ASSET_DIRECTORY) && !referencedPaths.has(path)
    )
  )
    throw new Error('Unlisted packaged original / 项目包存在未关联原件');
  return {
    files,
    renderTargetPath,
    ...(Object.keys(modeling).length ? { modeling } : {}),
    ...(Object.keys(references).length ? { references } : {}),
  };
}
export async function verifyPackageReferenceHashes(data: ProjectExportData, signal?: AbortSignal) {
  for (const entries of Object.values(data.references ?? {}))
    for (const reference of entries) await verifyReferenceHashes(reference, signal);
}
export async function importProjectZip(blob: Blob): Promise<ProjectImportResult> {
  if (blob.size > MAX_PROJECT_PACKAGE_BYTES) throw new Error('Project archive exceeds 50 MiB');
  const data = decodeProjectZip(new Uint8Array(await blob.arrayBuffer()));
  await verifyPackageReferenceHashes(data);
  return data;
}
