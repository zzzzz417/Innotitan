// 应用菜单只在这里定义一份：macOS 用它建系统菜单栏，Windows / Linux 用它画标题栏里的菜单，
// 快捷键在所有平台都由主进程的应用菜单注册。

/** 界面按哪个系统的习惯排版；其他类 Unix 都当 linux。 */
export type DesktopOs = 'darwin' | 'win32' | 'linux';
export type MenuLocale = 'zh-CN' | 'en';

/** 主进程自己做的命令。 */
export const MAIN_COMMANDS = [
  'openProjects',
  'openConfig',
  'openLogs',
  'checkUpdates',
  'closeWindow',
  'quit',
  'zoomIn',
  'zoomOut',
  'zoomReset',
  'fullscreen',
  'reload',
  'devtools',
  // 页面自己不能读剪贴板，由主进程对有焦点的输入框做。
  'cut',
  'copy',
  'paste',
  'selectAll',
] as const;
/** 交给界面做的命令。 */
export const PAGE_COMMANDS = [
  'newProject',
  'newFromTemplate',
  'openFolder',
  'importProject',
  'save',
  'saveAs',
  'saveProject',
  'export',
  'settings',
  'undo',
  'redo',
  'find',
  'replace',
  'toggleProjects',
  'toggleChat',
  'toggleFiles',
  'focusPrompt',
  'render',
  'parameters',
  'printCheck',
  'productionCheck',
] as const;

export type MainCommand = (typeof MAIN_COMMANDS)[number];
export type PageCommand = (typeof PAGE_COMMANDS)[number];
export type Command = MainCommand | PageCommand;

export const isMainCommand = (id: string): id is MainCommand => (MAIN_COMMANDS as readonly string[]).includes(id);

export interface MenuCommand {
  id: Command;
  label: string;
  /** Electron 的快捷键写法，`Mod` 是 macOS 的 ⌘、其他平台的 Ctrl。 */
  keys?: string;
}
export type MenuEntry = MenuCommand | 'separator';
export interface MenuGroup {
  id: 'file' | 'edit' | 'view' | 'model' | 'help';
  label: string;
  entries: MenuEntry[];
}

