let suppressNextEditorFocus = false;

export function suppressNextEditorFocusForFileSwitch(): void {
  suppressNextEditorFocus = true;
}

export function consumeEditorFocusSuppression(): boolean {
  if (!suppressNextEditorFocus) return false;
  suppressNextEditorFocus = false;
  return true;
}
