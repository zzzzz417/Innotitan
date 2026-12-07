import { loader } from '@monaco-editor/react';
// editor.all registers every editor feature contribution (find widget, context
// menu, folding, suggest, …). The bare editor.api entry ships none of them,
// which silently disables in-editor search among other things.
import 'monaco-editor/esm/vs/editor/editor.all.js';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';

let isConfigured = false;

/**
 * Point @monaco-editor/react at the installed ESM build before any editor mounts.
 *
 * Without this, its loader falls back to downloading Monaco from jsDelivr at runtime.
 * Vite emits EditorWorker as a versioned, same-origin asset for Web production builds.
 */
export function configureLocalMonaco(): void {
  if (isConfigured) return;

  window.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
  };
  loader.config({ monaco });
  isConfigured = true;
}
