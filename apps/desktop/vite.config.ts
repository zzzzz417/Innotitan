import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { openscadWasmAsset } from '../ui/vite-plugins/openscadWasmAsset';

const here = path.dirname(fileURLToPath(import.meta.url));
const uiSrc = path.resolve(here, '../ui/src');
const renderer = path.resolve(here, 'src/renderer') + path.sep;
const sidebar = path.resolve(here, 'src/renderer/WorkspaceSidebar.web.tsx');
const sidebarCloud = path.resolve(here, 'src/renderer/sidebarCloudProjects.desktop.ts');

/** 桌面端替换掉的 Web 界面模块：`apps/ui/src` 下的模块 → 替换文件。 */
const replacements = {
  aboutSettings: 'src/renderer/AboutSettings.desktop.tsx',
  aiConversationService: 'src/renderer/aiConversationService.desktop.ts',
  aiService: 'src/renderer/aiService.web.ts',
  aiSettings: 'src/renderer/AiSettings.desktop.tsx',
  aiStream: 'src/renderer/aiStream.web.ts',
  announcementCenter: 'src/renderer/AnnouncementCenter.desktop.tsx',
  communityAvailability: 'src/renderer/communityAvailability.desktop.ts',
  conversationHistory: 'src/renderer/ConversationHistory.web.tsx',
  layoutStore: 'src/renderer/layoutStore.web.ts',
  localAutoSave: 'src/renderer/localAutoSave.desktop.ts',
  loginButton: 'src/renderer/LoginButton.desktop.tsx',
  modelSelector: 'src/renderer/ModelSelector.desktop.tsx',
  panelComponents: 'src/renderer/PanelComponents.web.tsx',
  platform: 'src/renderer/platform.desktop.ts',
  newScadEntryPath: 'src/renderer/newScadEntryPath.desktop.ts',
  projectDeletion: 'src/renderer/projectDeletion.desktop.ts',
  projectEntries: 'src/renderer/projectEntries.desktop.ts',
  saveToCloudButton: 'src/renderer/SaveToCloudButton.desktop.tsx',
  webMenuBar: 'src/renderer/WebMenuBar.desktop.tsx',
  windowControls: 'src/renderer/WindowControls.desktop.tsx',
  workspaceSidebar: 'src/renderer/WorkspaceSidebar.web.tsx',
  useAiAgent: 'src/renderer/useAiAgent.desktop.ts',
  useAutoSave: 'src/renderer/useAutoSave.desktop.ts',
};

/**
 * Web 端覆盖层（src/renderer/*.web.ts）里去掉云同步的模块：其他 `.web` 文件引用它们时换成桌面版。
 * 桌面版自己引用 `.web` 原文件（复用其中的函数）不换。
 */
const webReplacements: Record<string, string> = {
  './aiConversationService.web': 'src/renderer/aiConversationService.desktop.ts',
  './emptyProjectCleanup.web': 'src/renderer/emptyProjectCleanup.desktop.ts',
  './localAutoSave.web': 'src/renderer/localAutoSave.desktop.ts',
  './projectDeletion.web': 'src/renderer/projectDeletion.desktop.ts',
  './useAiAgent.web': 'src/renderer/useAiAgent.desktop.ts',
  './useAutoSave.web': 'src/renderer/useAutoSave.desktop.ts',
};

/**
 * 和 apps/web 的 `webUiOverrides` 规则一致：`@ui/...` 的引用在哪里都替换（替换文件自己引用原模块除外）；
 * apps/ui 内部的相对引用只按这些后缀替换（同目录的 `./localAutoSave` 这类不替换）。
 */
