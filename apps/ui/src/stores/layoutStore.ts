import type { DockviewApi, SerializedDockview } from 'dockview';
import { t } from '../i18n';

const LAYOUT_STORAGE_KEY = 'innocad-studio-layout';
export const MOBILE_LAYOUT_MEDIA_QUERY = '(max-width: 767px)';

export type WorkspacePreset =
  | 'default'
  | 'ai-first'
  | 'customizer-first'
  | 'wide-editor'
  | 'wide-preview'
  | 'minimal';
export type LayoutMode = 'desktop' | 'mobile';

let dockviewApi: DockviewApi | null = null;

export function getDockviewApi(): DockviewApi | null {
  return dockviewApi;
}

export function setDockviewApi(api: DockviewApi | null): void {
  dockviewApi = api;
}

export function lockEditorGroup(api: DockviewApi) {
  const editorPanel = api.getPanel('editor');
  if (editorPanel) {
    const group = editorPanel.api.group;
    group.locked = 'no-drop-target';
    group.header.hidden = true;
  }
}

function getPanelTitle(panelId: 'editor' | 'preview' | 'customizer' | 'console' | 'ai-chat') {
  switch (panelId) {
    case 'editor':
      return t('panel.editor');
    case 'preview':
      return t('panel.preview');
    case 'customizer':
      return t('panel.customizer');
    case 'console':
      return t('panel.console');
    case 'ai-chat':
    default:
      return 'AI';
  }
}

function addMobilePanels(api: DockviewApi) {
  api.addPanel({ id: 'preview', component: 'preview', title: getPanelTitle('preview') });
  const previewPanel = api.getPanel('preview');
  if (!previewPanel) {
    return;
  }

  const groupId = previewPanel.group.id;
  api.addPanel({
    id: 'customizer',
    component: 'customizer',
    title: getPanelTitle('customizer'),
    position: { referenceGroup: groupId },
    inactive: true,
  });
  api.addPanel({
    id: 'editor',
    component: 'editor',
    title: getPanelTitle('editor'),
    position: { referenceGroup: groupId },
    inactive: true,
  });
  api.addPanel({
    id: 'ai-chat',
    component: 'ai-chat',
    title: getPanelTitle('ai-chat'),
    position: { referenceGroup: groupId },
    inactive: true,
  });
  api.addPanel({
    id: 'console',
    component: 'console',
    title: getPanelTitle('console'),
    position: { referenceGroup: groupId },
    inactive: true,
  });
}

export function addPresetPanels(
  api: DockviewApi,
  preset: WorkspacePreset,
  mode: LayoutMode = 'desktop'
) {
  if (mode === 'mobile') {
    addMobilePanels(api);
    return;
  }

  switch (preset) {
    case 'default': {
      api.addPanel({ id: 'editor', component: 'editor', title: getPanelTitle('editor') });
      api.addPanel({
        id: 'ai-chat',
        component: 'ai-chat',
        title: getPanelTitle('ai-chat'),
        position: { referencePanel: 'editor', direction: 'below' },
        initialHeight: 350,
      });
      const aiGroup = api.getPanel('ai-chat');
      if (aiGroup) {
        api.addPanel({
          id: 'console',
          component: 'console',
          title: getPanelTitle('console'),
          position: { referenceGroup: aiGroup.group.id },
          inactive: true,
        });
      }
      api.addPanel({
        id: 'preview',
        component: 'preview',
        title: getPanelTitle('preview'),
        position: { referencePanel: 'editor', direction: 'right' },
      });
      const previewPanel = api.getPanel('preview');
      if (previewPanel) {
        api.addPanel({
          id: 'customizer',
          component: 'customizer',
          title: getPanelTitle('customizer'),
          position: { referenceGroup: previewPanel.group.id },
          inactive: true,
        });
      }
      break;
    }
    case 'ai-first': {
      const aiPanelWidth =
        api.width > 0 ? Math.min(680, Math.max(420, Math.floor(api.width * 0.32))) : 460;
      api.addPanel({
        id: 'ai-chat',
        component: 'ai-chat',
        title: getPanelTitle('ai-chat'),
        initialWidth: aiPanelWidth,
      });
      api.addPanel({
        id: 'preview',
        component: 'preview',
        title: getPanelTitle('preview'),
        position: { referencePanel: 'ai-chat', direction: 'right' },
      });
      const aiFirstChat = api.getPanel('ai-chat');
      const aiFirstPreview = api.getPanel('preview');
      if (aiFirstChat) {
        aiFirstChat.api.group.header.hidden = true;
        aiFirstChat.api.group.api.setConstraints({ minimumWidth: 360, maximumWidth: 680 });
        aiFirstChat.api.group.api.setSize({ width: aiPanelWidth });
      }
      if (aiFirstPreview) aiFirstPreview.api.group.header.hidden = true;
      break;
    }
    case 'customizer-first': {
      api.addPanel({
        id: 'preview',
        component: 'preview',
        title: getPanelTitle('preview'),
        initialWidth: 900,
      });
      api.addPanel({
        id: 'customizer',
        component: 'customizer',
        title: getPanelTitle('customizer'),
        position: { referencePanel: 'preview', direction: 'right' },
        initialWidth: 420,
      });
      // Add AI/Editor/Console as tabs in the preview group (left side), after the
      // split is established so dockview places them in the correct group.
      const previewPanel = api.getPanel('preview');
      if (previewPanel) {
        api.addPanel({
          id: 'ai-chat',
          component: 'ai-chat',
          title: getPanelTitle('ai-chat'),
          position: { referenceGroup: previewPanel.group.id },
          inactive: true,
        });
        api.addPanel({
          id: 'editor',
          component: 'editor',
          title: getPanelTitle('editor'),
          position: { referenceGroup: previewPanel.group.id },
          inactive: true,
        });
        api.addPanel({
          id: 'console',
          component: 'console',
          title: getPanelTitle('console'),
          position: { referenceGroup: previewPanel.group.id },
          inactive: true,
        });
      }
      break;
    }
    case 'wide-editor': {
      api.addPanel({
        id: 'editor',
        component: 'editor',
        title: getPanelTitle('editor'),
        initialWidth: 800,
      });
      api.addPanel({
        id: 'preview',
        component: 'preview',
        title: getPanelTitle('preview'),
        position: { referencePanel: 'editor', direction: 'right' },
      });
      const wep = api.getPanel('preview');
      if (wep) {
        api.addPanel({
          id: 'customizer',
          component: 'customizer',
          title: getPanelTitle('customizer'),
          position: { referenceGroup: wep.group.id },
        });
      }
      api.addPanel({
        id: 'ai-chat',
        component: 'ai-chat',
        title: getPanelTitle('ai-chat'),
        position: { referencePanel: 'preview', direction: 'below' },
      });
      api.addPanel({
        id: 'console',
        component: 'console',
        title: getPanelTitle('console'),
        position: { referenceGroup: api.groups[api.groups.length - 1].id },
      });
      break;
    }
    case 'wide-preview': {
      api.addPanel({
        id: 'editor',
        component: 'editor',
        title: getPanelTitle('editor'),
        initialWidth: 400,
      });
      api.addPanel({
        id: 'preview',
        component: 'preview',
        title: getPanelTitle('preview'),
        position: { referencePanel: 'editor', direction: 'right' },
        initialWidth: 800,
      });
      const wpp = api.getPanel('preview');
      if (wpp) {
        api.addPanel({
          id: 'customizer',
          component: 'customizer',
          title: getPanelTitle('customizer'),
          position: { referenceGroup: wpp.group.id },
        });
      }
      api.addPanel({
        id: 'ai-chat',
        component: 'ai-chat',
        title: getPanelTitle('ai-chat'),
        position: { referencePanel: 'editor', direction: 'below' },
      });
      api.addPanel({
        id: 'console',
        component: 'console',
        title: getPanelTitle('console'),
        position: { referenceGroup: api.groups[api.groups.length - 1].id },
      });
      break;
    }
    case 'minimal': {
      api.addPanel({ id: 'editor', component: 'editor', title: getPanelTitle('editor') });
      api.addPanel({
        id: 'preview',
        component: 'preview',
        title: getPanelTitle('preview'),
        position: { referencePanel: 'editor', direction: 'right' },
      });
      const mp = api.getPanel('preview');
      if (mp) {
        api.addPanel({
          id: 'customizer',
          component: 'customizer',
          title: getPanelTitle('customizer'),
          position: { referenceGroup: mp.group.id },
        });
      }
      break;
    }
  }

  if (preset !== 'ai-first' && preset !== 'customizer-first') {
    lockEditorGroup(api);
  }
}

