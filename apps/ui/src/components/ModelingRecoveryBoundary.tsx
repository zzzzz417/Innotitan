import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { getPlatform } from '../platform';
import { getAuthSession, useAuthSession } from '../stores/authStore';
import { getProjectState } from '../stores/projectStore';
import {
  captureModelingRecoveryPackage,
  clearStaleModelingRestoreHint,
  executeModelingRecovery,
  getPendingModelingRestore,
  modelingRestoreHintId,
  peekModelingRestore,
  type ModelingRestoreContext,
  type ModelingRestoreRecord,
} from '../services/cloudModelingRestore';
import { readModelingRecoveryActivation } from '../services/modelingRecoveryActivation';
import { stageModelingRecoveryStartup } from '../services/modelingRecoveryStartup';
import { writeProjectPackage } from '../services/projectPackageJob';
import { Button } from './ui';
import './ModelingRecoveryBoundary.css';

/** The web editor stays unmounted until a pending installation is resolved. */
export function ModelingRecoveryBoundary({ children }: { children: ReactNode }) {
  const ownerId = useAuthSession()?.user.userId;
  const [path, setPath] = useState(() => window.location.pathname);
  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  if (!ownerId || path === '/community' || path.startsWith('/community/')) return children;
  return (
    <AccountRecovery key={ownerId} ownerId={ownerId}>
      {children}
    </AccountRecovery>
  );
}

function AccountRecovery({ ownerId, children }: { ownerId: string; children: ReactNode }) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const [ready, setReady] = useState(false);
  const [record, setRecord] = useState<ModelingRestoreRecord | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const context = useRef<ModelingRestoreContext | null>(null);
  const running = useRef(false);
  const load = async (active: ModelingRestoreContext) => {
    if (!active.guard())
      throw new Error(text('工作区已变化，请刷新后重试。', 'Workspace changed. Reload and retry.'));
    const hint = modelingRestoreHintId(ownerId);
    if (hint) {
      const header = await peekModelingRestore(ownerId);
      active.signal?.throwIfAborted();
      if (header) {
        const pending = await getPendingModelingRestore(active);
        active.signal?.throwIfAborted();
        if (pending) {
          setRecord(pending);
          return;
        }
      }
      clearStaleModelingRestoreHint(ownerId, hint);
    }
    const activation = await readModelingRecoveryActivation(ownerId, () => {
      if (!active.guard()) throw new Error('恢复工作区已变化');
    });
    active.signal?.throwIfAborted();
    if (!active.guard()) throw new Error('恢复工作区已变化');
    if (activation) stageModelingRecoveryStartup(activation);
    setRecord(null);
    setReady(true);
  };
  useEffect(() => {
    const controller = new AbortController();
    const initial = getProjectState();
    const active: ModelingRestoreContext = {
      ownerId,
      signal: controller.signal,
      guard: () =>
        !controller.signal.aborted &&
        getAuthSession()?.user.userId === ownerId &&
        getProjectState().contentVersion === initial.contentVersion &&
        getProjectState().projectRoot === initial.projectRoot,
    };
    context.current = active;
    void load(active)
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
      context.current = null;
    };
    // This account-scoped boundary mounts once, before the editor or auto-save hooks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId]);
  const run = async (action: 'retry' | 'continue' | 'rollback' | 'before' | 'after') => {
    const active = context.current;
    if (!active || running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (action === 'retry') await load(active);
      else if (action === 'before' || action === 'after') {
        if (!record) return;
        const data = await captureModelingRecoveryPackage(active, record.id, action);
        const blob = await writeProjectPackage(data, active.signal);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!active.guard()) throw new Error('恢复工作区已变化');
        await getPlatform().fileExport(bytes, `recovery-${action}.zip`, [
          { name: 'InnoCAD project ZIP', extensions: ['zip'] },
        ]);
        if (active.guard())
          setNotice(
            text('已生成项目备份并请求保存。', 'Project backup generated; save requested.')
          );
      } else if (record) {
        await executeModelingRecovery(active, record.id, action);
        await load(active);
      }
    } catch (cause) {
      if (!active.signal?.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause));
        // Reflect a persisted direction change even when a later write failed.
        try {
          const pending = await getPendingModelingRestore(active);
          if (pending) setRecord(pending);
        } catch {
          /* Preserve the last readable snapshot and original failure. */
        }
      }
    } finally {
      running.current = false;
      if (!active.signal?.aborted) setBusy(false);
    }
  };
  if (ready) return children;
  const canInstall = record?.schemaVersion === 2 && Boolean(record.snapshot.source);
  return (
    <main className="modeling-recovery" aria-labelledby="modeling-recovery-title">
      <div className="modeling-recovery__body">
        <p className="modeling-recovery__eyebrow">
          InnoCAD Studio · {text('工程恢复', 'Project recovery')}
        </p>
        <h1 id="modeling-recovery-title">
          {text('继续上次未完成的恢复', 'Finish restoring your project')}
        </h1>
        <p>
          {text(
            '源码、规格和参考原件已保留。请先完成恢复，再进入编辑器。',
            'Source, specifications and reference originals are retained. Finish recovery before opening the editor.'
          )}
        </p>
        {record && (
          <>
            <div className="modeling-recovery__comparison">
              {(['before', 'after'] as const).map((side) => (
                <section key={side}>
                  <h2>
                    {side === 'before'
                      ? text('恢复之前', 'Previous project')
                      : text('恢复目标', 'Restored project')}
                  </h2>
                  <strong>
                    {Object.keys(record.snapshot[side]?.files ?? {}).length}{' '}
                    {text('个文件', 'files')}
                  </strong>
                  <p>
                    {record.snapshot[side]?.renderTarget ??
                      text('没有已保存的工程', 'No saved project')}
                  </p>
                  <Button
                    disabled={busy || !record.snapshot[side]}
                    variant="ghost"
                    onClick={() => void run(side)}
                  >
                    {text('导出项目备份', 'Export project backup')}
                  </Button>
                </section>
              ))}
            </div>
            <p className="modeling-recovery__hint">
              {record.phase === 'rolling-back'
                ? text('回滚已经开始，请继续回滚。', 'Rollback has started. Continue rolling back.')
                : text(
                    '如果检测到后续修改，恢复会停止，并保留当前工程和两份快照。',
                    'Later edits stop recovery and preserve the current project and both snapshots.'
                  )}
            </p>
            {!canInstall && (
              <p>
                {text(
                  '这份旧恢复记录没有保存安装目标，请先导出备份。',
                  'This older recovery record has no saved destination. Export backups first.'
                )}
              </p>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="modeling-recovery__error">
            {error}
          </p>
        )}
        <p role="status" aria-live="polite">
          {busy ? text('正在处理，请稍候…', 'Working…') : notice}
        </p>
        <div className="modeling-recovery__actions">
          {canInstall && (
            <>
              <Button
                variant="primary"
                disabled={busy || record.phase === 'rolling-back'}
                onClick={() => void run('continue')}
              >
                {text('继续恢复', 'Continue recovery')}
              </Button>
              <Button disabled={busy} onClick={() => void run('rollback')}>
                {text('恢复到之前', 'Restore previous project')}
              </Button>
            </>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => void run('retry')}>
            {text('重新读取', 'Reload recovery state')}
          </Button>
        </div>
        <a href="/community">{text('先浏览模型社区', 'Browse the model community')}</a>
      </div>
    </main>
  );
}
