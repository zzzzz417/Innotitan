import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DockviewApi } from 'dockview';
import { TbFolder, TbMessageCircle } from 'react-icons/tb';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui';
import { updateSetting } from '../stores/settingsStore';
import './WorkspacePanelControls.css';

/** Workspace visibility controls live outside the panels they hide. */
export function WorkspacePanelControls({
  api,
  projectsVisible,
  onProjectsVisibilityChange,
}: {
  api: DockviewApi | null;
  projectsVisible: boolean;
  onProjectsVisibilityChange: (visible: boolean) => void;
}) {
  const chatWidth = useRef<number | null>(null);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!api) return () => {};
      let disposed = false;
      let queued = false;
      const subscription = api.onDidLayoutChange(() => {
        if (queued) return;
        queued = true;
        // Layout serialization may briefly alter visibility. Read the settled layout.
        queueMicrotask(() => {
          queued = false;
          if (!disposed) listener();
        });
      });
      return () => {
        disposed = true;
        subscription.dispose();
      };
    },
    [api]
  );
  const getSnapshot = useCallback(() => {
    const chat = api?.getPanel('ai-chat');
    return chat ? (chat.api.isVisible ? 'visible' : 'hidden') : 'missing';
  }, [api]);
  const chatState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  type Panel = 'projects' | 'chat';
  type Motion = { visible: boolean; cancel: () => void; finish: () => void };
  const motions = useRef<Partial<Record<Panel, Motion>>>({});
  const [intent, setIntent] = useState<Partial<Record<Panel, boolean>>>({});

  useEffect(() => {
    setIntent({});
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const flushMotion = () => {
      Object.values(motions.current).forEach((motion) => motion?.finish());
    };
    const finishMotion = () => {
      if (preference.matches) flushMotion();
    };
    preference.addEventListener('change', finishMotion);
    window.addEventListener('pagehide', flushMotion);
    return () => {
      preference.removeEventListener('change', finishMotion);
      window.removeEventListener('pagehide', flushMotion);
      Object.values(motions.current).forEach((motion) => motion?.cancel());
      motions.current = {};
    };
  }, [api]);

  const togglePanel = (id: Panel, currentlyVisible: boolean, apply: (visible: boolean) => void) => {
    const previous = motions.current[id];
    const visible = !(previous?.visible ?? currentlyVisible);
    // Persist the user's last intent even if they reload during the animation.
    if (id === 'chat') updateSetting('ui', { workspaceChatVisible: visible });
    const selector =
      id === 'projects'
        ? '.project-workspace-sidebar-panel'
        : '[data-testid="workspace-ai-chat-panel"]';
    const previousNode = document.querySelector<HTMLElement>(selector);
    const from =
      previous && previousNode
        ? {
            opacity: getComputedStyle(previousNode).opacity,
            transform: getComputedStyle(previousNode).transform,
          }
        : undefined;
    previous?.cancel();
    let animation: Animation | undefined;
    let frame = 0;
    const cancel = () => {
      cancelAnimationFrame(frame);
      animation?.cancel();
    };
    const motion: Motion = {
      visible,
      cancel,
      finish: () => {
        if (motions.current[id] !== motion) return;
        apply(visible);
        cancel();
        delete motions.current[id];
        setIntent((state) => {
          const next = { ...state };
          delete next[id];
          return next;
        });
      },
    };
    motions.current[id] = motion;
    setIntent((state) => ({ ...state, [id]: visible }));
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      motion.finish();
      return;
    }
    // Resize the CAD viewport only once. Animate panel content, never its width.
    if (visible) apply(true);
    const animate = () => {
      const node = document.querySelector<HTMLElement>(selector);
      if (!node || !node.animate) {
        motion.finish();
        return;
      }
      animation = node.animate(
        [
          from ?? { opacity: visible ? 0 : 1, transform: `translateX(${visible ? -8 : 0}px)` },
          { opacity: visible ? 1 : 0, transform: `translateX(${visible ? 0 : -8}px)` },
        ],
        {
          duration: visible ? 220 : 140,
          easing: visible ? 'cubic-bezier(.22,1,.36,1)' : 'ease-in',
          fill: 'both',
        }
      );
      animation.onfinish = motion.finish;
    };
    if (visible) frame = requestAnimationFrame(animate);
    else animate();
  };

  const toggleChat = () => {
    const chat = api?.getPanel('ai-chat');
    if (!chat) return;
    togglePanel('chat', chat.api.isVisible, (visible) => {
      if (api?.getPanel('ai-chat') !== chat || chat.api.isVisible === visible) return;
      if (!visible) chatWidth.current = chat.group.width;
      chat.group.api.setVisible(visible);
      if (visible && chatWidth.current !== null)
        chat.group.api.setSize({ width: chatWidth.current });
    });
  };

  return (
    <div
      role="group"
      aria-label="工作区面板"
      className="workspace-panel-controls"
      data-testid="workspace-panel-controls"
    >
      {[
        {
          id: 'projects',
          label: '项目',
          accessibleLabel: '项目列表',
          expanded: intent.projects ?? projectsVisible,
          disabled: false,
          Icon: TbFolder,
          onClick: () => togglePanel('projects', projectsVisible, onProjectsVisibilityChange),
        },
        {
          id: 'chat',
          label: '对话',
          accessibleLabel: 'AI 对话',
          expanded: intent.chat ?? chatState === 'visible',
          disabled: chatState === 'missing',
          Icon: TbMessageCircle,
          onClick: toggleChat,
        },
      ].map(({ id, label, accessibleLabel, expanded, disabled, Icon, onClick }) => (
        <Tooltip key={id}>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="workspace-panel-controls__button"
              data-testid={`workspace-toggle-${id}`}
              aria-label={accessibleLabel}
              aria-expanded={expanded}
              disabled={disabled}
              onClick={onClick}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {expanded ? '收起' : '展开'}
            {accessibleLabel}
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}
