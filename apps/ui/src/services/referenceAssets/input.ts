import { ASSET_LIMITS, assetFormat, type ReferenceAssetInput } from './types';

export function validateReferenceInput(input: ReferenceAssetInput) {
  const files = [{ name: input.name, bytes: input.bytes }, ...(input.companions ?? [])];
  if (files.length > 33) throw new Error('Too many companion files / 附属文件过多');
  let total = 0;
  const names = new Set<string>();
  for (const file of files) {
    if (
      !ArrayBuffer.isView(file.bytes) ||
      Object.prototype.toString.call(file.bytes) !== '[object Uint8Array]' ||
      !file.bytes.byteLength
    )
      throw new Error('Empty model file / 模型文件为空');
    if (!file.name || file.name.length > 512 || names.has(file.name))
      throw new Error('Invalid or duplicate model filename');
    names.add(file.name);
    total += file.bytes.byteLength;
    if (total > ASSET_LIMITS.sourceBytes)
      throw new Error('Reference originals exceed 25 MiB / 参考原件总量超过 25 MiB');
  }
  const format = assetFormat(input.name);
  if (
    (input.companions?.length ?? 0) &&
    (format !== 'obj' || input.companions!.some((f) => !f.name.toLowerCase().endsWith('.mtl')))
  )
    throw new Error('Only OBJ MTL companions are supported');
  return format;
}
