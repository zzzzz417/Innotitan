import { notifyError } from '../utils/notifications';
import { getAuthSession } from '../stores/authStore';
import { emptyModelingDraft } from './modeling/contracts';
import { instantiateModelingTemplate, MODELING_TEMPLATES } from './modeling/templates';
import { modelingScopeKey, saveModelingDraft } from './modeling/storage';
import { getProjectStore } from '../stores/projectStore';
import { requestRender } from '../stores/renderRequestStore';
import { workspaceStore } from '../stores/workspaceStore';
import { DEFAULT_TAB_NAME } from '../stores/workspaceFactories';
import type { TemplateListItem } from '../types/template';
import { activateProjectPreviewTarget } from './projectPreviewActivation';

function sanitizeFileName(templateTitle: string): string {
  const trimmed = templateTitle.trim().replace(/[\\/]+/g, '_');
  if (!trimmed) return DEFAULT_TAB_NAME;
  const normalized = trimmed.toLowerCase().endsWith('.scad') ? trimmed : `${trimmed}.scad`;
  return normalized;
}

function buildUniqueProjectPath(baseName: string): string {
  const state = getProjectStore().getState();
  if (!state.files[baseName]) return baseName;

  const dotIndex = baseName.lastIndexOf('.');
  const stem = dotIndex === -1 ? baseName : baseName.slice(0, dotIndex);
  const ext = dotIndex === -1 ? '' : baseName.slice(dotIndex);

  let counter = 2;
  let candidate = `${stem}-${counter}${ext}`;
  while (state.files[candidate]) {
    counter += 1;
    candidate = `${stem}-${counter}${ext}`;
  }
  return candidate;
}

export function openTemplateInEditor(template: TemplateListItem): string {
  const baseFileName = sanitizeFileName(template.templateTitle);
  const projectPath = buildUniqueProjectPath(baseFileName);
  const sourceCode = template.sourceCode || '';

  const projectStore = getProjectStore().getState();
  const workspace = workspaceStore.getState();

  // The home page can be opened from an existing workspace. Replacing its tree would make
  // auto-save interpret every previous project as deleted and remove its cloud counterpart.
  projectStore.addFile(projectPath, sourceCode, { isVirtual: true });
  const tabId = workspace.openSharedDocument({ name: projectPath, projectPath });
  workspace.setShowWelcome(false);

  activateProjectPreviewTarget(projectPath);
  projectStore.markFileSaved(projectPath, sourceCode);
  const builtin = MODELING_TEMPLATES.find(
    (item) => template.templateNo === item.id + '@' + item.version
  );
  if (builtin) {
    const instance = instantiateModelingTemplate(builtin.id);
    const key = modelingScopeKey(
      getProjectStore().getState(),
      projectPath,
      getAuthSession()?.user.userId ?? null
    );
    if (key && sourceCode === instance.code) {
      void saveModelingDraft(
        key,
        { ...emptyModelingDraft(), specification: instance.specification },
        0,
        undefined,
        () =>
          modelingScopeKey(
            getProjectStore().getState(),
            projectPath,
            getAuthSession()?.user.userId ?? null
          ) === key
      ).catch((error) => {
        notifyError({
          operation: 'Save template requirements',
          error,
          displayMessage:
            '模板已打开，但默认规格未保存 / Template opened, but its requirements were not saved',
        });
      });
    }
  }
  requestRender('file_open', { immediate: true, code: sourceCode });
  return tabId;
}
