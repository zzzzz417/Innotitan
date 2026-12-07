import { memo, useEffect, useRef, useState } from 'react';
import { THEME_APPLIED_EVENT } from '../../themes';
import XiaoIn from './xiaoin/pixel-xiaoin.js';
import {
  samplePetScene,
  samplePetReaction,
  type PetReaction,
  type PetReactionKind,
} from './xiaoin/animation';
import type { CompanionMood } from './useCompanionActivity';

const interactiveMoods: CompanionMood[] = ['ready', 'attentive', 'tuning', 'resting'];

/** Draw only the small pixel canvas; animation never rerenders the chat transcript. */
export const PetAvatar = memo(function PetAvatar({
  mood,
  quiet,
  reaction,
}: {
  mood: CompanionMood;
  quiet: boolean;
  reaction: PetReaction | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gaze = useRef({ x: 0, y: 0, until: 0 });
  const [reduced, setReduced] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const [visible, setVisible] = useState(!document.hidden);
  const motionless = reduced || quiet;
  const [sceneMood, setSceneMood] = useState(mood);
  const clock = useRef({
    mood,
    elapsed: 0,
    lastReactionId: 0,
    reaction: null as { kind: PetReactionKind; elapsed: number } | null,
  });

  useEffect(() => {
    // Tools can complete within a frame. Don't flash every intermediate mood.
    if (mood === 'success' || mood === 'attention') {
      setSceneMood(mood);
      return;
    }
    const timer = setTimeout(() => setSceneMood(mood), 180);
    return () => clearTimeout(timer);
  }, [mood]);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    let onScreen = true;
    const update = () => setVisible(onScreen && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      update();
    });
    if (canvasRef.current) observer.observe(canvasRef.current);
    document.addEventListener('visibilitychange', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const timeline = clock.current;
    if (timeline.mood !== sceneMood) {
      if (timeline.mood === 'resting' && interactiveMoods.includes(sceneMood)) {
        timeline.reaction = { kind: 'wake', elapsed: 0 };
      }
      timeline.mood = sceneMood;
      timeline.elapsed = 0;
    }
    if (reaction && reaction.id !== timeline.lastReactionId) {
      timeline.lastReactionId = reaction.id;
      timeline.reaction = { kind: reaction.kind, elapsed: 0 };
    }
    if (!interactiveMoods.includes(sceneMood) || motionless) timeline.reaction = null;
    let palette = XiaoIn.derivePalette(XiaoIn.readTokens(canvas));
    let raf = 0;
    let lastFrame = '';
    let last = performance.now();
    const draw = (now: number, force = false) => {
      const delta = visible && !motionless ? Math.min(now - last, 250) : 0;
      last = now;
      timeline.elapsed += delta;
      let pose = samplePetScene(sceneMood, timeline.elapsed, motionless);
      if (timeline.reaction) {
        timeline.reaction.elapsed += delta;
        const feedback = samplePetReaction(timeline.reaction.kind, timeline.reaction.elapsed);
        if (feedback) pose = feedback;
        else timeline.reaction = null;
      }
      const look = !motionless && now < gaze.current.until ? gaze.current : { x: 0, y: 0 };
      const key = `${pose.action}:${pose.expr}:${pose.frame}:${look.x}:${look.y}`;
      if (!force && key === lastFrame) return;
      lastFrame = key;
      let pixels = XiaoIn.frameOf(pose.action, pose.frame, { expr: pose.expr });
      if (sceneMood === 'ready' || sceneMood === 'attentive' || sceneMood === 'tuning') {
        pixels = XiaoIn.applyGaze(pixels, look.x, look.y);
      }
      ctx.clearRect(0, 0, XiaoIn.N, XiaoIn.N);
      ctx.imageSmoothingEnabled = false;
      XiaoIn.draw(ctx, pixels, { scale: 1, pal: palette });
      canvas.dataset.action = pose.action;
      canvas.dataset.scene = sceneMood;
    };
    const updateTheme = () => {
      palette = XiaoIn.derivePalette(XiaoIn.readTokens(canvas));
      draw(performance.now(), true);
    };
    const tick = (now: number) => {
      draw(now);
      raf = requestAnimationFrame(tick);
    };
    draw(last);
    if (visible && !motionless) raf = requestAnimationFrame(tick);
    document.documentElement.addEventListener(THEME_APPLIED_EVENT, updateTheme);
    return () => {
      cancelAnimationFrame(raf);
      document.documentElement.removeEventListener(THEME_APPLIED_EVENT, updateTheme);
    };
  }, [sceneMood, reaction, motionless, visible]);

  useEffect(() => {
    if (!visible || motionless || !['ready', 'attentive', 'tuning'].includes(mood)) return;
    let last = 0;
    const release = () => {
      gaze.current = { x: 0, y: 0, until: 0 };
    };
    const move = (event: PointerEvent) => {
      const now = performance.now();
      if (event.pointerType !== 'mouse' || now - last < 80) return;
      last = now;
      const box = canvasRef.current?.getBoundingClientRect();
      if (!box?.width) return;
      gaze.current = {
        x: Math.round(Math.max(-1, Math.min(1, (event.clientX - box.left - box.width / 2) / 150))),
        y: Math.round(Math.max(-1, Math.min(1, (event.clientY - box.top - box.height / 2) / 150))),
        until: now + 1800,
      };
    };
    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerleave', release);
    return () => {
      window.removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', release);
      release();
    };
  }, [visible, motionless, mood]);

  return (
    <canvas
      ref={canvasRef}
      className="workspace-pet__avatar"
      width={XiaoIn.N}
      height={XiaoIn.N}
      aria-hidden="true"
    />
  );
});
