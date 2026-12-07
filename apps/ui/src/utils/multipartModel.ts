import type { ExportFormat } from '../platform';
import { parseCustomizerParams } from './customizer/parser';
import { replaceParamValue } from './customizer/replaceParamValue';
import type { CustomizerParam } from './customizer/types';
import { isParserReady } from './formatter/parser';
import type { GeometryReport } from './meshAnalysis';

export const MULTIPART_ASSEMBLY_MODE = 'assembly' as const;
export const MULTIPART_PARTS_MODE = 'parts' as const;
export const MIN_PART_LAYOUT_GAP = 5;
export const PART_BUILD_PLATE_TOLERANCE = 0.01;

export type MultipartModelMode = typeof MULTIPART_ASSEMBLY_MODE | typeof MULTIPART_PARTS_MODE;

export type MultipartModelContract =
  | { status: 'not_declared' }
  | { status: 'invalid'; reason: string; parameter: CustomizerParam }
  | { status: MultipartModelMode; parameter: CustomizerParam };

export interface PartsLayoutAssessment {
  valid: boolean;
  issues: string[];
}

const MANUFACTURING_3D_FORMATS = new Set<ExportFormat>(['stl', 'obj', 'amf', '3mf', 'step']);

export function is3dManufacturingExportFormat(format: ExportFormat): boolean {
  return MANUFACTURING_3D_FORMATS.has(format);
}

function parseContractParamsWithoutTreeSitter(source: string): CustomizerParam[] {
  const params: CustomizerParam[] = [];
  const metadataPattern = /\/\/\s*@studio\s+(\{[^\r\n]*\})\s*(?:\r?\n)+/g;
  let metadataMatch: RegExpExecArray | null;

  while ((metadataMatch = metadataPattern.exec(source)) !== null) {
    let metadata: Record<string, unknown>;
    try {
      metadata = JSON.parse(metadataMatch[1]) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (metadata.role !== 'model_mode') continue;

    const assignmentStart = metadataPattern.lastIndex;
    const assignmentMatch = source
      .slice(assignmentStart)
      .match(
        /^\s*([A-Za-z_$][\w$]*)\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*;[^\r\n]*\/\/\s*\[([^\]]+)\]/
      );
    if (!assignmentMatch) continue;

    const rawValue = assignmentMatch[2];
    let value: string;
    try {
      value =
        rawValue.startsWith('"') && rawValue.endsWith('"')
          ? (JSON.parse(rawValue) as string)
          : rawValue.slice(1, -1);
    } catch {
      continue;
    }
    const options = assignmentMatch[3].split(',').map((entry) => {
      const [optionValue, optionLabel] = entry.split(':').map((part) => part.trim());
      return { value: optionValue, label: optionLabel || optionValue };
    });
    const relativeValueStart = assignmentMatch[0].indexOf(rawValue);
    const valueStartIndex = assignmentStart + relativeValueStart;

    params.push({
      name: assignmentMatch[1],
      type: 'dropdown',
      value,
      options,
      role: 'model_mode',
      source: 'hybrid',
      line: source.slice(0, assignmentStart).split('\n').length,
      rawValue,
      valueStartIndex,
      valueEndIndex: valueStartIndex + rawValue.length,
    });
  }

  return params;
}

export function getMultipartModelContract(source: string): MultipartModelContract {
  const modeParams = isParserReady()
    ? parseCustomizerParams(source)
        .flatMap((tab) => tab.params)
        .filter((param) => param.role === 'model_mode')
    : parseContractParamsWithoutTreeSitter(source);

  if (modeParams.length === 0) {
    return { status: 'not_declared' };
  }

  const parameter = modeParams[0];
  if (modeParams.length > 1) {
    return {
      status: 'invalid',
      reason: 'Only one @studio model_mode parameter may be declared.',
      parameter,
    };
  }

  const optionValues = new Set(parameter.options?.map((option) => String(option.value)) ?? []);
  if (
    parameter.type !== 'dropdown' ||
    !optionValues.has(MULTIPART_ASSEMBLY_MODE) ||
    !optionValues.has(MULTIPART_PARTS_MODE)
  ) {
    return {
      status: 'invalid',
      reason: 'The model_mode parameter must be a dropdown containing assembly and parts.',
      parameter,
    };
  }

  if (parameter.value !== MULTIPART_ASSEMBLY_MODE && parameter.value !== MULTIPART_PARTS_MODE) {
    return {
      status: 'invalid',
      reason: 'The model_mode value must be assembly or parts.',
      parameter,
    };
  }

  return { status: parameter.value, parameter };
}

