// 最右侧的文件列表：选正在看的项目里哪个文件来渲染。只换预览，对话和项目还是原来的。

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { toast } from 'sonner';
import { TbChevronRight, TbCube, TbFile, TbFolderSymlink, TbLayoutSidebarRight, TbStar } from 'react-icons/tb';
import { IconButton } from '@ui/components/ui';
import { activateProjectPreviewTarget } from '@ui/services/projectPreviewActivation';
import { useProjectStore } from '@ui/stores/projectStore';
import { isRenderableOpenScadFilePath } from '../../../../../packages/shared/src/openscadProjectFiles';
import { splitPath } from '../../shared/projectKey';
import { clearChanged, countModels, isPanelOpen, toggleFilesPanel, useFilesPanel } from './filesPanel';
import { desktopBridge } from './kernel';
import { mainOf } from './projectPaths';
import { revealLabel } from './viewedFile';
import { bridgeMessage, revealFile, setMainFile } from './workspace';

interface Folder {
  folders: Map<string, Folder>;
  files: string[];
}

function toTree(paths: Iterable<string>): Folder {
  const root: Folder = { folders: new Map(), files: [] };
  for (const path of paths) {
    let folder = root;
    for (const name of path.split('/').slice(0, -1)) {
      let next = folder.folders.get(name);
      if (!next) folder.folders.set(name, (next = { folders: new Map(), files: [] }));
      folder = next;
    }
    folder.files.push(path);
  }
  return root;
}

const byName = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true });
const report = (error: unknown) => toast.error(bridgeMessage(error));

function useOpen(): boolean {
  const models = useProjectStore((state) => countModels(state.files, state.renderTargetPath));
  return useFilesPanel((state) => isPanelOpen(state, models));
}

export function ProjectFilesToggle() {
  const open = useOpen();
  return (
    <IconButton
      data-testid="toggle-project-files"
      onClick={toggleFilesPanel}
      size="sm"
      title={open ? '收起文件列表' : '显示文件列表'}
      aria-label={open ? '收起文件列表' : '显示文件列表'}
      aria-expanded={open}
    >
      <TbLayoutSidebarRight size={16} />
    </IconButton>
  );
}

/** 项目目录里的全部文件。界面只加载文本文件，图片、大网格要问主进程。 */
function useProjectFiles(key: string | null): string[] {
  const files = useProjectStore((state) => state.files);
  const revision = useFilesPanel((state) => state.revision);
  const [listed, setListed] = useState<{ key: string; paths: string[] } | null>(null);
  const [focused, setFocused] = useState(0);
  useEffect(() => {
    const onFocus = () => setFocused((count) => count + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  useEffect(() => {
    if (!key) return;
    let stale = false;
    void desktopBridge()
      .workspace.list(key)
      .then(
        (paths) => !stale && setListed({ key, paths }),
        () => undefined // 新项目还没写到磁盘上，先只列界面里的。
      );
    return () => void (stale = true);
  }, [key, revision, focused]);
  return useMemo(() => {
    if (!key) return [];
    const loaded = Object.keys(files).flatMap((path) => (path.startsWith(`${key}/`) ? [path.slice(key.length + 1)] : []));
    return [...new Set([...loaded, ...(listed?.key === key ? listed.paths : [])])];
  }, [files, key, listed]);
}

export function ProjectFilesPanel() {
  const open = useOpen();
  return open ? <FilesPanel /> : null;
}

function FilesPanel() {
  const floating = useFilesPanel((state) => state.floating);
  const changed = useFilesPanel((state) => state.changed);
  const files = useProjectStore((state) => state.files);
  const viewed = useProjectStore((state) => state.renderTargetPath);
  const key = viewed ? (splitPath(viewed)?.key ?? null) : null;
  const main = mainOf(viewed, files);
  const mainInner = main ? splitPath(main)?.inner : undefined;
  const paths = useProjectFiles(key);
  const tree = useMemo(() => toTree(paths.filter((path) => path !== mainInner)), [mainInner, paths]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => clearChanged((path) => path === viewed), [viewed, changed]);

  const row = (inner: string, depth: number) => {
    const path = `${key}/${inner}`;
    const isMain = path === main;
    const model = isRenderableOpenScadFilePath(path) && path in files;
    return (
      <ContextMenu.Root key={inner}>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            className="project-files__row"
            style={{ paddingLeft: 10 + depth * 14 }}
            title={model ? inner : `${inner}（不能预览）`}
            aria-current={path === viewed ? 'true' : undefined}
            aria-disabled={!model}
            data-testid="project-file"
            data-path={inner}
            data-main={isMain}
            onClick={() => model && activateProjectPreviewTarget(path)}
          >
            {model ? <TbCube size={14} aria-hidden /> : <TbFile size={14} aria-hidden />}
            <span className="project-files__name">{inner.slice(inner.lastIndexOf('/') + 1)}</span>
            {changed.has(path) ? <span className="project-files__dot" role="img" aria-label="刚改过" title="刚改过" /> : null}
            {isMain ? <span className="project-files__main">主文件</span> : null}
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="project-files__menu glass-overlay glass-overlay--dense">
            {model && !isMain ? (
              <ContextMenu.Item onSelect={() => void setMainFile(path).catch(report)}>
                <TbStar size={13} aria-hidden />
                设为主文件
              </ContextMenu.Item>
            ) : null}
            <ContextMenu.Item onSelect={() => void revealFile(path).catch(report)}>
              <TbFolderSymlink size={13} aria-hidden />
              {revealLabel()}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    );
  };

  const rows = (folder: Folder, prefix: string, depth: number): ReactNode => (
    <>
      {[...folder.folders].sort(([a], [b]) => byName(a, b)).map(([name, inside]) => {
        const path = `${prefix}${name}`;
        const expanded = !closed.has(`${key}/${path}`);
        return (
          <Fragment key={path}>
            <button
              type="button"
              className="project-files__row project-files__row--folder"
              style={{ paddingLeft: 10 + depth * 14 }}
              title={path}
              aria-expanded={expanded}
              onClick={() =>
                setClosed((current) => {
                  const next = new Set(current);
                  if (!next.delete(`${key}/${path}`)) next.add(`${key}/${path}`);
                  return next;
                })
              }
            >
              <TbChevronRight size={14} aria-hidden />
              <span className="project-files__name">{name}</span>
            </button>
            {expanded ? rows(inside, `${path}/`, depth + 1) : null}
          </Fragment>
        );
      })}
      {folder.files.sort(byName).map((path) => row(path, depth))}
    </>
  );

  return (
    <aside className="project-files" data-floating={floating} data-testid="project-files" aria-label="项目文件">
      <h2>文件</h2>
      <div className="project-files__list">
        {mainInner ? row(mainInner, 0) : null}
        {rows(tree, '', 0)}
      </div>
    </aside>
  );
}
