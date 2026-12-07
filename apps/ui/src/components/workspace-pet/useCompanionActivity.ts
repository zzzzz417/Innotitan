import { useEffect, useRef, useState } from 'react';
import type { Message, ToolCall } from '../../types/aiChat';

export interface CompanionWorkspace {
  isRendering: boolean;
  isApplyingDiff: boolean;
  renderError?: string;
  renderResultKey: string;
  isParameterPanelOpen?: boolean;
  /** Stable file identity prevents a project switch from being treated as task completion. */
  fileId?: string;
}

export interface CompanionActivityInput {
  workspace: CompanionWorkspace;
  isStreaming: boolean;
  isProcessingAttachments: boolean;
  errorMessage?: string | null;
  messages: Message[];
  currentToolCalls: ToolCall[];
}

export type CompanionMood =
  | 'ready'
  | 'attentive'
  | 'thinking'
  | 'working'
  | 'rendering'
  | 'reading'
  | 'reviewing'
  | 'searching'
  | 'tuning'
  | 'success'
  | 'attention'
  | 'resting';

/** Presence means interaction with this application, never OS activity or another app. */
function usePageActivity() {
  const [idle, setIdle] = useState(false);
  const [away, setAway] = useState(() => document.hidden);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    let idleTimer: ReturnType<typeof setTimeout>;
    let typingTimer: ReturnType<typeof setTimeout>;
    let lastEvent = 0;
    const active = () => {
      const now = performance.now();
      if (now - lastEvent < 500) return;
      lastEvent = now;
      setIdle(false);
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => setIdle(true), 90_000);
    };
    const input = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest('textarea, input, [contenteditable="true"], .monaco-editor'))
        return;
      active();
      setTyping(true);
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => setTyping(false), 4000);
    };
    const visibility = () => {
      setAway(document.hidden);
      if (!document.hidden) active();
    };
    idleTimer = setTimeout(() => setIdle(true), 90_000);
    window.addEventListener('pointermove', active, { passive: true });
    window.addEventListener('pointerdown', active, { passive: true });
    window.addEventListener('keydown', active);
    window.addEventListener('scroll', active, { passive: true, capture: true });
    window.addEventListener('input', input);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearTimeout(idleTimer);
      clearTimeout(typingTimer);
      window.removeEventListener('pointermove', active);
      window.removeEventListener('pointerdown', active);
      window.removeEventListener('keydown', active);
      window.removeEventListener('scroll', active, true);
      window.removeEventListener('input', input);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return { idle, away, typing };
}

const reviewTools = new Set([
  'inspect_geometry',
  'get_diagnostics',
  'get_preview_screenshot',
  'get_orthographic_views',
  'get_section_view',
  'list_model_parts',
  'measure_model_parts',
  'validate_modeling_spec',
  'validate_step_export',
]);
const readingTools = new Set([
  'read_file',
  'list_folder_contents',
  'get_project_context',
  'get_modeling_spec',
  'list_modeling_templates',
]);

export function useCompanionActivity(input: CompanionActivityInput) {
  const { workspace, isStreaming, isProcessingAttachments, messages, currentToolCalls } = input;
  const presence = usePageActivity();
  const isBusy =
    isStreaming || isProcessingAttachments || workspace.isApplyingDiff || workspace.isRendering;
  const error = !isBusy && Boolean(input.errorMessage || workspace.renderError);
  const lastAssistant = [...messages].reverse().find((message) => message.type === 'assistant');
  const completionKey =
    lastAssistant?.state === 'complete' && !lastAssistant.completionNotice
      ? lastAssistant.id
      : null;
  const previous = useRef({ busy: isBusy, completionKey, renderKey: workspace.renderResultKey });
  const previousFile = useRef(workspace.fileId);
  const [completed, setCompleted] = useState(false);
  const completionTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (previousFile.current !== workspace.fileId) {
      previousFile.current = workspace.fileId;
      previous.current = { busy: isBusy, completionKey, renderKey: workspace.renderResultKey };
      clearTimeout(completionTimer.current);
      setCompleted(false);
      return;
    }
    const before = previous.current;
    if (isBusy && !before.busy) {
      setCompleted(false);
      clearTimeout(completionTimer.current);
      previous.current = { busy: true, completionKey, renderKey: workspace.renderResultKey };
    } else if (!isBusy) {
      const succeeded =
        before.busy &&
        !error &&
        ((completionKey !== null && completionKey !== before.completionKey) ||
          (Boolean(workspace.renderResultKey) && workspace.renderResultKey !== before.renderKey));
      previous.current = { busy: false, completionKey, renderKey: workspace.renderResultKey };
      if (succeeded) {
        setCompleted(true);
        completionTimer.current = setTimeout(() => setCompleted(false), 4500);
      }
    }
  }, [isBusy, error, completionKey, workspace.renderResultKey, workspace.fileId]);
  useEffect(() => () => clearTimeout(completionTimer.current), []);

  const pendingTool = currentToolCalls.find((tool) => tool.state === 'pending');
  let mood: CompanionMood = 'ready';
  if (workspace.isRendering) mood = 'rendering';
  else if (workspace.isApplyingDiff) mood = 'working';
  else if (isProcessingAttachments) mood = 'reading';
  else if (isStreaming && pendingTool) {
    mood =
      pendingTool.name === 'web_search'
        ? 'searching'
        : reviewTools.has(pendingTool.name)
          ? 'reviewing'
          : readingTools.has(pendingTool.name)
            ? 'reading'
            : 'working';
  } else if (isStreaming) mood = 'thinking';
  else if (error) mood = 'attention';
  else if (completed) mood = 'success';
  else if (presence.away || presence.idle) mood = 'resting';
  else if (presence.typing) mood = 'attentive';
  else if (workspace.isParameterPanelOpen) mood = 'tuning';

  return { mood, isBusy, pendingTool, completed };
}
