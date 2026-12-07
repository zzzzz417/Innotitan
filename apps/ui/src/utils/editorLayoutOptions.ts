import type * as Monaco from 'monaco-editor';

export function getEditorViewportOptions(
  mobileLayout: boolean
): Monaco.editor.IStandaloneEditorConstructionOptions {
  if (!mobileLayout) {
    return {
      wordWrap: 'off',
      scrollbar: { horizontal: 'auto' },
    };
  }

  return {
    wordWrap: 'on',
    wrappingIndent: 'same',
    wrappingStrategy: 'advanced',
    wordBreak: 'normal',
    scrollBeyondLastColumn: 0,
    lineNumbersMinChars: 3,
    lineDecorationsWidth: 8,
    glyphMargin: false,
    folding: false,
    scrollbar: {
      horizontal: 'hidden',
      horizontalScrollbarSize: 0,
      horizontalSliderSize: 0,
      alwaysConsumeMouseWheel: false,
    },
  };
}
