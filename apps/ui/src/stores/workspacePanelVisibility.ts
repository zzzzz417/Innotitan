import type { DockviewApi } from 'dockview';
import { loadSettings } from './settingsStore';

/** Apply the saved Web preference after installing the desktop preset. */
export function restoreWebChatVisibility(api: DockviewApi): void {
  const chat = api.getPanel('ai-chat');
  const preview = api.getPanel('preview');
  // A grouped/mobile layout must never hide the model along with its chat tab.
  if (!chat || !preview || chat.group.id === preview.group.id) return;
  chat.group.api.setVisible(loadSettings().ui.workspaceChatVisible);
}
