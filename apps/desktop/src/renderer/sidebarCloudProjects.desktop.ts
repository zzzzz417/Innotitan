// 侧栏（WorkspaceSidebar.web）用的云端项目接口：桌面端项目只在本地，云端项目列表和云端存储用量
// 不读。版本、内容这些只在项目绑定了云端时才调，桌面端没有绑定，照用原实现。

import type { CloudProjectListItem, CloudProjectStorageUsage } from '@ui/types/cloudProject';

export {
  CLOUD_PROJECT_STORAGE_CHANGED_EVENT,
  getProjectContent,
  getProjectVersion,
  listProjectVersions,
  updateProjectContent,
  updateProjectMetadata,
} from '@ui/services/cloudProjectService';

export async function listMyProjects(): Promise<CloudProjectListItem[]> {
  return [];
}

/** 抛错时侧栏不显示云端用量。 */
export async function getMyProjectStorageUsage(): Promise<CloudProjectStorageUsage> {
  throw new Error('桌面端没有云端存储');
}
