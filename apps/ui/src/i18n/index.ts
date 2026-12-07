import { useSettings, type AppearanceSettings } from '../stores/settingsStore';

export type AppLocale = AppearanceSettings['locale'];

export const APP_NAME = 'InnoCAD Studio';

const DEFAULT_LOCALE: AppLocale = 'zh-CN';
const SETTINGS_STORAGE_KEY = 'innocad-studio-settings';

const MESSAGES = {
  'announcement.buttonLabel': {
    'zh-CN': '公告',
    en: 'Notices',
  },
  'announcement.dialogTitle': {
    'zh-CN': '公告中心',
    en: 'Announcement center',
  },
  'announcement.liveStatus': {
    'zh-CN': '显示当前已发布公告',
    en: 'Showing the currently published announcement',
  },
  'announcement.updatedAt': {
    'zh-CN': '更新于 {time}',
    en: 'Updated {time}',
  },
  'announcement.loading': {
    'zh-CN': '正在读取公告…',
    en: 'Loading announcement…',
  },
  'announcement.emptyTitle': {
    'zh-CN': '当前无公告',
    en: 'No current announcement',
  },
  'announcement.emptyDescription': {
    'zh-CN': '这里会显示服务通知、维护安排和重要更新。',
    en: 'Service notices, maintenance windows, and important updates will appear here.',
  },
  'announcement.defaultTitle': {
    'zh-CN': '系统公告',
    en: 'System announcement',
  },
  'announcement.imageAlt': {
    'zh-CN': '公告图片',
    en: 'Announcement image',
  },
  'announcement.levelInfo': {
    'zh-CN': '信息',
    en: 'Information',
  },
  'announcement.levelWarning': {
    'zh-CN': '提醒',
    en: 'Attention',
  },
  'announcement.levelMaintenance': {
    'zh-CN': '维护',
    en: 'Maintenance',
  },
  'common.settings': {
    'zh-CN': '设置',
    en: 'Settings',
  },
  'common.openSettings': {
    'zh-CN': '打开设置',
    en: 'Open Settings',
  },
  'common.close': {
    'zh-CN': '关闭',
    en: 'Close',
  },
  'common.closeSettings': {
    'zh-CN': '关闭设置',
    en: 'Close Settings',
  },
  'common.refresh': {
    'zh-CN': '刷新',
    en: 'Refresh',
  },
  'common.cancel': {
    'zh-CN': '取消',
    en: 'Cancel',
  },
  'common.confirm': {
    'zh-CN': '确认',
    en: 'Confirm',
  },
  'common.save': {
    'zh-CN': '保存',
    en: 'Save',
  },
  'common.dontSave': {
    'zh-CN': '不保存',
    en: "Don't Save",
  },
  'common.discard': {
    'zh-CN': '放弃',
    en: 'Discard',
  },
  'common.copy': {
    'zh-CN': '复制',
    en: 'Copy',
  },
  'common.browse': {
    'zh-CN': '浏览',
    en: 'Browse',
  },
  'common.unset': {
    'zh-CN': '未设置',
    en: 'Unset',
  },
  'common.restoreDefault': {
    'zh-CN': '恢复默认',
    en: 'Restore Default',
  },
  'common.copyConfig': {
    'zh-CN': '复制配置',
    en: 'Copy Config',
  },
  'common.endpoint': {
    'zh-CN': '端点',
    en: 'Endpoint',
  },
  'common.apply': {
    'zh-CN': '应用',
    en: 'Apply',
  },
  'common.delete': {
    'zh-CN': '删除',
    en: 'Delete',
  },
  'settings.sectionFeedback': {
    'zh-CN': '用户反馈',
    en: 'Feedback',
  },
  'settings.feedbackTitle': {
    'zh-CN': '告诉我们哪里可以做得更好',
    en: 'Tell us what could work better',
  },
  'settings.feedbackDescription': {
    'zh-CN': '描述遇到的问题、期望的功能或改进建议。具体的操作步骤会帮助我们更快定位。',
    en: 'Describe a problem, feature request, or improvement. Reproduction steps help us act faster.',
  },
  'settings.feedbackPlaceholder': {
    'zh-CN': '例如：我在导出 STL 时遇到了……\n期望结果是……\n实际结果是……',
    en: 'For example: When exporting STL…\nI expected…\nWhat happened instead…',
  },
  'settings.feedbackSubmit': {
    'zh-CN': '提交反馈',
    en: 'Submit feedback',
  },
  'settings.feedbackPrivacy': {
    'zh-CN': '反馈和图片仅用于产品改进，管理员可在后台查看。',
    en: 'Feedback and images are visible to administrators for product improvement.',
  },
  'settings.feedbackSignInRequired': {
    'zh-CN': '请先登录账号再提交反馈。',
    en: 'Sign in before submitting feedback.',
  },
  'settings.feedbackSubmitted': {
    'zh-CN': '反馈已提交，感谢你帮助我们改进 InnoCAD。',
    en: 'Feedback submitted. Thank you for helping improve InnoCAD.',
  },
  'settings.feedbackReference': {
    'zh-CN': '反馈编号：{id}',
    en: 'Reference: {id}',
  },
  'settings.feedbackImageProcessingFailed': {
    'zh-CN': '反馈图片尚未处理完成，请移除后重新上传。',
    en: 'A feedback image is not ready. Remove it and upload it again.',
  },
  'settings.feedbackSubmitFailed': {
    'zh-CN': '反馈提交失败，请稍后重试。',
    en: 'Could not submit feedback. Try again shortly.',
  },
  'menu.file': {
    'zh-CN': '文件',
    en: 'File',
  },
  'menu.edit': {
    'zh-CN': '编辑',
    en: 'Edit',
  },
  'menu.newFile': {
    'zh-CN': '新建文件',
    en: 'New File',
  },
  'menu.open': {
    'zh-CN': '打开...',
    en: 'Open...',
  },
  'menu.openFolder': {
    'zh-CN': '打开文件夹...',
    en: 'Open Folder...',
  },
  'menu.save': {
    'zh-CN': '保存',
    en: 'Save',
  },
  'menu.saveAs': {
    'zh-CN': '另存为...',
    en: 'Save As...',
  },
  'menu.saveAll': {
    'zh-CN': '全部保存',
    en: 'Save All',
  },
  'menu.openProjectZip': { 'zh-CN': '导入项目包（.zip）...', en: 'Import Project (.zip)...' },
  'menu.saveProjectZip': {
    'zh-CN': '保存项目（.zip）...',
    en: 'Save Project (.zip)...',
  },
  'menu.export': {
    'zh-CN': '导出',
    en: 'Export',
  },
  'menu.share': {
    'zh-CN': '分享...',
    en: 'Share...',
  },
  'menu.settings': {
    'zh-CN': '设置',
    en: 'Settings',
  },
  'menu.undo': {
    'zh-CN': '撤销',
    en: 'Undo',
  },
  'menu.redo': {
    'zh-CN': '重做',
    en: 'Redo',
  },
  'menu.find': {
    'zh-CN': '查找',
    en: 'Find',
  },
  'menu.replace': {
    'zh-CN': '替换',
    en: 'Replace',
  },
  'menu.render': {
    'zh-CN': '渲染',
    en: 'Render',
  },
  'menu.openScadFiles': {
    'zh-CN': 'OpenSCAD 项目文件',
    en: 'OpenSCAD Project Files',
  },
  'menu.saveFailed': {
    'zh-CN': '保存文件失败',
    en: 'Failed to save file',
  },
  'menu.openFailed': {
    'zh-CN': '打开文件失败',
    en: 'Failed to open file',
  },
  'menu.exportSuccess': {
    'zh-CN': '导出成功',
    en: 'Exported successfully',
  },
  'menu.exportFailed': {
    'zh-CN': '导出失败',
    en: 'Export failed',
  },
  'mobileWorkspace.moreActions': {
    'zh-CN': '更多工作区操作',
    en: 'More workspace actions',
  },
  'mobileWorkspace.title': {
    'zh-CN': '工作区操作',
    en: 'Workspace actions',
  },
  'mobileWorkspace.description': {
    'zh-CN': '文件、模型与账户工具',
    en: 'File, model, and account tools',
  },
  'mobileWorkspace.files': {
    'zh-CN': '文件',
    en: 'Files',
  },
  'mobileWorkspace.model': {
    'zh-CN': '模型',
    en: 'Model',
  },
  'mobileWorkspace.workspace': {
    'zh-CN': '工作区',
    en: 'Workspace',
  },
  'mobileWorkspace.home': {
    'zh-CN': '返回首页',
    en: 'Home',
  },
  'mobileWorkspace.rendering': {
    'zh-CN': '渲染中',
    en: 'Rendering',
  },
  'preview.compiling': {
    'zh-CN': '模型编译中…',
    en: 'Compiling model…',
  },
  'preview.cancelCompilation': {
    'zh-CN': '取消编译',
    en: 'Cancel compilation',
  },
  'preview.cancelLoading': {
    'zh-CN': '取消模型加载',
    en: 'Cancel model loading',
  },
  'preview.loadingModel': {
    'zh-CN': '模型加载中…',
    en: 'Loading model…',
  },
  'preview.loadFailed': {
    'zh-CN': '模型加载失败，请重新渲染。',
    en: 'Could not load the model. Render again to retry.',
  },
  'mobileWorkspace.rendered': {
    'zh-CN': '已渲染',
    en: 'Rendered',
  },
  'mobileWorkspace.aiConversation': {
    'zh-CN': 'AI 对话',
    en: 'AI conversation',
  },
  'mobileWorkspace.projects': {
    'zh-CN': '项目',
    en: 'Projects',
  },
  'mobileWorkspace.openProjects': {
    'zh-CN': '展开项目列表',
    en: 'Open project list',
  },
  'mobileWorkspace.chooseProject': {
    'zh-CN': '选择项目后继续对话',
    en: 'Choose a project to continue chatting',
  },
  'mobileWorkspace.createProject': {
    'zh-CN': '新增项目',
    en: 'New project',
  },
  'mobileWorkspace.deleteProject': {
    'zh-CN': '删除项目“{name}”',
    en: 'Delete project “{name}”',
  },
  'mobileWorkspace.currentProject': {
    'zh-CN': '当前项目',
    en: 'Current project',
  },
  'mobileWorkspace.conversation': {
    'zh-CN': '对话',
    en: 'Chat',
  },
  'mobileWorkspace.openConversation': {
    'zh-CN': '返回对话',
    en: 'Back to chat',
  },
  'mobileWorkspace.openPreview': {
    'zh-CN': '打开预览',
    en: 'Open preview',
  },
  'mobileWorkspace.backAgainToExit': {
    'zh-CN': '再按一次返回退出',
    en: 'Press back again to exit',
  },
  'mobileWorkspace.accountAndSettings': {
    'zh-CN': '账户与设置',
    en: 'Account & settings',
  },
  'welcome.title': {
    'zh-CN': '你想创建什么？',
    en: 'What would you like to create?',
  },
  'welcome.placeholder': {
    'zh-CN': '描述你想生成的结构或模型...',
    en: 'Describe the structure or model you want to generate...',
  },
  'welcome.generate': {
    'zh-CN': '开始生成',
    en: 'Generate',
  },
  'welcome.changeDirectory': {
    'zh-CN': '更改',
    en: 'Change',
  },
  'welcome.examples': {
    'zh-CN': '试试这些示例：',
    en: 'Try a prompt:',
  },
  'welcome.examplePromptLamp': {
    'zh-CN': '创建一个适合 3D 打印的迷你台灯',
    en: 'Create a mini desk lamp suitable for 3D printing',
  },
  'welcome.examplePromptPhoneStand': {
    'zh-CN': '设计一个参数化手机支架',
    en: 'Create a parameterized phone stand',
  },
  'welcome.examplePromptGear': {
    'zh-CN': '制作一个 20 齿的定制齿轮',
    en: 'Create a custom 20-tooth gear',
  },
  'welcome.examplePromptBracket': {
    'zh-CN': '创建一个简单的安装支架',
    en: 'Create a simple mounting bracket',
  },
  'welcome.examplePromptPenHolder': {
    'zh-CN': '设计一个带孔的笔筒',
    en: 'Create a pen holder with holes',
  },
  'welcome.modelUnavailableHint': {
    'zh-CN': '请先登录并等待管理员发布可用模型',
    en: 'Sign in and wait for an administrator to publish an available model',
  },
  'welcome.noModelTitle': {
    'zh-CN': '当前没有可用的服务端托管模型',
    en: 'No server-managed AI model is currently available',
  },
  'welcome.configureShortcut': {
    'zh-CN': '进行配置（⌘,）',
    en: 'to configure it (Cmd+,)',
  },
  'welcome.recentFiles': {
    'zh-CN': '最近打开：',
    en: 'Recent:',
  },
  'welcome.enterWorkspace': {
    'zh-CN': '进入工作区',
    en: 'Enter Workspace',
  },
  'welcome.templates.title': {
    'zh-CN': '模板与社区',
    en: 'Templates and Community',
  },
  'welcome.templates.description': {
    'zh-CN': '浏览官方精选与社区模板，或管理你自己的模板。',
    en: 'Browse official picks and community templates, or manage your own templates.',
  },
  'welcome.templates.builtinTab': {
    'zh-CN': '模板库',
    en: 'Template Library',
  },
  'welcome.templates.communityTab': {
    'zh-CN': '社区',
    en: 'Community',
  },
  'welcome.templates.allSources': {
    'zh-CN': '全部来源',
    en: 'All Sources',
  },
  'welcome.templates.officialFilter': {
    'zh-CN': '官方精选',
    en: 'Official Picks',
  },
  'welcome.templates.sourceFilter': {
    'zh-CN': '来源筛选',
    en: 'Source Filter',
  },
  'welcome.templates.sourceOfficial': {
    'zh-CN': '官方精选',
    en: 'Official Picks',
  },
  'welcome.templates.sourceCommunity': {
    'zh-CN': '社区',
    en: 'Community',
  },
  'welcome.templates.mineTab': {
    'zh-CN': '我的模板',
    en: 'My Templates',
  },
  'welcome.templates.searchLibrary': {
    'zh-CN': '搜索模板库',
    en: 'Search the template library',
  },
  'welcome.templates.searchCommunity': {
    'zh-CN': '搜索社区模板',
    en: 'Search community templates',
  },
  'welcome.templates.searchMine': {
    'zh-CN': '搜索我的模板',
    en: 'Search my templates',
  },
  'welcome.templates.searchCommunityPlaceholder': {
    'zh-CN': '按名称、描述或作者搜索',
    en: 'Search by name, description, or author',
  },
  'welcome.templates.searchLibraryPlaceholder': {
    'zh-CN': '按名称、描述、分类或作者搜索',
    en: 'Search by name, description, category, or author',
  },
  'welcome.templates.searchMinePlaceholder': {
    'zh-CN': '按名称或分类搜索',
    en: 'Search by name or category',
  },
  'welcome.templates.categoryFilter': {
    'zh-CN': '分类筛选',
    en: 'Category Filter',
  },
  'welcome.templates.allCategories': {
    'zh-CN': '全部',
    en: 'All',
  },
  'welcome.templates.loading': {
    'zh-CN': '加载中...',
    en: 'Loading...',
  },
  'welcome.templates.loginRequired': {
    'zh-CN': '登录后可查看和管理你的模板',
    en: 'Sign in to view and manage your templates',
  },
  'welcome.templates.emptyBuiltin': {
    'zh-CN': '暂无内置模板',
    en: 'No built-in templates yet',
  },
  'welcome.templates.emptyCommunity': {
    'zh-CN': '社区里还没有模板',
    en: 'No community templates yet',
  },
  'welcome.templates.emptyLibrary': {
    'zh-CN': '模板库里还没有模板',
    en: 'The template library is empty',
  },
  'welcome.templates.emptyMine': {
    'zh-CN': '你还没有自己的模板',
    en: 'You do not have any templates yet',
  },
  'welcome.templates.noMatches': {
    'zh-CN': '没有匹配的模板',
    en: 'No matching templates',
  },
  'welcome.templates.empty': {
    'zh-CN': '暂无模板',
    en: 'No templates yet',
  },
  'welcome.templates.name': {
    'zh-CN': '模板名称',
    en: 'Template Name',
  },
  'welcome.templates.category': {
    'zh-CN': '分类',
    en: 'Category',
  },
  'welcome.templates.categoryPlaceholder': {
    'zh-CN': '例如 fixture、mechanical',
    en: 'Example: fixture, mechanical',
  },
  'welcome.templates.save': {
    'zh-CN': '保存',
    en: 'Save',
  },
  'welcome.templates.saving': {
    'zh-CN': '保存中...',
    en: 'Saving...',
  },
  'welcome.templates.rename': {
    'zh-CN': '重命名',
    en: 'Rename',
  },
  'welcome.templates.publish': {
    'zh-CN': '发布',
    en: 'Publish',
  },
  'welcome.templates.publishing': {
    'zh-CN': '发布中...',
    en: 'Publishing...',
  },
  'welcome.templates.deleting': {
    'zh-CN': '删除中...',
    en: 'Deleting...',
  },
  'welcome.templates.statusPublished': {
    'zh-CN': '已发布',
    en: 'Published',
  },
  'welcome.templates.statusHidden': {
    'zh-CN': '已隐藏',
    en: 'Hidden',
  },
  'welcome.templates.statusDraft': {
    'zh-CN': '草稿',
    en: 'Draft',
  },
  'welcome.templates.nameRequired': {
    'zh-CN': '模板名称不能为空',
    en: 'Template name is required',
  },
  'welcome.templates.updateSuccess': {
    'zh-CN': '已更新模板「{title}」',
    en: 'Updated template "{title}"',
  },
  'welcome.templates.updateFailure': {
    'zh-CN': '更新模板失败',
    en: 'Failed to update template',
  },
  'welcome.templates.categoryRequired': {
    'zh-CN': '发布前请先填写分类',
    en: 'Choose a category before publishing',
  },
  'welcome.templates.publishSuccess': {
    'zh-CN': '已发布模板「{title}」',
    en: 'Published template "{title}"',
  },
  'welcome.templates.publishFailure': {
    'zh-CN': '发布模板失败',
    en: 'Failed to publish template',
  },
  'welcome.templates.deleteConfirm': {
    'zh-CN': '确定删除模板「{title}」吗？',
    en: 'Delete template "{title}"?',
  },
  'welcome.templates.deleteSuccess': {
    'zh-CN': '已删除模板「{title}」',
    en: 'Deleted template "{title}"',
  },
  'welcome.templates.deleteFailure': {
    'zh-CN': '删除模板失败',
    en: 'Failed to delete template',
  },
  'nux.title': {
    'zh-CN': '选择你的工作区布局',
    en: 'Choose your workspace layout',
  },
  'nux.description': {
    'zh-CN': '之后随时都可以在设置中修改',
    en: 'You can change this later in Settings',
  },
  'nux.aiDescription': {
    'zh-CN': '让 AI 协助你先开始',
    en: 'Let AI help you get started',
  },
  'nux.editorDescription': {
    'zh-CN': '直接动手写代码',
    en: 'Start by writing code directly',
  },
  'nux.customizerDescription': {
    'zh-CN': '先预览，再快速调参数',
    en: 'Preview first, then tune parameters quickly',
  },
  'nux.continue': {
    'zh-CN': '继续',
    en: 'Continue',
  },
  'newUserGuide.invitationLabel': {
    'zh-CN': '新手引导',
    en: 'Getting started',
  },
  'newUserGuide.invitationHeading': {
    'zh-CN': '快速了解完整建模流程',
    en: 'Learn the complete modeling workflow',
  },
  'newUserGuide.invitationDescription': {
    'zh-CN': '通过 5 个环节，了解从新建项目到导出模型的完整流程。',
    en: 'Follow five stages from creating a project to exporting the finished model.',
  },
  'newUserGuide.invitationFlowLabel': {
    'zh-CN': '引导流程',
    en: 'Guide workflow',
  },
  'newUserGuide.invitationDuration': {
    'zh-CN': '约 1 分钟，可随时退出',
    en: 'About 1 minute · Exit at any time',
  },
  'newUserGuide.invitationSkip': {
    'zh-CN': '暂不需要',
    en: 'Not now',
  },
  'newUserGuide.invitationStart': {
    'zh-CN': '开始引导',
    en: 'Start guide',
  },
  'newUserGuide.flowCreateProject': {
    'zh-CN': '新建项目',
    en: 'New project',
  },
  'newUserGuide.flowStartConversation': {
    'zh-CN': '发起对话',
    en: 'Start chat',
  },
  'newUserGuide.flowParameters': {
    'zh-CN': '调整参数',
    en: 'Parameters',
  },
  'newUserGuide.flowPrintCheck': {
    'zh-CN': '打印检查',
    en: 'Print check',
  },
  'newUserGuide.flowExport': {
    'zh-CN': '导出模型',
    en: 'Export model',
  },
  'newUserGuide.progress': {
    'zh-CN': '快速上手 · {current}/{total}',
    en: 'Quick start · {current}/{total}',
  },
  'newUserGuide.skip': {
    'zh-CN': '跳过引导',
    en: 'Skip guide',
  },
  'newUserGuide.back': {
    'zh-CN': '上一步',
    en: 'Back',
  },
  'newUserGuide.next': {
    'zh-CN': '下一步',
    en: 'Next',
  },
  'newUserGuide.finish': {
    'zh-CN': '完成引导',
    en: 'Finish guide',
  },
  'newUserGuide.viewGuide': {
    'zh-CN': '查看引导',
    en: 'View guide',
  },
  'newUserGuide.createProjectTitle': {
    'zh-CN': '新建第一个项目',
    en: 'Create your first project',
  },
  'newUserGuide.createProjectDescription': {
    'zh-CN': '从一个空白项目开始。项目会收纳模型源码、参数和后续对话。',
    en: 'Start with a blank project. It keeps your model source, parameters, and future conversations together.',
  },
  'newUserGuide.createProjectAction': {
    'zh-CN': '新建项目',
    en: 'Create project',
  },
  'newUserGuide.createProjectWorkspaceTitle': {
    'zh-CN': '从这里新建项目',
    en: 'Create a project from here',
  },
  'newUserGuide.createProjectWorkspaceDescription': {
    'zh-CN': '需要开始另一个模型时，点击左侧文件栏顶部的项目图标即可创建独立项目。',
    en: 'When you want to start another model, use the project icon at the top of the file sidebar to create a separate project.',
  },
  'newUserGuide.startConversationTitle': {
    'zh-CN': '描述你想制作的模型',
    en: 'Describe the model you want to make',
  },
  'newUserGuide.startConversationDescription': {
    'zh-CN': '在这里告诉 AI 用途、尺寸和约束；也可以附上参考图片，然后发送对话。',
    en: 'Tell AI the purpose, dimensions, and constraints here. You can also attach reference images before sending.',
  },
  'newUserGuide.conversationStrengthTitle': {
    'zh-CN': '选择合适的模型档位',
    en: 'Choose the right model tier',
  },
  'newUserGuide.conversationStrengthDescription': {
    'zh-CN': '在这里切换模型档位。复杂建模可以使用更高档位，简单修改则可选择更轻量的档位。',
    en: 'Change the model tier here. Use a higher tier for complex modeling or a lighter tier for simple edits.',
  },
  'newUserGuide.parameterEntryTitle': {
    'zh-CN': '找到参数入口',
    en: 'Find the parameter controls',
  },
  'newUserGuide.parameterEntryDescription': {
    'zh-CN': '点击预览区右上角的“参数”按钮，打开当前模型的可调参数面板。',
    en: 'Choose Parameters in the upper-right of the preview to open the adjustable controls for this model.',
  },
  'newUserGuide.parameterEntryAction': {
    'zh-CN': '打开参数',
    en: 'Open parameters',
  },
  'newUserGuide.parametersTitle': {
    'zh-CN': '用参数快速微调',
    en: 'Fine-tune with parameters',
  },
  'newUserGuide.parametersDescription': {
    'zh-CN': '参数面板会识别模型中的可调变量。拖动或输入数值即可精确修改尺寸并实时预览。',
    en: 'The parameter panel finds adjustable model variables. Drag or enter values to change dimensions precisely and preview the result.',
  },
  'newUserGuide.parametersEmptyTitle': {
    'zh-CN': '让当前模型支持参数调整',
    en: 'Make this model adjustable',
  },
  'newUserGuide.parametersEmptyDescription': {
    'zh-CN':
      '当前模型还没有可调参数。点击“使用 AI 优化”，我们会准备一条提示词，让 AI 在保留模型形状的同时添加尺寸、厚度等参数。',
    en: 'This model has no adjustable parameters yet. Choose “Refine with AI” and we will prepare a prompt that adds dimensions and thickness controls while preserving its shape.',
  },
  'newUserGuide.parametersEmptyAction': {
    'zh-CN': '使用 AI 添加参数',
    en: 'Add parameters with AI',
  },
  'newUserGuide.printCheckTitle': {
    'zh-CN': '导出前检查可打印性',
    en: 'Check printability before export',
  },
  'newUserGuide.printCheckDescription': {
    'zh-CN': '打开打印检查，查看模型完整性、悬垂、平台接触和尺寸等制造风险。',
    en: 'Open Print Check to review mesh integrity, overhangs, bed contact, dimensions, and other manufacturing risks.',
  },
  'newUserGuide.printCheckAction': {
    'zh-CN': '打开打印检查',
    en: 'Open print check',
  },
  'newUserGuide.printCheckContentTitle': {
    'zh-CN': '读懂打印检查结果',
    en: 'Read the print-check results',
  },
  'newUserGuide.printCheckContentDescription': {
    'zh-CN':
      '这里会汇总模型尺寸、网格完整性、悬垂和平台接触等结果。优先处理标记为风险的项目，再进行导出。',
    en: 'This panel summarizes dimensions, mesh integrity, overhangs, and bed contact. Resolve flagged risks before exporting.',
  },
  'newUserGuide.exportTitle': {
    'zh-CN': '导出可制造的模型',
    en: 'Export a fabrication-ready model',
  },
  'newUserGuide.exportDescription': {
    'zh-CN': '渲染完成后，从这里选择 STL、3MF、SVG 等格式，交给打印或切割软件。',
    en: 'After rendering, choose STL, 3MF, SVG, or another format here for printing or cutting software.',
  },
  'newUserGuide.exportAction': {
    'zh-CN': '打开导出',
    en: 'Open export',
  },
  'newUserGuide.exportConfirmTitle': {
    'zh-CN': '了解模型导出格式',
    en: 'Choose an export format',
  },
  'newUserGuide.exportConfirmDescription': {
    'zh-CN': '这里可以选择适合打印或切割软件的格式。了解后点击“下一步”，继续查看套餐与积分。',
    en: 'Choose a format here for your printing or cutting software. Select Next to continue to Plan & Credits without downloading a file.',
  },
  'newUserGuide.planCreditsTitle': {
    'zh-CN': '用套餐持续进行 AI 创作',
    en: 'Keep creating with an AI plan',
  },
  'newUserGuide.planCreditsDescription': {
    'zh-CN':
      '这里可以查看剩余积分并选择适合建模频率的套餐。购买套餐后，即可继续使用 AI 创建、修改和分析模型。',
    en: 'Review your remaining credits and choose a plan that fits your modeling rhythm. Plans provide credits for AI creation, editing, and analysis.',
  },
  'newUserGuide.planCreditsLoginTitle': {
    'zh-CN': '登录后查看套餐与积分',
    en: 'Sign in to view Plan & Credits',
  },
  'newUserGuide.planCreditsLoginDescription': {
    'zh-CN': '登录后会进入用户设置的“套餐与积分”页面，你可以查看积分并购买套餐继续创作。',
    en: 'After signing in, the guide opens Plan & Credits in User Settings so you can review credits and choose a plan.',
  },
  'newUserGuide.planCreditsLoginAction': {
    'zh-CN': '登录并查看',
    en: 'Sign in to view',
  },
  'panel.editor': {
    'zh-CN': '编辑器',
    en: 'Editor',
  },
  'panel.preview': {
    'zh-CN': '预览',
    en: 'Preview',
  },
  'panel.customizer': {
    'zh-CN': '参数面板',
    en: 'Customizer',
  },
  'panel.console': {
    'zh-CN': '控制台',
    en: 'Console',
  },
  'panel.switchType': {
    'zh-CN': '切换面板类型',
    en: 'Switch Panel Type',
  },
  'export.title': {
    'zh-CN': '导出模型',
    en: 'Export Model',
  },
  'export.format': {
    'zh-CN': '导出格式',
    en: 'Export Format',
  },
  'export.stepMode': { 'zh-CN': 'STEP 几何类型', en: 'STEP geometry' },
  'export.stepExact': {
    'zh-CN': 'CAD 实体（AP214，保留颜色）',
    en: 'CAD solid (AP214, source colors)',
  },
  'export.stepFaceted': {
    'zh-CN': '网格兼容（平面面片，保留颜色）',
    en: 'Mesh compatibility (faceted, source colors)',
  },
  'export.stepAiRepair': { 'zh-CN': '让 AI 修复 STEP 兼容性', en: 'Prepare AI repair for STEP' },
  'export.stepAiRepairNotice': {
    'zh-CN':
      '网格 STEP 可立即导出并保留颜色，但曲面为平面面片近似。也可以让 AI 修复：问题和保留模型功能的要求会填入 AI 草稿，检查后发送；修改后需重新验证和导出。',
    en: 'Mesh STEP exports immediately and keeps colors, but curved surfaces become planar facets. Or prepare an AI repair: the issue and preservation requirements go into your AI draft. Review and send it, then verify the changes and export again.',
  },
  'export.stepFacetedNotice': {
    'zh-CN': '网格 STEP 可立即导出并保留颜色，但曲面为平面面片近似。',
    en: 'Mesh STEP exports immediately and keeps colors, but curved surfaces become planar facets.',
  },
  'export.stepUseFaceted': {
    'zh-CN': '改用网格 STEP 导出（保留颜色）',
    en: 'Export mesh STEP instead (keeps colors)',
  },
  'export.stepMeshedRegions': {
    'zh-CN': '以下特征以平面面片嵌入，其余部分为精确曲面：{features}',
    en: 'Embedded as faceted regions; everything else is exact CAD geometry: {features}',
  },
  'export.stepExactNotice': {
    'zh-CN':
      '从源模型重建平面、圆柱和曲面，便于在 CAD 软件中继续编辑；不包含草图和特征历史。圆和圆柱显式设置 $fn≤12 时保留多边形截面，其他圆形图元按真实曲面导出，外形可能与多边形预览不同。文字、minkowski、非等比缩放、曲面 hull、扭转/变截面拉伸、投影等 CAD 内核无法精确重建的部分，会自动按 OpenSCAD 渲染结果以平面面片嵌入同一实体，其余部分仍为精确曲面，color() 颜色按 AP214 保留。首次导出需加载 CAD 内核，复杂模型可能需要较长时间。',
    en: 'Rebuilds planes, cylinders and curved surfaces for further CAD editing, without sketch or feature history. Circles and cylinders with explicit $fn≤12 retain polygonal sections; other round primitives use true curves, so geometry may differ from the polygon preview. Parts the CAD kernel cannot rebuild exactly (text, Minkowski, non-uniform scaling, curved hulls, twisted/tapered extrusions, projections, ...) are embedded as faceted regions from the OpenSCAD render; everything else stays exact, and color() is kept as AP214 styles. The first export loads the CAD kernel; complex models may take longer.',
  },
  'export.stepNotice': {
    'zh-CN':
      'STEP 文件由渲染网格转换而来（平面面片实体），color() 颜色按 AP214 保留：可在多数 CAD 软件中作为实体导入，但不包含参数化曲面（圆柱等按 $fn 分段近似）。',
    en: 'The STEP file is converted from the rendered mesh (faceted solid) and keeps color() as AP214 styles: most CAD tools import it as a solid body, but it contains no parametric surfaces (curves are approximated per $fn).',
  },
  'export.noPreview': {
    'zh-CN': '当前没有可导出的预览图像',
    en: 'No preview image is available to export',
  },
  'export.success': {
    'zh-CN': '导出成功',
    en: 'Exported successfully',
  },
  'export.objBundleDescription': {
    'zh-CN': 'OBJ 与 MTL 材质文件已打包到 ZIP。请解压后打开 OBJ，并保留同目录下的 MTL。',
    en: 'The OBJ and its MTL materials are packaged in a ZIP. Extract it and keep both files together.',
  },
  'export.failure': {
    'zh-CN': '导出失败',
    en: 'Export failed',
  },
  'export.exporting': {
    'zh-CN': '导出中...',
    en: 'Exporting...',
  },
  'export.action': {
    'zh-CN': '导出',
    en: 'Export',
  },
  'export.assemblyModeWarning': {
    'zh-CN': '当前模型处于装配模式，直接导出可能得到组合模型。建议切换到拆件模式后导出。',
    en: 'This model is in assembly mode, so exporting now may produce a combined model. Switch to parts mode before export for detachable parts.',
  },
  'export.switchToParts': {
    'zh-CN': '切换到拆件模式并继续',
    en: 'Switch to parts and continue',
  },
  'export.exportAssembly': {
    'zh-CN': '仍然导出装配模型',
    en: 'Export assembled model anyway',
  },
  'export.dismissModeWarning': {
    'zh-CN': '取消本次导出',
    en: 'Cancel this export',
  },
  'preview.noOutputTitle': {
    'zh-CN': '还没有可预览内容',
    en: 'Nothing to preview yet',
  },
  'preview.noOutputDescription': {
    'zh-CN': '当前文件没有生成可见几何体。',
    en: 'This file did not create visible geometry.',
  },
  'settings.addLibraryPathError': {
    'zh-CN': '添加库路径失败',
    en: 'Failed to add library path',
  },
  'appearance.layoutTitle': {
    'zh-CN': '布局',
    en: 'Layout',
  },
  'appearance.layoutDescription': {
    'zh-CN': '选择默认工作区的面板布局方式。',
    en: 'Choose the default workspace panel layout.',
  },
  'appearance.defaultLayout': {
    'zh-CN': '默认布局',
    en: 'Default Layout',
  },
  'appearance.layoutEditorFirst': {
    'zh-CN': '编辑优先',
    en: 'Editor First',
  },
  'appearance.layoutAiFirst': {
    'zh-CN': 'AI 优先',
    en: 'AI First',
  },
  'appearance.layoutCustomizerFirst': {
    'zh-CN': '参数面板优先',
    en: 'Customizer First',
  },
  'workspaceControls.layoutAria': {
    'zh-CN': '工作区布局',
    en: 'Workspace Layout',
  },
  'workspaceControls.edit': {
    'zh-CN': '编辑',
    en: 'Edit',
  },
  'workspaceControls.editTitle': {
    'zh-CN': '切换到编辑优先布局',
    en: 'Switch to the editor-first layout',
  },
  'workspaceControls.aiTitle': {
    'zh-CN': '切换到 AI 优先布局',
    en: 'Switch to the AI-first layout',
  },
  'workspaceControls.params': {
    'zh-CN': '参数',
    en: 'Params',
  },
  'workspaceControls.paramsTitle': {
    'zh-CN': '切换到参数面板优先布局',
    en: 'Switch to the customizer-first layout',
  },
  'workspaceControls.wideEditor': {
    'zh-CN': '宽编辑',
    en: 'Wide Edit',
  },
  'workspaceControls.wideEditorTitle': {
    'zh-CN': '切换到宽编辑布局',
    en: 'Switch to the wide editor layout',
  },
  'workspaceControls.widePreview': {
    'zh-CN': '宽预览',
    en: 'Wide Preview',
  },
  'workspaceControls.widePreviewTitle': {
    'zh-CN': '切换到宽预览布局',
    en: 'Switch to the wide preview layout',
  },
  'workspaceControls.minimal': {
    'zh-CN': '精简',
    en: 'Minimal',
  },
  'workspaceControls.minimalTitle': {
    'zh-CN': '切换到精简布局',
    en: 'Switch to the minimal layout',
  },
  'appearance.resetLayoutHint': {
    'zh-CN': '将当前工作区恢复为默认面板布局',
    en: 'Reset the current workspace to the default panel layout',
  },
  'appearance.resetLayout': {
    'zh-CN': '重置布局',
    en: 'Reset Layout',
  },
  'appearance.themeTitle': {
    'zh-CN': '主题',
    en: 'Theme',
  },
  'appearance.themeDescription': {
    'zh-CN': '选择整个应用的颜色主题。',
    en: 'Choose the color theme for the app.',
  },
  'appearance.languageTitle': {
    'zh-CN': '界面语言',
    en: 'Language',
  },
  'appearance.languageDescription': {
    'zh-CN': '切换应用界面的显示语言。',
    en: 'Choose the display language for the app.',
  },
  'appearance.languageChinese': {
    'zh-CN': '中文',
    en: 'Chinese',
  },
  'appearance.languageEnglish': {
    'zh-CN': 'English',
    en: 'English',
  },
  'settings.sectionAppearance': {
    'zh-CN': '外观',
    en: 'Appearance',
  },
  'settings.sectionViewer': {
    'zh-CN': '预览',
    en: 'Viewer',
  },
  'settings.sectionEditor': {
    'zh-CN': '编辑器',
    en: 'Editor',
  },
  'settings.sectionProject': {
    'zh-CN': '项目',
    en: 'Project',
  },
  'settings.sectionPrivacy': {
    'zh-CN': '隐私',
    en: 'Privacy',
  },
  'settings.sectionLibraries': {
    'zh-CN': '库路径',
    en: 'Library Paths',
  },
  'settings.sectionAi': {
    'zh-CN': 'AI',
    en: 'AI',
  },
  'settings.sectionAbout': {
    'zh-CN': '关于',
    en: 'About',
  },
  'settings.mobileChooseSection': {
    'zh-CN': '选择要调整的设置',
    en: 'Choose what to configure',
  },
  'settings.mobileBackToIndex': {
    'zh-CN': '返回设置首页',
    en: 'Back to Settings',
  },
  'settings.sectionDeveloper': {
    'zh-CN': '开发者模式',
    en: 'Developer Mode',
  },
  'settings.developerMode': {
    'zh-CN': '开发者模式',
    en: 'Developer Mode',
  },
  'settings.developerModeDescription': {
    'zh-CN': '开启仅供开发和调试使用的高级功能。此设置只保存在当前浏览器。',
    en: 'Enable advanced development and debugging features. This setting is stored only in this browser.',
  },
  'settings.debugEditorDescription': {
    'zh-CN': '在 AI 对话顶部显示编辑器按钮。',
    en: 'Show an editor button above the AI conversation.',
  },
  'settings.debugOpenEditor': {
    'zh-CN': '打开编辑器',
    en: 'Open Editor',
  },
  'settings.showFailedToolCalls': {
    'zh-CN': '显示失败的工具调用',
    en: 'Show Failed Tool Calls',
  },
  'settings.showFailedToolCallsDescription': {
    'zh-CN': '在 AI 对话中显示默认隐藏的失败工具调用及错误详情。',
    en: 'Show failed tool calls and their error details, which are hidden by default in AI conversations.',
  },
  'settings.hideToolResults': {
    'zh-CN': '隐藏工具返回结果',
    en: 'Hide tool return results',
  },
  'settings.copyConversationContext': {
    'zh-CN': '复制对话上下文 JSON',
    en: 'Copy Conversation Context JSON',
  },
  'settings.showTurnTokenUsage': {
    'zh-CN': '显示每轮 Token 用量',
    en: 'Show Turn Token Usage',
  },
  'settings.showTurnTokenUsageDescription': {
    'zh-CN':
      '在每轮 AI 最终回复下方显示本轮消耗的输入、输出、缓存和推理 Token，按模型上报的用量统计；未上报的步骤会单独标注，Web 搜索的独立请求不计入。默认关闭。',
    en: "Show the input, output, cached and reasoning tokens a turn spent under its final AI reply, as reported by the model. Steps without reported usage are marked; Web search's separate requests are not included. Off by default.",
  },
  'settings.copyConversationContextDescription': {
    'zh-CN':
      '在 AI 对话顶部显示复制按钮，导出本地消息、工具调用和流式状态。省略图片数据并脱敏常见凭据；分享前请检查项目内容。默认关闭。',
    en: 'Show a button above AI chat to export local messages, tool calls and stream state. Image data and common credentials are omitted; review project content before sharing. Off by default.',
  },
  'settings.hideToolResultsDescription': {
    'zh-CN': '展开 AI 工具卡片时隐藏原始返回内容，减少对话噪音。默认开启。',
    en: 'Hide raw tool output when AI tool cards are expanded to keep the conversation focused. Enabled by default.',
  },
  'settings.clearBrowserData': {
    'zh-CN': '清除浏览器数据',
    en: 'Clear Browser Data',
  },
  'settings.clearBrowserDataDescription': {
    'zh-CN': '清除本地项目恢复副本、对话、设置、登录状态、图片和资源缓存。云端数据不受影响。',
    en: 'Clear local project recovery data, conversations, settings, sign-in state, images, and resource caches. Cloud data is not affected.',
  },
  'settings.clearBrowserDataAction': {
    'zh-CN': '清除并刷新',
    en: 'Clear and Reload',
  },
  'settings.clearingBrowserData': {
    'zh-CN': '正在清除…',
    en: 'Clearing…',
  },
  'settings.clearBrowserDataConfirmTitle': {
    'zh-CN': '清除浏览器数据？',
    en: 'Clear browser data?',
  },
  'settings.clearBrowserDataConfirm': {
    'zh-CN':
      '这会删除当前浏览器中的本地项目恢复副本、对话、设置、登录状态和缓存，然后刷新页面。云端项目和云端对话不会被删除。此操作无法撤销。',
    en: 'This deletes local project recovery data, conversations, settings, sign-in state, and caches from this browser, then reloads the page. Cloud projects and conversations are not deleted. This cannot be undone.',
  },
  'settings.clearBrowserDataError': {
    'zh-CN': '浏览器数据清除失败，请重试。',
    en: 'Failed to clear browser data. Please try again.',
  },
  'settings.aboutFrontendGitSha': {
    'zh-CN': '前端 Git SHA',
    en: 'Frontend Git SHA',
  },
  'settings.aboutUid': {
    'zh-CN': '用户 UID',
    en: 'User UID',
  },
  'settings.aboutDid': {
    'zh-CN': '设备 DID',
    en: 'Device DID',
  },
  'settings.aboutUidSignedOut': {
    'zh-CN': '未登录',
    en: 'Signed out',
  },
  'settings.aboutBackendGitSha': {
    'zh-CN': '后端 Git SHA',
    en: 'Backend Git SHA',
  },
  'settings.aboutShaLoading': {
    'zh-CN': '读取中…',
    en: 'Loading…',
  },
  'settings.aboutShaUnavailable': {
    'zh-CN': '不可用',
    en: 'Unavailable',
  },
  'project.defaultDirectoryTitle': {
    'zh-CN': '默认项目目录',
    en: 'Default Project Directory',
  },
  'project.defaultDirectoryDescription': {
    'zh-CN': '新项目会创建在这个目录下，每个项目会使用独立子目录。',
    en: 'New projects are created in this directory, each using its own subfolder.',
  },
  'project.measurementTitle': {
    'zh-CN': '测量',
    en: 'Measurement',
  },
  'project.measurementDescription': {
    'zh-CN': '配置所有预览视图中的测量显示方式。',
    en: 'Configure measurement display across all preview surfaces.',
  },
  'project.measurementUnit': {
    'zh-CN': '测量单位',
    en: 'Measurement Unit',
  },
  'project.measurementUnitMm': {
    'zh-CN': 'mm（毫米）',
    en: 'mm (millimeters)',
  },
  'project.measurementUnitCm': {
    'zh-CN': 'cm（厘米）',
    en: 'cm (centimeters)',
  },
  'project.measurementUnitIn': {
    'zh-CN': 'in（英寸）',
    en: 'in (inches)',
  },
  'project.measurementUnitUnits': {
    'zh-CN': 'units（无量纲）',
    en: 'units (unitless)',
  },
  'viewer.3dTitle': {
    'zh-CN': '3D 预览',
    en: '3D Preview',
  },
  'viewer.3dDescription': {
    'zh-CN': '配置 3D 预览使用的参考叠加层和标签。',
    en: 'Configure reference overlays and labels used in the 3D preview.',
  },
  'viewer.renderBackendLabel': {
    'zh-CN': '3D 渲染引擎',
    en: '3D Rendering Engine',
  },
  'viewer.renderBackendDescription': {
    'zh-CN': '自动模式优先使用 WebGPU，不可用时使用 WebGL 2。',
    en: 'Auto prefers WebGPU and falls back to WebGL 2 when unavailable.',
  },
  'viewer.renderBackendLocked': {
    'zh-CN': '检测到硬件加速后可选择渲染引擎。',
    en: 'Engine selection is available after hardware acceleration is detected.',
  },
  'viewer.renderThreadsLabel': {
    'zh-CN': '模型计算线程',
    en: 'Model compute threads',
  },
  'viewer.renderThreadsDescription': {
    'zh-CN': '控制 Web 端 OpenSCAD/WASM 单次模型计算使用的线程数。',
    en: 'Controls the threads used by one OpenSCAD/WASM model computation in the Web app.',
  },
  'viewer.renderThreadsLocked': {
    'zh-CN': '当前多线程 WASM 运行时尚未验证，暂不可用。',
    en: 'The threaded WASM runtime has not been verified yet.',
  },
  'viewer.renderThreadsValue': {
    'zh-CN': '{count} 个线程',
    en: '{count} threads',
  },
  'viewer.hardwareAccelerationLabel': {
    'zh-CN': '硬件加速',
    en: 'Hardware acceleration',
  },
  'viewer.hardwareAccelerationDetected': {
    'zh-CN': '已检测到硬件加速',
    en: 'Hardware acceleration detected',
  },
  'viewer.hardwareAccelerationNotDetected': {
    'zh-CN': '未检测到硬件加速，请在浏览器设置中开启后重新检测。',
    en: 'No hardware acceleration detected. Enable it in browser settings, then check again.',
  },
  'viewer.renderBackendAuto': {
    'zh-CN': '自动',
    en: 'Auto',
  },
  'viewer.renderBackendWebgl': {
    'zh-CN': 'WebGL 2',
    en: 'WebGL 2',
  },
  'viewer.renderBackendWebgpu': {
    'zh-CN': 'WebGPU',
    en: 'WebGPU',
  },
  'viewer.hardwareAccelerationHelp': {
    'zh-CN': '开启指引',
    en: 'Setup guide',
  },
  'viewer.hardwareAccelerationCheck': {
    'zh-CN': '重新检测',
    en: 'Check again',
  },
  'viewer.hardwareAccelerationChecking': {
    'zh-CN': '检查中…',
    en: 'Checking…',
  },
  'viewer.hardwareAccelerationUnknown': {
    'zh-CN': '无法确认硬件加速状态，请检查浏览器设置后重新检测。',
    en: 'Unable to confirm hardware acceleration. Check browser settings, then try again.',
  },
  'viewer.showAxesLabel': {
    'zh-CN': '显示坐标轴',
    en: 'Show Axes',
  },
  'viewer.showAxesDescription': {
    'zh-CN': '在 3D 预览中显示 X、Y、Z 参考坐标轴',
    en: 'Show X, Y, and Z reference axes in the 3D preview.',
  },
  'viewer.showAxisLabelsLabel': {
    'zh-CN': '显示坐标轴标签',
    en: 'Show Axis Labels',
  },
  'viewer.showAxisLabelsDescription': {
    'zh-CN': '在坐标轴上显示刻度数值与 X / Y / Z 标签',
    en: 'Show scale values and X / Y / Z labels on the axes.',
  },
  'viewer.show3DGridLabel': {
    'zh-CN': '显示 3D 网格',
    en: 'Show 3D Grid',
  },
  'viewer.show3DGridDescription': {
    'zh-CN': '在 3D 预览中显示地面参考网格。',
    en: 'Show the ground reference grid in the 3D preview.',
  },
  'viewer.showShadowsLabel': {
    'zh-CN': '显示阴影',
    en: 'Show Shadows',
  },
  'viewer.showShadowsDescription': {
    'zh-CN': '在 3D 预览中启用接触阴影。',
    en: 'Enable contact shadows in the 3D preview.',
  },
  'viewer.showModelColorsLabel': {
    'zh-CN': '显示模型颜色',
    en: 'Show Model Colors',
  },
  'viewer.showModelColorsDescription': {
    'zh-CN':
      '在 3D 预览中使用 OpenSCAD 的 color() 和透明度设置。关闭后会统一使用主题预览材质颜色。',
    en: 'Use OpenSCAD color() and opacity settings in the 3D preview. When disabled, the preview uses the theme material color.',
  },
  'viewer.showViewcubeLabel': {
    'zh-CN': '显示视角方块',
    en: 'Show Viewcube',
  },
  'viewer.showViewcubeDescription': {
    'zh-CN': '在 3D 预览左下角显示视角方块。',
    en: 'Show the viewcube in the lower-left corner of the 3D preview.',
  },
  'viewer.measurementSnapEnabledLabel': {
    'zh-CN': '3D 测量吸附',
    en: '3D Measurement Snap',
  },
  'viewer.measurementSnapEnabledDescription': {
    'zh-CN': '测量时吸附到附近的顶点和边中点。',
    en: 'Snap measurements to nearby vertices and edge midpoints.',
  },
  'viewer.showSelectionInfoLabel': {
    'zh-CN': '显示检查 HUD',
    en: 'Show Inspection HUD',
  },
  'viewer.showSelectionInfoDescription': {
    'zh-CN': '检查 3D 几何体时显示拾取点、边界和工具状态。',
    en: 'Show picked points, bounds, and tool status while inspecting 3D geometry.',
  },
  'viewer.2dTitle': {
    'zh-CN': '2D 预览',
    en: '2D Preview',
  },
  'viewer.2dDescription': {
    'zh-CN': '配置 SVG 预览使用的叠加层和交互辅助。',
    en: 'Configure overlays and interaction aids used in the SVG preview.',
  },
  'viewer.show2DGridLabel': {
    'zh-CN': '显示 2D 网格',
    en: 'Show 2D Grid',
  },
  'viewer.show2DGridDescription': {
    'zh-CN': '在 SVG 预览中显示自适应网格，便于排布和测量。',
    en: 'Show an adaptive grid in the SVG preview for layout and measurement.',
  },
  'viewer.show2DAxesLabel': {
    'zh-CN': '显示 2D 坐标轴',
    en: 'Show 2D Axes',
  },
  'viewer.show2DAxesDescription': {
    'zh-CN': '显示穿过原点的水平和垂直参考轴。',
    en: 'Show horizontal and vertical reference axes through the origin.',
  },
  'viewer.show2DOriginLabel': {
    'zh-CN': '显示原点标记',
    en: 'Show Origin Marker',
  },
  'viewer.show2DOriginDescription': {
    'zh-CN': '在 SVG 原点位置显示高亮标记。',
    en: 'Show a highlighted marker at the SVG origin.',
  },
  'viewer.show2DBoundsLabel': {
    'zh-CN': '显示图形边界',
    en: 'Show Drawing Bounds',
  },
  'viewer.show2DBoundsDescription': {
    'zh-CN': '显示图形范围边界以及宽高标注。',
    en: 'Show drawing bounds together with width and height annotations.',
  },
  'viewer.show2DCursorCoordsLabel': {
    'zh-CN': '显示光标坐标',
    en: 'Show Cursor Coordinates',
  },
  'viewer.show2DCursorCoordsDescription': {
    'zh-CN': '显示当前指针位置对应的 SVG 坐标。',
    en: 'Show the SVG coordinates under the current pointer position.',
  },
  'viewer.enable2DGridSnapLabel': {
    'zh-CN': '测量吸附到网格',
    en: 'Snap Measurements to Grid',
  },
  'viewer.enable2DGridSnapDescription': {
    'zh-CN': '测量点靠近时吸附到原点、边界角点和网格。',
    en: 'Snap measurement points to the origin, bound corners, and grid when nearby.',
  },
  'editor.formatOnSaveLabel': {
    'zh-CN': '保存时格式化',
    en: 'Format on Save',
  },
  'editor.formatOnSaveDescription': {
    'zh-CN': '保存文件时自动格式化 OpenSCAD 代码',
    en: 'Automatically format OpenSCAD code when saving files.',
  },
  'editor.indentSize': {
    'zh-CN': '缩进大小',
    en: 'Indent Size',
  },
  'editor.indent2': {
    'zh-CN': '2 个空格',
    en: '2 spaces',
  },
  'editor.indent4': {
    'zh-CN': '4 个空格',
    en: '4 spaces',
  },
  'editor.indent8': {
    'zh-CN': '8 个空格',
    en: '8 spaces',
  },
  'editor.useTabsLabel': {
    'zh-CN': '使用 Tab',
    en: 'Use Tab',
  },
  'editor.useTabsDescription': {
    'zh-CN': '使用 Tab 字符而不是空格进行缩进',
    en: 'Indent with tab characters instead of spaces.',
  },
  'editor.autoRenderOnIdleLabel': {
    'zh-CN': '空闲时自动渲染',
    en: 'Auto-render on Idle',
  },
  'editor.autoRenderOnIdleDescription': {
    'zh-CN': '停止输入后自动刷新预览',
    en: 'Automatically refresh the preview after typing stops.',
  },
  'editor.autoRenderDelay': {
    'zh-CN': '渲染延迟',
    en: 'Render Delay',
  },
  'editor.autoRenderDelay300': {
    'zh-CN': '300ms（快）',
    en: '300ms (fast)',
  },
  'editor.autoRenderDelay500': {
    'zh-CN': '500ms（默认）',
    en: '500ms (default)',
  },
  'editor.autoRenderDelay1000': {
    'zh-CN': '1 秒',
    en: '1 second',
  },
  'editor.autoRenderDelay2000': {
    'zh-CN': '2 秒',
    en: '2 seconds',
  },
  'editor.vimModeLabel': {
    'zh-CN': '启用 Vim 模式',
    en: 'Enable Vim Mode',
  },
  'editor.vimModeDescription': {
    'zh-CN': '在编辑器中启用 Vim 键位和模式化编辑',
    en: 'Enable Vim keybindings and modal editing in the editor.',
  },
  'editor.vimConfigTitle': {
    'zh-CN': 'Vim 配置',
    en: 'Vim Config',
  },
  'editor.vimConfigDescription': {
    'zh-CN': '使用 Vim 风格命令自定义按键映射。以 # 开头的行为注释。',
    en: 'Customize key mappings with Vim-style commands. Lines starting with # are comments.',
  },
  'editor.vimSupportedPrefix': {
    'zh-CN': '支持：',
    en: 'Supported:',
  },
  'editor.vimExamplePrefix': {
    'zh-CN': '示例：',
    en: 'Example:',
  },
  'privacy.analyticsTitle': {
    'zh-CN': '共享匿名产品使用分析',
    en: 'Share anonymous product usage analytics',
  },
  'privacy.analyticsDescription': {
    'zh-CN': '匿名使用路径能帮助我们理解产品的实际使用情况。会话录制始终保持关闭。',
    en: 'Anonymous usage flows help us understand how the product is actually used. Session recording always stays off.',
  },
  'privacy.whatWeCollectTitle': {
    'zh-CN': '我们收集什么',
    en: 'What we collect',
  },
  'privacy.whatWeCollectDescription': {
    'zh-CN':
      'InnoCAD Studio 会使用持续存在的设备标识（DID）了解长期使用路径。登录用户使用 AI 时，请求和模型响应的文本内容会经过敏感字段与二进制附件脱敏、限长后保存，用于早期产品分析和服务质量改进。',
    en: 'InnoCAD Studio uses a persistent device identifier (DID) to understand long-term usage flows. When a signed-in user uses AI, text from requests and model responses is stored with sensitive fields and binary attachments redacted and with a per-request size limit for early product analysis and service quality improvements.',
  },
  'privacy.whatWeDoNotCollectTitle': {
    'zh-CN': '不会收集什么',
    en: 'What we do not collect',
  },
  'privacy.whatWeDoNotCollectDescription': {
    'zh-CN':
      '不会保存 API 密钥、鉴权令牌或图片等二进制附件。AI 工具事件仍仅记录名称、状态和耗时，不单独采集工具参数与返回值。',
    en: 'API keys, authentication tokens, and binary attachments such as images are not stored. AI tool events still record only names, status, and duration; tool arguments and results are not collected separately.',
  },
  'privacy.disabledTitle': {
    'zh-CN': '关闭后会怎样',
    en: 'What happens when disabled',
  },
  'privacy.disabledDescription': {
    'zh-CN':
      '关闭后会停止当前设备或浏览器上的后续交互分析事件，但不会删除此前已收集的数据。登录用户的 AI 请求/响应内容以及计费所需的 Token、模型和耗时仍作为服务记录保存。',
    en: 'Turning this off stops future interaction analytics events on this device or browser, but does not delete previously collected data. AI request/response content for signed-in users plus token, model, and timing data required for billing remain stored as service records.',
  },
  'privacy.scopeTitle': {
    'zh-CN': '生效范围',
    en: 'Scope',
  },
  'privacy.scopeDescription': {
    'zh-CN':
      '该偏好保存在本地，不会在设备或账号之间同步。Web 端按浏览器或配置文件生效，桌面端按当前安装实例和 WebView 存储生效。',
    en: 'This preference is stored locally and does not sync across devices or accounts. On the web it applies per browser or profile; on desktop it applies per install and WebView storage.',
  },
  'fileTree.files': {
    'zh-CN': '文件',
    en: 'Files',
  },
  'fileTree.show': {
    'zh-CN': '显示文件树',
    en: 'Show File Tree',
  },
  'fileTree.hide': {
    'zh-CN': '隐藏文件树',
    en: 'Hide File Tree',
  },
  'fileTree.newFile': {
    'zh-CN': '新建文件',
    en: 'New File',
  },
  'fileTree.newFolder': {
    'zh-CN': '新建文件夹',
    en: 'New Folder',
  },
  'fileTree.renderTarget': {
    'zh-CN': '渲染目标',
    en: 'Render Target',
  },
  'fileTree.previewTarget': {
    'zh-CN': '预览目标',
    en: 'Preview Target',
  },
  'fileTree.unsavedChanges': {
    'zh-CN': '未保存的更改',
    en: 'Unsaved Changes',
  },
  'fileTree.thumbnailGenerated': {
    'zh-CN': '已生成',
    en: 'Generated',
  },
  'fileTree.thumbnailPending': {
    'zh-CN': '待生成',
    en: 'Pending',
  },
  'fileTree.thumbnailGenerating': {
    'zh-CN': '正在生成缩略图',
    en: 'Generating thumbnail',
  },
  'fileTree.thumbnailRendering': {
    'zh-CN': '正在渲染',
    en: 'Rendering',
  },
  'fileTree.currentModel': {
    'zh-CN': '当前模型',
    en: 'Current model',
  },
  'dialog.confirmTitle': {
    'zh-CN': '确认',
    en: 'Confirm',
  },
  'dialog.discardChangesTitle': {
    'zh-CN': '放弃更改',
    en: 'Discard Changes',
  },
  'dialog.discardChangesConfirm': {
    'zh-CN': '确定要放弃你的更改吗？',
    en: 'Are you sure you want to discard your changes?',
  },
  'dialog.saveChangesFile': {
    'zh-CN': '要保存对 {name} 的更改吗？',
    en: 'Save changes to {name}?',
  },
  'dialog.saveChangesGeneric': {
    'zh-CN': '要保存你所做的更改吗？',
    en: 'Do you want to save the changes you made?',
  },
  'dialog.deleteFileTitle': {
    'zh-CN': '删除文件',
    en: 'Delete File',
  },
  'dialog.deleteFileConfirm': {
    'zh-CN': '确定要删除“{name}”吗？',
    en: 'Are you sure you want to delete "{name}"?',
  },
  'dialog.deleteFolderTitle': {
    'zh-CN': '删除文件夹',
    en: 'Delete Folder',
  },
  'dialog.deleteFolderWithFile': {
    'zh-CN': '确定删除“{name}”及其中 1 个文件吗？',
    en: 'Delete "{name}" and its 1 file?',
  },
  'dialog.deleteFolderWithFiles': {
    'zh-CN': '确定删除“{name}”及其中 {count} 个文件吗？',
    en: 'Delete "{name}" and its {count} files?',
  },
  'dialog.deleteEmptyFolder': {
    'zh-CN': '确定删除空文件夹“{name}”吗？',
    en: 'Delete empty folder "{name}"?',
  },
  'dialog.deleteConversationTitle': {
    'zh-CN': '删除对话',
    en: 'Delete Conversation',
  },
  'dialog.deleteConversationConfirm': {
    'zh-CN': '确定要删除这个对话吗？',
    en: 'Delete this conversation?',
  },
  'fileTree.setRenderTarget': {
    'zh-CN': '设为渲染目标',
    en: 'Set as Render Target',
  },
  'fileTree.addPreviewTarget': {
    'zh-CN': '添加到预览',
    en: 'Add to Preview',
  },
  'fileTree.removePreviewTarget': {
    'zh-CN': '从预览移除',
    en: 'Remove from Preview',
  },
  'fileTree.rename': {
    'zh-CN': '重命名',
    en: 'Rename',
  },
  'fileTree.copyPath': {
    'zh-CN': '复制路径',
    en: 'Copy Path',
  },
  'fileTree.copyAbsolutePath': {
    'zh-CN': '复制绝对路径',
    en: 'Copy Absolute Path',
  },
  'userMenu.logoutSuccess': {
    'zh-CN': '已退出登录',
    en: 'Signed out',
  },
  'userMenu.defaultUser': {
    'zh-CN': '用户 {id}',
    en: 'User {id}',
  },
  'userMenu.accountSettings': {
    'zh-CN': '用户设置',
    en: 'User Settings',
  },
  'userMenu.logout': {
    'zh-CN': '退出登录',
    en: 'Log Out',
  },
  'account.eyebrow': {
    'zh-CN': 'Account & Credits',
    en: 'Account & Credits',
  },
  'account.title': {
    'zh-CN': '用户设置',
    en: 'User Settings',
  },
  'account.back': {
    'zh-CN': '返回用户设置',
    en: 'Back to User Settings',
  },
  'account.changeAvatar': {
    'zh-CN': '修改头像',
    en: 'Change avatar',
  },
  'account.avatarUploadFailed': {
    'zh-CN': '头像上传失败',
    en: 'Failed to upload avatar',
  },
  'account.navigation': {
    'zh-CN': '用户设置导航',
    en: 'User settings navigation',
  },
  'account.overview': {
    'zh-CN': '账户概览',
    en: 'Account Overview',
  },
  'account.overviewEyebrow': {
    'zh-CN': '账户状态',
    en: 'Account status',
  },
  'account.planAndCredits': {
    'zh-CN': '套餐与积分',
    en: 'Plan & Credits',
  },
  'account.planPageEyebrow': {
    'zh-CN': '套餐目录',
    en: 'Plan catalog',
  },
  'account.planPageIntro': {
    'zh-CN': '选择适合建模频率的套餐。每个周期的积分可用于 InnoCAD AI 建模、修改和分析。',
    en: 'Choose a plan for your modeling rhythm. Credits cover InnoCAD AI creation, editing, and analysis each cycle.',
  },
  'account.planCreditsExpire': {
    'zh-CN': '其中 {credits} 积分将于 {date} 到期',
    en: '{credits} credits expire on {date}',
  },
  'account.planCatalogTitle': {
    'zh-CN': '选择套餐',
    en: 'Choose your plan',
  },
  'account.planInvoiceTip': {
    'zh-CN': '如需开发票，请进群联系客服再订阅',
    en: 'For invoices, please contact support in the group before subscribing',
  },
  'account.planCatalogEmpty': {
    'zh-CN': '目前没有可用套餐，请稍后再试。',
    en: 'No plans are currently available. Please try again later.',
  },
  'account.planLoadError': {
    'zh-CN': '无法加载套餐目录',
    en: 'Could not load the plan catalog',
  },
  'account.planCurrentBadge': {
    'zh-CN': '当前套餐',
    en: 'Current plan',
  },
  'account.planCurrentAction': {
    'zh-CN': '正在使用',
    en: 'Your current plan',
  },
  'account.planChooseAction': {
    'zh-CN': '获取 {plan}',
    en: 'Get {plan}',
  },
  'account.planRedeemAction': {
    'zh-CN': '使用卡密激活',
    en: 'Activate with a card',
  },
  'account.planDefaultDescription': {
    'zh-CN': '为持续的精确建模和 AI 辅助工作提供周期积分。',
    en: 'Cycle credits for precise modeling and AI-assisted work.',
  },
  'account.planMonthlyBenefit': {
    'zh-CN': '每个套餐周期发放 {credits} 积分',
    en: '{credits} credits granted each plan cycle',
  },
  'account.planExpiryBenefit': {
    'zh-CN': '新周期自动续接，未用积分在周期结束时到期',
    en: 'Renewals queue automatically; unused credits expire at cycle end',
  },
  'account.preferences': {
    'zh-CN': '偏好设置',
    en: 'Preferences',
  },
  'account.close': {
    'zh-CN': '关闭用户设置',
    en: 'Close user settings',
  },
  'account.refresh': {
    'zh-CN': '刷新账户数据',
    en: 'Refresh account data',
  },
  'account.dataAsOf': {
    'zh-CN': '数据截至 {date}',
    en: 'Data as of {date}',
  },
  'account.loadingAccount': {
    'zh-CN': '正在加载用户信息',
    en: 'Loading user information',
  },
  'account.identity': {
    'zh-CN': '用户信息',
    en: 'User Information',
  },
  'account.userId': {
    'zh-CN': '用户 ID',
    en: 'User ID',
  },
  'account.email': {
    'zh-CN': '邮箱',
    en: 'Email',
  },
  'account.phone': {
    'zh-CN': '手机号',
    en: 'Phone',
  },
  'account.emailIdentityTitle': {
    'zh-CN': '邮箱',
    en: 'Email address',
  },
  'account.emailIdentityDescription': {
    'zh-CN': '绑定邮箱后，可在 SSO 中使用邮箱登录和找回密码。',
    en: 'Bind an email address to use email sign-in and password recovery in SSO.',
  },
  'account.emailCurrent': {
    'zh-CN': '当前邮箱',
    en: 'Current email',
  },
  'account.emailBind': {
    'zh-CN': '绑定邮箱',
    en: 'Bind email',
  },
  'account.emailReplace': {
    'zh-CN': '更换邮箱',
    en: 'Replace email',
  },
  'account.emailInput': {
    'zh-CN': '新邮箱',
    en: 'New email address',
  },
  'account.emailFormatHint': {
    'zh-CN': '验证码将发送到这个邮箱，有效期 10 分钟。',
    en: 'A verification code valid for 10 minutes will be sent to this address.',
  },
  'account.emailSendCode': {
    'zh-CN': '发送验证码',
    en: 'Send code',
  },
  'account.emailSendingCode': {
    'zh-CN': '正在发送…',
    en: 'Sending…',
  },
  'account.emailResendCode': {
    'zh-CN': '重新发送',
    en: 'Resend code',
  },
  'account.emailCodeSent': {
    'zh-CN': '验证码已发送，请检查邮箱。',
    en: 'Verification code sent. Check your inbox.',
  },
  'account.emailCodeInput': {
    'zh-CN': '邮箱验证码',
    en: 'Email verification code',
  },
  'account.emailConfirmBind': {
    'zh-CN': '确认绑定',
    en: 'Confirm binding',
  },
  'account.emailConfirmReplace': {
    'zh-CN': '确认更换',
    en: 'Confirm replacement',
  },
  'account.emailSaving': {
    'zh-CN': '正在保存…',
    en: 'Saving…',
  },
  'account.emailInvalid': {
    'zh-CN': '请输入有效的邮箱地址。',
    en: 'Enter a valid email address.',
  },
  'account.emailCodeRequired': {
    'zh-CN': '请先发送并填写邮箱验证码。',
    en: 'Send and enter the email verification code first.',
  },
  'account.emailActionFailed': {
    'zh-CN': '邮箱操作失败，请稍后重试。',
    en: 'The email address could not be updated. Try again later.',
  },
  'account.emailSessionRequired': {
    'zh-CN': '登录会话已失效，请重新登录后再试。',
    en: 'Your sign-in session has expired. Sign in and try again.',
  },
  'account.emailBound': {
    'zh-CN': '邮箱已绑定。',
    en: 'Email address bound.',
  },
  'account.emailReplaced': {
    'zh-CN': '邮箱已更换。',
    en: 'Email address replaced.',
  },
  'account.phoneIdentityTitle': {
    'zh-CN': '手机号',
    en: 'Phone number',
  },
  'account.phoneIdentityDescription': {
    'zh-CN': '绑定手机号后，可在 SSO 中使用手机号登录和找回密码。',
    en: 'Bind a phone number to use phone sign-in and password recovery in SSO.',
  },
  'account.phoneCurrent': {
    'zh-CN': '当前号码',
    en: 'Current number',
  },
  'account.phoneBind': {
    'zh-CN': '绑定手机号',
    en: 'Bind phone',
  },
  'account.phoneReplace': {
    'zh-CN': '更换手机号',
    en: 'Replace phone',
  },
  'account.phoneInput': {
    'zh-CN': '新手机号',
    en: 'New phone number',
  },
  'account.phoneCountryCode': {
    'zh-CN': '国家或地区代码',
    en: 'Country or region code',
  },
  'account.phoneFormatHint': {
    'zh-CN': '请先选择国家或地区代码，再输入不含区号前缀的手机号。',
    en: 'Select a country or region code, then enter the phone number without that prefix.',
  },
  'account.phoneSendCode': {
    'zh-CN': '发送验证码',
    en: 'Send code',
  },
  'account.phoneSendingCode': {
    'zh-CN': '正在发送…',
    en: 'Sending…',
  },
  'account.phoneResendCode': {
    'zh-CN': '重新发送',
    en: 'Resend code',
  },
  'account.phoneCodeSent': {
    'zh-CN': '验证码已发送，有效期 10 分钟。',
    en: 'Verification code sent. It is valid for 10 minutes.',
  },
  'account.phoneCodeInput': {
    'zh-CN': '短信验证码',
    en: 'SMS verification code',
  },
  'account.phoneConfirmBind': {
    'zh-CN': '确认绑定',
    en: 'Confirm binding',
  },
  'account.phoneConfirmReplace': {
    'zh-CN': '确认更换',
    en: 'Confirm replacement',
  },
  'account.phoneSaving': {
    'zh-CN': '正在保存…',
    en: 'Saving…',
  },
  'account.phoneInvalid': {
    'zh-CN': '手机号格式不正确，请选择国家或地区代码并输入有效号码。',
    en: 'Select a country or region code and enter a valid phone number.',
  },
  'account.phoneCodeRequired': {
    'zh-CN': '请先发送并填写短信验证码。',
    en: 'Send and enter the SMS verification code first.',
  },
  'account.phoneActionFailed': {
    'zh-CN': '手机号操作失败，请稍后重试。',
    en: 'The phone number could not be updated. Try again later.',
  },
  'account.phoneSessionRequired': {
    'zh-CN': '登录会话已失效，请重新登录后再试。',
    en: 'Your sign-in session has expired. Sign in and try again.',
  },
  'account.phoneBound': {
    'zh-CN': '手机号已绑定。',
    en: 'Phone number bound.',
  },
  'account.phoneReplaced': {
    'zh-CN': '手机号已更换。',
    en: 'Phone number replaced.',
  },
  'account.registeredAt': {
    'zh-CN': '注册时间',
    en: 'Registered',
  },
  'account.registeredShort': {
    'zh-CN': '注册',
    en: 'Joined',
  },
  'account.lastLoginAt': {
    'zh-CN': '上次登录',
    en: 'Last Login',
  },
  'account.notAvailable': {
    'zh-CN': '未记录',
    en: 'Not available',
  },
  'account.availableCredits': {
    'zh-CN': '可用积分',
    en: 'Available Credits',
  },
  'account.reservedCredits': {
    'zh-CN': '预占',
    en: 'Reserved',
  },
  'account.cycleRemaining': {
    'zh-CN': '本周期剩余',
    en: 'Cycle Remaining',
  },
  'account.creditMeta': {
    'zh-CN': '预占 {reserved} · 本周期剩余 {expiring} 将于 {date} 作废',
    en: '{reserved} reserved · {expiring} expires on {date}',
  },
  'account.currentPlan': {
    'zh-CN': '当前套餐',
    en: 'Current Plan',
  },
  'account.noPlan': {
    'zh-CN': '未激活套餐',
    en: 'No active plan',
  },
  'account.creditsPerMonth': {
    'zh-CN': '积分 / 月',
    en: 'credits / month',
  },
  'account.redeemToActivate': {
    'zh-CN': '兑换卡密后激活',
    en: 'Redeem a card to activate',
  },
  'account.planPeriod': {
    'zh-CN': '{start} 至 {end}',
    en: '{start} to {end}',
  },
  'account.noActivePlan': {
    'zh-CN': '当前没有生效中的套餐周期',
    en: 'There is no active plan period',
  },
  'account.redeemTitle': {
    'zh-CN': '兑换套餐卡密',
    en: 'Redeem Plan Card',
  },
  'account.redeemDescription': {
    'zh-CN': '新卡密会在当前和已排队周期之后续期；每周期未用积分到期作废。',
    en: 'New cards renew after queued periods. Unused credits expire at each period end.',
  },
  'account.redeemCode': {
    'zh-CN': '套餐卡密',
    en: 'Plan card code',
  },
  'account.redeemAction': {
    'zh-CN': '兑换',
    en: 'Redeem',
  },
  'account.redeeming': {
    'zh-CN': '正在兑换…',
    en: 'Redeeming…',
  },
  'account.redeemSuccess': {
    'zh-CN': '{plan} 已激活',
    en: '{plan} is now active',
  },
  'account.redeemQueued': {
    'zh-CN': '{plan} 已续期，将于 {date} 生效',
    en: '{plan} was renewed and starts on {date}',
  },
  'account.redeemError': {
    'zh-CN': '卡密兑换失败',
    en: 'Could not redeem the card',
  },
  'account.redeemErrorInvalid': {
    'zh-CN': '卡密无效或不可用',
    en: 'This card code is invalid or unavailable.',
  },
  'account.redeemErrorRateLimited': {
    'zh-CN': '兑换尝试过于频繁，请稍后再试',
    en: 'Too many redemption attempts. Try again later.',
  },
  'userMenu.availableCredits': {
    'zh-CN': '可用积分',
    en: 'Available credits',
  },
  'account.ledgerTitle': {
    'zh-CN': '积分流水',
    en: 'Credit Ledger',
  },
  'account.ledgerFilter': {
    'zh-CN': '筛选积分记录',
    en: 'Filter credit history',
  },
  'account.filterAll': {
    'zh-CN': '全部',
    en: 'All',
  },
  'account.filterUsage': {
    'zh-CN': '消耗',
    en: 'Usage',
  },
  'account.filterGrants': {
    'zh-CN': '发放',
    en: 'Grants',
  },
  'account.filterExpiration': {
    'zh-CN': '到期',
    en: 'Expirations',
  },
  'account.filterAdjustments': {
    'zh-CN': '调整',
    en: 'Adjustments',
  },
  'account.ledgerTime': {
    'zh-CN': '时间',
    en: 'Time',
  },
  'account.ledgerType': {
    'zh-CN': '类型',
    en: 'Type',
  },
  'account.ledgerEvent': {
    'zh-CN': '描述',
    en: 'Description',
  },
  'account.ledgerSource': {
    'zh-CN': '来源',
    en: 'Source',
  },
  'account.ledgerChange': {
    'zh-CN': '积分变动',
    en: 'Change',
  },
  'account.ledgerBalance': {
    'zh-CN': '余额',
    en: 'Balance',
  },
  'account.dateRange': {
    'zh-CN': '积分流水时间范围',
    en: 'Credit ledger date range',
  },
  'account.startDate': {
    'zh-CN': '开始日期',
    en: 'Start date',
  },
  'account.endDate': {
    'zh-CN': '结束日期',
    en: 'End date',
  },
  'account.openDatePicker': {
    'zh-CN': '打开日期选择器',
    en: 'Open date picker',
  },
  'account.calendarTitle': {
    'zh-CN': '选择积分流水时间范围',
    en: 'Choose credit ledger date range',
  },
  'account.calendarSelectDate': {
    'zh-CN': '选择 {date}',
    en: 'Select {date}',
  },
  'account.previousMonth': {
    'zh-CN': '上一个月',
    en: 'Previous month',
  },
  'account.nextMonth': {
    'zh-CN': '下一个月',
    en: 'Next month',
  },
  'account.quickRanges': {
    'zh-CN': '快捷时间范围',
    en: 'Quick date ranges',
  },
  'account.lastSevenDays': {
    'zh-CN': '近 7 天',
    en: 'Last 7 days',
  },
  'account.lastThirtyDays': {
    'zh-CN': '近 30 天',
    en: 'Last 30 days',
  },
  'account.currentMonth': {
    'zh-CN': '本月',
    en: 'This month',
  },
  'account.selectEndDate': {
    'zh-CN': '请选择结束日期',
    en: 'Choose an end date',
  },
  'account.ledgerAiUsage': {
    'zh-CN': 'AI 使用',
    en: 'AI usage',
  },
  'account.aiTurnUsageSingle': {
    'zh-CN': 'AI 对话轮次消耗 · 1 次请求',
    en: 'AI turn usage · 1 request',
  },
  'account.aiTurnUsageMultiple': {
    'zh-CN': 'AI 对话轮次消耗 · {count} 次请求',
    en: 'AI turn usage · {count} requests',
  },
  'account.ledgerPlanGrant': {
    'zh-CN': '套餐积分发放',
    en: 'Plan credit grant',
  },
  'account.ledgerExpiration': {
    'zh-CN': '月度积分到期',
    en: 'Monthly credit expiration',
  },
  'account.ledgerAdjustment': {
    'zh-CN': '管理员调整',
    en: 'Admin adjustment',
  },
  'account.systemSource': {
    'zh-CN': '系统',
    en: 'System',
  },
  'account.multipleTiers': {
    'zh-CN': '多个模型档位',
    en: 'Multiple model tiers',
  },
  'account.estimatedUsage': {
    'zh-CN': '估算 Token',
    en: 'Estimated tokens',
  },
  'account.providerUsage': {
    'zh-CN': '真实 Token',
    en: 'Provider tokens',
  },
  'account.loadingLedger': {
    'zh-CN': '正在加载积分记录…',
    en: 'Loading credit history…',
  },
  'account.emptyLedger': {
    'zh-CN': '当前筛选下还没有积分记录',
    en: 'No credit history matches this filter',
  },
  'account.loadError': {
    'zh-CN': '用户信息加载失败',
    en: 'Could not load account information',
  },
  'account.ledgerLoadError': {
    'zh-CN': '积分记录加载失败',
    en: 'Could not load credit history',
  },
  'account.retry': {
    'zh-CN': '重试',
    en: 'Retry',
  },
  'account.previous': {
    'zh-CN': '上一页',
    en: 'Previous',
  },
  'account.next': {
    'zh-CN': '下一页',
    en: 'Next',
  },
  'account.totalEntries': {
    'zh-CN': '共 {count} 条',
    en: '{count} entries',
  },
  'account.pageNumber': {
    'zh-CN': '第 {page} 页',
    en: 'Page {page}',
  },
  'account.pageSize': {
    'zh-CN': '每页条数',
    en: 'Items per page',
  },
  'account.itemsPerPage': {
    'zh-CN': '{count} 条/页',
    en: '{count} / page',
  },
  'share.dialogTitle': {
    'zh-CN': '分享设计',
    en: 'Share Design',
  },
  'share.buttonLabel': {
    'zh-CN': '分享',
    en: 'Share',
  },
  'share.titleLabel': {
    'zh-CN': '标题',
    en: 'Title',
  },
  'share.mode.default': {
    'zh-CN': '编辑优先',
    en: 'Editor First',
  },
  'share.mode.defaultTitle': {
    'zh-CN': '默认在完整编辑器中打开共享设计',
    en: 'Open the shared design in the full editor by default.',
  },
  'share.mode.aiFirst': {
    'zh-CN': 'AI 优先',
    en: 'AI First',
  },
  'share.mode.aiFirstTitle': {
    'zh-CN': '默认以 AI 工作区方式打开共享设计',
    en: 'Open the shared design in the AI workspace by default.',
  },
  'share.mode.customizerFirst': {
    'zh-CN': '参数面板优先',
    en: 'Customizer First',
  },
  'share.mode.customizerFirstTitle': {
    'zh-CN': '默认在参数面板中打开共享设计',
    en: 'Open the shared design in the customizer by default.',
  },
  'share.untitledDesign': {
    'zh-CN': '未命名设计',
    en: 'Untitled Design',
  },
  'share.errorTooLarge': {
    'zh-CN': '设计体积过大（最大 50KB）。',
    en: 'The design is too large (maximum 50KB).',
  },
  'share.errorRateLimited': {
    'zh-CN': '分享请求过多，请稍后再试。',
    en: 'Too many share requests. Try again later.',
  },
  'share.errorGeneric': {
    'zh-CN': '发生了一些问题，请稍后重试。',
    en: 'Something went wrong. Please try again later.',
  },
  'share.errorNetwork': {
    'zh-CN': '无法创建分享链接，请检查网络连接。',
    en: 'Unable to create a share link. Check your network connection.',
  },
  'share.copyFallback': {
    'zh-CN': '复制上方链接',
    en: 'Copy the link above',
  },
  'share.multiFileSummary': {
    'zh-CN': '正在分享 {count} 个文件（总计 {size}）',
    en: 'Sharing {count} files ({size} total)',
  },
  'share.limitMessage': {
    'zh-CN': '当前设计体积过大，暂时无法分享。请将内容缩减到 {size}。',
    en: 'This design is too large to share right now. Reduce it to {size}.',
  },
  'share.attributionLabel': {
    'zh-CN': '为这次分享标注你所二次创作的原始设计',
    en: 'Credit the original design that this share remixes',
  },
  'share.permissionsNote': {
    'zh-CN':
      '任何拿到此链接的人都可以查看该设计。对方打开的是自己的可编辑副本，不会修改你的原始内容。',
    en: 'Anyone with the link can view the design. They open their own editable copy and cannot change your original.',
  },
  'share.createLink': {
    'zh-CN': '创建分享链接',
    en: 'Create Share Link',
  },
  'share.creatingLink': {
    'zh-CN': '正在创建链接...',
    en: 'Creating Link...',
  },
  'share.defaultView': {
    'zh-CN': '默认打开视图',
    en: 'Default View',
  },
  'share.defaultViewAria': {
    'zh-CN': '默认共享设计视图',
    en: 'Default Shared Design View',
  },
  'share.linkLabel': {
    'zh-CN': '链接',
    en: 'Link',
  },
  'share.copyLink': {
    'zh-CN': '复制链接',
    en: 'Copy Link',
  },
  'share.copied': {
    'zh-CN': '已复制',
    en: 'Copied',
  },
  'share.done': {
    'zh-CN': '完成',
    en: 'Done',
  },
  'share.openingTitle': {
    'zh-CN': '正在打开共享设计...',
    en: 'Opening shared design...',
  },
  'share.openingDescription': {
    'zh-CN': '正在加载共享模型、预览和布局。',
    en: 'Loading the shared model, preview, and layout.',
  },
  'share.openErrorTitle': {
    'zh-CN': '无法打开这个共享设计',
    en: "Couldn't open this shared design",
  },
  'share.goToEditor': {
    'zh-CN': '前往编辑器',
    en: 'Go to Editor',
  },
  'share.retry': {
    'zh-CN': '重试',
    en: 'Retry',
  },
  'share.loadNotFound': {
    'zh-CN': '这个设计不存在或已被删除。',
    en: "This design doesn't exist or has been removed.",
  },
  'share.loadFailed': {
    'zh-CN': '无法加载这个设计，请检查网络连接。',
    en: "Couldn't load this design. Check your connection.",
  },
  'share.renderFailed': {
    'zh-CN': '打开共享设计时渲染失败。',
    en: 'Rendering failed while opening the shared design.',
  },
  'share.bannerTitle': {
    'zh-CN': '共享设计：“{title}”',
    en: 'Shared design: "{title}"',
  },
  'share.bannerRemixedFrom': {
    'zh-CN': '基于“{title}”二次创作',
    en: 'Remixed from "{title}"',
  },
  'share.bannerRemixedFromUnknown': {
    'zh-CN': '基于另一个共享设计二次创作',
    en: 'Remixed from another shared design',
  },
  'share.bannerEditHint': {
    'zh-CN': '你可以编辑这个副本并分享自己的二次创作。',
    en: 'You can edit this copy and share your remix.',
  },
  'share.bannerShareRemix': {
    'zh-CN': '分享你的二次创作',
    en: 'Share Your Remix',
  },
  'share.bannerDismiss': {
    'zh-CN': '关闭共享设计提示',
    en: 'Dismiss shared design banner',
  },
  'viewer3d.loading': {
    'zh-CN': '正在渲染...',
    en: 'Rendering...',
  },
  'viewer3d.fitView': {
    'zh-CN': '适应视图',
    en: 'Fit View',
  },
  'viewer3d.zoomIn': {
    'zh-CN': '放大',
    en: 'Zoom In',
  },
  'previewTools.fullscreenEnter': {
    'zh-CN': '全屏预览',
    en: 'Fullscreen Preview',
  },
  'previewTools.fullscreenExit': {
    'zh-CN': '退出全屏',
    en: 'Exit Fullscreen',
  },
  'viewer3d.zoomOut': {
    'zh-CN': '缩小',
    en: 'Zoom Out',
  },
  'viewer3d.orthographic': {
    'zh-CN': '正交投影',
    en: 'Orthographic Projection',
  },
  'viewer3d.wireframe': {
    'zh-CN': '线框模式',
    en: 'Wireframe Mode',
  },
  'viewer3d.toggleShadows': {
    'zh-CN': '切换阴影',
    en: 'Toggle Shadows',
  },
  'viewer3d.annotationPreview': {
    'zh-CN': '标注预览',
    en: 'Annotation Preview',
  },
  'viewer3d.inspector': {
    'zh-CN': '检查器',
    en: 'Inspector',
  },
  'viewer3d.point': {
    'zh-CN': '点位：',
    en: 'Point:',
  },
  'viewer3d.normal': {
    'zh-CN': '法线：',
    en: 'Normal:',
  },
  'viewer3d.dismissHint': {
    'zh-CN': '关闭操作提示',
    en: 'Dismiss Controls Hint',
  },
  'previewTools.orbit': {
    'zh-CN': '旋转视图',
    en: 'Orbit',
  },
  'previewTools.pan': {
    'zh-CN': '平移视图',
    en: 'Pan',
  },
  'previewTools.measure': {
    'zh-CN': '测量',
    en: 'Measure',
  },
  'previewTools.bounds': {
    'zh-CN': '边界',
    en: 'Bounds',
  },
  'previewTools.hideReference': {
    'zh-CN': '隐藏标尺和刻度',
    en: 'Hide axes and scale',
  },
  'previewTools.showReference': {
    'zh-CN': '显示标尺和刻度',
    en: 'Show axes and scale',
  },
  'previewTools.section': {
    'zh-CN': '剖切',
    en: 'Section',
  },
  'previewTools.annotate': {
    'zh-CN': '标注',
    en: 'Annotate',
  },
  'previewTools.parameters': {
    'zh-CN': '参数',
    en: 'Parameters',
  },
  'printCheck.title': {
    'zh-CN': '打印检查',
    en: 'Print Check',
  },
  'printCheck.close': {
    'zh-CN': '关闭打印检查',
    en: 'Close Print Check',
  },
  'printCheck.analysisTab': {
    'zh-CN': '打印分析',
    en: 'Print Analysis',
  },
  'printCheck.costTab': {
    'zh-CN': '成本计算',
    en: 'Cost Calculator',
  },
  'printCheck.environment': {
    'zh-CN': '打印环境',
    en: 'Print environment',
  },
  'printCheck.printer': {
    'zh-CN': '打印机',
    en: 'Printer',
  },
  'printCheck.nozzle': {
    'zh-CN': '喷嘴',
    en: 'Nozzle',
  },
  'printCheck.material': {
    'zh-CN': '材料',
    en: 'Material',
  },
  'printCheck.layerHeight': {
    'zh-CN': '层高',
    en: 'Layer height',
  },
  'printCheck.issueHeading': {
    'zh-CN': '我遇到的问题',
    en: 'Problem to investigate',
  },
  'printCheck.issueHelp.toggle': {
    'zh-CN': '说明问题选择',
    en: 'Explain problem selection',
  },
  'printCheck.issueHelp.title': {
    'zh-CN': '问题类型如何参与分析',
    en: 'How the selected problem affects analysis',
  },
  'printCheck.issueHelp.body': {
    'zh-CN':
      '选择具体症状后，会在通用模型检查基础上补充针对性的参数建议；“自动分析”只使用当前模型和打印环境。',
    en: 'Selecting a symptom adds targeted parameter advice to the general model checks. Auto analysis uses only the current model and print environment.',
  },
  'printCheck.issueHelp.note': {
    'zh-CN': '这里不会修改模型或切片参数，最终结果仍以切片器预览为准。',
    en: 'This does not modify the model or slicer settings. Confirm the final result in the slicer preview.',
  },
  'printCheck.issue.auto': {
    'zh-CN': '自动分析',
    en: 'Auto analysis',
  },
  'printCheck.issue.support-removal': {
    'zh-CN': '支撑难拆',
    en: 'Hard-to-remove support',
  },
  'printCheck.issue.extrusion': {
    'zh-CN': '挤出异常',
    en: 'Extrusion',
  },
  'printCheck.issue.stringing': {
    'zh-CN': '拉丝',
    en: 'Stringing',
  },
  'printCheck.issue.warping': {
    'zh-CN': '翘边',
    en: 'Warping',
  },
  'printCheck.issue.layer-split': {
    'zh-CN': '层裂',
    en: 'Layer splitting',
  },
  'printCheck.issue.bridging': {
    'zh-CN': '桥接下垂',
    en: 'Bridge sagging',
  },
  'printCheck.issue.surface': {
    'zh-CN': '表面质量',
    en: 'Surface quality',
  },
  'printCheck.issue.tolerance': {
    'zh-CN': '尺寸公差',
    en: 'Dimensional tolerance',
  },
  'printCheck.orientation': {
    'zh-CN': '打印方向',
    en: 'Print orientation',
  },
  'printCheck.showOverhang': {
    'zh-CN': '显示悬垂风险',
    en: 'Show overhang risk',
  },
  'printCheck.showMeshIssues': {
    'zh-CN': '显示坏面',
    en: 'Show bad faces',
  },
  'printCheck.restoreOrientation': {
    'zh-CN': '恢复原方向',
    en: 'Restore',
  },
  'printCheck.chooseBase': {
    'zh-CN': '选择底面',
    en: 'Choose base',
  },
  'printCheck.chooseBaseActive': {
    'zh-CN': '请点选模型面',
    en: 'Pick a face',
  },
  'printCheck.chooseBaseHint': {
    'zh-CN': '请在模型上单击要贴合打印平台的面。',
    en: 'Click the model face that should sit on the build plate.',
  },
  'printCheck.baseApplied': {
    'zh-CN': '已将所选面设为底面。',
    en: 'The selected face is now the build-plate base.',
  },
  'printCheck.overhangLegend': {
    'zh-CN': '悬垂风险',
    en: 'Overhang risk',
  },
  'printCheck.meshIssueLegend': {
    'zh-CN': '网格坏面',
    en: 'Mesh issues',
  },
  'printCheck.recommendOrientation': {
    'zh-CN': '推荐方向',
    en: 'Recommend',
  },
  'printCheck.strategy': {
    'zh-CN': '方向推荐策略',
    en: 'Orientation strategy',
  },
  'printCheck.strategy.balanced': {
    'zh-CN': '综合',
    en: 'Balanced',
  },
  'printCheck.strategy.support': {
    'zh-CN': '省支撑',
    en: 'Less support',
  },
  'printCheck.strategy.surface': {
    'zh-CN': '表面质量',
    en: 'Surface quality',
  },
  'printCheck.noModel': {
    'zh-CN': '当前没有可分析的 3D 模型',
    en: 'No 3D model to analyze',
  },
  'printCheck.noModelDescription': {
    'zh-CN': '完成一次 3D 渲染后，打印检查会直接读取当前模型。',
    en: 'Render a 3D model and Print Check will inspect it directly.',
  },
  'printCheck.score': {
    'zh-CN': '打印评分',
    en: 'Print score',
  },
  'printCheck.riskCount': {
    'zh-CN': '{count} 项风险需要处理',
    en: '{count} risks need attention',
  },
  'printCheck.allPassed': {
    'zh-CN': '基础检查已通过',
    en: 'Basic checks passed',
  },
  'printCheck.metric.size': {
    'zh-CN': '尺寸',
    en: 'Size',
  },
  'printCheck.metric.volume': {
    'zh-CN': '体积',
    en: 'Volume',
  },
  'printCheck.metric.triangles': {
    'zh-CN': '三角面',
    en: 'Triangles',
  },
  'printCheck.metric.bed': {
    'zh-CN': '底面',
    en: 'Bed contact',
  },
  'printCheck.metric.overhang': {
    'zh-CN': '悬垂',
    en: 'Overhang',
  },
  'printCheck.riskHeading': {
    'zh-CN': '风险检查',
    en: 'Risk checks',
  },
  'printCheck.meshIntegrity.title': {
    'zh-CN': '网格完整性',
    en: 'Mesh integrity',
  },
  'printCheck.meshIntegrity.closed': {
    'zh-CN': '网格闭合，未发现坏面',
    en: 'Mesh is closed; no bad faces detected',
  },
  'printCheck.meshIntegrity.issueSummary': {
    'zh-CN': '模型包含开放、非流形或异常三角面。',
    en: 'The model contains open, non-manifold, or invalid triangles.',
  },
  'printCheck.meshIntegrity.affectedFaces': {
    'zh-CN': '检测到 {count} 个受影响面',
    en: '{count} affected faces detected',
  },
  'printCheck.meshIntegrity.repairNeeded': {
    'zh-CN': '建议修复',
    en: 'Repair',
  },
  'printCheck.meshIntegrity.boundaryEdges': {
    'zh-CN': '开放边',
    en: 'Open edges',
  },
  'printCheck.meshIntegrity.nonManifoldEdges': {
    'zh-CN': '非流形边',
    en: 'Non-manifold',
  },
  'printCheck.meshIntegrity.degenerateFaces': {
    'zh-CN': '退化面',
    en: 'Degenerate',
  },
  'printCheck.meshIntegrity.duplicateFaces': {
    'zh-CN': '重复面',
    en: 'Duplicates',
  },
  'printCheck.meshIntegrity.invalidVertices': {
    'zh-CN': '非法顶点',
    en: 'Invalid vertices',
  },
  'printCheck.meshIntegrity.shells': {
    'zh-CN': '壳体数',
    en: 'Shells',
  },
  'printCheck.meshIntegrity.repairHint': {
    'zh-CN': '切片器可能尝试自动修复；打印前建议先修复模型拓扑，并用“显示坏面”定位。',
    en: 'A slicer may attempt an automatic repair. Repair the topology before printing and use Show bad faces to locate it.',
  },
  'printCheck.meshIntegrity.closedHint': {
    'zh-CN': '边连接与三角面检查已通过；多个独立闭合壳体仍可正常存在。',
    en: 'Edge connectivity and triangle checks passed; multiple separate closed shells are allowed.',
  },
  'printCheck.meshRepair.action': {
    'zh-CN': '修复网格',
    en: 'Repair mesh',
  },
  'printCheck.meshRepair.repairing': {
    'zh-CN': '正在修复网格',
    en: 'Repairing mesh',
  },
  'printCheck.meshRepair.scope': {
    'zh-CN': '处理常见坏面与简单孔洞，不会修改 SCAD 源码。',
    en: 'Fixes common bad faces and simple holes without changing SCAD source.',
  },
  'printCheck.meshRepair.sourceSafe': {
    'zh-CN': '修复仅作用于当前预览与导出网格，不会修改 SCAD 源码。',
    en: 'Repair affects only the current preview and export mesh; SCAD source is unchanged.',
  },
  'printCheck.meshRepair.complete': {
    'zh-CN': '已修复',
    en: 'Repaired',
  },
  'printCheck.meshRepair.partial': {
    'zh-CN': '部分修复',
    en: 'Partially repaired',
  },
  'printCheck.meshRepair.completeHeading': {
    'zh-CN': '网格已闭合',
    en: 'Mesh is now closed',
  },
  'printCheck.meshRepair.partialHeading': {
    'zh-CN': '已完成安全修复',
    en: 'Safe repairs completed',
  },
  'printCheck.meshRepair.summary': {
    'zh-CN': '移除 {removed} 面 · 合并 {welded} 点 · 补 {holes} 孔 · 调整 {oriented} 面',
    en: 'Removed {removed} · welded {welded} · filled {holes} holes · reoriented {oriented}',
  },
  'printCheck.meshRepair.partialHint': {
    'zh-CN': '仍有复杂开放边或非流形结构，已继续在预览中标红；建议回到建模源或专业修复工具处理。',
    en: 'Complex open or non-manifold topology remains highlighted. Fix it in the source model or a dedicated repair tool.',
  },
  'printCheck.meshRepair.undo': {
    'zh-CN': '撤销修复',
    en: 'Undo repair',
  },
  'printCheck.meshRepair.success': {
    'zh-CN': '网格修复完成，复检已通过',
    en: 'Mesh repaired and recheck passed',
  },
  'printCheck.meshRepair.partialSuccess': {
    'zh-CN': '安全修复已完成，仍有复杂问题需要处理',
    en: 'Safe repairs completed; complex issues remain',
  },
  'printCheck.meshRepair.undoSuccess': {
    'zh-CN': '已恢复原始预览网格',
    en: 'Original preview mesh restored',
  },
  'printCheck.meshRepair.error': {
    'zh-CN': '网格修复失败，原始模型未被修改。',
    en: 'Mesh repair failed. The original model was not changed.',
  },
  'printCheck.meshRepair.noImprovement': {
    'zh-CN': '自动修复未能安全改善网格，已保留原始模型。请回到建模源或使用专业修复工具。',
    en: 'Automatic repair could not safely improve the mesh. The original model was kept; fix the source or use a dedicated repair tool.',
  },
  'printCheck.meshRepair.shapeChangeBlocked': {
    'zh-CN': '检测到自动修复可能翻面或封闭较大开口，已阻止应用并保留原始模型。',
    en: 'The repair could reverse a surface or close a large opening, so it was blocked and the original model was kept.',
  },
  'printCheck.meshRepair.exportSuccess': {
    'zh-CN': '已导出修复后的 {format} 网格',
    en: 'Exported the repaired {format} mesh',
  },
  'printCheck.meshRepair.exportError': {
    'zh-CN': '无法导出修复网格，请重试。',
    en: 'Could not export the repaired mesh. Please try again.',
  },
  'printCheck.riskLabel': {
    'zh-CN': '风险',
    en: 'Risk',
  },
  'printCheck.pass': {
    'zh-CN': '通过',
    en: 'Pass',
  },
  'printCheck.risk.overhang': {
    'zh-CN': '局部悬垂',
    en: 'Local overhang',
  },
  'printCheck.risk.mesh-integrity': {
    'zh-CN': '网格完整性',
    en: 'Mesh integrity',
  },
  'printCheck.risk.bed-contact': {
    'zh-CN': '底面接触',
    en: 'Bed contact',
  },
  'printCheck.risk.build-volume': {
    'zh-CN': '超出打印空间',
    en: 'Build volume exceeded',
  },
  'printCheck.risk.thin-feature': {
    'zh-CN': '局部特征偏薄',
    en: 'Thin feature',
  },
  'printCheck.risk.tall-model': {
    'zh-CN': '模型高宽比较大',
    en: 'Tall model',
  },
  'printCheck.risk.overhangPass': {
    'zh-CN': '未发现需要重点支撑的悬垂区域。',
    en: 'No substantial support-critical overhangs detected.',
  },
  'printCheck.risk.overhangWarning': {
    'zh-CN': '部分区域悬垂角超过 45°。',
    en: 'Some downward faces exceed the 45° threshold.',
  },
  'printCheck.risk.bedContactPass': {
    'zh-CN': '模型底部接触面积充足。',
    en: 'The model has sufficient bed contact.',
  },
  'printCheck.risk.bedContactWarning': {
    'zh-CN': '底面接触偏小，可能需要裙边或调整方向。',
    en: 'Bed contact is limited; consider a brim or another orientation.',
  },
  'printCheck.risk.buildVolume': {
    'zh-CN': '当前方向超过所选打印机的成型尺寸。',
    en: 'This orientation exceeds the selected printer build volume.',
  },
  'printCheck.risk.thinFeature': {
    'zh-CN': '最小包围尺寸小于两个喷嘴直径。',
    en: 'The smallest model extent is below two nozzle diameters.',
  },
  'printCheck.risk.tallModel': {
    'zh-CN': '打印过程中可能更容易晃动或失稳。',
    en: 'The model may wobble or lose stability while printing.',
  },
  'printCheck.riskDetail.evidenceHeading': {
    'zh-CN': '检测依据',
    en: 'Detection basis',
  },
  'printCheck.riskDetail.actionHeading': {
    'zh-CN': '建议操作',
    en: 'Recommended action',
  },
  'printCheck.riskDetail.meshIntegrityEvidence': {
    'zh-CN': '拓扑检查定位到 {count} 个受影响三角面。',
    en: 'Topology checks located {count} affected triangles.',
  },
  'printCheck.riskDetail.meshIntegrityAction': {
    'zh-CN': '使用“显示坏面”定位问题，修复后重新分析。',
    en: 'Use Show bad faces to locate the issue, then reanalyze after repair.',
  },
  'printCheck.riskDetail.overhangEvidence': {
    'zh-CN': '当前悬垂面积约占模型表面积的 {ratio}%，检测角度阈值为 45°。',
    en: 'Overhangs cover about {ratio}% of the model surface, using a 45° detection threshold.',
  },
  'printCheck.riskDetail.overhangAction': {
    'zh-CN': '打开“显示悬垂风险”定位区域，再尝试推荐方向或添加关键区域支撑。',
    en: 'Turn on Show overhang risk, then try the recommended orientation or add critical-area supports.',
  },
  'printCheck.riskDetail.overhangPassAction': {
    'zh-CN': '当前无需调整；切片后仍建议确认桥接和局部支撑预览。',
    en: 'No adjustment is needed now; still confirm bridges and local supports in the slicer preview.',
  },
  'printCheck.riskDetail.bedContactEvidence': {
    'zh-CN': '当前底面接触约占模型投影面积的 {ratio}%，经验阈值为 4%。',
    en: 'Bed contact is about {ratio}% of the model footprint, against a 4% heuristic threshold.',
  },
  'printCheck.riskDetail.bedContactAction': {
    'zh-CN': '选择更平整的底面，或在切片器中添加裙边以提高附着稳定性。',
    en: 'Choose a flatter base or add a brim in the slicer to improve adhesion.',
  },
  'printCheck.riskDetail.bedContactPassAction': {
    'zh-CN': '接触面积充足；打印前继续确认首层速度和热床温度。',
    en: 'Contact is sufficient; confirm first-layer speed and bed temperature before printing.',
  },
  'printCheck.riskDetail.buildVolumeEvidence': {
    'zh-CN': '当前模型尺寸为 {model}，所选打印机空间为 {printer}。',
    en: 'The model is {model}; the selected printer volume is {printer}.',
  },
  'printCheck.riskDetail.buildVolumeAction': {
    'zh-CN': '尝试推荐方向、缩放或拆分模型，或者改用成型空间更大的打印机。',
    en: 'Try the recommended orientation, scale or split the model, or choose a larger printer.',
  },
  'printCheck.riskDetail.thinFeatureEvidence': {
    'zh-CN': '检测到约 {size} mm 的最小包围尺寸，当前双喷嘴直径阈值为 {limit} mm。',
    en: 'The smallest model extent is about {size} mm; twice the current nozzle diameter is {limit} mm.',
  },
  'printCheck.riskDetail.thinFeatureAction': {
    'zh-CN': '适当加厚薄弱区域，或改用更小喷嘴并在切片器中检查薄壁预览。',
    en: 'Thicken weak areas or use a smaller nozzle and inspect thin-wall output in the slicer.',
  },
  'printCheck.riskDetail.tallModelEvidence': {
    'zh-CN': '模型高度与最小底面跨度之比约为 {ratio}，超过 4 时会提示稳定性风险。',
    en: 'The height-to-minimum-footprint ratio is about {ratio}; values above 4 trigger a stability warning.',
  },
  'printCheck.riskDetail.tallModelAction': {
    'zh-CN': '调整打印方向、增加裙边或降低打印速度，减少高层晃动。',
    en: 'Change orientation, add a brim, or reduce print speed to limit upper-layer wobble.',
  },
  'printCheck.suggestions': {
    'zh-CN': '参数建议',
    en: 'Parameter suggestions',
  },
  'printCheck.suggestion.support': {
    'zh-CN': '支撑',
    en: 'Support',
  },
  'printCheck.suggestion.mesh-repair': {
    'zh-CN': '网格修复',
    en: 'Mesh repair',
  },
  'printCheck.suggestion.layer-height': {
    'zh-CN': '层高',
    en: 'Layer height',
  },
  'printCheck.suggestion.adhesion': {
    'zh-CN': '底板附着',
    en: 'Bed adhesion',
  },
  'printCheck.suggestion.orientation': {
    'zh-CN': '打印方向',
    en: 'Orientation',
  },
  'printCheck.suggestion.temperature': {
    'zh-CN': '喷嘴温度',
    en: 'Nozzle temperature',
  },
  'printCheck.suggestion.retraction': {
    'zh-CN': '回抽',
    en: 'Retraction',
  },
  'printCheck.suggestion.flow': {
    'zh-CN': '流量',
    en: 'Flow',
  },
  'printCheck.suggestion.bridge-speed': {
    'zh-CN': '桥接速度',
    en: 'Bridge speed',
  },
  'printCheck.suggestion.wall-compensation': {
    'zh-CN': '轮廓补偿',
    en: 'Wall compensation',
  },
  'printCheck.value.off': {
    'zh-CN': '关闭',
    en: 'Off',
  },
  'printCheck.value.critical': {
    'zh-CN': '关键区域',
    en: 'Critical regions',
  },
  'printCheck.value.keep': {
    'zh-CN': '保持',
    en: 'Keep',
  },
  'printCheck.value.skirt': {
    'zh-CN': '裙边',
    en: 'Skirt',
  },
  'printCheck.value.brim': {
    'zh-CN': '宽边',
    en: 'Brim',
  },
  'printCheck.value.current': {
    'zh-CN': '当前方向',
    en: 'Current',
  },
  'printCheck.value.recommended': {
    'zh-CN': '推荐方向',
    en: 'Recommended',
  },
  'printCheck.value.default': {
    'zh-CN': '默认',
    en: 'Default',
  },
  'printCheck.value.calibrate': {
    'zh-CN': '先做校准',
    en: 'Calibrate first',
  },
  'printCheck.value.tune': {
    'zh-CN': '微调测试',
    en: 'Tune with a test',
  },
  'printCheck.value.detected': {
    'zh-CN': '已检测',
    en: 'Detected',
  },
  'printCheck.value.repair': {
    'zh-CN': '修复拓扑',
    en: 'Repair topology',
  },
  'printCheck.reanalyze': {
    'zh-CN': '重新分析',
    en: 'Analyze again',
  },
  'printCheck.cost.inputMode': {
    'zh-CN': '耗材数据来源',
    en: 'Material data source',
  },
  'printCheck.cost.modelEstimate': {
    'zh-CN': '当前模型估算',
    en: 'Current model estimate',
  },
  'printCheck.cost.manual': {
    'zh-CN': '手动输入',
    en: 'Manual input',
  },
  'printCheck.cost.ocr': {
    'zh-CN': '识别切片截图',
    en: 'Recognize slicer screenshot',
  },
  'printCheck.cost.recognizing': {
    'zh-CN': '正在识别 {percent}%',
    en: 'Recognizing {percent}%',
  },
  'printCheck.cost.ocrSuccess': {
    'zh-CN': '已读取截图中的耗材和时间信息，请核对结果。',
    en: 'Material and time values were read. Review them before using the estimate.',
  },
  'printCheck.cost.ocrError': {
    'zh-CN': '截图识别失败，请换一张清晰截图或手动输入。',
    en: 'Could not read the screenshot. Try a clearer image or enter values manually.',
  },
  'printCheck.cost.materialHeading': {
    'zh-CN': '本次打印耗材',
    en: 'Print material',
  },
  'printCheck.cost.infill': {
    'zh-CN': '填充率',
    en: 'Infill',
  },
  'printCheck.cost.modelWeight': {
    'zh-CN': '模型主体',
    en: 'Model weight',
  },
  'printCheck.cost.supportWeight': {
    'zh-CN': '支撑',
    en: 'Support',
  },
  'printCheck.cost.purgeWeight': {
    'zh-CN': '冲刷/换色',
    en: 'Purge / flush',
  },
  'printCheck.cost.otherWeight': {
    'zh-CN': '擦料塔及其他',
    en: 'Tower and other',
  },
  'printCheck.cost.spoolPrice': {
    'zh-CN': '整卷价格',
    en: 'Spool price',
  },
  'printCheck.cost.spoolWeight': {
    'zh-CN': '整卷净重',
    en: 'Spool net weight',
  },
  'printCheck.cost.electricityHeading': {
    'zh-CN': '打印时间与电费',
    en: 'Print time and electricity',
  },
  'printCheck.cost.printHours': {
    'zh-CN': '打印时长',
    en: 'Print duration',
  },
  'printCheck.cost.averagePower': {
    'zh-CN': '平均功率',
    en: 'Average power',
  },
  'printCheck.cost.electricityPrice': {
    'zh-CN': '电价',
    en: 'Electricity price',
  },
  'printCheck.cost.resultHeading': {
    'zh-CN': '本次打印成本',
    en: 'Estimated print cost',
  },
  'printCheck.cost.materialCost': {
    'zh-CN': '耗材费',
    en: 'Material',
  },
  'printCheck.cost.electricityCost': {
    'zh-CN': '电费',
    en: 'Electricity',
  },
  'printCheck.cost.totalWeight': {
    'zh-CN': '总耗材',
    en: 'Total material',
  },
  'printCheck.cost.note': {
    'zh-CN': '模型估算采用体积、材料密度与填充率的经验值；切片软件给出的实际耗材和时间更准确。',
    en: 'Model estimates use volume, material density, and infill heuristics. Slicer material and time values are more accurate.',
  },
  'previewTools.measure.placeStart3d': {
    'zh-CN': '单击放置起点。放置终点时按住 Shift 可锁定轴向。',
    en: 'Click to place the start point. Hold Shift while placing the end point to lock to an axis.',
  },
  'previewTools.measure.placeEnd3d': {
    'zh-CN': '单击放置终点。按住 Shift 可锁定轴向。按 Esc 取消。',
    en: 'Click to place the end point. Hold Shift to lock to an axis. Press Esc to cancel.',
  },
  'previewTools.measure.placeStart2d': {
    'zh-CN': '单击放置起点。放置终点时按住 Shift 可锁定角度。按 Esc 退出。',
    en: 'Click to place the start point. Hold Shift while placing the end point to lock the angle. Press Esc to exit.',
  },
  'previewTools.measure.placeEnd2d': {
    'zh-CN': '单击放置终点。按住 Shift 可锁定角度。按 Esc 取消。',
    en: 'Click to place the end point. Hold Shift to lock the angle. Press Esc to cancel.',
  },
  'previewTools.measure.distance': {
    'zh-CN': '距离',
    en: 'Distance',
  },
  'previewTools.measure.delete': {
    'zh-CN': '删除测量',
    en: 'Delete measurement',
  },
  'previewTools.measure.clearAll': {
    'zh-CN': '全部清除',
    en: 'Clear all',
  },
  'previewTools.measure.added': {
    'zh-CN': '已添加测量',
    en: 'Measurement added',
  },
  'previewTools.measure.deleted': {
    'zh-CN': '已删除测量',
    en: 'Measurement deleted',
  },
  'previewTools.measure.cleared': {
    'zh-CN': '已清除全部测量',
    en: 'Measurements cleared',
  },
  'previewTools.bounds.help': {
    'zh-CN': '将指针悬停在面上，或单击一个面以查看其边界。',
    en: 'Hover over or click a face to inspect its bounds.',
  },
  'previewTools.section.axis': {
    'zh-CN': '轴向',
    en: 'Axis',
  },
  'previewTools.section.invert': {
    'zh-CN': '反向',
    en: 'Invert',
  },
  'previewTools.section.offset': {
    'zh-CN': '偏移',
    en: 'Offset',
  },
  'previewTools.section.axisAria': {
    'zh-CN': '剖切平面轴向',
    en: 'Section plane axis',
  },
  'previewTools.section.invertAria': {
    'zh-CN': '反转剖切平面',
    en: 'Invert section plane',
  },
  'previewTools.section.offsetAria': {
    'zh-CN': '剖切平面偏移',
    en: 'Section plane offset',
  },
  'previewTools.section.axisX': {
    'zh-CN': '左右剖切（垂直于 X 轴）',
    en: 'Slice left/right (perpendicular to X axis)',
  },
  'previewTools.section.axisY': {
    'zh-CN': '上下剖切（垂直于 Z 轴）',
    en: 'Slice top/bottom (perpendicular to Z axis)',
  },
  'previewTools.section.axisZ': {
    'zh-CN': '前后剖切（垂直于 Y 轴）',
    en: 'Slice front/back (perpendicular to Y axis)',
  },
  'previewTools.section.keyboardHint': {
    'zh-CN': '← → 微调 · R 重置',
    en: '← → nudge · R reset',
  },
  'previewTools.section.reset': {
    'zh-CN': '重置',
    en: 'Reset',
  },
  'previewTools.annotation.box': {
    'zh-CN': '矩形',
    en: 'Box',
  },
  'previewTools.annotation.oval': {
    'zh-CN': '椭圆',
    en: 'Oval',
  },
  'previewTools.annotation.freehand': {
    'zh-CN': '自由绘制',
    en: 'Freehand',
  },
  'previewTools.annotation.undo': {
    'zh-CN': '撤销',
    en: 'Undo',
  },
  'previewTools.annotation.clear': {
    'zh-CN': '清除',
    en: 'Clear',
  },
  'previewTools.annotation.clearAria': {
    'zh-CN': '清除全部标注',
    en: 'Clear annotations',
  },
  'previewTools.annotation.addApiKey': {
    'zh-CN': '添加 API 密钥',
    en: 'Add API Key',
  },
  'previewTools.annotation.attaching': {
    'zh-CN': '正在附加...',
    en: 'Attaching...',
  },
  'previewTools.annotation.attach': {
    'zh-CN': '附加到 AI',
    en: 'Attach to AI',
  },
  'previewTools.annotation.cancel': {
    'zh-CN': '取消',
    en: 'Cancel',
  },
  'previewTools.annotation.cancelAria': {
    'zh-CN': '退出标注模式',
    en: 'Cancel annotation mode',
  },
  'previewTools.controls.desktop': {
    'zh-CN': '拖动可旋转视图。右键拖动或按住 Shift 拖动可平移。滚轮可缩放。',
    en: 'Drag to orbit. Right-drag or Shift-drag to pan. Wheel to zoom.',
  },
  'previewTools.controls.touch': {
    'zh-CN': '单指旋转，双指平移和缩放，三指平移。',
    en: 'One finger orbits. Two fingers pan and zoom. Three fingers pan.',
  },
  'previewTools.controls.shortcuts': {
    'zh-CN': '预览区获得焦点后，可按 M、B、S、A 切换检查工具。',
    en: 'When the viewer is focused, use M, B, S, and A to switch inspection tools.',
  },
  'viewer2d.zoomIn': {
    'zh-CN': '放大',
    en: 'Zoom In',
  },
  'viewer2d.zoomOut': {
    'zh-CN': '缩小',
    en: 'Zoom Out',
  },
  'viewer2d.fitDrawing': {
    'zh-CN': '适应图形',
    en: 'Fit Drawing',
  },
  'viewer2d.actualSize': {
    'zh-CN': '恢复到 100% 比例',
    en: 'Reset to 100%',
  },
  'viewer2d.annotationPreview': {
    'zh-CN': '标注预览',
    en: 'Annotation Preview',
  },
  'viewer2d.toggleGrid': {
    'zh-CN': '切换网格',
    en: 'Toggle Grid',
  },
  'viewer2d.loading': {
    'zh-CN': '正在加载 2D 预览...',
    en: 'Loading 2D Preview...',
  },
  'customizer.loading': {
    'zh-CN': '正在加载参数面板',
    en: 'Loading customizer',
  },
  'customizer.noParametersTitle': {
    'zh-CN': '还没有可调整的参数',
    en: 'No parameters yet',
  },
  'customizer.noParametersDescription': {
    'zh-CN': '让 AI 为这个模型添加带滑块和标签的可调参数。',
    en: 'Ask AI to add customizer parameters with sliders and labels.',
  },
  'customizer.refineWithAi': {
    'zh-CN': '使用 AI 优化',
    en: 'Refine with AI',
  },
  'customizer.refinePrompt': {
    'zh-CN':
      '请在保留当前模型形状和结构的前提下，为常用尺寸（如长度、宽度、高度、厚度或直径）添加清晰命名的可调参数、合理范围和步进值，并确保修改参数后模型仍可正常渲染。',
    en: 'Keep the current model shape and structure, but add clearly named adjustable parameters for common dimensions such as length, width, height, thickness, or diameter. Give them sensible ranges and step values, and keep the model renderable after adjustment.',
  },
  'customizer.editCode': {
    'zh-CN': '编辑代码',
    en: 'Edit Code',
  },
  'customizer.title': {
    'zh-CN': '参数面板',
    en: 'Customizer',
  },
  'customizer.showAdvancedControls': {
    'zh-CN': '显示高级选项',
    en: 'Show advanced controls',
  },
  'customizer.advanced': {
    'zh-CN': '高级',
    en: 'Advanced',
  },
  'customizer.downloadSvg': {
    'zh-CN': '下载 SVG',
    en: 'Download SVG',
  },
  'customizer.downloadStl': {
    'zh-CN': '下载 STL',
    en: 'Download STL',
  },
  'customizer.restoreDefaults': {
    'zh-CN': '恢复默认值',
    en: 'Restore Defaults',
  },
  'customizer.downloadReason.starting': {
    'zh-CN': '渲染器仍在启动中。',
    en: 'Renderer is still starting up.',
  },
  'customizer.downloadReason.rendering': {
    'zh-CN': '正在渲染...',
    en: 'Rendering...',
  },
  'customizer.downloadReason.hasErrors': {
    'zh-CN': '请先修复当前渲染错误，再进行下载。',
    en: 'Fix the current render errors before downloading.',
  },
  'customizer.downloadReason.noPreview': {
    'zh-CN': '请先渲染模型后再下载。',
    en: 'Render the model to enable download.',
  },
  'aiComposer.removeAttachment': {
    'zh-CN': '移除 {filename}',
    en: 'Remove {filename}',
  },
  'aiComposer.noPreview': {
    'zh-CN': '无预览',
    en: 'No Preview',
  },
  'aiComposer.processing': {
    'zh-CN': '处理中...',
    en: 'Processing...',
  },
  'aiComposer.notAttached': {
    'zh-CN': '未附加',
    en: 'Not Attached',
  },
  'aiComposer.dropHint': {
    'zh-CN': '拖放 PNG、JPEG 或 WebP 图片到这里即可添加。',
    en: 'Drop PNG, JPEG, or WebP images here to add them.',
  },
  'aiComposer.uploadImage': {
    'zh-CN': '上传图片',
    en: 'Upload Image',
  },
  'aiComposer.addImage': {
    'zh-CN': '粘贴或添加图片',
    en: 'Paste or add images',
  },
  'aiComposer.maxImages': {
    'zh-CN': '可粘贴、拖放或上传最多 4 张图片',
    en: 'Paste, drop, or upload up to 4 images',
  },
  'aiComposer.cancel': {
    'zh-CN': '取消',
    en: 'Cancel',
  },
  'promptAssist.lucky': {
    'zh-CN': '手气不错',
    en: "I'm Feeling Lucky",
  },
  'promptAssist.optimize': {
    'zh-CN': '优化提示词',
    en: 'Improve prompt',
  },
  'promptAssist.luckyPending': {
    'zh-CN': '正在构思一个建模点子…',
    en: 'Coming up with a modeling idea…',
  },
  'promptAssist.optimizePending': {
    'zh-CN': '正在优化提示词…',
    en: 'Improving your prompt…',
  },
  'promptAssist.undo': {
    'zh-CN': '撤销',
    en: 'Undo',
  },
  'promptAssist.undoTitle': {
    'zh-CN': '撤销，恢复为你输入的内容',
    en: 'Undo and restore what you typed',
  },
  'promptAssist.remainingToday': {
    'zh-CN': '今日剩余 {count} 次',
    en: '{count} left today',
  },
  'promptAssist.quotaExhausted': {
    'zh-CN': '今日次数已用完，明天再来吧',
    en: 'Daily limit reached. Try again tomorrow.',
  },
  'promptAssist.cancel': {
    'zh-CN': '取消',
    en: 'Cancel',
  },
  'promptAssist.failed': {
    'zh-CN': '提示词生成失败，请稍后重试',
    en: 'Could not generate a prompt. Please try again.',
  },
  'chatImage.unavailable': {
    'zh-CN': '不可用',
    en: 'Unavailable',
  },
  'chatImage.defaultAlt': {
    'zh-CN': '图片 {index}',
    en: 'Image {index}',
  },
  'localRecovery.persistFailed': {
    'zh-CN': '本地恢复副本保存失败，刷新页面前请确认项目已同步到云端',
    en: 'Could not save the local recovery copy. Make sure your project is synced before reloading.',
  },
  'chatImage.previewTitle': {
    'zh-CN': '模型预览',
    en: 'Model preview',
  },
  'chatImage.previous': {
    'zh-CN': '上一张',
    en: 'Previous image',
  },
  'chatImage.next': {
    'zh-CN': '下一张',
    en: 'Next image',
  },
  'chatImage.closePreview': {
    'zh-CN': '关闭预览',
    en: 'Close preview',
  },
  'chatImage.zoomIn': {
    'zh-CN': '放大',
    en: 'Zoom in',
  },
  'chatImage.zoomOut': {
    'zh-CN': '缩小',
    en: 'Zoom out',
  },
  'chatImage.position': {
    'zh-CN': '{index} / {total}',
    en: '{index} / {total}',
  },
  'login.login': {
    'zh-CN': '登录',
    en: 'Log In',
  },
  'login.loginAgain': {
    'zh-CN': '重新登录',
    en: 'Log In Again',
  },
  'login.sessionExpiredTitle': {
    'zh-CN': '登录状态已失效',
    en: 'Your session has expired',
  },
  'login.sessionExpiredDescription': {
    'zh-CN': '正在跳转到登录页。重新登录后可继续使用，本地项目恢复数据会保留。',
    en: 'Redirecting to the login page. Your local project recovery data will be preserved.',
  },
  'login.sessionExpiredRedirectFailed': {
    'zh-CN': '暂时无法自动跳转，请点击下方按钮重新登录。',
    en: 'Automatic redirection failed. Use the button below to log in again.',
  },
  'login.notConfiguredError': {
    'zh-CN': 'SSO 客户端凭据未配置',
    en: 'SSO client credentials are not configured',
  },
  'login.notConfiguredTitle': {
    'zh-CN': 'SSO 未配置',
    en: 'SSO is not configured',
  },
  'login.notConfiguredDescription': {
    'zh-CN': '请配置后端 SSO_* 变量并确认前端 /api 代理指向 CAD 后端',
    en: 'Configure backend SSO_* variables and make sure the frontend /api proxy targets the CAD backend',
  },
  'login.redirectFailed': {
    'zh-CN': '无法跳转到登录页',
    en: 'Unable to open the login page',
  },
  'login.desktopComingSoon': {
    'zh-CN': '桌面端登录即将支持，请先使用 Web 版本',
    en: 'Desktop login is coming soon. Use the web version for now.',
  },
  'aiPanel.assistantCancelled': {
    'zh-CN': '已取消',
    en: 'Cancelled',
  },
  'aiPanel.assistantError': {
    'zh-CN': '因错误而中止',
    en: 'Stopped due to an error',
  },
  'aiPanel.toolStateError': {
    'zh-CN': '错误',
    en: 'Error',
  },
  'aiPanel.missingResultPending': {
    'zh-CN': '等待结果中...',
    en: 'Waiting for result...',
  },
  'aiPanel.missingResultError': {
    'zh-CN': '工具失败前没有返回结果。',
    en: 'The tool failed before returning a result.',
  },
  'aiPanel.missingResultDenied': {
    'zh-CN': '工具输出被拒绝，因此没有返回结果。',
    en: 'The tool output was denied, so no result was returned.',
  },
  'aiPanel.missingResultDefault': {
    'zh-CN': '没有返回结果。',
    en: 'No result was returned.',
  },
  'aiPanel.collapseToolDetails': {
    'zh-CN': '收起 {toolName} 的详情',
    en: 'Collapse {toolName} details',
  },
  'aiPanel.expandToolDetails': {
    'zh-CN': '展开 {toolName} 的详情',
    en: 'Expand {toolName} details',
  },
  'aiPanel.previewScreenshot': {
    'zh-CN': '预览截图',
    en: 'Preview Screenshot',
  },
  'aiPanel.input': {
    'zh-CN': '输入',
    en: 'Input',
  },
  'aiPanel.noInput': {
    'zh-CN': '没有输入参数。',
    en: 'No input arguments.',
  },
  'aiPanel.result': {
    'zh-CN': '结果',
    en: 'Result',
  },
  'aiPanel.restoreConfirm': {
    'zh-CN': '这会将代码恢复到本轮对话开始前，并移除之后的所有对话内容。要继续吗？',
    en: 'This will restore the code to before this turn and remove all subsequent conversation. Continue?',
  },
  'aiPanel.restoreTitle': {
    'zh-CN': '恢复检查点',
    en: 'Restore Checkpoint',
  },
  'aiPanel.restoreAction': {
    'zh-CN': '恢复',
    en: 'Restore',
  },
  'aiPanel.restoreUnavailable': {
    'zh-CN': '无法恢复检查点。',
    en: 'Checkpoint could not be restored.',
  },
  'aiPanel.restoreSuccess': {
    'zh-CN': '已恢复检查点',
    en: 'Restored checkpoint',
  },
  'aiPanel.restoreFailure': {
    'zh-CN': '恢复检查点失败',
    en: 'Failed to restore checkpoint',
  },
  'aiPanel.messageActions': {
    'zh-CN': '消息操作',
    en: 'Message actions',
  },
  'aiPanel.regenerate': {
    'zh-CN': '重新回复',
    en: 'Regenerate',
  },
  'aiPanel.turnUsage.label': {
    'zh-CN': '本轮 Token',
    en: 'Turn tokens',
  },
  'aiPanel.turnUsage.input': {
    'zh-CN': '输入 {count}',
    en: 'in {count}',
  },
  'aiPanel.turnUsage.cached': {
    'zh-CN': '（缓存 {count}）',
    en: ' (cached {count})',
  },
  'aiPanel.turnUsage.output': {
    'zh-CN': '输出 {count}',
    en: 'out {count}',
  },
  'aiPanel.turnUsage.reasoning': {
    'zh-CN': '（推理 {count}）',
    en: ' (reasoning {count})',
  },
  'aiPanel.turnUsage.total': {
    'zh-CN': '共 {count}',
    en: 'total {count}',
  },
  'aiPanel.turnUsage.steps': {
    'zh-CN': '{count} 步',
    en: '{count} steps',
  },
  'aiPanel.turnUsage.unreported': {
    'zh-CN': '{count} 步未上报用量',
    en: '{count} steps without reported usage',
  },
  'aiPanel.copyMessage': {
    'zh-CN': '复制消息',
    en: 'Copy message',
  },
  'aiPanel.copyContext': {
    'zh-CN': '复制上下文 JSON',
    en: 'Copy Context JSON',
  },
  'aiPanel.copyContextSuccess': {
    'zh-CN': '对话上下文 JSON 已复制，分享前请检查项目内容',
    en: 'Context JSON copied. Review project content before sharing.',
  },
  'aiPanel.copyContextFailure': {
    'zh-CN': '复制上下文失败，请检查剪贴板权限或使用 HTTPS / localhost',
    en: 'Could not copy context. Check clipboard permissions or use HTTPS / localhost.',
  },
  'aiPanel.copyMessageSuccess': {
    'zh-CN': '消息已复制',
    en: 'Message copied',
  },
  'aiPanel.copyMessageFailure': {
    'zh-CN': '复制消息失败',
    en: 'Failed to copy message',
  },
  'aiPanel.editMessage': {
    'zh-CN': '修改消息',
    en: 'Edit message',
  },
  'aiPanel.editMessageInput': {
    'zh-CN': '修改消息内容',
    en: 'Edit message content',
  },
  'aiPanel.noModelAvailable': {
    'zh-CN': '当前没有可用的服务端托管模型',
    en: 'No server-managed AI model is currently available',
  },
  'aiPanel.startNewConversation': {
    'zh-CN': '开始新对话',
    en: 'Start New Conversation',
  },
  'aiPanel.newConversation': {
    'zh-CN': '新对话',
    en: 'New Conversation',
  },
  'aiPanel.undoNewConversation': {
    'zh-CN': '撤销',
    en: 'Undo',
  },
  'aiPanel.undoNewConversationTitle': {
    'zh-CN': '撤销新对话并返回上一轮对话',
    en: 'Undo the new conversation and return to the previous conversation',
  },
  'aiPanel.openEditor': {
    'zh-CN': '编辑器',
    en: 'Editor',
  },
  'aiPanel.backToConversation': {
    'zh-CN': '返回 AI 对话',
    en: 'Back to AI',
  },
  'aiPanel.noConversation': {
    'zh-CN': '还没有对话',
    en: 'No conversation yet',
  },
  'aiPanel.emptyHint': {
    'zh-CN': '在下方描述你想生成或修改的内容',
    en: 'Describe what you want to generate or modify below',
  },
  'aiPanel.you': {
    'zh-CN': '你',
    en: 'You',
  },
  'aiPanel.restoreBeforeTurnTitle': {
    'zh-CN': '恢复到本轮对话开始前',
    en: 'Restore to Before This Turn',
  },
  'aiPanel.restoreBeforeTurn': {
    'zh-CN': '恢复到本轮前',
    en: 'Restore to Before This Turn',
  },
  'aiPanel.progress.title': {
    'zh-CN': '建模进度',
    en: 'Modeling progress',
  },
  'aiPanel.progress.stage.understand': {
    'zh-CN': '理解需求',
    en: 'Understand',
  },
  'aiPanel.progress.stage.confirm': {
    'zh-CN': '确认细节',
    en: 'Confirm details',
  },
  'aiPanel.progress.stage.plan': {
    'zh-CN': '规划与边界',
    en: 'Plan and check limits',
  },
  'aiPanel.progress.stage.build': {
    'zh-CN': '生成模型',
    en: 'Build the model',
  },
  'aiPanel.progress.stage.verify': {
    'zh-CN': '校验',
    en: 'Verify',
  },
  'aiPanel.progress.stage.deliver': {
    'zh-CN': '交付',
    en: 'Deliver',
  },
  'aiPanel.progress.short.understand': {
    'zh-CN': '理解',
    en: 'Understand',
  },
  'aiPanel.progress.short.confirm': {
    'zh-CN': '确认',
    en: 'Confirm',
  },
  'aiPanel.progress.short.plan': {
    'zh-CN': '规划',
    en: 'Plan',
  },
  'aiPanel.progress.short.build': {
    'zh-CN': '生成',
    en: 'Build',
  },
  'aiPanel.progress.short.verify': {
    'zh-CN': '校验',
    en: 'Verify',
  },
  'aiPanel.progress.short.deliver': {
    'zh-CN': '交付',
    en: 'Deliver',
  },
  'aiPanel.progress.complete': {
    'zh-CN': '建模完成',
    en: 'Model ready',
  },
  'aiPanel.progress.cancelled': {
    'zh-CN': '已停止',
    en: 'Stopped',
  },
  'aiPanel.progress.error': {
    'zh-CN': '出错停止',
    en: 'Stopped by an error',
  },
  'aiPanel.progress.waitingUser': {
    'zh-CN': '等你确认问题',
    en: 'Waiting for your answers',
  },
  'aiPanel.progress.waitingQuestions': {
    'zh-CN': '等你回答 {count} 个问题',
    en: 'Waiting for your answers to {count} questions',
  },
  'aiPanel.progress.answerQuestions': {
    'zh-CN': '去回答',
    en: 'Answer',
  },
  'aiPanel.progress.noQuestions': {
    'zh-CN': '无需确认',
    en: 'Nothing to confirm',
  },
  'aiPanel.progress.thinkingRequest': {
    'zh-CN': '正在思考你的需求',
    en: 'Thinking about your request',
  },
  'aiPanel.progress.thinkingSummary': {
    'zh-CN': '思考中',
    en: 'Thinking',
  },
  'aiPanel.progress.latestThought': {
    'zh-CN': '思考摘要',
    en: 'Latest thought',
  },
  'aiPanel.progress.thinkingHintNormal': {
    'zh-CN': '复杂需求的第一步通常要想 1–3 分钟：先弄清需求，有拿不准的地方会先问你，再开始建模。',
    en: 'Complex requests usually take 1–3 minutes of thinking first: the AI works out the request, asks you about anything unclear, then starts modeling.',
  },
  'aiPanel.progress.thinkingHintLong': {
    'zh-CN': '这次想得比平常久。可以继续等；也可以点停止，补充尺寸或部件后重新发送。',
    en: 'This is taking longer than usual. Keep waiting, or stop and resend with sizes or parts added.',
  },
  'aiPanel.progress.thinkingPhase.read': {
    'zh-CN': '正在阅读你的需求',
    en: 'Reading your request',
  },
  'aiPanel.progress.thinkingPhase.layout': {
    'zh-CN': '正在梳理尺寸、部件和接口位置',
    en: 'Working out sizes, parts and port positions',
  },
  'aiPanel.progress.thinkingPhase.questions': {
    'zh-CN': '正在考虑哪些细节需要先和你确认',
    en: 'Deciding which details to confirm with you',
  },
  'aiPanel.progress.thinkingPhase.structure': {
    'zh-CN': '正在规划整体结构和关键尺寸',
    en: 'Planning the overall structure and key dimensions',
  },
  'aiPanel.progress.running': {
    'zh-CN': '正在{action}',
    en: 'Running {action}',
  },
  'aiPanel.progress.thinking': {
    'zh-CN': '思考下一步',
    en: 'Planning the next step',
  },
  'aiPanel.progress.answering': {
    'zh-CN': '整理结果',
    en: 'Writing the summary',
  },
  'aiPanel.progress.skipped': {
    'zh-CN': '跳过',
    en: 'Skipped',
  },
  'aiPanel.progress.toolCount': {
    'zh-CN': '{count} 个操作',
    en: '{count} actions',
  },
  'aiPanel.progress.fixRounds': {
    'zh-CN': '修正 ×{count}',
    en: 'Fixed ×{count}',
  },
  'aiPanel.progress.fixing': {
    'zh-CN': '修正中',
    en: 'Fixing',
  },
  'aiPanel.progress.expand': {
    'zh-CN': '展开建模进度',
    en: 'Show modeling progress',
  },
  'aiPanel.progress.collapse': {
    'zh-CN': '收起建模进度',
    en: 'Hide modeling progress',
  },
  'aiPanel.progress.showDetails': {
    'zh-CN': '查看进度详情',
    en: 'Show progress details',
  },
  'aiPanel.ask.title': {
    'zh-CN': '需要你确认',
    en: 'Needs your input',
  },
  'aiPanel.ask.preparing': {
    'zh-CN': '正在准备问题…',
    en: 'Preparing questions…',
  },
  'aiPanel.ask.custom': {
    'zh-CN': '其他',
    en: 'Other',
  },
  'aiPanel.ask.customDescription': {
    'zh-CN': '自己填写答案',
    en: 'Type your own answer',
  },
  'aiPanel.ask.customPlaceholder': {
    'zh-CN': '填写你的答案',
    en: 'Your answer',
  },
  'aiPanel.ask.recommended': {
    'zh-CN': '推荐',
    en: 'Recommended',
  },
  'aiPanel.ask.skip': {
    'zh-CN': '跳过',
    en: 'Skip',
  },
  'aiPanel.ask.continue': {
    'zh-CN': '继续',
    en: 'Next',
  },
  'aiPanel.ask.submit': {
    'zh-CN': '提交并继续',
    en: 'Submit',
  },
  'aiPanel.ask.hint': {
    'zh-CN': '按 1–{count} 选择 · Enter 继续',
    en: 'Press 1–{count} to choose · Enter to continue',
  },
  'aiPanel.ask.previous': {
    'zh-CN': '上一题',
    en: 'Previous question',
  },
  'aiPanel.ask.next': {
    'zh-CN': '下一题',
    en: 'Next question',
  },
  'aiPanel.ask.answeredTitle': {
    'zh-CN': '已确认 {count} 项',
    en: '{count} decisions confirmed',
  },
  'aiPanel.ask.defaulted': {
    'zh-CN': '按推荐',
    en: 'recommended',
  },
  'aiPanel.ask.skippedAnswer': {
    'zh-CN': '未回答，由 AI 假设',
    en: 'Skipped; the AI will assume',
  },
  'aiPanel.ask.unanswered': {
    'zh-CN': '问题未回答，本轮已停止',
    en: 'Not answered; the turn stopped',
  },
  'aiPanel.brief.title': {
    'zh-CN': '需求理解',
    en: 'Requirements',
  },
  'aiPanel.brief.meta': {
    'zh-CN': '{params} 个参数 · {assumptions} 项假设',
    en: '{params} parameters · {assumptions} assumptions',
  },
  'aiPanel.brief.source.user': {
    'zh-CN': '你给的',
    en: 'From you',
  },
  'aiPanel.brief.source.referenceImage': {
    'zh-CN': '参考图',
    en: 'Reference',
  },
  'aiPanel.brief.source.assumed': {
    'zh-CN': '假设',
    en: 'Assumed',
  },
  'aiPanel.brief.source.derived': {
    'zh-CN': '推导',
    en: 'Derived',
  },
  'aiPanel.brief.assumptions': {
    'zh-CN': '假设',
    en: 'Assumptions',
  },
  'aiPanel.brief.openQuestions': {
    'zh-CN': '待确认 {count} 项',
    en: '{count} open questions',
  },
  'aiPanel.brief.showAll': {
    'zh-CN': '显示全部 {count} 个参数',
    en: 'Show all {count} parameters',
  },
  'aiPanel.brief.showLess': {
    'zh-CN': '收起',
    en: 'Show less',
  },
  'aiPanel.dashboard.title': {
    'zh-CN': '本轮用量',
    en: 'Turn usage',
  },
  'aiPanel.dashboard.show': {
    'zh-CN': '查看本轮用量',
    en: 'Show turn usage',
  },
  'aiPanel.dashboard.hide': {
    'zh-CN': '收起本轮用量',
    en: 'Hide turn usage',
  },
  'aiPanel.dashboard.tokens': {
    'zh-CN': '{count} Tokens',
    en: '{count} tokens',
  },
  'aiPanel.dashboard.tokenCount': {
    'zh-CN': '{count} Tokens',
    en: '{count} tokens',
  },
  'aiPanel.dashboard.speed': {
    'zh-CN': '{speed} Token/秒',
    en: '{speed} tokens/s',
  },
  'aiPanel.dashboard.seconds': {
    'zh-CN': '{seconds} 秒',
    en: '{seconds}s',
  },
  'aiPanel.dashboard.steps': {
    'zh-CN': '{count} 步 · 本轮用量',
    en: '{count} steps · this turn',
  },
  'aiPanel.dashboard.input': {
    'zh-CN': '输入（Tokens）',
    en: 'Input (tokens)',
  },
  'aiPanel.dashboard.output': {
    'zh-CN': '输出（Tokens）',
    en: 'Output (tokens)',
  },
  'aiPanel.dashboard.generationSpeed': {
    'zh-CN': '生成速度（Token/秒）',
    en: 'Generation (tokens/s)',
  },
  'aiPanel.dashboard.credits': {
    'zh-CN': '消耗积分',
    en: 'Credits used',
  },
  'aiPanel.dashboard.creditsShadow': {
    'zh-CN': '积分（试运行）',
    en: 'Credits (trial)',
  },
  'aiPanel.dashboard.creditsShadowNote': {
    'zh-CN': '计费处于试运行：积分按此计算，没有实际扣除。',
    en: 'Billing is in trial: credits are calculated but not deducted.',
  },
  'aiPanel.dashboard.creditsNotBilled': {
    'zh-CN': '未计费',
    en: 'Not billed',
  },
  'aiPanel.dashboard.creditsPending': {
    'zh-CN': '结算中…',
    en: 'Settling…',
  },
  'aiPanel.dashboard.creditsSummary': {
    'zh-CN': '{credits} 积分',
    en: '{credits} credits',
  },
  'aiPanel.dashboard.limitReasoning': {
    'zh-CN': '第 {step} 步的思考用满了 {count} 输出上限，没有生成回答或调用工具。',
    en: 'Step {step} spent its whole {count}-token output limit on thinking, before answering or calling a tool.',
  },
  'aiPanel.dashboard.limitOutput': {
    'zh-CN': '第 {step} 步的输出达到 {count} 上限，内容被截断。',
    en: 'Step {step} reached its {count}-token output limit and was cut off.',
  },
  'aiPanel.dashboard.reasoning': {
    'zh-CN': '推理',
    en: 'Reasoning',
  },
  'aiPanel.dashboard.cacheRead': {
    'zh-CN': '缓存读取',
    en: 'Cache read',
  },
  'aiPanel.dashboard.uncached': {
    'zh-CN': '未缓存',
    en: 'Uncached',
  },
  'aiPanel.dashboard.firstOutput': {
    'zh-CN': '首字耗时',
    en: 'Time to first output',
  },
  'aiPanel.dashboard.endToEndSpeed': {
    'zh-CN': '端到端吞吐',
    en: 'End-to-end throughput',
  },
  'aiPanel.dashboard.endToEndDuration': {
    'zh-CN': '端到端耗时',
    en: 'End-to-end time',
  },
  'aiPanel.dashboard.unknown': {
    'zh-CN': '未知',
    en: 'Unknown',
  },
  'aiPanel.dashboard.unreported': {
    'zh-CN': '{count} 步没有收到用量数据，未计入合计。',
    en: '{count} steps reported no usage and are not counted.',
  },
  'aiPanel.dashboard.more': {
    'zh-CN': '更多信息',
    en: 'More',
  },
  'aiPanel.dashboard.less': {
    'zh-CN': '收起信息',
    en: 'Less',
  },
  'aiPanel.dashboard.runtime': {
    'zh-CN': '运行时间分布',
    en: 'Where the time went',
  },
  'aiPanel.dashboard.runtimeModel': {
    'zh-CN': '模型',
    en: 'Model',
  },
  'aiPanel.dashboard.runtimeTool': {
    'zh-CN': '工具',
    en: 'Tools',
  },
  'aiPanel.dashboard.runtimeWait': {
    'zh-CN': '等你回答',
    en: 'Your answers',
  },
  'aiPanel.dashboard.runtimeNote': {
    'zh-CN': '生成速度 = 输出 ÷ 模型出字时间；端到端不含等你回答的时间。',
    en: 'Generation speed = output ÷ time the model spent writing; end-to-end excludes time waiting for your answers.',
  },
  'aiPanel.work.summaryThinking': {
    'zh-CN': '思考 {count} 次',
    en: 'Thinking ×{count}',
  },
  'aiPanel.work.summaryTools': {
    'zh-CN': '调用 {count} 个工具',
    en: 'Tools ×{count}',
  },
  'aiPanel.work.failedCount': {
    'zh-CN': '{count} 个失败',
    en: '{count} failed',
  },
  'aiPanel.work.completed': {
    'zh-CN': '已完成',
    en: 'Done',
  },
  'aiPanel.work.analyzing': {
    'zh-CN': '正在分析…',
    en: 'Working…',
  },
  'aiPanel.work.waitingFirstResponse': {
    'zh-CN': '等待模型开始响应…',
    en: 'Waiting for the model to start…',
  },
  'aiPanel.work.waitingAfterTool': {
    'zh-CN': '模型正在分析「{name}」的结果…',
    en: 'Model is reading the {name} result…',
  },
  'aiPanel.work.waitingAfterThinking': {
    'zh-CN': '思考完成，正在准备下一步…',
    en: 'Thought through, preparing the next step…',
  },
  'aiPanel.work.waitingLongOutput': {
    'zh-CN': '可能正在生成较长的修改内容',
    en: 'It may be writing a long edit',
  },
  'aiPanel.work.retryingStalled': {
    'zh-CN': '模型响应中断，正在重试（{attempt}/{max}）…',
    en: 'The model stalled, retrying ({attempt}/{max})…',
  },
  'aiPanel.work.retryingFailed': {
    'zh-CN': '请求失败，正在重试（{attempt}/{max}）…',
    en: 'Request failed, retrying ({attempt}/{max})…',
  },
  'aiPanel.work.retryingEmpty': {
    'zh-CN': '模型返回了空回复，正在提醒它继续（{attempt}/{max}）…',
    en: 'The model returned an empty reply, asking it to continue ({attempt}/{max})…',
  },
  'aiPanel.work.retryingHint': {
    'zh-CN': '从已完成的步骤继续',
    en: 'Continuing from the finished steps',
  },
  'aiPanel.work.recoveringReasoningLimit': {
    'zh-CN': '思考已达到输出上限，正在尝试恢复…',
    en: 'Reasoning reached the output limit, attempting recovery…',
  },
  'aiPanel.work.recoveringReasoningLimitHint': {
    'zh-CN': '保持当前模型，仅尝试一次较短的思考请求',
    en: 'Keeping the current model for one request with reduced reasoning',
  },
  'aiPanel.work.running': {
    'zh-CN': '正在执行 · {name}',
    en: 'Running · {name}',
  },
  'aiPanel.work.toolGroup': {
    'zh-CN': '{name} · {count} 次',
    en: '{name} · {count}×',
  },
  'aiPanel.work.elapsedSeconds': {
    'zh-CN': '{seconds} 秒',
    en: '{seconds}s',
  },
  'aiPanel.work.elapsedMinutesSeconds': {
    'zh-CN': '{minutes} 分 {seconds} 秒',
    en: '{minutes}m {seconds}s',
  },
  'aiPanel.work.processingDuration': {
    'zh-CN': '处理中 {duration}',
    en: 'Processing {duration}',
  },
  'aiPanel.work.completedDuration': {
    'zh-CN': '耗时 {duration}',
    en: 'Took {duration}',
  },
  'aiPanel.work.interrupted': {
    'zh-CN': '未完成',
    en: 'Did not finish',
  },
  'aiPanel.work.expand': {
    'zh-CN': '展开工作过程',
    en: 'Expand work process',
  },
  'aiPanel.work.collapse': {
    'zh-CN': '收起工作过程',
    en: 'Collapse work process',
  },
  'aiPanel.tool.readProject': { 'zh-CN': '读取项目', en: 'Read project' },
  'aiPanel.tool.listFolder': { 'zh-CN': '查看目录 {path}', en: 'List {path}' },
  'aiPanel.tool.projectRoot': { 'zh-CN': '项目根目录', en: 'project root' },
  'aiPanel.tool.readFile': { 'zh-CN': '读取 {file}', en: 'Read {file}' },
  'aiPanel.tool.lineRange': { 'zh-CN': '第 {start}–{end} 行', en: 'lines {start}–{end}' },
  'aiPanel.tool.lineFrom': { 'zh-CN': '从第 {start} 行', en: 'from line {start}' },
  'aiPanel.tool.previewView': { 'zh-CN': '查看预览 · {view}', en: 'View preview · {view}' },
  'aiPanel.tool.preview': { 'zh-CN': '查看预览', en: 'View preview' },
  'aiPanel.tool.orthoViews': { 'zh-CN': '查看视图 · {views}', en: 'Views · {views}' },
  'aiPanel.tool.sectionView': {
    'zh-CN': '查看剖面 · {axis} = {position}',
    en: 'Section · {axis} = {position}',
  },
  'aiPanel.tool.inspectGeometry': { 'zh-CN': '检查几何体', en: 'Inspect geometry' },
  'aiPanel.tool.inspectParts': { 'zh-CN': '检查几何体 · 拆件模式', en: 'Inspect geometry · parts' },
  'aiPanel.tool.inspectAssembly': {
    'zh-CN': '检查几何体 · 装配模式',
    en: 'Inspect geometry · assembly',
  },
  'aiPanel.tool.editFile': { 'zh-CN': '修改 {file}', en: 'Edit {file}' },
  'aiPanel.tool.rewriteFile': { 'zh-CN': '重写 {file}', en: 'Rewrite {file}' },
  'aiPanel.tool.createFile': { 'zh-CN': '创建 {file}', en: 'Create {file}' },
  'aiPanel.tool.currentFile': { 'zh-CN': '当前文件', en: 'current file' },
  'aiPanel.tool.setRenderTarget': { 'zh-CN': '预览文件设为 {file}', en: 'Preview {file}' },
  'aiPanel.tool.diagnostics': { 'zh-CN': '检查编译结果', en: 'Check diagnostics' },
  'aiPanel.tool.validateStep': { 'zh-CN': '验证 STEP 导出', en: 'Validate STEP export' },
  'aiPanel.tool.render': { 'zh-CN': '更新预览', en: 'Render preview' },
  'aiPanel.tool.setUnit': { 'zh-CN': '单位设为 {unit}', en: 'Units: {unit}' },
  'aiPanel.tool.search': { 'zh-CN': '搜索「{query}」', en: 'Search “{query}”' },
  'aiPanel.tool.rename': { 'zh-CN': '命名为「{name}」', en: 'Name it “{name}”' },
  'aiPanel.tool.outcome.files': { 'zh-CN': '{count} 个文件', en: '{count} files' },
  'aiPanel.tool.outcome.totalLines': { 'zh-CN': '共 {count} 行', en: '{count} lines total' },
  'aiPanel.tool.outcome.codeLines': { 'zh-CN': '{count} 行代码', en: '{count} lines of code' },
  'aiPanel.tool.outcome.diff': {
    'zh-CN': '+{added} −{removed} 行',
    en: '+{added} −{removed} lines',
  },
  'aiPanel.tool.outcome.clean': { 'zh-CN': '没有错误或警告', en: 'No errors or warnings' },
  'aiPanel.tool.outcome.errors': { 'zh-CN': '{count} 个错误', en: '{count} errors' },
  'aiPanel.tool.outcome.warnings': { 'zh-CN': '{count} 个警告', en: '{count} warnings' },
  'aiPanel.tool.outcome.solids': { 'zh-CN': '{count} 个实体', en: '{count} solids' },
  'aiPanel.tool.outcome.notWatertight': { 'zh-CN': '未闭合', en: 'not watertight' },
  'aiPanel.tool.outcome.nameUnchanged': { 'zh-CN': '名称未修改', en: 'Name unchanged' },
  'aiPanel.tool.outcome.passed': { 'zh-CN': '通过', en: 'Passed' },
  'aiPanel.tool.outcome.notApplied': { 'zh-CN': '未生效', en: 'Not applied' },
  'aiPanel.tool.view.current': { 'zh-CN': '当前视角', en: 'current' },
  'aiPanel.tool.view.front': { 'zh-CN': '前视', en: 'front' },
  'aiPanel.tool.view.back': { 'zh-CN': '后视', en: 'back' },
  'aiPanel.tool.view.top': { 'zh-CN': '俯视', en: 'top' },
  'aiPanel.tool.view.bottom': { 'zh-CN': '仰视', en: 'bottom' },
  'aiPanel.tool.view.left': { 'zh-CN': '左视', en: 'left' },
  'aiPanel.tool.view.right': { 'zh-CN': '右视', en: 'right' },
  'aiPanel.tool.view.isometric': { 'zh-CN': '等轴测', en: 'isometric' },
  'aiPanel.tool.view.custom': { 'zh-CN': '自定义角度', en: 'custom angle' },
  'aiPanel.reasoning.inProgress': {
    'zh-CN': '正在思考…',
    en: 'Thinking…',
  },
  'aiPanel.reasoning.completed': {
    'zh-CN': '思考已完成',
    en: 'Thought',
  },
  'aiPanel.reasoning.completedSeconds': {
    'zh-CN': '思考已完成 · 用时 {seconds} 秒',
    en: 'Thought for {seconds}s',
  },
  'aiPanel.reasoning.expand': {
    'zh-CN': '展开思考过程',
    en: 'Expand thinking',
  },
  'aiPanel.reasoning.collapse': {
    'zh-CN': '收起思考过程',
    en: 'Collapse thinking',
  },
  'aiPanel.thinking': {
    'zh-CN': '正在思考...',
    en: 'Thinking...',
  },
  'aiPanel.jumpToLatestTitle': {
    'zh-CN': '跳到最新回复',
    en: 'Jump to Latest Reply',
  },
  'aiPanel.jumpToLatest': {
    'zh-CN': '跳到最新',
    en: 'Jump to Latest',
  },
  'aiPanel.placeholder': {
    'zh-CN': '描述你想生成或修改的内容...',
    en: 'Describe what you want to generate or modify...',
  },
  'aiPanel.send': {
    'zh-CN': '发送',
    en: 'Send',
  },
  'aiPanel.sendTitle': {
    'zh-CN': '发送（Enter），Shift+Enter 换行。',
    en: 'Send (Enter), Shift+Enter for a new line.',
  },
  'settings.aiIntro': {
    'zh-CN': 'AI 请求统一通过服务端托管模型发出，模型、价格和 Provider 由系统配置。',
    en: 'AI requests use system-configured, server-managed models.',
  },
  'settings.aiDefaultStrengthIntro': {
    'zh-CN':
      '未设置个人默认时，新对话跟随系统发布的模型档位；选择具体档位后，将始终优先使用你的设置。具体对话仍可单独调整。',
    en: 'New conversations follow the system default until you choose a personal default. Your choice then takes priority, while individual conversations can still use their own tier.',
  },
  'settings.aiDefaultStrength': {
    'zh-CN': '默认模型档位',
    en: 'Default model tier',
  },
  'settings.aiDefaultStrengthDescription': {
    'zh-CN': '仅用于还没有单独选择模型档位的对话。',
    en: 'Used only by conversations that do not have their own model-tier selection.',
  },
  'settings.aiDefaultStrengthManagedDescription': {
    'zh-CN': '当前跟随系统发布的默认档位；也可以在下方选择自己的默认档位。',
    en: 'Currently follows the system default. You can choose your own default below.',
  },
  'settings.aiDefaultStrengthUserDescription': {
    'zh-CN': '当前优先使用你的个人默认档位，不会再应用系统发布的默认值。',
    en: 'Your personal default takes priority; the system default is no longer applied.',
  },
  'settings.aiFollowAdministratorDefault': {
    'zh-CN': '跟随系统默认',
    en: 'Follow system default',
  },
  'settings.aiDefaultStrengthLabel': {
    'zh-CN': '默认档位',
    en: 'Default tier',
  },
  'settings.currentProvider': {
    'zh-CN': '当前服务',
    en: 'Current Provider',
  },
  'settings.newProvider': {
    'zh-CN': '新增服务',
    en: 'Add Provider',
  },
  'settings.newProviderDescription': {
    'zh-CN': 'Provider 由管理员在管理端统一配置。',
    en: 'Providers are configured centrally in Admin.',
  },
  'settings.updateProvider': {
    'zh-CN': '更新服务',
    en: 'Update Provider',
  },
  'settings.saveProvider': {
    'zh-CN': '保存服务',
    en: 'Save Provider',
  },
  'settings.providerUpdated': {
    'zh-CN': '服务已更新',
    en: 'Provider updated',
  },
  'settings.providerDeleted': {
    'zh-CN': '服务已删除',
    en: 'Provider deleted',
  },
  'settings.providerSaved': {
    'zh-CN': '服务已保存',
    en: 'Provider saved',
  },
  'settings.protocolModelSummary': {
    'zh-CN': '协议 {protocol} | 模型 {model}',
    en: 'Protocol {protocol} | Model {model}',
  },
  'settings.protocolBaseUrlSummary': {
    'zh-CN': '协议: {protocol} | Base URL: {baseUrl}',
    en: 'Protocol: {protocol} | Base URL: {baseUrl}',
  },
  'settings.providerName': {
    'zh-CN': '服务商名称',
    en: 'Provider Name',
  },
  'settings.protocol': {
    'zh-CN': '协议',
    en: 'Protocol',
  },
  'settings.baseUrl': {
    'zh-CN': 'Base URL 地址',
    en: 'Base URL',
  },
  'settings.apiKey': {
    'zh-CN': 'API 密钥',
    en: 'API Key',
  },
  'settings.serverManagedApiKeyDescription': {
    'zh-CN': '密钥由服务器代理托管',
    en: 'Credentials are injected by the server',
  },
  'settings.modelId': {
    'zh-CN': '模型 ID',
    en: 'Model ID',
  },
  'settings.modelPlaceholder': {
    'zh-CN': '例如：qwen3.6-plus',
    en: 'Example: qwen3.6-plus',
  },
  'settings.copySuccess': {
    'zh-CN': '{label} 已复制',
    en: '{label} copied',
  },
  'settings.copyFailed': {
    'zh-CN': '复制 {label} 失败',
    en: 'Failed to copy {label}',
  },
  'settings.externalAgents': {
    'zh-CN': '外部代理',
    en: 'External Agents',
  },
  'settings.externalAgentsDescription': {
    'zh-CN':
      '在本机暴露一个 InnoCAD Studio MCP 服务，用于切换渲染目标、读取诊断、执行渲染、抓取预览截图和导出。每个外部代理会话都需要绑定到一个具体的 InnoCAD Studio 工作区窗口。',
    en: 'Expose an InnoCAD Studio MCP service on this machine for render-target switching, diagnostics, rendering, preview screenshots, and exports. Each external agent session must bind to a specific InnoCAD Studio workspace window.',
  },
  'settings.localMcpService': {
    'zh-CN': '启用本地 MCP 服务',
    en: 'Enable local MCP service',
  },
  'settings.localMcpServiceDescription': {
    'zh-CN': '在桌面应用运行期间启动一个仅本机可访问的 MCP 端点。',
    en: 'Start an MCP endpoint that is only accessible from this machine while the desktop app is running.',
  },
  'settings.mcpPort': {
    'zh-CN': 'MCP 端口',
    en: 'MCP Port',
  },
  'settings.mcpPortDescription': {
    'zh-CN': '默认端点：http://127.0.0.1:32123/mcp',
    en: 'Default endpoint: http://127.0.0.1:32123/mcp',
  },
  'settings.mcpStatusStarting': {
    'zh-CN': '启动中',
    en: 'Starting',
  },
  'settings.mcpStatusRunning': {
    'zh-CN': '运行中',
    en: 'Running',
  },
  'settings.mcpStatusDisabled': {
    'zh-CN': '已禁用',
    en: 'Disabled',
  },
  'settings.mcpStatusPortConflict': {
    'zh-CN': '端口冲突',
    en: 'Port Conflict',
  },
  'settings.mcpStatusError': {
    'zh-CN': '错误',
    en: 'Error',
  },
  'settings.invalidPort': {
    'zh-CN': '请输入 1 到 65535 之间的端口号。',
    en: 'Enter a port number between 1 and 65535.',
  },
  'settings.mcpUsageNote': {
    'zh-CN':
      '外部代理应继续直接在你的仓库里读写文件。InnoCAD Studio MCP 仅负责渲染相关任务，并且每个代理会话都应先调用 {tool} 再使用渲染工具。',
    en: 'External agents should continue reading and writing files directly in your repository. The InnoCAD Studio MCP server only handles rendering tasks, and each agent session should call {tool} before using render tools.',
  },
  'settings.autoDiscoverLibraries': {
    'zh-CN': '自动发现系统库',
    en: 'Auto-discover System Libraries',
  },
  'settings.autoDiscoverLibrariesDescription': {
    'zh-CN': '自动在标准系统位置查找 OpenSCAD 库',
    en: 'Automatically find OpenSCAD libraries in standard system locations',
  },
  'settings.systemPaths': {
    'zh-CN': '系统路径',
    en: 'System Paths',
  },
  'settings.noSystemLibraries': {
    'zh-CN': '未找到系统库',
    en: 'No system libraries found',
  },
  'settings.customPaths': {
    'zh-CN': '自定义路径',
    en: 'Custom Paths',
  },
  'settings.customPathsDescription': {
    'zh-CN': '管理额外的 OpenSCAD 库目录。',
    en: 'Manage additional OpenSCAD library folders.',
  },
  'settings.addPath': {
    'zh-CN': '添加路径',
    en: 'Add Path',
  },
  'settings.noCustomPaths': {
    'zh-CN': '还没有添加自定义库路径',
    en: 'No custom library paths added',
  },
  'settings.removePath': {
    'zh-CN': '移除路径',
    en: 'Remove Path',
  },
  'agentSetup.claude': {
    'zh-CN': '在终端中运行这条命令，将 InnoCAD Studio 注册为一个 MCP 服务。',
    en: 'Run this command in a terminal to register InnoCAD Studio as an MCP service.',
  },
  'agentSetup.cursor': {
    'zh-CN': '把这段配置加入 Cursor 的 MCP 设置，或写入 ~/.cursor/mcp.json。',
    en: 'Add this config to Cursor MCP settings, or write it to ~/.cursor/mcp.json.',
  },
  'agentSetup.codex': {
    'zh-CN': '在终端中运行这条命令，把 InnoCAD Studio MCP 端点添加到 Codex。',
    en: 'Run this command in a terminal to add the InnoCAD Studio MCP endpoint to Codex.',
  },
  'agentSetup.opencode': {
    'zh-CN': '把这段配置加入 OpenCode 的 MCP 设置，或写入 ~/.config/opencode/opencode.json。',
    en: 'Add this config to OpenCode MCP settings, or write it to ~/.config/opencode/opencode.json.',
  },
  'agentSetup.desktopAccess': {
    'zh-CN': '桌面代理接入',
    en: 'Desktop Agent Access',
  },
  'saveToCloud.failure': {
    'zh-CN': '保存到云端失败',
    en: 'Failed to save to the cloud',
  },
  'saveToCloud.button': {
    'zh-CN': '云同步',
    en: 'Cloud Sync',
  },
  'saveToCloud.synced': {
    'zh-CN': '已同步',
    en: 'Synced',
  },
  'saveToCloud.retry': {
    'zh-CN': '重试同步',
    en: 'Retry Sync',
  },
  'saveToCloud.saving': {
    'zh-CN': '自动同步中…',
    en: 'Auto-syncing...',
  },
  'saveToCloud.merging': {
    'zh-CN': '正在合并云端…',
    en: 'Merging cloud files...',
  },
  'saveToCloud.mergeHint': {
    'zh-CN': '本地更改会自动上传；点击可强制拉取云端并安全合并全部文件',
    en: 'Local changes upload automatically. Click to pull and safely merge all cloud files.',
  },
  'saveToCloud.retryTitle': {
    'zh-CN': '云同步暂时失败，将自动重试：{error}',
    en: 'Cloud sync failed temporarily and will retry: {error}',
  },
  'saveToCloud.failureTitle': {
    'zh-CN': '云同步连续失败，自动请求已停止；请手动重试：{error}',
    en: 'Cloud sync failed repeatedly and automatic requests stopped. Retry manually: {error}',
  },
  'saveToCloud.projectFailures': {
    'zh-CN': '{count} 个项目未能同步：{names}。其他项目不受影响，本地数据已保留。',
    en: '{count} project(s) could not sync: {names}. Other projects are unaffected and local data is kept.',
  },
  'saveToCloud.deletionStatusUnavailable': {
    'zh-CN': '暂时无法核对云端删除状态，本轮已上传更改，将自动重试。',
    en: 'Cloud deletion status is temporarily unavailable. Changes were uploaded; sync will retry.',
  },
  'saveToCloud.roundTimeout': {
    'zh-CN': '云同步超时，将自动重试',
    en: 'Cloud sync timed out and will retry',
  },
  'saveToCloud.conversationFailure': {
    'zh-CN': '聊天记录：{error}',
    en: 'Conversation history: {error}',
  },
  'cloudSync.issuesToggle': {
    'zh-CN': '{count} 项需处理',
    en: '{count} need attention',
  },
  'cloudSync.retryingToggle': {
    'zh-CN': '{count} 项重试中',
    en: '{count} retrying',
  },
  'cloudSync.pausedToggle': {
    'zh-CN': '{count} 项仅本地',
    en: '{count} local only',
  },
  'cloudSync.roundToggle': {
    'zh-CN': '同步已暂停',
    en: 'Sync paused',
  },
  'cloudSync.issuesToggleTitle': {
    'zh-CN': '查看同步问题',
    en: 'View sync issues',
  },
  'cloudSync.panelTitle': {
    'zh-CN': '云同步问题',
    en: 'Cloud sync issues',
  },
  'cloudSync.lastSynced': {
    'zh-CN': '上次同步 {time}',
    en: 'Last synced {time}',
  },
  'cloudSync.section.needsAction': {
    'zh-CN': '需要处理',
    en: 'Needs attention',
  },
  'cloudSync.section.retrying': {
    'zh-CN': '自动重试中',
    en: 'Retrying automatically',
  },
  'cloudSync.section.paused': {
    'zh-CN': '仅保存在本机',
    en: 'Kept on this device only',
  },
  'cloudSync.kind.quota.title': {
    'zh-CN': '云存储空间已满',
    en: 'Cloud storage is full',
  },
  'cloudSync.kind.quota.description': {
    'zh-CN': '这次修改只保存在本机。清理不需要的云项目或聊天图片后，再点「立即重试」即可继续同步。',
    en: 'This change is saved on this device only. Remove cloud projects or chat images you no longer need, then retry.',
  },
  'cloudSync.kind.invalidFile.title': {
    'zh-CN': '文件超出大小限制',
    en: 'A file is over the size limit',
  },
  'cloudSync.kind.invalidFile.description': {
    'zh-CN': '{path} 超过单个文件上限 {limit}。精简或拆分这个文件后会自动同步，本地内容已保留。',
    en: '{path} is over the {limit} per-file limit. Shrink or split it and sync resumes automatically. Local content is kept.',
  },
  'cloudSync.kind.invalid.title': {
    'zh-CN': '云端拒绝了这个项目',
    en: 'The cloud rejected this project',
  },
  'cloudSync.kind.invalid.description': {
    'zh-CN': '{message}。本地内容已保留，修改后会自动重试。',
    en: '{message}. Local content is kept; sync retries after you change it.',
  },
  'cloudSync.kind.modelingConflict.title': {
    'zh-CN': '项目包含新版建模数据',
    en: 'The project has newer modeling data',
  },
  'cloudSync.kind.modelingConflict.description': {
    'zh-CN':
      '云端版本带有当前页面无法写入的建模数据，为避免覆盖已暂停上传。请刷新页面更新客户端后重试。',
    en: 'The cloud copy holds modeling data this page cannot write, so uploads stopped to avoid overwriting it. Reload the page to update, then retry.',
  },
  'cloudSync.kind.cloudMissing.title': {
    'zh-CN': '云端副本已不存在',
    en: 'The cloud copy no longer exists',
  },
  'cloudSync.kind.cloudMissing.description': {
    'zh-CN':
      '找不到这个项目的云端记录（可能在其他设备或后台被清理）。本地内容完整保留，但暂时不会上传。可以选择「仅保留本地」。',
    en: 'This project’s cloud record is gone (it may have been removed on another device or by an administrator). Local content is intact but is not uploaded. You can keep it on this device only.',
  },
  'cloudSync.kind.rejected.title': {
    'zh-CN': '同步失败',
    en: 'Sync failed',
  },
  'cloudSync.kind.rejected.description': {
    'zh-CN': '{message}。本地内容已保留。',
    en: '{message}. Local content is kept.',
  },
  'cloudSync.round.title': {
    'zh-CN': '同步已暂停',
    en: 'Sync is paused',
  },
  'cloudSync.round.description': {
    'zh-CN': '{message}。网络恢复后会自动继续，也可以立即重试。',
    en: '{message}. Sync resumes when the connection recovers, or retry now.',
  },
  'cloudSync.conversation.title': {
    'zh-CN': '聊天记录未能同步',
    en: 'Conversation history did not sync',
  },
  'cloudSync.retryAt': {
    'zh-CN': '{time} 自动重试',
    en: 'Retries at {time}',
  },
  'cloudSync.errorCode': {
    'zh-CN': '错误码 {code}',
    en: 'Error code {code}',
  },
  'cloudSync.pausedDescription': {
    'zh-CN': '不会上传或拉取；在其他设备删除后仍会同步删除。',
    en: 'Not uploaded or pulled; a deletion on another device still applies.',
  },
  'cloudSync.action.retry': {
    'zh-CN': '立即重试',
    en: 'Retry now',
  },
  'cloudSync.action.openProject': {
    'zh-CN': '打开项目',
    en: 'Open project',
  },
  'cloudSync.action.pause': {
    'zh-CN': '仅保留本地',
    en: 'Keep local only',
  },
  'cloudSync.action.resume': {
    'zh-CN': '恢复同步',
    en: 'Resume sync',
  },
  'cloudSync.action.copyDiagnostics': {
    'zh-CN': '复制诊断信息',
    en: 'Copy diagnostics',
  },
  'cloudSync.action.close': {
    'zh-CN': '关闭',
    en: 'Close',
  },
  'cloudSync.diagnosticsCopied': {
    'zh-CN': '诊断信息已复制，可以直接粘贴给我们',
    en: 'Diagnostics copied',
  },
  'cloudSync.diagnosticsCopyFailed': {
    'zh-CN': '复制失败，请手动选择文本',
    en: 'Copy failed',
  },
  'cloudSync.pausedToast': {
    'zh-CN': '「{name}」已改为仅保存在本机',
    en: '"{name}" is now kept on this device only',
  },
  'cloudSync.resumedToast': {
    'zh-CN': '「{name}」已恢复云同步',
    en: '"{name}" syncs to the cloud again',
  },
  'aiAccess.builtInTitle': {
    'zh-CN': '内置 AI',
    en: 'Built-in AI',
  },
  'aiAccess.builtInDescription': {
    'zh-CN': '登录后使用由管理员统一配置的服务端托管 AI 模型。',
    en: 'Sign in to use server-managed AI models configured by an administrator.',
  },
  'aiAccess.loadingModels': {
    'zh-CN': '正在加载服务端模型…',
    en: 'Loading server-managed models…',
  },
  'aiAccess.modelCatalogFailed': {
    'zh-CN': '服务端模型加载失败，请重试。',
    en: 'Could not load the server-managed models. Try again.',
  },
  'aiAccess.retryModels': {
    'zh-CN': '重试加载',
    en: 'Retry loading',
  },
  'aiAccess.desktopTitle': {
    'zh-CN': '桌面代理接入',
    en: 'Desktop Agent Access',
  },
  'aiAccess.panelTitle': {
    'zh-CN': '使用内置 AI 或 InnoCAD Studio MCP',
    en: 'Use built-in AI or InnoCAD Studio MCP',
  },
  'aiAccess.panelDescription': {
    'zh-CN': '登录后使用服务端托管 AI，或通过 MCP 将桌面代理连接到 InnoCAD Studio。',
    en: 'Sign in to use server-managed AI, or connect a desktop agent over MCP.',
  },
  'aiAccess.desktopOnly': {
    'zh-CN':
      '仅桌面版支持。外部代理通过 MCP 使用 InnoCAD Studio 时，请保持 InnoCAD Studio 运行，并先选择工作区后再调用渲染工具。',
    en: 'Desktop only. When external agents use InnoCAD Studio over MCP, keep InnoCAD Studio running and choose a workspace before calling render tools.',
  },
  'ai.error.network': {
    'zh-CN': '无法连接到 AI 服务，请检查网络连接。',
    en: 'Could not reach the AI service. Check your internet connection.',
  },
  'ai.error.failed': {
    'zh-CN': '请求失败：{message}',
    en: 'Failed: {message}',
  },
  'ai.error.conversationRouteUnavailable': {
    'zh-CN':
      '{message}。这个对话绑定的模型通道已被管理员修改或停用，请新建对话，或切换档位后重试。',
    en: '{message}. An administrator changed or disabled the model channel this conversation uses. Start a new conversation, or switch tiers and try again.',
  },
  'ai.error.invalidRequest': {
    'zh-CN':
      '当前模型不接受此请求的参数（{message}）。请切换档位，或联系管理员在模型服务中检测该模型。',
    en: 'The selected model rejected this request ({message}). Switch tiers, or ask an administrator to check this model in Model Services.',
  },
  'ai.error.noVision': {
    'zh-CN': '当前模型不支持图片输入，请切换到支持视觉的模型后重试。',
    en: 'The selected model does not support image inputs. Switch to a vision-capable model and try again.',
  },
  'ai.modelRequiresVision': {
    'zh-CN': '当前对话包含图片',
    en: 'Current conversation contains images',
  },
  'ai.error.visionUnknown': {
    'zh-CN': '当前模型可能会拒绝图片输入。如果请求失败，请切换到支持视觉的模型后重试。',
    en: 'This model may reject image inputs. If the request fails, switch to a vision-capable model and try again.',
  },
  'ai.error.apiKeyMissing': {
    'zh-CN': '当前没有可用的服务端托管模型，请联系管理员',
    en: 'No server-managed AI model is available. Contact an administrator.',
  },
  'ai.error.modelCatalogRefreshFailed': {
    'zh-CN': '无法获取最新模型配置，请检查网络后重试。',
    en: 'Could not refresh the latest model configuration. Check your connection and try again.',
  },
  'ai.error.modelUnavailable': {
    'zh-CN': '当前选择的模型档位已不可用（可能已被管理员调整），请重新选择后重试。',
    en: 'The selected model tier is no longer available. Choose another model and try again.',
  },
  'ai.error.toolBudgetTotal': {
    'zh-CN':
      '本轮已执行 {count} 次工具调用，达到总次数上限，已自动暂停。已保留当前修改；可检查结果后发送新消息继续。',
    en: 'Paused after {count} tool executions in this turn. Your changes are preserved; review them and send a new message to continue.',
  },
  'ai.error.toolBudgetPerTool': {
    'zh-CN':
      '工具 {tool} 在本轮已执行 {count} 次，达到单工具上限，已自动暂停。已保留当前修改；请检查是否需要调整需求后继续。',
    en: 'Paused because {tool} ran {count} times in this turn. Your changes are preserved; review the approach before continuing.',
  },
  'ai.error.toolBudgetUnchanged': {
    'zh-CN':
      '连续 {count} 次工具调用未改变模型源文件或渲染目标，已自动暂停以避免空转。已保留当前结果；可补充要求后继续。',
    en: 'Paused after {count} consecutive tool executions without a model source or render-target change. Your results are preserved; clarify the next step to continue.',
  },
  'ai.error.stepBudget': {
    'zh-CN': '工具调用已达到步骤上限（{count}），因此停止在最终 AI 总结之前。',
    en: 'Stopped before the final AI summary because the tool step budget ({count}) was reached.',
  },
  'ai.error.incompleteFinish': {
    'zh-CN': '模型响应未正常完成（{reason}）。已保留当前结果，但不要将其视为已完成。',
    en: 'The model response did not finish normally ({reason}). The partial result was kept, but it is not complete.',
  },
  'ai.error.reasoningOutputLimit': {
    'zh-CN':
      '模型把本次输出额度都用在了思考上，还没来得及生成回答或调用工具。已保留之前的结果。可以回复「先做一个简化版本，再逐步加细节」继续；也可以请管理员提高该模型的输出上限。',
    en: 'The model spent its whole output allowance on reasoning before producing an answer or tool call. Earlier results are preserved. Reply “Make a simplified version first, then add detail step by step” to continue, or ask an administrator to raise this model’s output limit.',
  },
  'ai.error.outputLimit': {
    'zh-CN': '模型达到本次输出上限，回答尚未完成。已保留已生成的内容和修改，可要求模型分步继续。',
    en: 'The model reached its output limit before finishing. Generated content and changes are preserved; ask it to continue in smaller steps.',
  },
  'ai.error.emptyResponse': {
    'zh-CN':
      '模型连续返回空回复，没有给出答复或调用工具。已完成的修改都已保留，可以回复「继续」接着做，或切换档位后再试。',
    en: 'The model kept returning empty replies without an answer or tool call. Completed changes are kept; reply “continue” to resume, or switch tiers and try again.',
  },
  'ai.error.reasoningRecoveryEmpty': {
    'zh-CN':
      '补救请求仍然没有生成回答或调用工具，已停止重试。可以回复「先做一个简化版本，再逐步加细节」继续；也可以请管理员提高该模型的输出上限。',
    en: 'The recovery request still produced no answer or tool call, so retries stopped. Reply “Make a simplified version first, then add detail step by step” to continue, or ask an administrator to raise this model’s output limit.',
  },
  'ai.error.unverifiedChanges': {
    'zh-CN': '项目已修改，但最后一次修改后尚未同时通过编译诊断和预览证据检查，请继续验证。',
    en: 'The project was modified, but the final change was not followed by both clean diagnostics and preview evidence. Continue verification.',
  },
  'ai.error.insufficientCredits': {
    'zh-CN': '积分不足，请兑换套餐后重试。',
    en: 'Insufficient credits. Redeem a plan card and try again.',
  },
  'ai.error.providerAuthentication': {
    'zh-CN': '当前模型的服务端 API Key 无效，请联系管理员检查模型配置。',
    en: "The selected model's server-side API key is invalid. Contact an administrator.",
  },
  'billing.lowBalanceWarning': {
    'zh-CN': '积分即将用完（剩余 {credits}），请及时兑换套餐。',
    en: 'Credits are running low ({credits} left). Redeem a plan card soon.',
  },
} as const;

type MessageKey = keyof typeof MESSAGES;

function formatMessage(template: string, vars?: Record<string, string | number>): string {
  if (!vars) {
    return template;
  }

  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = vars[key];
    return value === undefined ? `{${key}}` : String(value);
  });
}

function parseStoredLocale(): AppLocale {
  if (typeof window === 'undefined') {
    return DEFAULT_LOCALE;
  }

  try {
    const stored = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!stored) {
      return DEFAULT_LOCALE;
    }
    const parsed = JSON.parse(stored) as {
      appearance?: { locale?: unknown };
    };
    return parsed.appearance?.locale === 'en' ? 'en' : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function translate(
  locale: AppLocale,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const entry = MESSAGES[key];
  return formatMessage(entry[locale] ?? entry[DEFAULT_LOCALE], vars);
}

export function getStoredLocale(): AppLocale {
  return parseStoredLocale();
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return translate(parseStoredLocale(), key, vars);
}

export function useI18n() {
  const [settings] = useSettings();
  const locale = settings.appearance.locale;

  return {
    locale,
    t: (key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
  };
}
