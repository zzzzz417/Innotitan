import { getStoredLocale, t } from '../i18n';
import type { ToolCallState } from '../types/aiChat';

const TOOL_DISPLAY_NAMES: Record<string, string> = {
  get_project_context: '读取项目',
  list_folder_contents: '读取文件目录',
  read_file: '读取文件',
  get_preview_screenshot: '查看预览',
  inspect_geometry: '检查几何体',
  get_orthographic_views: '查看正交视图',
  get_section_view: '查看剖面',
  analyze_reference_images: '分析参考图',
  compare_reference_to_render: '对比参考图',
  update_design_state: '更新设计状态',
  apply_edit: '更新模型',
  replace_file: '重写模型',
  create_file: '创建文件',
  set_render_target: '设置预览文件',
  get_diagnostics: '检查结果',
  validate_step_export: '验证 CAD STEP',
  trigger_render: '更新预览',
  set_measurement_unit: '设置单位',
  web_search: '联网搜索',
  google_search: '联网搜索',
  update_project_name: '更新项目名',
  ask_user: '向你确认',
  enable_modeling_tools: '启用建模工具',
  list_modeling_templates: '查看建模模板',
  get_modeling_template: '读取建模模板',
  get_modeling_spec: '读取建模规格',
  set_modeling_spec: '写入建模规格',
  validate_modeling_spec: '校验建模规格',
  list_model_parts: '列出零件',
  measure_model_parts: '测量零件',
  bind_modeling_measurement: '绑定测量',
};

export function getToolDisplayName(toolName: string): string {
  if (getStoredLocale() !== 'zh-CN') return toolName;
  return TOOL_DISPLAY_NAMES[toolName] ?? toolName.replace(/_/g, ' ');
}

export interface ToolCallSummaryInput {
  toolName: string;
  state: ToolCallState;
  args?: Record<string, unknown>;
  result?: unknown;
}

export interface ToolCallSummary {
  /** What the call did, in words ("Read main.scad · lines 1–40"). */
  title: string;
  /** A one-line conclusion drawn from the result, when there is a meaningful one. */
  outcome: string | null;
  /** The tool ran but reported that nothing took effect. */
  rejected: boolean;
}

const MAX_TITLE_VALUE_CHARS = 40;

