import { validateReferenceInput } from './input';
import type { OcctImportApi } from 'occt-import-js';
import {
  validateReferenceScene,
  type ParsedReferenceAsset,
  type ReferenceAssetInput,
} from './types';
import { parseReferenceStl } from './stl';
import { parseReferenceObj } from './obj';
import { parseReference3mf } from './threeMf';
import { parseReferenceStep } from './step';

async function digest(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
}
export async function parseReferenceAsset(
  input: ReferenceAssetInput,
  loadStep?: () => Promise<OcctImportApi>
): Promise<ParsedReferenceAsset> {
  const format = validateReferenceInput(input);
  const scene =
    format === 'stl'
      ? parseReferenceStl(input)
      : format === 'obj'
        ? parseReferenceObj(input)
        : format === '3mf'
          ? parseReference3mf(input)
          : loadStep
            ? parseReferenceStep(input, await loadStep())
            : (() => {
                throw new Error('STEP reader unavailable');
              })();
  const geometry = validateReferenceScene(scene);
  const sources = await Promise.all(
    [{ name: input.name, bytes: input.bytes }, ...(input.companions ?? [])].map(async (file) => ({
      name: file.name,
      byteLength: file.bytes.byteLength,
      sha256: await digest(file.bytes),
    }))
  );
  return {
    ...scene,
    ...geometry,
    schemaVersion: 1,
    name: input.name,
    format,
    sha256: sources[0].sha256,
    byteLength: input.bytes.byteLength,
    sources,
    outputUnit: 'mm',
    parser: format === 'step' ? 'occt-import-js@0.0.23 / reference-v1' : 'InnoCAD reference-v1',
  };
}
