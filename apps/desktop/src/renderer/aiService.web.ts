import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import {
  buildAgentWebSearchTools,
  buildNativeWebSearchTools,
  buildTools as buildSharedTools,
  createModel,
  resolveAiProviderBaseUrl,
  VISION_TOOL_NAMES,
  type AiToolCallbacks,
} from '../../../ui/src/services/aiService';

export {
  buildAgentWebSearchTools,
  buildNativeWebSearchTools,
  createModel,
  resolveAiProviderBaseUrl,
  VISION_TOOL_NAMES,
};
export type { AiToolCallbacks };

type ExecutableTool = {
  execute: (
    input: Record<string, unknown>,
    options?: { abortSignal?: AbortSignal }
  ) => Promise<unknown> | unknown;
};

function getScopedProjectPath(callbacks: AiToolCallbacks): string | null {
  return callbacks.getActiveProjectPath() ?? callbacks.getRenderTargetPath();
}

function scopeCallbacksToActiveProject(callbacks: AiToolCallbacks): AiToolCallbacks {
  const isActiveProjectPath = (path: string) => path === getScopedProjectPath(callbacks);
  const outsideScopeError = () => {
    const scopedPath = getScopedProjectPath(callbacks);
    return scopedPath
      ? `the Web AI chat is scoped to ${scopedPath}`
      : 'no active Web project is available';
  };

  return {
    ...callbacks,
    listProjectFiles: () => {
      const scopedPath = getScopedProjectPath(callbacks);
      return scopedPath && callbacks.readProjectFile(scopedPath) !== null ? [scopedPath] : [];
    },
    readProjectFile: (path) => (isActiveProjectPath(path) ? callbacks.readProjectFile(path) : null),
    getRenderTargetPath: () => getScopedProjectPath(callbacks),
    createProjectFile: (path, content, abortSignal) => {
      if (!isActiveProjectPath(path)) return Promise.resolve(outsideScopeError());
      return abortSignal
        ? callbacks.createProjectFile(path, content, abortSignal)
        : callbacks.createProjectFile(path, content);
    },
    editProjectFile: (path, oldString, newString, abortSignal) => {
      if (!isActiveProjectPath(path)) return Promise.resolve(outsideScopeError());
      return abortSignal
        ? callbacks.editProjectFile(path, oldString, newString, abortSignal)
        : callbacks.editProjectFile(path, oldString, newString);
    },
    setRenderTarget: (path) =>
      isActiveProjectPath(path) ? callbacks.setRenderTarget(path) : false,
  };
}

function asExecutable(toolCandidate: unknown): ExecutableTool {
  return toolCandidate as ExecutableTool;
}

export function buildTools(callbacks: AiToolCallbacks): ToolSet {
  const scopedCallbacks = scopeCallbacksToActiveProject(callbacks);
  const sharedTools = buildSharedTools(scopedCallbacks) as ToolSet & {
    create_file?: unknown;
  };
  const { create_file: _createFile, ...tools } = sharedTools;

  return {
    ...tools,
    get_project_context: tool({
      description:
        'Get the current web file context. This AI chat is scoped to the active editor file; use read_file with no arguments to read that file.',
      inputSchema: z.object({}),
      execute: async () => {
        const scopedPath = getScopedProjectPath(callbacks);
        const result = await asExecutable(sharedTools.get_project_context).execute({});
        return [
          scopedPath
            ? `Web AI chat is scoped to: ${scopedPath}`
            : 'Web AI chat has no active file.',
          "Other Web projects are outside this chat's file-tool scope.",
          '',
          String(result),
        ].join('\n');
      },
    }),
    read_file: tool({
      description:
        'Read up to 400 lines from the active editor file for this web AI chat. This tool takes no path because the chat is file-scoped; use start_line/end_line to page through large files.',
      inputSchema: z.object({
        start_line: z.number().int().positive().optional(),
        end_line: z.number().int().positive().optional(),
      }),
      execute: async ({ start_line, end_line }) => {
        const scopedPath = getScopedProjectPath(callbacks);
        if (!scopedPath) {
          return '❌ No active file is available.';
        }
        return asExecutable(sharedTools.read_file).execute({
          path: scopedPath,
          start_line,
          end_line,
        });
      },
    }),
    apply_edit: tool({
      description:
        'Apply a small, localized exact string replacement to an authored active file. Never use this on a blank or untouched default starter: initialize it once with replace_file containing the complete final model. For a 3D request, do not save an intermediate top-level 2D model. This tool takes no file_path because the chat is file-scoped. Before calling, read_file and copy a short unique substring; when changing one value or sign, send only that complete changed line. CRLF/LF differences are handled automatically.',
      inputSchema: z.object({
        old_string: z.string().describe('The exact text to find in the active file'),
        new_string: z.string().describe('The replacement text'),
      }),
      execute: async ({ old_string, new_string }, options) => {
        const scopedPath = getScopedProjectPath(callbacks);
        if (!scopedPath) {
          return '❌ No active file is available.';
        }

        return asExecutable(sharedTools.apply_edit).execute(
          {
            file_path: scopedPath,
            old_string,
            new_string,
          },
          options
        );
      },
    }),
    replace_file: tool({
      description:
        'Atomically replace the complete contents of the active editor file. Use this once to initialize a blank or untouched starter with the complete final model. For a 3D request, the first saved source must already produce 3D geometry, not an intermediate top-level 2D stage. Authored user content requires inspection first; exact revisions written by tools earlier in this turn can be corrected directly. The operation fails safely if the file changes after its starter, read, or same-turn tool snapshot.',
      inputSchema: z.object({
        new_content: z.string().describe('The complete new OpenSCAD source for the active file.'),
      }),
      execute: async ({ new_content }, options) => {
        const scopedPath = getScopedProjectPath(callbacks);
        if (!scopedPath) {
          return '❌ No active file is available.';
        }

        return asExecutable(sharedTools.replace_file).execute(
          {
            file_path: scopedPath,
            new_content,
          },
          options
        );
      },
    }),
    get_diagnostics: tool({
      description: 'Get current OpenSCAD compilation errors and warnings',
      inputSchema: z.object({}),
      execute: async () => {
        const result = await asExecutable(sharedTools.get_diagnostics).execute({});
        if (typeof result === 'string' && result.startsWith('❌ No render target set.')) {
          return '❌ No render target set. Use set_render_target to select the active file as the render target.';
        }
        return result;
      },
    }),
    set_render_target: tool({
      description:
        'Set the active editor file as the render target for this web AI chat. This tool takes no file_path because the chat is file-scoped.',
      inputSchema: z.object({}),
      execute: async () => {
        const scopedPath = getScopedProjectPath(callbacks);
        if (!scopedPath) {
          return '❌ No active file is available.';
        }

        return asExecutable(sharedTools.set_render_target).execute({
          file_path: scopedPath,
        });
      },
    }),
  };
}
