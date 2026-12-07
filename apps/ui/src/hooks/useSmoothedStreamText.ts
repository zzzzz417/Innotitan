import { useEffect, useRef, useState } from 'react';

// Pace normal packets at roughly 1–2 characters/frame. Large bursts accelerate over ~2.5 s,
// instead of squeezing every packet into a 160 ms deadline or fast-forwarding after a long frame.
const BASE_CHARACTERS_PER_SECOND = 80;
const BURST_REVEAL_SECONDS = 2.5;
const MAX_FRAME_ELAPSED_MS = 32;

function prefixLength(text: string, length: number): number {
  const bounded = Math.min(text.length, length);
  // Keep UTF-16 surrogate pairs together when a frame ends inside an emoji.
  const last = text.charCodeAt(bounded - 1);
  return last >= 0xd800 && last <= 0xdbff && bounded < text.length ? bounded + 1 : bounded;
}

/** Smooth bursty text in the view only; the agent and recovery storage retain the full stream. */
export function useSmoothedStreamText(content: string, streaming: boolean): string {
  const [visible, setVisible] = useState(streaming ? '' : content);
  const state = useRef({
    visible: streaming ? '' : content,
    target: content,
    frame: null as number | null,
    lastFrameAt: 0,
    rate: BASE_CHARACTERS_PER_SECOND,
    credit: 0,
  });
  const animate =
    streaming &&
    typeof requestAnimationFrame === 'function' &&
    typeof document !== 'undefined' &&
    document.visibilityState !== 'hidden' &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const current = state.current;
    const replaced = !content.startsWith(current.target);
    current.target = content;
    const publish = (text: string) => {
      current.visible = text;
      setVisible(text);
    };

    if (!animate || replaced) {
      if (current.frame !== null) cancelAnimationFrame(current.frame);
      current.frame = null;
      publish(content);
      return;
    }
    if (current.visible === content) return;
    const pending = content.length - current.visible.length;
    const rate = Math.max(BASE_CHARACTERS_PER_SECOND, pending / BURST_REVEAL_SECONDS);
    if (current.frame !== null) {
      current.rate = Math.max(current.rate, rate);
      return;
    }

    // Show the first code point immediately; distribute the rest across animation frames.
    if (!current.visible) publish(content.slice(0, prefixLength(content, 1)));
    current.lastFrameAt = performance.now();
    current.rate = rate;
    current.credit = 0;

    const reveal = (now: number) => {
      current.frame = null;
      const elapsed = Math.min(MAX_FRAME_ELAPSED_MS, Math.max(0, now - current.lastFrameAt));
      current.credit += (current.rate * elapsed) / 1000;
      const advance = Math.floor(current.credit);
      const end = prefixLength(current.target, current.visible.length + advance);
      if (advance > 0) {
        current.credit = Math.max(0, current.credit - (end - current.visible.length));
        publish(current.target.slice(0, end));
      }
      current.lastFrameAt = now;
      if (end < current.target.length) current.frame = requestAnimationFrame(reveal);
    };
    current.frame = requestAnimationFrame(reveal);
    // New packets update the target and pace without cancelling the scheduled frame.
  }, [content, animate]);

  useEffect(() => {
    const current = state.current;
    const flushHiddenTab = () => {
      if (document.visibilityState !== 'hidden') return;
      if (current.frame !== null) cancelAnimationFrame(current.frame);
      current.frame = null;
      current.visible = current.target;
      setVisible(current.target);
    };
    document.addEventListener('visibilitychange', flushHiddenTab);
    return () => {
      document.removeEventListener('visibilitychange', flushHiddenTab);
      if (current.frame !== null) cancelAnimationFrame(current.frame);
      current.frame = null;
    };
  }, []);

  // Explicitly disabling playback (cancel/error/history) or replacing text must not show stale text.
  return !animate || !content.startsWith(visible) ? content : visible;
}