function stringArg(args: Record<string, unknown> | undefined, key: string): string | null {
  const value = args?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numberArg(args: Record<string, unknown> | undefined, key: string): number | null {
  const value = args?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clip(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ');
  return singleLine.length > MAX_TITLE_VALUE_CHARS
    ? `${singleLine.slice(0, MAX_TITLE_VALUE_CHARS - 1)}…`
    : singleLine;
}

function fileLabel(path: string | null): string {
  if (!path) return t('aiPanel.tool.currentFile');
  return clip(path.split('/').filter(Boolean).pop() ?? path);
}

function lineCount(text: string | null): number {
  if (!text) return 0;
  return text.replace(/\n$/, '').split('\n').length;
}

/** Tool results are either the model-facing text or an `{ status, message }` object. */
function resultText(result: unknown): string | null {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const message = (result as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return null;
}

function isRejectedResult(result: unknown): boolean {
  const text = resultText(result)?.trimStart() ?? '';
  if (text.startsWith('❌')) return true;
  if (result && typeof result === 'object') {
    const status = (result as { status?: unknown }).status;
    return typeof status === 'string' && status !== 'success';
  }
  return false;
}

const VIEW_LABEL_KEYS = {
  current: 'aiPanel.tool.view.current',
  front: 'aiPanel.tool.view.front',
  back: 'aiPanel.tool.view.back',
  top: 'aiPanel.tool.view.top',
  bottom: 'aiPanel.tool.view.bottom',
  left: 'aiPanel.tool.view.left',
  right: 'aiPanel.tool.view.right',
  isometric: 'aiPanel.tool.view.isometric',
  custom: 'aiPanel.tool.view.custom',
} as const;

function viewLabel(view: string): string {
  const key = VIEW_LABEL_KEYS[view as keyof typeof VIEW_LABEL_KEYS];
  return key ? t(key) : view;
}

function describeTitle(toolName: string, args: Record<string, unknown> | undefined): string {
  switch (toolName) {
    case 'get_project_context':
      return t('aiPanel.tool.readProject');
    case 'list_folder_contents':
      return t('aiPanel.tool.listFolder', {
        path: clip(stringArg(args, 'path') ?? t('aiPanel.tool.projectRoot')),
      });
    case 'read_file': {
      const title = t('aiPanel.tool.readFile', { file: fileLabel(stringArg(args, 'path')) });
      const start = numberArg(args, 'start_line');
      const end = numberArg(args, 'end_line');
      if (start !== null && end !== null) {
        return `${title} · ${t('aiPanel.tool.lineRange', { start, end })}`;
      }
      if (start !== null && start > 1) {
        return `${title} · ${t('aiPanel.tool.lineFrom', { start })}`;
      }
      return title;
    }
    case 'get_preview_screenshot': {
      if (numberArg(args, 'azimuth') !== null || numberArg(args, 'elevation') !== null) {
        return t('aiPanel.tool.previewView', { view: viewLabel('custom') });
      }
      const view = stringArg(args, 'view');
      return view && view !== 'current'
        ? t('aiPanel.tool.previewView', { view: viewLabel(view) })
        : t('aiPanel.tool.preview');
    }
    case 'get_orthographic_views': {
      const views = Array.isArray(args?.views)
        ? args.views.filter((view): view is string => typeof view === 'string')
        : [];
      return views.length > 0
        ? t('aiPanel.tool.orthoViews', { views: views.map(viewLabel).join(' / ') })
        : getToolDisplayName(toolName);
    }
    case 'get_section_view': {
      const axis = stringArg(args, 'axis');
      const position = numberArg(args, 'position');
      return axis && position !== null
        ? t('aiPanel.tool.sectionView', { axis: axis.toUpperCase(), position })
        : getToolDisplayName(toolName);
    }
    case 'inspect_geometry': {
      const mode = stringArg(args, 'model_mode');
      if (mode === 'parts') return t('aiPanel.tool.inspectParts');
      if (mode === 'assembly') return t('aiPanel.tool.inspectAssembly');
      return t('aiPanel.tool.inspectGeometry');
    }
    case 'apply_edit':
      return t('aiPanel.tool.editFile', { file: fileLabel(stringArg(args, 'file_path')) });
    case 'replace_file':
      return t('aiPanel.tool.rewriteFile', { file: fileLabel(stringArg(args, 'file_path')) });
    case 'create_file':
      return t('aiPanel.tool.createFile', { file: fileLabel(stringArg(args, 'file_path')) });
    case 'set_render_target':
      return t('aiPanel.tool.setRenderTarget', { file: fileLabel(stringArg(args, 'file_path')) });
    case 'get_diagnostics':
      return t('aiPanel.tool.diagnostics');
    case 'validate_step_export':
      return t('aiPanel.tool.validateStep');
    case 'trigger_render':
      return t('aiPanel.tool.render');
    case 'set_measurement_unit': {
      const unit = stringArg(args, 'unit');
      return unit ? t('aiPanel.tool.setUnit', { unit }) : getToolDisplayName(toolName);
    }
    case 'web_search':
    case 'google_search': {
      const query = stringArg(args, 'query');
      return query
        ? t('aiPanel.tool.search', { query: clip(query) })
        : getToolDisplayName(toolName);
    }
    case 'update_project_name': {
      const name = stringArg(args, 'name');
      return name ? t('aiPanel.tool.rename', { name: clip(name) }) : getToolDisplayName(toolName);
    }
    default:
      return getToolDisplayName(toolName);
  }
}

function diagnosticsOutcome(text: string): string | null {
  if (text.startsWith('✅')) return t('aiPanel.tool.outcome.clean');
  const errors = (text.match(/^\[Error\]/gm) ?? []).length;
  const warnings = (text.match(/^\[Warning\]/gm) ?? []).length;
  const parts = [
    errors > 0 ? t('aiPanel.tool.outcome.errors', { count: errors }) : '',
    warnings > 0 ? t('aiPanel.tool.outcome.warnings', { count: warnings }) : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function geometryOutcome(text: string): string | null {
  const size = /Bounding box: ([-\d.]+ × [-\d.]+ × [-\d.]+)/.exec(text)?.[1];
  const shells = Number(/Model: (\d+) shell/.exec(text)?.[1] ?? NaN);
  const parts = [
    size ? `${size} mm` : '',
    Number.isFinite(shells) ? t('aiPanel.tool.outcome.solids', { count: shells }) : '',
    /NOT watertight/.test(text) ? t('aiPanel.tool.outcome.notWatertight') : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function describeOutcome(input: ToolCallSummaryInput): string | null {
  const { toolName, args, result } = input;
  const text = resultText(result)?.trim() ?? '';
  switch (toolName) {
    case 'get_project_context': {
      const count = /Project files \((\d+) total\)/.exec(text)?.[1];
      return count ? t('aiPanel.tool.outcome.files', { count: Number(count) }) : null;
    }
    case 'read_file': {
      const total = /^\[Lines \d+-\d+ of (\d+)/.exec(text)?.[1];
      return total ? t('aiPanel.tool.outcome.totalLines', { count: Number(total) }) : null;
    }
    case 'replace_file':
    case 'create_file': {
      const content = stringArg(args, toolName === 'replace_file' ? 'new_content' : 'content');
      return content ? t('aiPanel.tool.outcome.codeLines', { count: lineCount(content) }) : null;
    }
    case 'apply_edit': {
      const added = stringArg(args, 'new_string');
      const removed = stringArg(args, 'old_string');
      return added !== null || removed !== null
        ? t('aiPanel.tool.outcome.diff', { added: lineCount(added), removed: lineCount(removed) })
        : null;
    }
    case 'get_diagnostics':
      return diagnosticsOutcome(text);
    case 'inspect_geometry':
      return geometryOutcome(text);
    case 'validate_step_export':
      return text.startsWith('✅') ? t('aiPanel.tool.outcome.passed') : null;
    case 'update_project_name':
      return text.startsWith('Project name unchanged')
        ? t('aiPanel.tool.outcome.nameUnchanged')
        : null;
    default:
      return null;
  }
}

/**
 * Turn a tool call into two human lines, the way a timeline reads: what was done, and what
 * came of it. Derived from arguments and result without exposing either verbatim.
 */
export function summarizeToolCall(input: ToolCallSummaryInput): ToolCallSummary {
  const title = describeTitle(input.toolName, input.args);
  if (input.state !== 'completed') return { title, outcome: null, rejected: false };
  if (isRejectedResult(input.result)) {
    return { title, outcome: t('aiPanel.tool.outcome.notApplied'), rejected: true };
  }
  return { title, outcome: describeOutcome(input), rejected: false };
}
