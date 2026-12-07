import { useCommunitySiteConfig } from './CommunitySiteConfigContext';
import type { CommunitySiteConfig } from '../services/communitySiteConfig';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TbArrowLeft,
  TbArrowUpRight,
  TbBox,
  TbChevronRight,
  TbPlayerPause,
  TbPlayerPlay,
  TbPlus,
  TbRefresh,
} from 'react-icons/tb';
import { Button } from './ui';
import { useTheme } from '../contexts/ThemeContext';
import { isLightTheme } from '../themes';
import type { HeroModelKey, HeroSceneHandle } from './communityBrand/heroScene';
import type { CommunityModel } from '../types/community';
import './CommunityIntroHero.css';

const EXAMPLES: { key: HeroModelKey; title: string }[] = [
  { key: 'vase', title: '参数化花瓶' },
  { key: 'lamp', title: '桌面阅读灯' },
  { key: 'powerbank', title: '便携储能电源' },
  { key: 'clamp', title: '螺旋机械夹具' },
  { key: 'robot', title: '桌面机械臂' },
  { key: 'drone', title: '四旋翼无人机' },
];
type SceneModule = typeof import('./communityBrand/heroScene');
type Scene = { canvas: HTMLCanvasElement; handle: HeroSceneHandle };
interface Controls {
  select(index: number): void;
  togglePause(): void;
}
interface ViewState {
  index: number;
  paused: boolean;
  reduced: boolean;
  transitioning: boolean;
  loading: boolean;
  unavailable: boolean;
  announcement: string;
}

interface HeroEntry {
  key: string;
  title: string;
  demo?: HeroModelKey;
  model?: CommunityModel;
}
interface HeroProps {
  models?: CommunityModel[];
  onOpen?: (model: CommunityModel) => void;
}
const NO_MODELS: CommunityModel[] = [];

