export interface DeleteConversationDialogCopy {
  title: string;
  message: string;
  okLabel: string;
  cancelLabel: string;
}

export function getDeleteConversationDialogCopy(): DeleteConversationDialogCopy {
  return {
    title: '删除对话',
    message: '删除后无法恢复，确定删除这个对话吗？',
    okLabel: '删除',
    cancelLabel: '取消',
  };
}

export function getDeleteConversationsDialogCopy(count: number): DeleteConversationDialogCopy {
  if (count <= 1) {
    return getDeleteConversationDialogCopy();
  }

  return {
    title: '删除对话',
    message: `确定要删除已选的 ${count} 个对话吗？删除后无法恢复。`,
    okLabel: '删除',
    cancelLabel: '取消',
  };
}