function uiOverrides(): Plugin {
  const file = Object.fromEntries(
    Object.entries(replacements).map(([key, value]) => [key, path.resolve(here, value)])
  ) as Record<keyof typeof replacements, string>;
  const byAlias: Record<string, keyof typeof replacements> = {
    '@ui/services/aiConversationService': 'aiConversationService',
    '@ui/services/aiService': 'aiService',
    '@ui/services/localAutoSave': 'localAutoSave',
    '@ui/stores/layoutStore': 'layoutStore',
    '@ui/components/ConversationHistory': 'conversationHistory',
    '@ui/components/WorkspaceSidebar': 'workspaceSidebar',
    '@ui/platform': 'platform',
    '@ui/services/projectDeletion': 'projectDeletion',
    '@ui/components/SaveToCloudButton': 'saveToCloudButton',
    '@ui/hooks/useAiAgent': 'useAiAgent',
    '@ui/hooks/useAutoSave': 'useAutoSave',
  };
  const bySuffix: Array<[keyof typeof replacements, string[], string[]]> = [
    // Web 端的云同步队列（aiConversationSyncManager）同目录引用原模块；桌面端没有云端，也换掉。
    ['aiConversationService', ['/services/aiConversationService'], ['./aiConversationService']],
    ['aiService', ['/services/aiService'], []],
    ['aiStream', ['/services/aiStream'], []],
    ['localAutoSave', ['/services/localAutoSave'], []],
    ['projectDeletion', ['/services/projectDeletion'], []],
    // 一个目录一个项目：列表里只有入口文件，新建就是新目录。
    ['projectEntries', ['/services/projectEntries'], ['./projectEntries']],
    ['newScadEntryPath', ['/utils/newScadEntryPath'], []],
    ['layoutStore', ['/stores/layoutStore'], []],
    ['platform', ['/platform', '/platform/index'], ['./platform', '../platform']],
    ['panelComponents', ['/components/panels/PanelComponents'], ['./components/panels/PanelComponents']],
    ['conversationHistory', ['/components/ConversationHistory'], ['./ConversationHistory']],
    ['saveToCloudButton', ['/components/SaveToCloudButton'], ['./components/SaveToCloudButton']],
    ['workspaceSidebar', ['/components/WorkspaceSidebar'], ['./components/WorkspaceSidebar']],
    // 依赖后端的入口：登录、公告、社区、个人模板。
    ['announcementCenter', ['/components/AnnouncementCenter'], []],
    ['communityAvailability', ['/services/communityAvailability'], []],
    ['loginButton', ['/components/LoginButton'], ['./LoginButton']],
    // 模型从模型服务的列表里选，不是后台配的档位。
    // “关于”里是桌面端的版本和更新，不是前后端的提交号。
    ['aboutSettings', [], ['./AboutSettings']],
    ['aiSettings', [], ['./AiSettings']],
    ['modelSelector', [], ['./ModelSelector']],
    // 菜单和系统菜单用同一份定义。
    ['webMenuBar', [], ['./components/WebMenuBar']],
    ['windowControls', [], ['./components/WindowControls']],
    ['useAiAgent', [], ['./hooks/useAiAgent']],
    ['useAutoSave', [], ['./hooks/useAutoSave']],
  ];
  return {
    name: 'desktop-ui-overrides',
    enforce: 'pre',
    resolveId(source, importer) {
      const from = importer?.split('?')[0] ?? '';
      if (source === '@ui/services/cloudProjectService' && from === sidebar) return sidebarCloud;
      const web = webReplacements[source.replace(/\.tsx?$/, '')];
      if (web && from.startsWith(renderer)) {
        const target = path.resolve(here, web);
        return target === from ? null : target;
      }
      const aliased = byAlias[source];
      if (aliased) return file[aliased] === from ? null : file[aliased];
      if (!from.includes('/apps/ui/src/')) return null;
      const bare = source.replace(/\.tsx?$/, '');
      for (const [key, suffixes, exact] of bySuffix) {
        if (exact.includes(source) || suffixes.some((suffix) => bare.endsWith(suffix))) return file[key];
      }
      return null;
    },
  };
}

