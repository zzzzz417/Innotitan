import { strFromU8 } from 'fflate';
import { initParser } from '../../utils/formatter/parser';
import { ensureRenderService, generateRenderInputFingerprint } from '../renderService';
import type { ModelingInputs } from './review';
import {
  indexModelingParts,
  isolateModelingParts,
  partSelectionIssue,
  partDependencyIssues,
} from './partSelection';
import { modelingPartRequestSchema, type ModelingPartRequest } from './partMeasurement';
import { measurePartMeshAsync } from './partMeasurementJob';
import { identifyModelingParts } from './partIdentity';

type Inputs = () => Promise<ModelingInputs>;
// Cancelling this read must not dispose the shared renderer used by the normal preview.
function awaitPartRender<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    promise.then(
      (value) => {
        signal.removeEventListener('abort', cancel);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', cancel);
        reject(error);
      }
    );
  });
}
const abort = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
};

export async function snapshotModelingParts(getInputs: Inputs, signal?: AbortSignal) {
  abort(signal);
  const inputs = await getInputs();
  if (!inputs.renderTargetPath || inputs.isCurrent?.() === false)
    throw new Error('Model context changed');
  const fingerprint = await generateRenderInputFingerprint(inputs.code, inputs.renderOptions);
  await initParser();
  abort(signal);
  const index = indexModelingParts(inputs.code);
  index.issues.push(...partDependencyIssues(inputs.code, inputs.renderOptions));
  const current = async () => {
    abort(signal);
    const latest = await getInputs();
    const latestHash = await generateRenderInputFingerprint(latest.code, latest.renderOptions);
    abort(signal);
    if (
      inputs.isCurrent?.() === false ||
      latest.isCurrent?.() === false ||
      inputs.renderTargetPath !== latest.renderTargetPath ||
      latestHash !== fingerprint
    )
      throw new Error(
        'Source, dependencies or model context changed; list parts again / 零件清单已过期'
      );
  };
  await current();
  const identities = identifyModelingParts(inputs.code, index);
  return { inputs, fingerprint, index, identities, current };
}

export async function listModelingParts(
  getInputs: Inputs,
  signal?: AbortSignal,
  options: { offset?: number; query?: string } = {}
) {
  const { inputs, fingerprint, index, identities, current } = await snapshotModelingParts(
    getInputs,
    signal
  );
  const offset = options.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) throw new Error('Invalid part offset');
  const matching = index.components.filter(
    (part) => !options.query || part.name.toLowerCase().includes(options.query.toLowerCase())
  );
  const parts = matching.slice(offset, offset + 80).map((part) => ({
    id: part.id,
    parentId: part.parentId,
    name: part.name,
    kind: part.kind,
    type: part.type,
    line: part.line,
    source: part.source.slice(0, 240),
    selectionIssue: partSelectionIssue(part, index),
    expansionNote: part.unresolved ?? null,
    stablePartId:
      identities.parts.find((identity) => identity.occurrence.id === part.id)?.partId ?? null,
    datum: identities.parts.find((identity) => identity.occurrence.id === part.id)?.datum ?? null,
    datumIssue:
      identities.parts.find((identity) => identity.occurrence.id === part.id)?.datumIssue ?? null,
  }));
  await current();
  return {
    sourceFingerprint: fingerprint,
    targetPath: inputs.renderTargetPath,
    parts,
    total: matching.length,
    nextOffset: offset + 80 < matching.length ? offset + 80 : null,
    issues: index.issues,
    identityIssues: identities.issues,
    coordinates: 'OpenSCAD world/source coordinates; mm',
    instruction:
      'Occurrence IDs are valid only for this fingerprint; relist after edits. stablePartId comes only from an explicit source comment immediately before the geometry call: // @studio {"part_id":"rotor","datum":{"origin":[0,0,0],"direction":[0,0,1]}}. Datum is local to that placed call, transformed into source/world coordinates. Preserve IDs across edits; repeated IDs are ambiguous. Use bind_modeling_measurement to persist a manual requirement mapping. No bounds are inferred from this listing.',
  };
}

export async function measureModelingParts(
  getInputs: Inputs,
  expectedFingerprint: string,
  selections: ModelingPartRequest[],
  signal?: AbortSignal
) {
  if (!selections.length || selections.length > 4)
    throw new Error('Measure 1–4 part groups per call');
  const requests = selections.map((selection) => modelingPartRequestSchema.parse(selection));
  const { inputs, fingerprint, index, current } = await snapshotModelingParts(getInputs, signal);
  if (fingerprint !== expectedFingerprint)
    throw new Error('Source fingerprint changed; list parts again');
  // Preflight every selection before any expensive render, so one bad ID cannot consume a batch.
  const sources = requests.map((selection) =>
    isolateModelingParts(inputs.code, index, selection.part_ids)
  );
  const renderer = await ensureRenderService();
  const results = [];
  for (const [i, source] of sources.entries()) {
    await current();
    const rendered = await awaitPartRender(
      renderer.render(source, {
        backend: 'manifold',
        ...inputs.renderOptions,
        view: '3d',
      }),
      signal
    );
    await current();
    const errors = rendered.diagnostics.filter(
      (d) =>
        d.severity === 'error' ||
        (d.severity === 'warning' &&
          /unknown|undefined|ignoring|can't open|cannot open|failed/i.test(d.message))
    );
    if (errors.length || rendered.kind !== 'mesh' || !rendered.output.length)
      throw new Error(
        errors.map((d) => d.message).join('; ') || 'Selected parts did not render 3D geometry'
      );
    const measurement = await measurePartMeshAsync(
      strFromU8(rendered.output),
      requests[i].axis,
      signal
    );
    await current();
    results.push({
      ...requests[i],
      ...measurement,
      warnings: [
        ...measurement.warnings,
        ...rendered.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.message),
      ],
    });
  }
  await current();
  return {
    sourceFingerprint: fingerprint,
    targetPath: inputs.renderTargetPath,
    results,
    instruction:
      'Fresh measurements of explicit selected geometry. No requirement is automatically passed. Preserve this evidence, relist/re-measure after edits, and verify unchanged parts. Assembly occlusion, interference, constraints and motion are separate checks.',
  };
}
