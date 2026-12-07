export class AeroMeshResolutionError extends Error {
  constructor(
    message: string,
    readonly bodyIndex?: number,
    readonly volumeError?: number
  ) {
    super(message);
    this.name = 'AeroMeshResolutionError';
  }
}
export class AeroGridBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AeroGridBudgetError';
  }
}
