import { parseIncludes, stripCommentsAndStrings } from '../utils/includeParser';
import { normalizeProjectRelativePath } from '../utils/projectFilePaths';

interface SourceFile {
  content: string;
}

export interface CommunityPublicationSnapshot {
  sourceCode: string;
  files: Record<string, string>;
  renderTarget: string | null;
  error: string;
}

/** Publish the selected model and its dependencies, never the whole private workspace. */
export function buildCommunityPublicationSnapshot(
  workspaceFiles: Record<string, SourceFile>,
  renderTarget: string | null
): CommunityPublicationSnapshot {
  const files: Record<string, string> = {};
  let error = '';
  if (
    !renderTarget ||
    normalizeProjectRelativePath(renderTarget) !== renderTarget ||
    !renderTarget.toLowerCase().endsWith('.scad') ||
    !Object.prototype.hasOwnProperty.call(workspaceFiles, renderTarget)
  ) {
    return { sourceCode: '', files, renderTarget: null, error: '请先选择要发布的模型。' };
  }

  const visit = (filePath: string) => {
    if (error || Object.prototype.hasOwnProperty.call(files, filePath)) return;
    const source = workspaceFiles[filePath]?.content;
    if (source === undefined) {
      error = `缺少依赖文件 ${filePath}，请先将它加入项目再发布。`;
      return;
    }
    if (!/\.(?:scad|h)$/i.test(filePath)) {
      error = '社区暂时只支持包含 SCAD 和头文件的模型。';
      return;
    }
    files[filePath] = source;
    if (/\b(?:import|surface)\s*\(/.test(stripCommentsAndStrings(source))) {
      error = '社区暂不支持导入外部网格、图片或高度图的模型。';
      return;
    }
    const directory = filePath.includes('/')
      ? filePath.slice(0, filePath.lastIndexOf('/') + 1)
      : '';
    for (const directive of parseIncludes(source)) {
      const reference = directive.path;
      const resolved = normalizeProjectRelativePath(`${directory}${reference}`);
      if (!resolved || /^(?:\/|[A-Za-z]:)|\\/.test(reference) || reference.includes('\0')) {
        error = `依赖 ${reference} 位于项目目录之外，无法发布。`;
        return;
      }
      visit(resolved);
    }
  };
  visit(renderTarget);
  return { sourceCode: workspaceFiles[renderTarget].content, files, renderTarget, error };
}