/** 内核有、Web 端没有的工具：界面上的名字和图标。 */
const kernelTools: Record<string, { label: string; icon: string }> = {
  outline_assembly: { label: '定总体方案', icon: 'TbClipboardList' },
  plan_parts: { label: '定零件计划', icon: 'TbClipboardList' },
  build_part: { label: '做零件', icon: 'TbFileCode' },
  install_group: { label: '装入部件', icon: 'TbTarget' },
  simulate: { label: '仿真', icon: 'TbStethoscope' },
  list_materials: { label: '查材料', icon: 'TbFileText' },
  set_acceptance: { label: '定验收数字', icon: 'TbRuler' },
  final_check: { label: '收尾验收', icon: 'TbFileCheck' },
  rename_project: { label: '改项目名', icon: 'TbPencil' },
  review_details: { label: '审查细节', icon: 'TbEye' },
};

const names = (tools: string[]) => tools.map((name) => `\n  '${name}',`).join('');
const entries = (field: 'label' | 'icon') =>
  Object.entries(kernelTools)
    .map(([name, tool]) => `\n  ${name}: ${field === 'label' ? `'${tool.label}'` : tool.icon},`)
    .join('');

/** apps/ui 里按工具名列的名单，补上内核的工具：文件 → [在哪句后面, 加什么]。 */
const toolLists: Record<string, Array<[string, string]>> = {
  '/components/AiWorkProcess.tsx': [
    ['const IMAGE_RESULT_TOOL_NAMES = new Set([', names(['outline_assembly', 'build_part', 'install_group', 'simulate'])],
    ['const TOOL_ICONS: Record<string, IconType> = {', entries('icon')],
  ],
  '/utils/toolCallSummary.ts': [['const TOOL_DISPLAY_NAMES: Record<string, string> = {', entries('label')]],
  '/utils/modelingProgress.ts': [
    ['const MODELING_MARKER_TOOLS = new Set([', names(['outline_assembly', 'plan_parts', 'build_part', 'install_group'])],
    ['const PLAN_TOOLS = new Set([', names(['outline_assembly', 'plan_parts', 'set_acceptance'])],
    ['const BUILD_TOOLS = new Set([', names(['build_part', 'install_group'])],
    ['const VERIFY_TOOLS = new Set([', names(['simulate', 'final_check', 'review_details'])],
  ],
};

/** 构建时补名单，apps/ui 的源码不用改。Web 端改了写法、找不到位置时构建失败，不会悄悄漏掉。 */
function kernelToolLists(): Plugin {
  return {
    name: 'desktop-kernel-tools',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]!;
      const lists = Object.entries(toolLists).find(([suffix]) => file.endsWith(`/apps/ui/src${suffix}`))?.[1];
      if (!lists) return null;
      for (const [after, added] of lists) {
        if (!code.includes(after)) this.error(`${file} 里找不到「${after}」，内核的工具名单补不上`);
        code = code.replace(after, () => after + added);
      }
      return { code, map: null };
    },
  };
}

const keysTitle = (label: string, mac: string, other: string) =>
  `{\`${label} (\${document.documentElement.dataset.os === 'darwin' ? '${mac}' : '${other}'})\`}`;

/** 补进 apps/ui 源码里的引用：桌面端自己的文件。 */
const desktopModule = (name: string) =>
  JSON.stringify(path.resolve(here, 'src/renderer/desktop', name).split(path.sep).join('/'));

/** 渲染成功但什么都没有时，Web 端记的错误。 */
const NO_OUTPUT = "'Render produced no output'";

