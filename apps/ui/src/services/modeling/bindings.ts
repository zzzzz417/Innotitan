import {
  modelingBindingSchema,
  type ModelingBinding,
  type ModelingPartEvidence,
  type ModelingSpecification,
} from './contracts';
import type { ModelingInputs } from './review';
import { readModelingDraft, replaceModelingDraftInMutation } from './storage';
import { withModelingMutation, assertModelingMutation } from './mutation';
import { snapshotModelingParts, measureModelingParts } from './parts';
import { resolveModelingBinding } from './partIdentity';
import type { ModelingPartMeasurement } from './partMeasurement';

const canonical = (binding: ModelingBinding) =>
  modelingBindingSchema.parse({ ...binding, partIds: [...binding.partIds].sort() });
export const modelingBindingUnit = (binding: ModelingBinding): ModelingPartEvidence['unit'] =>
  binding.metric === 'volume'
    ? 'mm3'
    : binding.metric === 'shells'
      ? 'count'
      : binding.metric === 'watertight'
        ? 'boolean'
        : 'mm';

export async function bindModelingMeasurement(
  key: string,
  expectedRevision: number,
  getInputs: () => Promise<ModelingInputs>,
  fingerprint: string,
  proposed: ModelingBinding,
  signal?: AbortSignal
) {
  const binding = canonical(proposed);
  const draft = readModelingDraft(key);
  if (draft.revision !== expectedRevision)
    throw new Error('Specification changed; read the ledger again');
  const requirement = draft.specification.requirements.find((r) => r.id === binding.requirementId);
  if (!requirement || requirement.metric !== 'manual')
    throw new Error('Bind an existing manual requirement; do not replace its user facts');
  const unit = modelingBindingUnit(binding);
  if (unit === 'mm' ? !['mm', 'cm', 'in'].includes(requirement.unit) : requirement.unit !== unit)
    throw new Error('Measurement unit does not match the original requirement');
  const old = draft.specification.measurementBindings?.find(
    (item) => item.requirementId === binding.requirementId
  );
  if (old && JSON.stringify(canonical(old)) !== JSON.stringify(binding))
    throw new Error(
      'Existing measurement mapping is protected; preserve part IDs, metric and datum / 不能通过换对象或量测方式使要求通过'
    );
  const snapshot = await snapshotModelingParts(getInputs, signal);
  if (snapshot.fingerprint !== fingerprint) throw new Error('Source changed; list parts again');
  resolveModelingBinding(snapshot.inputs.code, snapshot.index, snapshot.identities, binding);
  return withModelingMutation(
    async (lease) => {
      await snapshot.current();
      assertModelingMutation(lease);
      const specification = {
        ...draft.specification,
        measurementBindings: old
          ? draft.specification.measurementBindings
          : [...(draft.specification.measurementBindings ?? []), binding],
      };
      const saved = replaceModelingDraftInMutation(
        key,
        { ...draft, specification },
        expectedRevision,
        lease
      );
      return {
        revision: saved.revision,
        binding,
        message:
          'Mapping saved; user target, tolerance and comparison unchanged. Reports re-resolve stable source IDs and render again. This is an explicit source mapping, not a semantic/manufacturing certification.',
      };
    },
    { signal }
  );
}

function value(measurement: ModelingPartMeasurement, binding: ModelingBinding) {
  switch (binding.metric) {
    case 'size_x':
      return measurement.bounds.size[0];
    case 'size_y':
      return measurement.bounds.size[1];
    case 'size_z':
      return measurement.bounds.size[2];
    case 'volume':
      return measurement.volume;
    case 'shells':
      return measurement.shells;
    case 'watertight':
      return measurement.watertight ? 1 : 0;
    case 'radial_diameter':
      return measurement.axial?.radialEnvelopeDiameter ?? null;
    case 'axial_length':
      return measurement.axial?.length ?? null;
  }
}

/** Only freshly rendered evidence enters a report. No saved measurement or prompt target is reused. */
export async function collectBoundPartEvidence(
  specification: ModelingSpecification,
  fingerprint: string,
  getInputs: () => Promise<ModelingInputs>,
  signal?: AbortSignal
): Promise<ModelingPartEvidence[]> {
  const bindings = specification.measurementBindings ?? [];
  if (!bindings.length) return [];
  const unknown = (binding: ModelingBinding, reason: string): ModelingPartEvidence => ({
    binding,
    sourceFingerprint: fingerprint,
    actual: null,
    unit: modelingBindingUnit(binding),
    occurrenceIds: [],
    reason: reason.slice(0, 4000),
  });
  let snapshot: Awaited<ReturnType<typeof snapshotModelingParts>>;
  try {
    snapshot = await snapshotModelingParts(getInputs, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return bindings.map((binding) =>
      unknown(binding, error instanceof Error ? error.message : String(error))
    );
  }
  if (snapshot.fingerprint !== fingerprint) throw new Error('Source changed during part review');
  const cache = new Map<string, { measurement?: ModelingPartMeasurement; error?: string }>();
  const evidence: ModelingPartEvidence[] = [];
  for (const binding of bindings) {
    await snapshot.current();
    try {
      const request = resolveModelingBinding(
        snapshot.inputs.code,
        snapshot.index,
        snapshot.identities,
        binding
      );
      const cacheKey = JSON.stringify([request.part_ids, request.axis ?? null]);
      if (!cache.has(cacheKey)) {
        if (cache.size >= 12) {
          evidence.push(
            unknown(binding, '12 distinct part groups per report exceeded / 局部量测预算已用完')
          );
          continue;
        }
        try {
          const measured = await measureModelingParts(getInputs, fingerprint, [request], signal);
          cache.set(cacheKey, { measurement: measured.results[0] });
        } catch (error) {
          if (signal?.aborted) throw error;
          await snapshot.current();
          cache.set(cacheKey, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      const cached = cache.get(cacheKey)!;
      if (!cached.measurement) {
        evidence.push(unknown(binding, cached.error ?? 'Part render unavailable'));
        continue;
      }
      const actual = value(cached.measurement, binding);
      evidence.push({
        binding,
        sourceFingerprint: fingerprint,
        actual,
        unit: modelingBindingUnit(binding),
        occurrenceIds: request.part_ids,
        ...(request.axis ? { datum: request.axis } : {}),
        reason: [
          `Isolated OFF · ${binding.partIds.join(', ')} · ${binding.metric}`,
          cached.measurement.limits,
          ...cached.measurement.warnings,
        ]
          .join(' · ')
          .slice(0, 4000),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      await snapshot.current();
      evidence.push(unknown(binding, error instanceof Error ? error.message : String(error)));
    }
  }
  await snapshot.current();
  return evidence;
}
