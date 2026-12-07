import { tool } from 'ai';
import { z } from 'zod';
import type { AiToolCallbacks } from '../aiService';
import { holeReferenceSchema, requirementSchema, specificationSchema } from './contracts';
import { readModelingDraft, saveModelingDraft } from './storage';
import { instantiateModelingTemplate, MODELING_TEMPLATES } from './templates';
import { isModelingReportStale, reportCounts } from './report';
import { prepareModelingSpecification } from './requirementIntegrity';
import { buildModelingPartTools } from './partTools';

// Controller evidence is deliberately absent; providers often emit null for optional fields.
const requirementInputSchema = requirementSchema.omit({ userSource: true }).extend({
  feature: holeReferenceSchema.nullish().transform((value) => value ?? undefined),
  peerFeature: holeReferenceSchema.nullish().transform((value) => value ?? undefined),
});
const specificationInputSchema = z.object({
  title: specificationSchema.innerType().shape.title,
  requirements: z.array(requirementInputSchema).max(100),
});

/** Specification-led modeling tools; sent only once the workflow is active for a turn. */
export const MODELING_TOOL_NAMES = [
  'bind_modeling_measurement',
  'list_model_parts',
  'measure_model_parts',
  'get_modeling_spec',
  'set_modeling_spec',
  'list_modeling_templates',
  'get_modeling_template',
  'validate_modeling_spec',
] as const;

/** Small always-available tool that loads MODELING_TOOL_NAMES from the next step on. */
export const MODELING_ENTRY_TOOL_NAME = 'enable_modeling_tools';

export const MODELING_WORKFLOW_GUIDANCE =
  'Specification-led modeling: record user requirements, units, datum/source references, tolerances and unknowns with get_modeling_spec/set_modeling_spec (the tool descriptions hold the provenance and tolerance rules). For a multi-part model, first establish named module structure, proportions and interfaces, then add details. Use list_model_parts and measure_model_parts for actual local geometry; part IDs expire on source/dependency edits, so relist before remeasurement and recheck critical unchanged parts. For repeatable local checks, keep the original requirement metric manual, preserve a unique // @studio {"part_id":"…","datum":{"origin":[0,0,0],"direction":[0,0,1]}} comment immediately before a complete placed geometry call, and bind it with bind_modeling_measurement; never relocate a part_id to a different object to make a check pass. Use local source edits and visual views to ensure dimension changes do not hide windows or damage unrelated features. For electronics or mechanical tasks, check list_modeling_templates/get_modeling_template for a reusable versioned example; template defaults and guessed dimensions remain assumptions. After the final edit run validate_modeling_spec, fix failed requirements within the turn budget and preserve unknown/manual checks. Global bounds do not prove internal hole pitch, wall thickness or fit. Never delete or weaken requirements to obtain a passing report, and manage the ledger through tools without asking the user to fill forms. The user can export a current HTML report in Production check → Model report.';

export const MODELING_ENTRY_GUIDANCE = `Specification-led modeling tools (${MODELING_TOOL_NAMES.join(', ')}) are not loaded in this turn. Call ${MODELING_ENTRY_TOOL_NAME} first when the user gives exact dimensions or tolerances that must be verified, asks for a requirements check or model report, needs per-part measurement, or the task is electronics/mechanical work that benefits from a versioned template; the tools become available from the next step. Skip it for simple shapes, quick edits and questions.`;

const MODELING_TOOL_NAME_SET = new Set<string>([...MODELING_TOOL_NAMES, MODELING_ENTRY_TOOL_NAME]);
const STUDIO_PART_MARKER = /\/\/\s*@studio\s*\{[^}\n]*"part_id"/;

/**
 * Turn-start decision: keep the workflow loaded once a project has a ledger or bound part
 * markers, or once the conversation has already used it, so later turns never lose it.
 */
export function isModelingWorkflowActive(input: {
  scopeKey: string | null;
  usedToolNames: Iterable<string>;
  sources: Iterable<string>;
}): boolean {
  for (const name of input.usedToolNames) {
    if (MODELING_TOOL_NAME_SET.has(name)) return true;
  }
  if (input.scopeKey) {
    const draft = readModelingDraft(input.scopeKey);
    if (draft.specification.requirements.length > 0 || draft.report) return true;
  }
  for (const source of input.sources) {
    if (STUDIO_PART_MARKER.test(source)) return true;
  }
  return false;
}

