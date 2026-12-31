// 项目在界面里的路径是 `<项目键>/<项目里的路径>`。默认位置的项目，键就是目录名：`<日期>-<随机串>`。

const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyz';

const random = (length: number) =>
  [...crypto.getRandomValues(new Uint32Array(length))].map((n) => LETTERS[n % LETTERS.length]).join('');

const two = (n: number) => String(n).padStart(2, '0');

/** 新项目的目录名，如 `20270101-k3f9x2`。 */
export function newProjectKey(taken: (key: string) => boolean = () => false, date = new Date()): string {
  for (;;) {
    const key = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${random(6)}`;
    if (!taken(key)) return key;
  }
}

/** 从别处打开的文件夹用的键；真正的位置记在 `projects.json`。 */
export const newFolderKey = (): string => `ext-${random(10)}`;

/** `键/里面的路径` 拆开；没有目录的零散文件返回 null。 */
export function splitPath(path: string): { key: string; inner: string } | null {
  const at = path.indexOf('/');
  return at > 0 ? { key: path.slice(0, at), inner: path.slice(at + 1) } : null;
}

/** 对话属于哪个项目：新的记在 `projectFileId`，旧的写在对话 ID 里。 */
export function conversationProject(record: { conversationId: string; projectFileId: string | null }): string | null {
  if (record.projectFileId) return record.projectFileId;
  const id = /^web-project-conv:([^:]+):/.exec(record.conversationId) ?? /^web-file-conv:([^:]+)$/.exec(record.conversationId);
  try {
    return id ? decodeURIComponent(id[1]!) : null;
  } catch {
    return null;
  }
}