export function menuGroups(os: DesktopOs, locale: MenuLocale): MenuGroup[] {
  const t = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const mac = os === 'darwin';
  const reveal = mac
    ? t('在访达中显示默认项目目录', 'Show Projects Folder in Finder')
    : os === 'win32'
      ? t('在文件资源管理器中显示默认项目目录', 'Show Projects Folder in File Explorer')
      : t('打开默认项目目录', 'Open Projects Folder');
  return [
    {
      id: 'file',
      label: t('文件', 'File'),
      entries: [
        { id: 'newProject', label: t('新建项目', 'New Project'), keys: 'Mod+N' },
        { id: 'newFromTemplate', label: t('从模板新建…', 'New from Template…') },
        { id: 'openFolder', label: t('打开文件夹…', 'Open Folder…'), keys: 'Mod+O' },
        { id: 'importProject', label: t('导入项目包（.zip）…', 'Import Project (.zip)…') },
        'separator',
        { id: 'save', label: t('保存', 'Save'), keys: 'Mod+S' },
        { id: 'saveAs', label: t('另存一份…', 'Save a Copy…'), keys: 'Mod+Shift+S' },
        { id: 'saveProject', label: t('保存项目包（.zip）…', 'Save Project (.zip)…') },
        { id: 'export', label: t('导出模型…', 'Export Model…'), keys: 'Mod+E' },
        'separator',
        { id: 'openProjects', label: reveal },
        { id: 'openConfig', label: t('打开配置目录', 'Open Config Folder') },
        'separator',
        // macOS 的“设置”和“退出”在应用菜单里。
        ...(mac
          ? [{ id: 'closeWindow' as const, label: t('关闭窗口', 'Close Window'), keys: 'Mod+W' }]
          : [
              { id: 'settings' as const, label: t('设置', 'Settings'), keys: 'Mod+,' },
              { id: 'quit' as const, label: t('退出', 'Exit'), keys: os === 'linux' ? 'Mod+Q' : 'Alt+F4' },
            ]),
      ],
    },
    {
      id: 'edit',
      label: t('编辑', 'Edit'),
      entries: [
        { id: 'undo', label: t('撤销', 'Undo'), keys: 'Mod+Z' },
        { id: 'redo', label: t('重做', 'Redo'), keys: 'Mod+Shift+Z' },
        'separator',
        { id: 'cut', label: t('剪切', 'Cut'), keys: 'Mod+X' },
        { id: 'copy', label: t('复制', 'Copy'), keys: 'Mod+C' },
        { id: 'paste', label: t('粘贴', 'Paste'), keys: 'Mod+V' },
        { id: 'selectAll', label: t('全选', 'Select All'), keys: 'Mod+A' },
        'separator',
        { id: 'find', label: t('查找', 'Find'), keys: 'Mod+F' },
        { id: 'replace', label: t('替换', 'Replace'), keys: 'Mod+Alt+F' },
      ],
    },
    {
      id: 'view',
      label: t('视图', 'View'),
      entries: [
        { id: 'toggleProjects', label: t('显示或隐藏项目列表', 'Toggle Projects'), keys: 'Mod+B' },
        { id: 'toggleChat', label: t('显示或隐藏对话', 'Toggle Chat'), keys: 'Mod+J' },
        { id: 'toggleFiles', label: t('显示或隐藏文件列表', 'Toggle Files'), keys: 'Mod+Alt+B' },
        { id: 'focusPrompt', label: t('输入消息', 'Focus Prompt'), keys: 'Mod+K' },
        'separator',
        { id: 'zoomIn', label: t('放大界面', 'Zoom In'), keys: 'Mod+=' },
        { id: 'zoomOut', label: t('缩小界面', 'Zoom Out'), keys: 'Mod+-' },
        { id: 'zoomReset', label: t('实际大小', 'Actual Size'), keys: 'Mod+0' },
        'separator',
        { id: 'fullscreen', label: t('切换全屏', 'Toggle Full Screen'), keys: mac ? 'Ctrl+Cmd+F' : 'F11' },
      ],
    },
    {
      id: 'model',
      label: t('模型', 'Model'),
      entries: [
        { id: 'render', label: t('渲染', 'Render'), keys: 'Mod+Enter' },
        { id: 'parameters', label: t('参数', 'Parameters') },
        'separator',
        { id: 'printCheck', label: t('打印检查', 'Print Check') },
        { id: 'productionCheck', label: t('生成检查', 'Production Check') },
      ],
    },
    {
      id: 'help',
      label: t('帮助', 'Help'),
      entries: [
        // macOS 的“检查更新”在应用菜单里。
        ...(mac ? [] : [{ id: 'checkUpdates' as const, label: t('检查更新…', 'Check for Updates…') }, 'separator' as const]),
        { id: 'openLogs', label: t('打开日志目录', 'Open Logs Folder') },
        'separator',
        { id: 'reload', label: t('重新载入界面', 'Reload Window'), keys: 'Mod+Shift+R' },
        { id: 'devtools', label: t('开发者工具', 'Developer Tools'), keys: mac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I' },
      ],
    },
  ];
}

/** 给 Electron 菜单用的快捷键。 */
export const accelerator = (keys: string): string => keys.replace('Mod', 'CmdOrCtrl');

const MAC_ORDER = ['Ctrl', 'Alt', 'Shift', 'Mod', 'Cmd'];
const MAC_KEYS: Record<string, string> = { Mod: '⌘', Cmd: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃', Enter: '↩' };

/** 按系统习惯显示快捷键：macOS `⇧⌘S`，其他 `Ctrl+Shift+S`。 */
export function shortcutLabel(keys: string, os: DesktopOs): string {
  const parts = keys.split('+');
  if (os !== 'darwin') return parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)).join('+');
  const key = parts.pop()!;
  parts.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
  return [...parts, key].map((part) => MAC_KEYS[part] ?? part).join('');
}