export function buildModelingTools(callbacks: AiToolCallbacks) {
  const key = () => {
    const value = callbacks.getModelingScopeKey?.();
    if (!value)
      throw new Error('Model/account context is no longer available / 模型或账户上下文已变更');
    return value;
  };
  return {
    [MODELING_ENTRY_TOOL_NAME]: tool({
      description:
        'Load the specification-led modeling tools (requirements ledger, versioned templates, per-part measurement, validation report). They become available from the next step.',
      inputSchema: z.object({}),
      execute: async () => ({
        status: 'success' as const,
        enabledTools: [...MODELING_TOOL_NAMES],
        guidance: MODELING_WORKFLOW_GUIDANCE,
      }),
    }),
    ...buildModelingPartTools(callbacks),
    get_modeling_spec: tool({
      description:
        'Read the current model specification ledger and its revision before changing requirements. Facts, assumptions, sources, targets and tolerances are separate from measured evidence. Manage these facts through tools; the user can export an HTML report in Production check → Model report.',
      inputSchema: z.object({}),
      execute: async () => {
        const scope = key();
        const draft = readModelingDraft(scope);
        let validity: 'current' | 'stale' | 'unknown' = 'unknown';
        if (draft.report) {
          const { generateRenderInputFingerprint } = await import('../renderService');
          try {
            const first = await callbacks.getRenderValidationInputs();
            const fingerprint = await generateRenderInputFingerprint(
              first.code,
              first.renderOptions
            );
            const latest = await callbacks.getRenderValidationInputs();
            const latestFingerprint = await generateRenderInputFingerprint(
              latest.code,
              latest.renderOptions
            );
            if (key() !== scope || readModelingDraft(scope).revision !== draft.revision)
              throw new Error('Model context changed while reading the report');
            if (
              fingerprint === latestFingerprint &&
              first.renderTargetPath === latest.renderTargetPath
            )
              validity =
                draft.report.targetPath !== latest.renderTargetPath ||
                isModelingReportStale(draft.report, latestFingerprint, draft.specification)
                  ? 'stale'
                  : 'current';
          } catch {
            // Historical counts may be shown as history, never as current acceptance.
            validity = 'unknown';
          }
        }
        if (key() !== scope) throw new Error('Model context changed');
        return {
          revision: draft.revision,
          specification: draft.specification,
          lastReport: draft.report
            ? {
                createdAt: draft.report.createdAt,
                sourceFingerprint: draft.report.sourceFingerprint,
                validity,
                counts: validity === 'current' ? reportCounts(draft.report) : null,
                historicalCounts: reportCounts(draft.report),
                holes: validity === 'current' ? (draft.report.holes ?? []) : [],
                message:
                  validity === 'current'
                    ? 'Evidence matches current inputs'
                    : 'Historical evidence is not current acceptance. Run validate_modeling_spec again.',
              }
            : null,
        };
      },
    }),
    set_modeling_spec: tool({
      description:
        'Merge requirements using expected_revision from get_modeling_spec; omitted requirements are retained and confirmed user requirements keep their IDs, labels, units and relations. For new/changed user values, provenance.reference quotes the current user input verbatim and label uses its dimension name. Tolerance is 0 unless explicitly quoted; derived or unsupported values stay assumptions. size_x/y/z are GLOBAL bounds only (never rotor/tire diameter, body-only width, hole pitch or internal size); keep other local checks manual. Hole metrics need feature (+ peerFeature for distance) with axis, near XYZ and searchRadius in mm, matched by location, not diameter. Cannot delete or weaken user requirements.',
      inputSchema: z.object({
        expected_revision: z.number().int().min(0),
        specification: specificationInputSchema,
      }),
      execute: async ({ expected_revision, specification }, options) => {
        if (options?.abortSignal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const scope = key();
        const draft = readModelingDraft(scope);
        const request = callbacks.getModelingUserRequest?.() ?? null;
        const { specification: merged, retainedIds } = prepareModelingSpecification(
          draft.specification,
          specification,
          request
        );
        const saved = await saveModelingDraft(
          scope,
          { ...draft, specification: merged },
          expected_revision,
          options?.abortSignal,
          () =>
            key() === scope &&
            JSON.stringify(callbacks.getModelingUserRequest?.() ?? null) === JSON.stringify(request)
        );
        return {
          revision: saved.revision,
          requirements: saved.specification.requirements.length,
          retainedIds,
          message:
            'Requirements merged; omitted IDs retained. Counts cover recorded requirements only, not every user instruction. Revalidate after edits.',
        };
      },
    }),
    list_modeling_templates: tool({
      description:
        'List versioned self-contained electronics and mechanical OpenSCAD modeling examples. Reuse a suitable example before inventing geometry. Templates include valid parameter ranges, assertions, reference links and explicit unconfirmed assumptions.',
      inputSchema: z.object({
        category: z.enum(['all', 'electronics', 'mechanical']).default('all'),
      }),
      execute: async ({ category }) =>
        MODELING_TEMPLATES.filter((item) => category === 'all' || item.category === category).map(
          ({ id, version, title, description, category, parameters, references }) => ({
            id,
            version,
            title,
            description,
            category,
            parameters,
            references,
          })
        ),
    }),
    get_modeling_template: tool({
      description:
        'Instantiate a versioned example using bounded numerical parameters. Returns source and suggested specification without changing the project. Apply source through the normal revision-safe replace_file/apply_edit tools. Confirm actual requirements independently; a template default is not a user fact.',
      inputSchema: z.object({
        id: z.string(),
        parameters: z.record(z.string(), z.number().finite()).default({}),
      }),
      execute: async ({ id, parameters }) => {
        const value = instantiateModelingTemplate(id, parameters);
        return {
          source: value.code,
          specification: value.specification,
          references: value.template.references,
          templateVersion: `${value.template.id}@${value.template.version}`,
        };
      },
    }),
    validate_modeling_spec: tool({
      description:
        'Render the current source and compare independently measured mesh geometry with the specification ledger. Saves an in-app report with HTML export. Run after the final geometry edit; fix failed checks, keep unsupported/manual checks unknown. Source/spec changes invalidate evidence. No screenshot or target copied from the prompt is treated as a measurement.',
      inputSchema: z.object({}),
      execute: async (_input, options) => {
        const scope = key();
        const { reviewModelingSource } = await import('./review');
        const report = await reviewModelingSource(
          scope,
          async () => {
            if (key() !== scope) throw new Error('Model context changed');
            return callbacks.getRenderValidationInputs();
          },
          options?.abortSignal
        );
        return {
          counts: reportCounts(report),
          checks: report.checks,
          warnings: report.warnings,
          holes: report.holes ?? [],
          views: report.views?.map((view) => ({ name: view.name, size: view.size })) ?? [],
          sourceFingerprint: report.sourceFingerprint,
          reportAvailable: true,
        };
      },
    }),
  };
}