/** Featured publications take precedence; original brand examples remain an empty-state fallback. */
export function CommunityIntroHero({ models = NO_MODELS, onOpen }: HeroProps) {
  const { hero: config } = useCommunitySiteConfig();
  return config.enabled ? (
    <CommunityIntroHeroContent config={config} models={models} onOpen={onOpen} />
  ) : null;
}
function CommunityIntroHeroContent({
  config,
  models = NO_MODELS,
  onOpen,
}: HeroProps & { config: CommunitySiteConfig['hero'] }) {
  // Signed image URLs can renew without rebuilding the current mesh or resetting the carousel.
  const featuredKey = JSON.stringify(
    models
      .filter((model) => model.featured && (!model.status || model.status === 'PUBLISHED'))
      .slice(0, 6)
      .map(({ id, slug, title, revision, updatedAt }) => ({ id, slug, title, revision, updatedAt }))
  );
  const examples = useMemo<HeroEntry[]>(() => {
    const featured: CommunityModel[] = JSON.parse(featuredKey);
    return featured.length
      ? featured.map((model) => ({
          key: `publication:${model.id}:${model.revision ?? 1}`,
          title: model.title,
          model,
        }))
      : config.modelKeys.map((key) => ({
          ...EXAMPLES.find((example) => example.key === key)!,
          demo: key,
        }));
  }, [featuredKey, config.modelKeys]);
  const featured = Boolean(examples[0]?.model);
  const noun = featured ? '精选模型' : '建模示例';
  const { theme } = useTheme();
  const hero = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const controls = useRef<Controls | null>(null);
  const [view, setView] = useState<ViewState>({
    index: 0,
    paused: false,
    reduced: false,
    transitioning: false,
    loading: true,
    unavailable: false,
    announcement: '',
  });
  useEffect(() => {
    const root = hero.current;
    if (!root || !host.current) return;
    const container = host.current;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let disposed = false,
      visible = typeof IntersectionObserver === 'undefined',
      hovered = false,
      focused = false,
      paused = false;
    let index = 0,
      reduced = media.matches,
      transitioning = false,
      loading = true,
      unavailable = false,
      announcement = '';
    let active: Scene | undefined, outgoing: Scene | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined,
      transitionTimer: ReturnType<typeof setTimeout> | undefined;
    let firstFrame = 0,
      secondFrame = 0,
      generation = 0;
    let module: Promise<SceneModule> | undefined;
    let pending: AbortController | undefined;
    const failed = new Set<number>();
    const publish = () => {
      if (!disposed)
        setView({ index, paused, reduced, transitioning, loading, unavailable, announcement });
    };
    const stopTimer = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    function schedule() {
      stopTimer();
      const animate =
        Boolean(active) &&
        !disposed &&
        !paused &&
        !reduced &&
        !hovered &&
        !focused &&
        visible &&
        !document.hidden &&
        !transitioning &&
        !loading &&
        !unavailable;
      active?.handle.setMotionActive(animate);
      outgoing?.handle.setMotionActive(false);
      if (animate)
        timer = setTimeout(() => {
          void show(index + 1, false);
        }, config.intervalMs);
      publish();
    }
    function finish() {
      clearTimeout(transitionTimer);
      transitionTimer = undefined;
      outgoing?.handle.dispose();
      outgoing?.canvas.remove();
      outgoing = undefined;
      transitioning = false;
      schedule();
    }
    function release() {
      generation++;
      pending?.abort();
      pending = undefined;
      stopTimer();
      clearTimeout(transitionTimer);
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      firstFrame = secondFrame = 0;
      active?.handle.dispose();
      active?.canvas.remove();
      active = undefined;
      outgoing?.handle.dispose();
      outgoing?.canvas.remove();
      outgoing = undefined;
      transitioning = false;
      loading = false;
      publish();
    }
    async function show(wanted: number, manual: boolean) {
      if (disposed || transitioning || !visible || document.hidden) return;
      stopTimer();
      if (manual) failed.clear();
      const request = ++generation;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      loading = true;
      publish();
      let api: SceneModule;
      try {
        module ??= import('./communityBrand/heroScene.js');
        api = await module;
      } catch {
        module = undefined;
        if (disposed || request !== generation) return;
        loading = false;
        unavailable = true;
        publish();
        return;
      }
      if (disposed || request !== generation || !visible || document.hidden) return;
      let entry: Scene | undefined,
        next = ((wanted % examples.length) + examples.length) % examples.length;
      for (
        let attempt = 0;
        attempt < examples.length;
        attempt++, next = (next + 1) % examples.length
      ) {
        if (failed.has(next)) continue;
        if (next === index && active) {
          loading = false;
          unavailable = attempt > 0;
          schedule();
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.className = 'community-intro-canvas is-entering';
        canvas.dataset.heroModel = examples[next].key;
        canvas.setAttribute('aria-hidden', 'true');
        container.append(canvas);
        try {
          const example = examples[next];
          const handle = example.model
            ? await (
                await import('../services/communityHeroScene')
              ).mountCommunityHeroScene(canvas, example.model, controller.signal)
            : api.mountHeroScene(canvas, example.demo!);
          if (disposed || request !== generation || !visible || document.hidden) {
            handle.dispose();
            canvas.remove();
            return;
          }
          entry = { canvas, handle };
          break;
        } catch {
          canvas.remove();
          if (disposed || request !== generation || controller.signal.aborted) return;
          failed.add(next);
        }
      }
      loading = false;
      if (!entry) {
        unavailable = true;
        publish();
        return;
      }
      unavailable = false;
      index = next;
      outgoing = active;
      active = entry;
      transitioning = true;
      if (manual)
        announcement = `第 ${index + 1} 个${noun}，共 ${examples.length} 个：${examples[index].title}`;
      publish();
      firstFrame = requestAnimationFrame(() => {
        firstFrame = 0;
        secondFrame = requestAnimationFrame(() => {
          secondFrame = 0;
          if (disposed || request !== generation || !active) return;
          active.canvas.classList.remove('is-entering');
          outgoing?.canvas.classList.add('is-leaving');
          if (reduced) finish();
          else transitionTimer = setTimeout(finish, 240);
        });
      });
    }
    controls.current = {
      select: (next) => {
        void show(next, true);
      },
      togglePause: () => {
        paused = !paused;
        schedule();
      },
    };
    const enter = () => {
      hovered = true;
      schedule();
    };
    const leave = () => {
      hovered = false;
      schedule();
    };
    const focusIn = () => {
      focused = true;
      schedule();
    };
    const focusOut = () =>
      queueMicrotask(() => {
        if (!disposed) {
          focused = root.contains(document.activeElement);
          schedule();
        }
      });
    const visibility = () => {
      if (document.hidden) release();
      else if (visible && !active) void show(index, false);
      else schedule();
    };
    const motion = () => {
      reduced = media.matches;
      if (reduced && transitioning && !firstFrame && !secondFrame) finish();
      schedule();
    };
    root.addEventListener('mouseenter', enter);
    root.addEventListener('mouseleave', leave);
    root.addEventListener('focusin', focusIn);
    root.addEventListener('focusout', focusOut);
    document.addEventListener('visibilitychange', visibility);
    media.addEventListener?.('change', motion);
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
            (entries) => {
              const nextVisible = entries.some((entry) => entry.isIntersecting);
              if (nextVisible === visible) return;
              visible = nextVisible;
              if (!visible) release();
              else if (!active) void show(index, false);
              else schedule();
            },
            { threshold: 0.01 }
          );
    observer?.observe(root);
    if (visible) void show(index, false);
    publish();
    return () => {
      disposed = true;
      controls.current = null;
      release();
      observer?.disconnect();
      root.removeEventListener('mouseenter', enter);
      root.removeEventListener('mouseleave', leave);
      root.removeEventListener('focusin', focusIn);
      root.removeEventListener('focusout', focusOut);
      document.removeEventListener('visibilitychange', visibility);
      media.removeEventListener?.('change', motion);
    };
  }, [examples, config.intervalMs, noun]);
  const current = examples[view.index] ?? examples[0];
  const playbackLabel = view.reduced
    ? '已遵循减少动态偏好，使用前后按钮切换'
    : view.paused
      ? '继续自动切换'
      : '暂停自动切换';
  return (
    <section
      ref={hero}
      className="community-intro-hero"
      data-color-scheme={isLightTheme(theme) ? 'light' : 'dark'}
      aria-label="InnoStudio 平台介绍与建模示例"
    >
      <div className="community-intro-copy">
        <h1>{config.title}</h1>
        <p>{config.description}</p>
        <a href="/" className="community-create-link community-intro-create">
          <TbPlus size={15} aria-hidden />
          <span>{config.actionLabel}</span>
          <TbArrowUpRight size={15} aria-hidden />
        </a>
      </div>
      <div
        className="community-intro-stage"
        role="region"
        aria-roledescription="轮播"
        aria-label={featured ? '社区精选模型' : '参数化三维建模示例'}
        aria-busy={view.loading}
      >
        <div
          ref={host}
          className="community-intro-scene"
          role="img"
          aria-label={`${current.title}，${featured ? '精选模型像素预览' : '程序化建模示例'}`}
        />
        {current.model && (
          <a
            className="community-intro-model-link"
            href={`/community/models/${encodeURIComponent(current.model.slug || String(current.model.id))}`}
            aria-label={`查看精选模型：${current.title}`}
            onClick={(event) => {
              if (
                !onOpen ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              onOpen(current.model!);
            }}
          >
            <span className="community-intro-model-hint">
              查看模型 <TbArrowUpRight size={14} aria-hidden />
            </span>
          </a>
        )}
        {view.unavailable ? (
          <div className="community-intro-fallback">
            <TbBox size={35} aria-hidden />
            <span>{featured ? '精选预览暂时不可用，可进入详情查看' : '模型演示暂时不可用'}</span>
            <Button size="sm" variant="ghost" onClick={() => controls.current?.select(view.index)}>
              <TbRefresh size={14} aria-hidden />
              重新加载演示
            </Button>
          </div>
        ) : null}
        <div className="community-intro-bottom">
          <span className="community-intro-caption" title={current.title}>
            {featured ? '精选 · ' : ''}
            {current.title}
          </span>
          <div className="community-intro-controls" role="group" aria-label={`${noun}控制`}>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`上一个${noun}`}
              disabled={view.transitioning}
              onClick={() => controls.current?.select(view.index - 1)}
            >
              <TbArrowLeft size={14} aria-hidden />
            </Button>
            <div className="community-intro-dots" role="group" aria-label={`选择${noun}`}>
              {examples.map((example, index) => (
                <Button
                  key={example.key}
                  size="sm"
                  variant="ghost"
                  disabled={view.transitioning}
                  aria-label={`显示${example.title}`}
                  aria-pressed={view.index === index}
                  onClick={() => controls.current?.select(index)}
                >
                  <span />
                </Button>
              ))}
            </div>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`下一个${noun}`}
              disabled={view.transitioning}
              onClick={() => controls.current?.select(view.index + 1)}
            >
              <TbChevronRight size={14} aria-hidden />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="community-intro-playback"
              aria-label={playbackLabel}
              title={playbackLabel}
              aria-pressed={view.paused || view.reduced}
              disabled={view.reduced || view.unavailable}
              onClick={() => controls.current?.togglePause()}
            >
              {view.paused || view.reduced ? (
                <TbPlayerPlay size={14} aria-hidden />
              ) : (
                <TbPlayerPause size={14} aria-hidden />
              )}
            </Button>
          </div>
        </div>
        <span className="community-intro-announcement" aria-live="polite" aria-atomic="true">
          {view.announcement}
        </span>
      </div>
    </section>
  );
}
