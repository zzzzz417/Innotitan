import { tool } from 'ai';
import { z } from 'zod';
import type { AiToolCallbacks } from '../aiService';
import { modelingPartRequestSchema } from './partMeasurement';
import { modelingPartIdSchema, modelingBindingSchema } from './contracts';

export function buildModelingPartTools(callbacks: AiToolCallbacks) {
  const inputsForScope = () => {
    const scope = callbacks.getModelingScopeKey?.();
    if (!scope) throw new Error('Model/account context is no longer available');
    return async () => {
      if (callbacks.getModelingScopeKey?.() !== scope)
        throw new Error('Model/account context changed');
      const inputs = await callbacks.getRenderValidationInputs();
      if (callbacks.getModelingScopeKey?.() !== scope)
        throw new Error('Model/account context changed');
      return {
        ...inputs,
        isCurrent: () =>
          callbacks.getModelingScopeKey?.() === scope && inputs.isCurrent?.() !== false,
      };
    };
  };
  return {
    bind_modeling_measurement: tool({
      description:
        'Persist a measurement mapping for an existing manual requirement without changing its user target, relation, tolerance or source. Use stablePartId from list_model_parts, NOT occurrence IDs. Add a unique // @studio {"part_id":"rotor","datum":{"origin":[0,0,0],"direction":[0,0,1]}} immediately before its placed geometry call through normal source-edit tools if needed. Datum is local to the call and follows known source transforms. Repeated IDs are ambiguous. Axis metrics require datum_part_id from the selected parts; others omit it. Existing mappings cannot silently switch objects or metric. validate_modeling_spec and one-click HTML export will re-resolve and render bound parts after edits; missing/ambiguous evidence stays unknown.',
      inputSchema: z.object({
        expected_revision: z.number().int().min(0),
        source_fingerprint: z.string().min(1).max(500),
        requirement_id: z.string().min(1).max(80),
        part_ids: z.array(modelingPartIdSchema).min(1).max(16),
        metric: modelingBindingSchema.innerType().shape.metric,
        datum_part_id: modelingPartIdSchema.nullish(),
      }),
      execute: async (
        { expected_revision, source_fingerprint, requirement_id, part_ids, metric, datum_part_id },
        options
      ) => {
        const inputs = inputsForScope();
        const key = callbacks.getModelingScopeKey!();
        if (!key) throw new Error('Model context changed');
        const { bindModelingMeasurement } = await import('./bindings');
        return bindModelingMeasurement(
          key,
          expected_revision,
          inputs,
          source_fingerprint,
          {
            requirementId: requirement_id,
            partIds: part_ids,
            metric,
            ...(datum_part_id ? { datumPartId: datum_part_id } : {}),
          },
          options?.abortSignal
        );
      },
    }),
    list_model_parts: tool({
      description:
        'List source occurrences (named modules, arrays and operation results) for independent part measurement. Returns current source/dependency fingerprint and at most 80 entries; use query to find e.g. rotor/wheel/body and nextOffset for pagination. IDs expire on edits. Read selectionIssue; operands inside difference/hull/extrude must be measured through their complete result. No geometry is measured by this listing.',
      inputSchema: z.object({
        query: z.string().max(80).nullish(),
        offset: z.number().int().min(0).default(0),
      }),
      execute: async ({ query, offset }, options) => {
        const inputs = inputsForScope();
        const { listModelingParts } = await import('./parts');
        return listModelingParts(inputs, options?.abortSignal, {
          offset,
          query: query ?? undefined,
        });
      },
    }),
    measure_model_parts: tool({
      description:
        'Independently render 1–4 selected part groups from the current source without editing files. Use exact IDs and source_fingerprint from list_model_parts. Returns actual world-space bounds, volume, shells and watertightness. Optional axis origin/direction in source coordinates gives axial length and radialEnvelopeDiameter (2 × max distance to that axis, NOT projected width or a fitted circle). Use for rotor/tire diameters and body dimensions excluding mirrors. Re-list and re-measure after changes, including unchanged critical parts. Measurements do not automatically bind or pass ledger requirements; visual occlusion, contact, assembly/motion and FDM remain separate.',
      inputSchema: z.object({
        source_fingerprint: z.string().min(1).max(500),
        selections: z.array(modelingPartRequestSchema).min(1).max(4),
      }),
      execute: async ({ source_fingerprint, selections }, options) => {
        const inputs = inputsForScope();
        const { measureModelingParts } = await import('./parts');
        return measureModelingParts(inputs, source_fingerprint, selections, options?.abortSignal);
      },
    }),
  };
}
