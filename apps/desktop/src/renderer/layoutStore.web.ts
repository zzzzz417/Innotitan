export * from '../../../ui/src/stores/layoutStore';

import { openPanel as openSharedPanel } from '../../../ui/src/stores/layoutStore';
import { loadSettings } from '../../../ui/src/stores/settingsStore';
import { consumeEditorFocusSuppression } from './editorFocusPolicy.web';

export function openPanel(panelId: string, component: string, title: string): void {
  if (
    panelId === 'editor' &&
    consumeEditorFocusSuppression() &&
    loadSettings().ui.defaultLayoutPreset === 'ai-first'
  ) {
    return;
  }

  openSharedPanel(panelId, component, title);
}
