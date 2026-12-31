// 菜单命令：系统菜单、快捷键和页面里的菜单都走这里。

import { eventBus } from '@ui/platform';
import { getWorkspaceState, workspaceStore } from '@ui/stores/workspaceStore';
import { isMainCommand, type Command, type PageCommand } from '../../shared/menu';
import { toast } from 'sonner';
import { toggleFilesPanel } from './filesPanel';
import { desktopBridge } from './kernel';
import { openFolder } from './workspace';

/** 要用 App 里状态的命令，工作区打开时由菜单组件登记。 */
export type AppActions = Partial<Record<'export' | 'settings' | 'undo' | 'redo', () => void>>;
let actions: AppActions = {};

export function registerAppActions(next: AppActions): () => void {
  actions = next;
  return () => {
    if (actions === next) actions = {};
  };
}

/** 点页面上已有的按钮；没有或点不了就什么都不做。 */
function press(...selectors: string[]): void {
  for (const selector of selectors) {
    const button = document.querySelector<HTMLButtonElement>(selector);
    if (button) return button.click();
  }
}

const testId = (id: string) => `[data-testid="${id}"]`;

/** 撤销、重做：焦点在输入框里就改输入框，在代码编辑器里就改代码，否则退回模型的上一版。 */
async function history(step: 'undo' | 'redo'): Promise<void> {
  const focused = document.activeElement;
  if (focused?.closest('.monaco-editor')) {
    const { editor } = await import('monaco-editor');
    editor
      .getEditors()
      .find((candidate) => candidate.hasTextFocus())
      ?.trigger('menu', step, null);
  } else if (focused?.matches('input, textarea, [contenteditable="true"]')) {
    document.execCommand(step);
  } else {
    actions[step]?.();
  }
}

/** 打开着对话框时，不在它后面动工作区。 */
const dialogOpen = () => document.querySelector('[role="dialog"][aria-modal="true"]') !== null;

/**
 * App 启动时在挂载过程中就关掉了启动页，React 给这个订阅记的旧值停在“开着”，之后只改 `showWelcome`
 * 会被当成没变化而不重画。同时换一份标签页数组，App 就会重画。
 */
function showHome(): void {
  workspaceStore.setState((state) => ({ ...state, showWelcome: true, tabs: [...state.tabs] }));
}

const page: Record<PageCommand, () => void> = {
  newProject: () => {
    getWorkspaceState().hideWelcomeScreen();
    // 首页关掉、工作区画出来之后才有项目栏。
    setTimeout(() => press('button[title="新建项目"]'), 50);
  },
  openFolder: () =>
    void openFolder().catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error))),
  importProject: () => eventBus.emit('menu:file:open_project'),
  save: () => eventBus.emit('menu:file:save'),
  saveAs: () => eventBus.emit('menu:file:save_as'),
  saveProject: () => eventBus.emit('menu:file:save_project'),
  export: () => actions.export?.(),
  settings: () => (actions.settings ? actions.settings() : press(testId('welcome-settings-button'))),
  undo: () => void history('undo'),
  redo: () => void history('redo'),
  find: () => eventBus.emit('menu:edit:find'),
  replace: () => eventBus.emit('menu:edit:replace'),
  home: showHome,
  toggleProjects: () => press(testId('workspace-toggle-projects')),
  toggleChat: () => press(testId('workspace-toggle-chat')),
  toggleFiles: () => {
    if (!getWorkspaceState().showWelcome) toggleFilesPanel();
  },
  focusPrompt: () =>
    void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true })),
  render: () => eventBus.emit('render-requested', {}),
  parameters: () => press(testId('preview-toggle-parameters')),
  printCheck: () => press(testId('preview-toggle-print-check')),
  productionCheck: () => press(testId('preview-toggle-production-check')),
};

export function runCommand(command: Command): void {
  if (isMainCommand(command)) desktopBridge().window.run(command);
  else if (!dialogOpen() || command === 'undo' || command === 'redo') page[command]();
}

export function installCommands(): void {
  desktopBridge().window.onCommand(runCommand);

  window.addEventListener(
    'keydown',
    (event) => {
      // Web 端用 ⌘W / ⌘T 关、开标签页；桌面端没有标签栏，⌘W 留给系统菜单关窗口。
      if ((event.metaKey || event.ctrlKey) && ['w', 't'].includes(event.key.toLowerCase())) {
        event.stopImmediatePropagation();
      }
    },
    { capture: true }
  );

  // Web 端的“回到首页”跳到官网，桌面端就是启动页。
  document.addEventListener(
    'click',
    (event) => {
      if (!(event.target as Element).closest?.('a[href="/home/"]')) return;
      event.preventDefault();
      event.stopPropagation();
      runCommand('home');
    },
    { capture: true }
  );
}