/** apps/ui 里写死的文字和图标，换成桌面端要的：文件 → [原文, 换成]（出现几处换几处）。 */
const uiPatches: Record<string, Array<[string, string]>> = {
  // 超时和重试都在内核里。界面再来一遍会把还在跑的一轮掐断，或者把内核报的原因盖掉。
  // 计时器到不了（约 24 天），Infinity 会变成立刻触发。
  '/hooks/useAiAgent.ts': [
    [
      '            ...DEFAULT_STREAM_WATCHDOG,\n',
      '            idleMs: 2_147_483_647,\n            stepGenerationMs: 2_147_483_647,\n',
    ],
    ['const canRetry =\n            !isReasoningRecovery &&', 'const canRetry =\n            false &&\n            !isReasoningRecovery &&'],
  ],
  // 桌面端没有首页：第一次启动、标签页关完都留在工作区。
  '/stores/workspaceStore.ts': [
    ['showWelcome: true', 'showWelcome: false'],
    ['showWelcome: isMobileAtStartup ? false : true', 'showWelcome: false'],
  ],
  '/stores/workspaceFactories.ts': [['showWelcome: true', 'showWelcome: false']],
  // 快捷键按系统显示；按钮上只留“渲染”。
  '/App.tsx': [
    ["import { WelcomeScreen } from './components/WelcomeScreen';\n", 'const WelcomeScreen = () => null;\n'],
    ['const shouldShowWelcome = showWelcome && !isShareEntry;', 'const shouldShowWelcome = false;'],
    [
      `                  {!capabilities.hasNativeMenu && (
                    <HeaderIconLink
                      href="/home/"
                      title="回到首页"
                      ariaLabel="回到首页"
                      openInNewTab={false}
                    >
                      <HomeIcon size={16} />
                    </HeaderIconLink>
                  )}
`,
      '',
    ],
    // 编辑器里最后一个标签页关不掉，不然项目列表会被清成一个空项目。
    ['closeTabLocal(id);\n      alignPreview', 'if (tabs.length > 1) closeTabLocal(id);\n      alignPreview'],
    ['aria-label="渲染 (⌘↵)"', 'aria-label="渲染"'],
    ['title="渲染 (⌘↵)"', `title=${keysTitle('渲染', '⌘↩', 'Ctrl+Enter')}`],
    ['>渲染 (⌘↵)</span>', '>渲染</span>'],
    [" (⌘,)`}", " (${document.documentElement.dataset.os === 'darwin' ? '⌘,' : 'Ctrl+,'})`}"],
    // 最右侧的文件列表和它的开关。
    [
      "import { getProjectDisplayName, setProjectDisplayName } from './stores/projectMetadataStore';",
      `import { getProjectDisplayName, setProjectDisplayName } from './stores/projectMetadataStore';
import { ProjectFilesPanel, ProjectFilesToggle } from ${desktopModule('ProjectFilesPanel.tsx')};`,
    ],
    ['<SettingsGearIcon size={16} />\n                  </IconButton>', '<SettingsGearIcon size={16} />\n                  </IconButton>\n                  <ProjectFilesToggle />'],
    [
      '<WorkspaceFloatingCustomizer />\n                  </div>\n                </WorkspaceProvider>\n              </div>',
      '<WorkspaceFloatingCustomizer />\n                  </div>\n                </WorkspaceProvider>\n              </div>\n              <ProjectFilesPanel />',
    ],
    // 渲染出来是空的（零件文件常见）不算失败。
    ["const activeRenderStatus = activeRender?.status ?? 'idle';", `const activeRenderStatus = activeRender?.error === ${NO_OUTPUT} ? ('empty' as never) : (activeRender?.status ?? 'idle');`],
  ],
  // 顶栏的名字：看着零件文件时是“项目 / 文件”。
  '/components/WorkspaceModelStatus.tsx': [
    ["import { useProjectDisplayName } from '../stores/projectMetadataStore';", `import { useViewedTitle } from ${desktopModule('viewedFile.ts')};`],
    ['useProjectDisplayName(projectFileId, projectPath)', 'useViewedTitle()'],
    ['max-w-[220px]', 'max-w-[320px]'],
    ["? '渲染失败'\n              : '待渲染'", "? '渲染失败'\n              : (renderStatus as string) === 'empty'\n                ? '没有模型'\n                : '待渲染'"],
  ],
  '/components/workspace-pet/useCompanionActivity.ts': [
    ['Boolean(input.errorMessage || workspace.renderError)', `Boolean(input.errorMessage || (workspace.renderError && workspace.renderError !== ${NO_OUTPUT}))`],
  ],
  // 只定义了模块的零件文件渲染出来是空的，不是错误。
  '/i18n/index.ts': [
    ["'zh-CN': '还没有可预览内容'", "'zh-CN': '这个文件没有可显示的模型'"],
    ["'zh-CN': '当前文件没有生成可见几何体。'", "'zh-CN': '它可能只定义了模块，给别的文件用。'"],
  ],
  // 所有项目的文件在一棵树上，渲染只带同一个项目的。
  '/stores/projectStore.ts': [
    [
      'if (path !== renderTargetPath) {\n      result[path] = file.content;',
      "if (path !== renderTargetPath && path.split('/')[0] === renderTargetPath?.split('/')[0]) {\n      result[path] = file.content;",
    ],
  ],
  // 项目包只装正在看的这个项目，里面的路径从项目目录算起，打开时先看主文件。
  '/services/projectPackage.ts': [
    [
      'export async function captureProjectPackage(',
      `import { mainOf } from ${desktopModule('projectPaths.ts')};

function onlyThisProject(data: ProjectExportData): ProjectExportData {
  const prefix = data.renderTargetPath.slice(0, data.renderTargetPath.indexOf('/') + 1);
  const pick = <T,>(record: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(record).flatMap(([path, value]) => (path.startsWith(prefix) ? [[path.slice(prefix.length), value] as const] : []))
    );
  return {
    ...data,
    renderTargetPath: mainOf(data.renderTargetPath, data.files as never)!.slice(prefix.length),
    files: pick(data.files),
    ...(data.modeling ? { modeling: pick(data.modeling) } : {}),
    ...(data.references ? { references: pick(data.references) } : {}),
  };
}

export async function captureProjectPackage(...args: Parameters<typeof captureAllProjects>) {
  return onlyThisProject(await captureAllProjects(...args));
}

async function captureAllProjects(`,
    ],
  ],
  // 参数面板：多文件模型的尺寸在 params.scad 里，和正在看的文件一起显示，改了写回各自的文件。
  '/components/CustomizerPanel.tsx': [
    ["import { parseCustomizerParams } from '../utils/customizer/parser';", `import { emitJoined, parseJoinedParams as parseCustomizerParams } from ${desktopModule('paramsFile.ts')};`],
    ["eventBus.emit('code-updated', { code: newCode, source: 'customizer' })", 'emitJoined(newCode)'],
  ],
  '/components/panels/PanelComponents.tsx': [
    ["import { CustomizerPanel } from '../CustomizerPanel';", `import { CustomizerPanel } from '../CustomizerPanel';
import { useCustomizerSource } from ${desktopModule('paramsFile.ts')};`],
    ['  const analytics = useAnalytics();\n  const [isDownloadingSvg', '  const customizer = useCustomizerSource();\n  const analytics = useAnalytics();\n  const [isDownloadingSvg'],
    ['code={source}\n          baselineCode={renderTargetBaselineCode}', 'code={customizer.code}\n          baselineCode={customizer.baseline}'],
  ],
  // 对话栏收起时宽度是 0，按它收位置会把小机器人挪进输入框，再展开也回不来：收起时不动。
  '/components/workspace-pet/usePetDrag.ts': [
    [
      'if (!measured) return;\n      const current = offsetRef.current;',
      'if (!measured || measured.bounds.right - measured.bounds.left < measured.pet.width) return;\n      const current = offsetRef.current;',
    ],
  ],
  // 半透明的零件不写深度，几块玻璃前后叠着时后面的才看得见；玻璃表面也更光滑。
  '/services/preview3dModel.ts': [
    ['          transparent: materialTransparent,\n', '          transparent: materialTransparent,\n          depthWrite: !materialTransparent,\n'],
    ['roughness: sceneStyle.material.roughness,', 'roughness: materialTransparent ? 0.08 : sceneStyle.material.roughness,'],
  ],
  // 预览窄的时候工具条只剩图标，“建模工作台”不能和“生成检查”用同一个。
  '/components/ThreeViewer.tsx': [
    ["import { TbAlertTriangle, TbCube,", "import { TbAlertTriangle, TbCube, TbHammer,"],
    ['<TbTool aria-hidden size={16} />\n      <span>建模工作台', '<TbHammer aria-hidden size={16} />\n      <span>建模工作台'],
    // 视口按需出帧，控制器却要等下一帧才接受下一次拖动：停住再松手就没有下一帧，之后怎么拖都不动，
    // 要等别的事触发重画。开始拖时先补一帧。
    ["import { Canvas, useFrame, useThree } from '@react-three/fiber';", "import { Canvas, invalidate as redraw, useFrame, useThree } from '@react-three/fiber';"],
    ['const introAnimatedViewerIds = new Set<string>();', 'const introAnimatedViewerIds = new Set<string>();\nconst wakeControls = () => redraw();'],
    ['enabled={cameraControlsEnabled}', 'enabled={cameraControlsEnabled}\n              onStart={wakeControls}'],
    // 正交取景原来用 fitToBox：它会把视角转到最近的正侧面再放大到占满，长条形的模型一点就只剩一个巨大的端面。
    // 改成和透视一样按包围球取景：视角不动，大小也接得上。
    [
      'return cameraControls.fitToBox(\n    frame.box,\n    enableTransition,\n    getFitPaddingOptions(frame.box, sceneStyle)\n  );',
      'return cameraControls.fitToSphere(\n    getExpandedFitBox(frame.box, sceneStyle).getBoundingSphere(new THREE.Sphere()),\n    enableTransition\n  );',
    ],
  ],
};

