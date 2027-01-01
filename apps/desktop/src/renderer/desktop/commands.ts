// 菜单命令：系统菜单、快捷键和页面里的菜单都走这里。

import { eventBus } from '@ui/platform';
import { isMainCommand, type Command, type PageCommand } from '../../shared/menu';
import { toast } from 'sonner';
import { toggleFilesPanel } from './filesPanel';
import { desktopBridge } from './kernel';
import { openTemplateDialog } from './TemplateDialog';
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

const page: Record<PageCommand, () => void> = {
  newProject: () => press('button[title="新建项目"]'),
  newFromTemplate: openTemplateDialog,
  openFolder: () =>
    void openFolder().catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error))),
  importProject: () => eventBus.emit('menu:file:open_project'),
  save: () => eventBus.emit('menu:file:save'),
  saveAs: () => eventBus.emit('menu:file:save_as'),
  saveProject: () => eventBus.emit('menu:file:save_project'),
  export: () => actions.export?.(),
  settings: () => actions.settings?.(),
  undo: () => void history('undo'),
  redo: () => void history('redo'),
  find: () => eventBus.emit('menu:edit:find'),
  replace: () => eventBus.emit('menu:edit:replace'),
  toggleProjects: () => press(testId('workspace-toggle-projects')),
  toggleChat: () => press(testId('workspace-toggle-chat')),
  toggleFiles: toggleFilesPanel,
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
}
