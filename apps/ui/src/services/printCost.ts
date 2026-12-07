import type { MaterialId } from './printAnalysis';
import { MATERIAL_PRESETS } from './printAnalysis';

export interface PrintCostInputs {
  materialId: MaterialId;
  modelVolumeMm3: number;
  infillPercent: number;
  modelWeightG?: number;
  supportWeightG: number;
  purgeWeightG: number;
  otherWeightG: number;
  spoolPrice: number;
  spoolNetWeightG: number;
  printHours: number;
  averagePowerW: number;
  electricityPricePerKwh: number;
}

export interface PrintCostResult {
  estimatedModelWeightG: number;
  totalMaterialWeightG: number;
  materialCost: number;
  electricityKwh: number;
  electricityCost: number;
  totalCost: number;
}

export interface ParsedSlicerSummary {
  modelWeightG?: number;
  supportWeightG?: number;
  purgeWeightG?: number;
  otherWeightG?: number;
  printHours?: number;
}

export interface OcrProgress {
  status: string;
  progress: number;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function toFiniteNonNegative(value: number | undefined) {
  return Number.isFinite(value) ? Math.max(0, value ?? 0) : 0;
}

export function estimatePrintedModelWeightG(args: {
  modelVolumeMm3: number;
  materialId: MaterialId;
  infillPercent: number;
}): number {
  const volumeCm3 = toFiniteNonNegative(args.modelVolumeMm3) / 1000;
  const density = MATERIAL_PRESETS[args.materialId].densityGPerCm3;
  const infill = clamp(args.infillPercent, 0, 100) / 100;
  // A practical rough estimate for ordinary FDM parts: shells/top/bottom use
  // roughly 18% of a fully solid body, while the remaining volume follows the
  // chosen infill ratio. Slicer values can override this estimate.
  const effectiveSolidFraction = clamp(0.18 + infill * 0.82, 0.18, 1);
  return volumeCm3 * density * effectiveSolidFraction;
}

export function calculatePrintCost(inputs: PrintCostInputs): PrintCostResult {
  const estimatedModelWeightG =
    inputs.modelWeightG === undefined
      ? estimatePrintedModelWeightG(inputs)
      : toFiniteNonNegative(inputs.modelWeightG);
  const totalMaterialWeightG =
    estimatedModelWeightG +
    toFiniteNonNegative(inputs.supportWeightG) +
    toFiniteNonNegative(inputs.purgeWeightG) +
    toFiniteNonNegative(inputs.otherWeightG);
  const spoolWeight = Math.max(toFiniteNonNegative(inputs.spoolNetWeightG), 1);
  const materialCost =
    (totalMaterialWeightG / spoolWeight) * toFiniteNonNegative(inputs.spoolPrice);
  const electricityKwh =
    (toFiniteNonNegative(inputs.printHours) * toFiniteNonNegative(inputs.averagePowerW)) / 1000;
  const electricityCost = electricityKwh * toFiniteNonNegative(inputs.electricityPricePerKwh);

  return {
    estimatedModelWeightG,
    totalMaterialWeightG,
    materialCost,
    electricityKwh,
    electricityCost,
    totalCost: materialCost + electricityCost,
  };
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function findWeight(text: string, labels: string[]): number | undefined {
  for (const label of labels) {
    const afterLabel = new RegExp(`${label}[^0-9]{0,24}(\\d+(?:[.,]\\d+)?)\\s*(?:g|克)`, 'i').exec(
      text
    );
    const parsed = parseNumber(afterLabel?.[1]);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function parsePrintHours(text: string): number | undefined {
  const hourMinute =
    /(?:预计|打印|print|total)?[^\n]{0,18}?(\d+)\s*(?:h|hr|hrs|hour|hours|小时|时)\s*(\d+)?\s*(?:m|min|mins|minute|minutes|分钟|分)?/i.exec(
      text
    );
  if (hourMinute) {
    return Number(hourMinute[1]) + Number(hourMinute[2] ?? 0) / 60;
  }

  const minutes =
    /(?:预计|打印|print|total)?[^\n]{0,18}?(\d+(?:[.,]\d+)?)\s*(?:m|min|mins|minute|minutes|分钟|分)/i.exec(
      text
    );
  const parsedMinutes = parseNumber(minutes?.[1]);
  return parsedMinutes === undefined ? undefined : parsedMinutes / 60;
}

export function parseSlicerSummaryText(text: string): ParsedSlicerSummary {
  const normalized = text.replace(/\u00a0/g, ' ').replace(/[：:]/g, ':');
  const modelWeightG = findWeight(normalized, [
    '模型(?:主体)?',
    'model(?:\\s+weight|\\s+filament)?',
    'object(?:\\s+weight|\\s+filament)?',
  ]);
  const supportWeightG = findWeight(normalized, ['支撑', 'support']);
  const purgeWeightG = findWeight(normalized, ['冲刷', '冲洗', '换色', 'flush', 'purge']);
  const otherWeightG = findWeight(normalized, [
    '擦料塔',
    '清料塔',
    'prime\\s+tower',
    'wipe\\s+tower',
    'tower',
  ]);
  const totalWeightG = findWeight(normalized, [
    '总耗材',
    '耗材总量',
    'total(?:\\s+filament|\\s+weight)?',
  ]);

  const knownWeight =
    (modelWeightG ?? 0) + (supportWeightG ?? 0) + (purgeWeightG ?? 0) + (otherWeightG ?? 0);

  return {
    modelWeightG:
      modelWeightG ??
      (totalWeightG !== undefined ? Math.max(0, totalWeightG - knownWeight) : undefined),
    supportWeightG,
    purgeWeightG,
    otherWeightG,
    printHours: parsePrintHours(normalized),
  };
}

export async function recognizeSlicerScreenshot(
  file: File,
  onProgress?: (progress: OcrProgress) => void
): Promise<{ text: string; parsed: ParsedSlicerSummary }> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(['chi_sim', 'eng'], 1, {
    logger: (message: { status?: string; progress?: number }) => {
      onProgress?.({
        status: message.status ?? 'recognizing',
        progress: clamp(message.progress ?? 0, 0, 1),
      });
    },
  });

  try {
    const result = await worker.recognize(file);
    return {
      text: result.data.text,
      parsed: parseSlicerSummaryText(result.data.text),
    };
  } finally {
    await worker.terminate();
  }
}
