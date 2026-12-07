export type PixelAction =
  | 'idle'
  | 'walk'
  | 'run'
  | 'jump'
  | 'hit'
  | 'fall'
  | 'lift'
  | 'carry'
  | 'sleep'
  | 'cheer'
  | 'absorb'
  | 'joy'
  | 'downcast'
  | 'fume';

export type PixelExpression =
  | 'calm'
  | 'happy'
  | 'thinking'
  | 'angry'
  | 'sad'
  | 'cry'
  | 'smug'
  | 'determined'
  | 'shocked'
  | 'dizzy'
  | 'sleep';

export type PixelPalette = Record<string, string>;

/** The pure rendering API used by the React adapter. */
declare const XiaoIn: {
  N: number;
  DATA: { ACTIONS: Record<PixelAction, { fps: number; frames: unknown[] }> };
  MOODS: Record<'calm' | 'happy' | 'think' | 'angry' | 'sad', { line: string }>;
  frameOf(action: PixelAction, frame: number, overrides?: { expr?: PixelExpression }): string[];
  applyGaze(rows: string[], x: number, y: number): string[];
  draw(
    ctx: CanvasRenderingContext2D,
    rows: string[],
    options: { scale: number; pal: PixelPalette }
  ): void;
  readTokens(host: Element): Record<string, string>;
  derivePalette(tokens: Record<string, string>): PixelPalette;
};

export default XiaoIn;
