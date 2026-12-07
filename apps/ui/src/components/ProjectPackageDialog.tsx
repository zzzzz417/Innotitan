import { useEffect, useRef, useState } from 'react';
import { Button } from './ui';
import { useAnalytics } from '../analytics/runtime';
import { useI18n } from '../i18n';
import { getPlatform } from '../platform';
import { getProjectStore } from '../stores/projectStore';
import { MAX_PROJECT_PACKAGE_BYTES } from '../utils/projectZip';
import {
  captureProjectPackage,
  isProjectPackageContextCurrent,
  projectPackageOwner,
  restoreProjectPackage,
} from '../services/projectPackage';
import { readProjectPackage, writeProjectPackage } from '../services/projectPackageJob';
import { notifySuccess } from '../utils/notifications';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';
import './ProjectPackageDialog.css';

export function ProjectPackageDialog({
  mode,
  onClose,
}: {
  mode: 'import' | 'export';
  onClose: () => void;
}) {
  const { locale } = useI18n();
  const analytics = useAnalytics();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useMobileWebBackLayer(true, onClose);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      controller.current?.abort();
      element.close();
    };
  }, []);
  const close = () => {
    controller.current?.abort();
    onClose();
  };
  const run = async () => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    const state = getProjectStore().getState(),
      owner = projectPackageOwner();
    const guard = () => {
      abort.signal.throwIfAborted();
      if (!isProjectPackageContextCurrent(state, owner))
        throw new Error(
          text('工作区或账户已变化，请重试。', 'Workspace or account changed. Try again.')
        );
    };
    try {
      if (mode === 'import') {
        const selected = await getPlatform().fileOpenBinary(
          [{ name: 'InnoCAD project ZIP', extensions: ['zip'] }],
          MAX_PROJECT_PACKAGE_BYTES
        );
        guard();
        if (!selected) return;
        const data = await readProjectPackage(selected.data, abort.signal);
        guard();
        const result = await restoreProjectPackage(data, selected.name, state, owner, abort.signal);
        notifySuccess(
          text(
            `已导入 ${result.fileCount} 个文件和 ${result.reviewCount} 份验收记录、${result.referenceCount} 个参考模型`,
            `Imported ${result.fileCount} files, ${result.reviewCount} reviews and ${result.referenceCount} references`
          )
        );
      } else {
        const snapshot = await captureProjectPackage(state, owner, abort.signal);
        const blob = await writeProjectPackage(snapshot, abort.signal);
        const data = new Uint8Array(await blob.arrayBuffer());
        guard();
        await getPlatform().fileExport(data, 'project.zip', [
          { name: 'ZIP Archive', extensions: ['zip'] },
        ]);
        analytics.track('project exported', { file_count: Object.keys(snapshot.files).length });
      }
      if (!abort.signal.aborted) onClose();
    } catch (failure) {
      if (!abort.signal.aborted)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (controller.current === abort) controller.current = null;
      if (!abort.signal.aborted) setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="project-package-dialog"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      aria-labelledby="project-package-title"
      data-testid="project-package-dialog"
    >
      <h2 id="project-package-title">
        {mode === 'import'
          ? text('导入项目包', 'Import project package')
          : text('导出项目包', 'Export project package')}
      </h2>
      <p>
        {mode === 'import'
          ? text(
              '源码、规格、历史报告和参考原件会加入一个新文件夹；单位和位姿一并恢复。现有文件保留，导入报告需要重新验收。',
              'Source, specifications, historical reports and reference originals are added in a new folder, including units and placement. Existing files are kept. Imported reports require a new review.'
            )
          : text(
              '打包当前工作区的源码、规格、报告与参考原件（含 MTL、单位和位姿）。导入后可继续编辑和重新验收。',
              'Package workspace source, specifications, reports and reference originals, including MTL, units and placement, for continued editing and review.'
            )}
      </p>
      <p className="project-package-dialog__hint">
        {text(
          '支持旧版源码 ZIP。未包含外部库和聊天记录。包上限 50 MiB；参考网格总量上限 50 万三角面。云同步仍不包含参考原件。',
          'Legacy source ZIPs are supported. External libraries and conversations are not included. Limit: 50 MiB and 500,000 reference triangles. Cloud sync does not include reference originals yet.'
        )}
      </p>
      {error && (
        <p role="alert" className="project-package-dialog__error">
          {error}
        </p>
      )}
      <div className="project-package-dialog__actions">
        <Button variant="ghost" onClick={close}>
          {text(busy ? '取消处理' : '关闭', busy ? 'Cancel processing' : 'Close')}
        </Button>
        <Button onClick={() => void run()} disabled={busy} data-testid="project-package-run">
          {busy
            ? text('处理中…', 'Processing…')
            : mode === 'import'
              ? text('选择 ZIP 文件', 'Choose ZIP file')
              : text('下载 ZIP', 'Download ZIP')}
        </Button>
      </div>
    </dialog>
  );
}
