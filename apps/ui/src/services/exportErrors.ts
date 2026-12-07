const IMPLICIT_OPENSCAD_ERROR_PATTERNS = [
  /^Current top level object is not a [23]D object\.$/i,
  /^No top level geometry to render\.$/i,
];

export class ExportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportValidationError';
  }
}

export class AssemblyModeExportError extends ExportValidationError {
  constructor() {
    super(
      'This multi-part model is in assembly mode. Switch to parts mode or explicitly export the assembled model.'
    );
    this.name = 'AssemblyModeExportError';
  }
}

export class MultipartExportValidationError extends ExportValidationError {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super([message, ...issues.map((issue) => `- ${issue}`)].join('\n'));
    this.name = 'MultipartExportValidationError';
    this.issues = issues;
  }
}

export function isImplicitOpenScadError(line: string): boolean {
  const normalized = line.trim();
  return IMPLICIT_OPENSCAD_ERROR_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function createExportValidationError(messages: string[]): ExportValidationError {
  const normalizedMessages = Array.from(
    new Set(messages.map((message) => message.trim()).filter(Boolean))
  );

  return new ExportValidationError(`Export failed:\n${normalizedMessages.join('\n')}`);
}

export function isExportValidationError(error: unknown): error is ExportValidationError {
  return error instanceof ExportValidationError;
}

export function isAssemblyModeExportError(error: unknown): error is AssemblyModeExportError {
  return error instanceof AssemblyModeExportError;
}
