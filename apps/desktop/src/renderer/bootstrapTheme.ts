import { loadSettings } from '@ui/stores/settingsStore';
import { applyTheme, getTheme } from '@ui/themes';

export function applyStoredTheme(): void {
  const settings = loadSettings();
  applyTheme(getTheme(settings.appearance.theme));
}
