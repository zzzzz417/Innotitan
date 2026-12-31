// 桌面端删项目：默认位置的整个目录移到回收站；打开的文件夹只从列表里去掉，文件不动。

import {
  deleteCloudProjectData as markDeleted,
  deleteLocalProjectData as deleteRecords,
  type DeleteCloudProjectDataInput,
  type DeleteLocalProjectDataInput,
  type DeleteProjectDialogCopy,
} from './projectDeletion.web';
import { beginProjectRemoval, finishProjectRemoval, projectsNamed } from './desktop/workspace';

export type { DeleteCloudProjectDataInput, DeleteLocalProjectDataInput, DeleteProjectDialogCopy };

export function getDeleteProjectsDialogCopy(names: readonly string[]): DeleteProjectDialogCopy {
  const chosen = names.flatMap(projectsNamed);
  const folders = chosen.filter((project) => project.external).length;
  const what = names.length === 1 ? `“${names[0]}”` : `已选的 ${names.length} 个项目`;
  const chats = '本机的对话记录会一并删除，无法恢复。';
  if (chosen.length && folders === chosen.length) {
    return {
      title: '从列表移除',
      message: `确定要把${what}从列表里移除吗？文件夹和里面的文件都不会动。${chats}`,
      okLabel: '移除',
      cancelLabel: '取消',
    };
  }
  return {
    title: '删除项目',
    message: `确定要删除${what}吗？项目目录会移到系统的回收站${folders ? '，从别处打开的文件夹只从列表里移除' : ''}。${chats}`,
    okLabel: '删除',
    cancelLabel: '取消',
  };
}

export const getDeleteProjectDialogCopy = (name: string): DeleteProjectDialogCopy => getDeleteProjectsDialogCopy([name]);

/** 界面删项目的第一步，之后会把入口文件从文件树上去掉。 */
export async function deleteCloudProjectData(input: DeleteCloudProjectDataInput): Promise<void> {
  await markDeleted(input);
  beginProjectRemoval(input.fileId);
}

export function deleteLocalProjectData(input: DeleteLocalProjectDataInput): string[] {
  const conversations = deleteRecords(input);
  finishProjectRemoval(input.filePath);
  return conversations;
}