export function applyDefaultLayout(api: DockviewApi): void {
  addPresetPanels(api, 'ai-first');
}

export function replacePresetPanels(
  api: DockviewApi,
  preset: WorkspacePreset,
  mode: LayoutMode
): void {
  api.clear();
  addPresetPanels(api, preset, mode);
}

export function saveLayout(): void {
  if (!dockviewApi) return;
  try {
    const json = dockviewApi.toJSON();
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(json));
  } catch (e) {
    console.error('Failed to save layout:', e);
  }
}

export function loadLayout(): SerializedDockview | null {
  const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
  if (!saved) return null;
  try {
    return JSON.parse(saved) as SerializedDockview;
  } catch (e) {
    console.error('Failed to parse saved layout:', e);
    return null;
  }
}

export function clearSavedLayout(): void {
  localStorage.removeItem(LAYOUT_STORAGE_KEY);
}

export function resetLayout(): void {
  clearSavedLayout();
  if (dockviewApi) {
    dockviewApi.clear();
    applyDefaultLayout(dockviewApi);
    saveLayout();
  }
}

export function applyWorkspacePreset(preset: WorkspacePreset): void {
  if (!dockviewApi) return;
  dockviewApi.clear();
  addPresetPanels(dockviewApi, preset);
  saveLayout();
}

export function openPanel(panelId: string, component: string, title: string): void {
  if (!dockviewApi) return;

  const existing = dockviewApi.getPanel(panelId);
  if (existing) {
    existing.api.setActive();
    return;
  }

  const groups = dockviewApi.groups;
  if (groups.length > 0) {
    dockviewApi.addPanel({
      id: panelId,
      component,
      title,
      position: { referenceGroup: groups[groups.length - 1].id },
    });
  } else {
    dockviewApi.addPanel({ id: panelId, component, title });
  }
}

export function openPanelInGroup(
  panelId: string,
  component: string,
  title: string,
  referencePanelId: string
): void {
  if (!dockviewApi) return;

  const referencePanel = dockviewApi.getPanel(referencePanelId);
  if (!referencePanel) {
    openPanel(panelId, component, title);
    return;
  }

  const referenceGroup = referencePanel.api.group;
  const existing = dockviewApi.getPanel(panelId);
  if (existing) {
    if (existing.api.group.id !== referenceGroup.id) {
      existing.api.moveTo({ group: referenceGroup });
    }
    existing.api.setActive();
    return;
  }

  dockviewApi.addPanel({
    id: panelId,
    component,
    title,
    position: { referenceGroup: referenceGroup.id },
  });
}