/** 同 `kernelToolLists`：构建时改，Web 端改了写法就构建失败。 */
function desktopPatches(): Plugin {
  return {
    name: 'desktop-ui-patches',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]!;
      const patches = Object.entries(uiPatches).find(([suffix]) => file.endsWith(`/apps/ui/src${suffix}`))?.[1];
      if (!patches) return null;
      code = code.replaceAll('\r\n', '\n'); // Windows 上 git 会检出成 CRLF，跨行的原文对不上。
      for (const [from, to] of patches) {
        if (!code.includes(from)) this.error(`${file} 里找不到「${from}」，桌面端的改动补不上`);
        code = code.replaceAll(from, () => to);
      }
      return { code, map: null };
    },
  };
}

// 界面由主进程通过 app:// 协议加载 dist/renderer。
export default defineConfig({
  root: here,
  base: './',
  plugins: [uiOverrides(), kernelToolLists(), desktopPatches(), react()],
  define: {
    'import.meta.env.VITE_FRONTEND_GIT_SHA': JSON.stringify('desktop'),
  },
  resolve: {
    alias: {
      '@ui': uiSrc,
      '@bindings': path.resolve(here, '../../bindings'),
    },
    // apps/ui 和 apps/desktop 各有一份 node_modules，同一个库只能有一份实例。
    dedupe: ['react', 'react-dom', 'three', 'monaco-editor', 'sonner', 'posthog-js'],
  },
  optimizeDeps: {
    include: [
      'replicad',
      'replicad-opencascadejs',
      'three/examples/jsm/math/ConvexHull.js',
      'openscad-wasm',
      'occt-import-js',
      'saxes',
    ],
    exclude: ['web-tree-sitter'],
  },
  assetsInclude: ['**/*.wasm'],
  worker: {
    format: 'es',
    plugins: () => [openscadWasmAsset()],
  },
  build: {
    outDir: path.resolve(here, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    chunkSizeWarningLimit: 16384,
    sourcemap: false,
  },
  server: { fs: { allow: [path.resolve(here, '../..')] } },
});