export function switchMultipartModelMode(source: string, mode: MultipartModelMode): string {
  const contract = getMultipartModelContract(source);
  if (contract.status === 'not_declared') {
    throw new Error('This model does not declare a multi-part model mode.');
  }
  if (contract.status === 'invalid') {
    throw new Error(contract.reason);
  }

  const nextSource = replaceParamValue(source, contract.parameter, JSON.stringify(mode));
  if (nextSource === source && contract.status !== mode) {
    throw new Error('The multi-part model mode could not be updated.');
  }
  return nextSource;
}

function strictlyContainsBounds(
  outer: GeometryReport['bounds'],
  inner: GeometryReport['bounds']
): boolean {
  const contains = outer.min.every(
    (value, axis) =>
      value <= inner.min[axis] + PART_BUILD_PLATE_TOLERANCE &&
      outer.max[axis] >= inner.max[axis] - PART_BUILD_PLATE_TOLERANCE
  );
  const hasStrictDimension = outer.min.some(
    (value, axis) =>
      value < inner.min[axis] - PART_BUILD_PLATE_TOLERANCE ||
      outer.max[axis] > inner.max[axis] + PART_BUILD_PLATE_TOLERANCE
  );
  return contains && hasStrictDimension;
}

function boundsGap(left: GeometryReport['bounds'], right: GeometryReport['bounds']): number {
  let squaredGap = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const gap = Math.max(
      0,
      Math.max(left.min[axis] - right.max[axis], right.min[axis] - left.max[axis])
    );
    squaredGap += gap * gap;
  }
  return Math.sqrt(squaredGap);
}

export function assessPartsLayout(
  report: GeometryReport,
  minimumGap = MIN_PART_LAYOUT_GAP
): PartsLayoutAssessment {
  const issues: string[] = [];

  report.shells.forEach((shell, index) => {
    const label = `Surface shell ${index + 1}`;
    if (!shell.watertight) {
      issues.push(`${label} is not watertight (${shell.boundaryEdgeCount} boundary edges).`);
    }
    if (shell.nonManifoldEdgeCount > 0) {
      issues.push(`${label} has ${shell.nonManifoldEdgeCount} non-manifold edges.`);
    }
  });

  // A hollow solid can contain disconnected inner boundary shells. Treat a shell nested entirely
  // inside another shell as a cavity of that physical part, not as another detachable part.
  const physicalParts = report.shells.filter(
    (candidate, candidateIndex) =>
      !report.shells.some(
        (possibleOuter, outerIndex) =>
          outerIndex !== candidateIndex &&
          strictlyContainsBounds(possibleOuter.bounds, candidate.bounds)
      )
  );

  if (physicalParts.length < 2) {
    issues.push(`Expected at least 2 disconnected parts, but found ${physicalParts.length}.`);
  }

  physicalParts.forEach((part, index) => {
    const label = `Part ${index + 1}`;
    if (Math.abs(part.bounds.min[2]) > PART_BUILD_PLATE_TOLERANCE) {
      issues.push(`${label} must rest on Z=0, but its minimum Z is ${part.bounds.min[2]}.`);
    }
    if (physicalParts.length > 1) {
      const nearestGap = Math.min(
        ...physicalParts
          .filter((other) => other !== part)
          .map((other) => boundsGap(part.bounds, other.bounds))
      );
      if (nearestGap < minimumGap) {
        issues.push(
          `${label} needs at least ${minimumGap} units of clearance; nearest gap is ${nearestGap}.`
        );
      }
    }
  });

  return { valid: issues.length === 0, issues };
}

export function formatPartsLayoutAssessment(assessment: PartsLayoutAssessment): string {
  if (assessment.valid) {
    return `Parts mode validation: PASS (separate, watertight parts on Z=0 with at least ${MIN_PART_LAYOUT_GAP} units clearance).`;
  }
  return ['Parts mode validation: FAIL', ...assessment.issues.map((issue) => `- ${issue}`)].join(
    '\n'
  );
}
