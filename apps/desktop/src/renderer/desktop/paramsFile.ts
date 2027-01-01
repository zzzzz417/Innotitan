// 多文件模型的参数面板。尺寸在 params.scad 里，主文件和零件文件都 `include` 它。面板只认一份源码，
// 所以把正在看的文件和参数文件接成一份给它，改完再拆开，各自写回去。
//
// 哪个是参数文件，和内核 `project.rs` 的 `params_file` 用同一条规则。

import { eventBus } from '@ui/platform/eventBus';
import { getProjectState, useProjectStore } from '@ui/stores/projectStore';
import { parseCustomizerParams } from '@ui/utils/customizer/parser';
import type { CustomizerTab } from '@ui/utils/customizer/types';

type Files = ReturnType<typeof getProjectState>['files'];

const SEPARATOR = '\n/* \u0001 params \u0001 */\n';

function joinSources(main: string, params: string): string {
  return main + SEPARATOR + params;
}

/** `offset` 是参数文件在接好的源码里从哪开始。 */
function splitSources(code: string): { main: string; params: string | null; offset: number } {
  const at = code.indexOf(SEPARATOR);
  if (at < 0) return { main: code, params: null, offset: 0 };
  const offset = at + SEPARATOR.length;
  return { main: code.slice(0, at), params: code.slice(offset), offset };
}

function resolve(from: string, name: string): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const step of name.split('/')) {
    if (step === '' || step === '.') continue;
    if (step !== '..') parts.push(step);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join('/');
}

/** `path` 直接 `include` 的 `params.scad` 或 `<名称>-params.scad`；没有就是 null。 */
function findParamsFile(path: string, source: string, exists: (path: string) => boolean): string | null {
  for (const [, name] of source.matchAll(/^[ \t]*include\s*<([^>\n]+)>/gm)) {
    if (!/(^|\/)([^/]*-)?params\.scad$/.test(name!)) continue;
    const found = resolve(path, name!);
    // 所有项目在一棵树上，第一段是项目键：不能指到别的项目里。
    if (found && found !== path && found.split('/')[0] === path.split('/')[0] && exists(found)) return found;
  }
  return null;
}

function joined(target: string | null, files: Files, pick: (file: Files[string]) => string): string {
  const main = target ? files[target] : undefined;
  if (!main) return '';
  const path = findParamsFile(target!, main.content, (candidate) => candidate in files);
  return path ? joinSources(pick(main), pick(files[path]!)) : pick(main);
}

/** 面板用的源码，和“恢复默认”用的原始源码。 */
export function useCustomizerSource(): { code: string; baseline: string } {
  const code = useProjectStore((state) => joined(state.renderTargetPath, state.files, (file) => file.content));
  const baseline = useProjectStore((state) =>
    joined(state.renderTargetPath, state.files, (file) => file.customizerBaseContent ?? file.content)
  );
  return { code, baseline };
}

/** 参数文件的行号从这里排起：主文件多一行少一行，不影响它的参数和原始值对上。 */
const LINE_BASE = 100_000;

/** 分别解析两份再合起来，位置换算成接好的那份里的。 */
export function parseJoinedParams(code: string): CustomizerTab[] {
  const { main, params, offset } = splitSources(code);
  const tabs = parseCustomizerParams(main);
  if (params === null) return tabs;
  for (const tab of parseCustomizerParams(params)) {
    const moved = tab.params.map((param) => ({
      ...param,
      line: param.line + LINE_BASE,
      valueStartIndex: param.valueStartIndex === undefined ? undefined : param.valueStartIndex + offset,
      valueEndIndex: param.valueEndIndex === undefined ? undefined : param.valueEndIndex + offset,
    }));
    const same = tabs.find((known) => known.name === tab.name);
    if (same) same.params.push(...moved);
    else tabs.push({ ...tab, params: moved });
  }
  return tabs;
}

/** 面板改完：哪个文件变了就写哪个，并刷新预览。 */
export function emitJoined(code: string): void {
  const { files, renderTargetPath: target } = getProjectState();
  if (!target || !files[target]) return;
  const { main, params } = splitSources(code);
  const path = params === null ? null : findParamsFile(target, files[target].content, (candidate) => candidate in files);
  const edits: Array<[string, string | null]> = [[target, main], ...(path ? [[path, params] as [string, string | null]] : [])];
  for (const [projectPath, next] of edits) {
    if (next !== null && files[projectPath]!.content !== next) {
      eventBus.emit('code-updated', { code: next, source: 'customizer', projectPath });
    }
  }
}
