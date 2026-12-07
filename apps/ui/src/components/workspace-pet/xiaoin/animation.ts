import type { CompanionMood } from '../useCompanionActivity';
import XiaoIn, { type PixelAction, type PixelExpression } from './pixel-xiaoin.js';

export type PetReactionKind = 'hello' | 'pat' | 'suggestion' | 'wake';
export interface PetReaction {
  id: number;
  kind: PetReactionKind;
}

interface Beat {
  action: PixelAction;
  duration: number;
  expr?: PixelExpression;
  fps?: number;
  once?: boolean;
}
export interface PetPose {
  action: PixelAction;
  expr?: PixelExpression;
  frame: number;
}

// Keep the supplied character frames intact. Only the timing and scene order change.
const scenes: Record<CompanionMood, Beat[]> = {
  ready: [
    { action: 'idle', duration: 6000 },
    { action: 'walk', duration: 1500, fps: 6 },
    { action: 'idle', duration: 8500 },
    { action: 'jump', duration: 600, once: true },
    { action: 'idle', duration: 9000 },
    { action: 'lift', duration: 1300, once: true },
    { action: 'idle', duration: 8000 },
    { action: 'joy', duration: 1600, fps: 6 },
  ],
  attentive: [
    { action: 'idle', duration: 3600, expr: 'determined' },
    { action: 'absorb', duration: 1000, expr: 'thinking', fps: 5 },
    { action: 'idle', duration: 4500, expr: 'determined' },
  ],
  thinking: [
    { action: 'absorb', duration: 5200, expr: 'thinking', fps: 5 },
    { action: 'idle', duration: 2200, expr: 'thinking' },
    { action: 'lift', duration: 1200, expr: 'thinking', once: true },
    { action: 'absorb', duration: 5200, fps: 6 },
    { action: 'idle', duration: 2000, expr: 'determined' },
  ],
  working: [
    { action: 'carry', duration: 6000, fps: 6 },
    { action: 'lift', duration: 1200, once: true },
    { action: 'carry', duration: 4000, fps: 6 },
    { action: 'idle', duration: 1200, expr: 'determined' },
  ],
  rendering: [
    { action: 'run', duration: 4800, fps: 8 },
    { action: 'absorb', duration: 2200, fps: 6 },
  ],
  reading: [
    { action: 'lift', duration: 1300, once: true },
    { action: 'idle', duration: 3600, expr: 'thinking' },
    { action: 'absorb', duration: 1200, fps: 4 },
    { action: 'idle', duration: 2000, expr: 'determined' },
  ],
  reviewing: [
    { action: 'lift', duration: 1200, once: true },
    { action: 'absorb', duration: 2500, expr: 'thinking', fps: 4 },
    { action: 'idle', duration: 2400, expr: 'determined' },
    { action: 'walk', duration: 800, expr: 'determined', fps: 5 },
  ],
  searching: [
    { action: 'walk', duration: 2000, fps: 6 },
    { action: 'idle', duration: 1800, expr: 'thinking' },
    { action: 'lift', duration: 1200, once: true },
  ],
  tuning: [
    { action: 'lift', duration: 1200, once: true },
    { action: 'idle', duration: 5000, expr: 'determined' },
    { action: 'absorb', duration: 1500, expr: 'thinking', fps: 4 },
  ],
  success: [
    { action: 'jump', duration: 600, once: true },
    { action: 'cheer', duration: 600, once: true },
    { action: 'joy', duration: 1000, fps: 6 },
  ],
  attention: [
    { action: 'hit', duration: 350, once: true },
    { action: 'fume', duration: 400, once: true },
    { action: 'downcast', duration: 1000, once: true },
  ],
  resting: [
    { action: 'idle', duration: 1400, expr: 'sleep' },
    { action: 'sleep', duration: 12_000, fps: 2 },
  ],
};

const reactions: Record<PetReactionKind, Beat[]> = {
  hello: [{ action: 'joy', duration: 800, fps: 6 }],
  pat: [
    { action: 'jump', duration: 600, once: true },
    { action: 'joy', duration: 1200, fps: 6 },
    { action: 'idle', duration: 700, expr: 'smug' },
  ],
  suggestion: [
    { action: 'lift', duration: 700, once: true },
    { action: 'joy', duration: 700, fps: 6 },
  ],
  wake: [
    { action: 'idle', duration: 300, expr: 'shocked' },
    { action: 'jump', duration: 600, once: true },
    { action: 'joy', duration: 600, fps: 6 },
  ],
};

function frameFor(beat: Beat, elapsed: number): PetPose {
  const frames = XiaoIn.DATA.ACTIONS[beat.action].frames.length;
  let frame = Math.floor((elapsed / 1000) * (beat.fps ?? XiaoIn.DATA.ACTIONS[beat.action].fps));
  if (beat.action === 'idle') {
    // A quick blink every 4.4 seconds instead of on every short idle loop.
    const cycle = elapsed % 4400;
    frame = cycle < 1600 ? 0 : cycle < 3200 ? 1 : cycle < 3320 ? 2 : 3;
  } else {
    frame = beat.once ? Math.min(frame, frames - 1) : frame % frames;
  }
  const expr = beat.action === 'idle' && frame === 2 ? undefined : beat.expr;
  return { action: beat.action, expr, frame };
}

function sequence(beats: Beat[], elapsed: number, loop: boolean): PetPose | null {
  const duration = beats.reduce((sum, beat) => sum + beat.duration, 0);
  let time = Math.max(0, elapsed);
  if (!loop && time >= duration) return null;
  if (loop) time %= duration;
  for (const beat of beats) {
    if (time < beat.duration) return frameFor(beat, time);
    time -= beat.duration;
  }
  return null;
}

export function samplePetScene(mood: CompanionMood, elapsed: number, still = false): PetPose {
  // Avoid freezing on an airborne impact/jump frame for reduced-motion users.
  if (still) {
    return {
      action: mood === 'resting' ? 'sleep' : 'idle',
      frame: 0,
      expr:
        mood === 'success'
          ? 'happy'
          : mood === 'attention'
            ? 'sad'
            : mood === 'thinking'
              ? 'thinking'
              : mood === 'resting'
                ? 'sleep'
                : 'calm',
    };
  }
  const loop = mood !== 'success' && mood !== 'attention';
  return (
    sequence(scenes[mood], elapsed, loop) ??
    frameFor(
      {
        action: 'idle',
        duration: 4400,
        expr: mood === 'success' ? 'happy' : 'sad',
      },
      elapsed
    )
  );
}

export function samplePetReaction(kind: PetReactionKind, elapsed: number): PetPose | null {
  return sequence(reactions[kind], elapsed, false);
}
