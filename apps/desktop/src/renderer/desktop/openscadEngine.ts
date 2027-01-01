// OpenSCAD 引擎：用 Web 端的渲染 worker（WASM，多线程、带字体）。
// 取消时结束 worker（OpenSCAD 没法中途停），下一次渲染重新建。

import { clampWebRenderThreads } from '@ui/services/webRenderThreads';
import type { WorkerRenderResult, WorkerResponse } from '@ui/services/openscad-worker';
import { RenderAborted, type RenderEngine, type RenderEngineJob, type RenderEngineResult } from './renderEngine';

let worker: Worker | null = null;
let ready: Promise<Worker> | null = null;
let nextId = 0;
const pending = new Map<string, (response: WorkerResponse) => void>();

function startWorker(): Promise<Worker> {
  if (ready) return ready;
  const created = new Worker(new URL('../../../../ui/src/services/openscad-worker.ts', import.meta.url), {
    type: 'module',
  });
  worker = created;
  ready = new Promise((resolve, reject) => {
    created.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      if (response.type === 'ready') return resolve(created);
      if (response.type === 'error' && !('id' in response && pending.has(response.id))) {
        return reject(new Error(response.error));
      }
      if ('id' in response) {
        pending.get(response.id)?.(response);
        pending.delete(response.id);
      }
    });
    created.addEventListener('error', (event) => reject(new Error(event.message || 'OpenSCAD worker 出错')));
    created.postMessage({ type: 'init', allowThreadedRuntime: true });
  });
  return ready;
}

function stopWorker(): void {
  worker?.terminate();
  worker = null;
  ready = null;
  for (const resolve of pending.values()) resolve({ type: 'error', id: '', error: '已取消' });
  pending.clear();
}

/** 留两个核给界面：占满了，AI 干活时预览窗口就拖不动。线程数不影响结果。 */
const renderThreads = () => clampWebRenderThreads((navigator.hardwareConcurrency || 1) - 2, navigator.hardwareConcurrency);

/** 跑一次 OpenSCAD：文件按项目相对路径放进虚拟文件系统，输出 OFF（3D）或 SVG（2D）。 */
async function render(
  { files, target, view }: RenderEngineJob,
  signal: AbortSignal
): Promise<RenderEngineResult> {
  const code = files[target];
  if (code === undefined) throw new Error(`找不到渲染目标 ${target}`);
  const started = performance.now();
  const instance = await startWorker();
  if (signal.aborted) throw new RenderAborted();
  const id = `kernel-${++nextId}`;
  const output = view === '3d' ? '/output.off' : '/output.svg';
  const auxiliaryFiles = Object.fromEntries(Object.entries(files).filter(([path]) => path !== target));
  const result = await new Promise<WorkerResponse>((resolve, reject) => {
    const abort = () => {
      stopWorker();
      reject(new RenderAborted());
    };
    signal.addEventListener('abort', abort, { once: true });
    pending.set(id, (response) => {
      signal.removeEventListener('abort', abort);
      resolve(response);
    });
    instance.postMessage({
      type: 'render',
      id,
      code,
      args: ['/input.scad', '-o', output, '--backend=manifold'],
      auxiliaryFiles,
      inputPath: target,
      threads: renderThreads(),
    });
  });
  if (result.type === 'error') throw new Error(result.error);
  const rendered = result as WorkerRenderResult;
  return {
    output: new TextDecoder().decode(rendered.output),
    stderr: rendered.stderr,
    durationMs: Math.round(performance.now() - started),
  };
}

export const openScadEngine: RenderEngine = { render };
