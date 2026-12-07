import { getProjectState } from '../../stores/projectStore';
import { subscribeAuthSession } from '../../stores/authStore';
import { modelingScopeKey } from '../modeling/storage';
import { ensureRenderService } from '../renderService';
import {
  isProjectPackageContextCurrent,
  projectPackageOwner,
  restoreProjectPackage,
} from '../projectPackage';
import {
  readReferenceDocument,
  readReferenceRevisions,
  subscribeReferenceDocuments,
} from './storage';
import { portableReferences, portableReferenceInput, verifyReferenceHashes } from './portable';
import { prepareMachiningSource, checkMachiningRender } from './machiningJob';

// Do not terminate the shared preview renderer on cancellation. Discard its late result.
function boundedRender<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error('Machining preview exceeded 60 seconds / 加工试渲染超过 60 秒，请先简化原件')
      );
    }, 60_000);
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );
  });
}

/** Install a separate, pre-rendered machining copy; keep the source project and originals intact. */
export async function createMachiningProject(
  scope: string,
  path: string,
  assetId: string,
  revision: number,
  signal?: AbortSignal
) {
  const expected = getProjectState(),
    owner = projectPackageOwner();
  const controller = new AbortController();
  const cancel = () =>
    controller.abort(signal?.reason ?? new DOMException('Cancelled', 'AbortError'));
  const changed = () =>
    controller.abort(
      new Error('Model, account or reference changed / 模型、账户或参考件已变化，请重试')
    );
  const unsubscribeOwner = subscribeAuthSession(() => {
    if (projectPackageOwner() !== owner) changed();
  });
  const unsubscribeReferences = subscribeReferenceDocuments((key) => {
    if (key === scope) changed();
  });
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const check = () => {
    controller.signal.throwIfAborted();
    if (
      !isProjectPackageContextCurrent(expected, owner) ||
      expected.renderTargetPath !== path ||
      modelingScopeKey(expected, path, owner) !== scope
    )
      throw new Error('Machining context changed / 加工上下文已变化');
  };
  try {
    check();
    const document = await readReferenceDocument(scope);
    check();
    const index = document.items.findIndex((item) => item.id === assetId);
    if (index < 0 || document.revision !== revision)
      throw new Error('Reference changed; retry / 参考件已变化，请重试');
    const reference = portableReferences(document)[index];
    await verifyReferenceHashes(reference, controller.signal);
    const source = await prepareMachiningSource(
      portableReferenceInput(reference),
      reference.placement,
      crypto.randomUUID().replace(/-/g, ''),
      controller.signal
    );
    check();
    const renderer = await boundedRender(ensureRenderService(), controller.signal);
    check();
    const rendered = await boundedRender(
      renderer.render(source.files['main.scad'], {
        inputPath: 'main.scad',
        auxiliaryFiles: { 'imported_geometry.scad': source.files['imported_geometry.scad'] },
        backend: 'manifold',
        view: '3d',
      }),
      controller.signal
    );
    check();
    const diagnostics = rendered.diagnostics.filter(
      (d) => d.severity === 'error' || d.severity === 'warning'
    );
    if (diagnostics.length || rendered.kind !== 'mesh' || !rendered.output.length)
      throw new Error(
        diagnostics.map((d) => d.message).join('; ') || 'No machining geometry / 未生成加工几何'
      );
    const geometry = await checkMachiningRender(
      new TextDecoder().decode(rendered.output),
      source.summary.bounds,
      controller.signal
    );
    const revisions = await readReferenceRevisions([scope]);
    check();
    if (revisions.get(scope) !== revision)
      throw new Error('Reference changed; retry / 参考件已变化，请重试');
    // Package restoration rechecks context and rolls back staged assets on failure.
    const installed = await restoreProjectPackage(
      {
        files: source.files,
        renderTargetPath: 'main.scad',
        references: {
          'main.scad': [{ ...reference, placement: { ...reference.placement, visible: false } }],
        },
      },
      reference.originals[0].name.replace(/\.[^.]+$/, '') + '-machining.zip',
      expected,
      owner,
      controller.signal
    );
    return { ...installed, summary: source.summary, geometry };
  } finally {
    unsubscribeOwner();
    unsubscribeReferences();
    signal?.removeEventListener('abort', cancel);
  }
}
