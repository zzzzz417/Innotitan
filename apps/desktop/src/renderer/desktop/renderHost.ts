// 内核的渲染请求（`render/run`、`render/snapshot`）在界面里做：OpenSCAD 用 Web 端的渲染 worker
// （多线程、带字体），截图用 Web 端的 three.js 离屏渲染。内核拿原始输出和 stderr 自己做几何检查。
// 一次一个；收到 `$/cancelRequest` 时结束 worker（OpenSCAD 没法中途停），下一个请求重新建。

import type { RenderCamera, RenderRunParams, RenderRunResult, RenderSnapshotResult } from '@bindings/index';
import { captureOffscreen } from '@ui/services/offscreenRenderer';
import { clampWebRenderThreads } from '@ui/services/webRenderThreads';
import type { WorkerRenderResult, WorkerResponse } from '@ui/services/openscad-worker';
import type { IncomingRequest } from '../../shared/bridge';
import { desktopBridge, onAnyNotification, onServerRequest } from './kernel';

class Aborted extends Error {}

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

/** 跑一次 OpenSCAD：文件按项目相对路径放进虚拟文件系统，输出 OFF（3D）或 SVG（2D）。 */
async function runOpenScad(
  files: Record<string, string>,
  target: string,
  view: '2d' | '3d',
  signal: AbortSignal
): Promise<{ output: string; stderr: string; durationMs: number }> {
  const code = files[target];
  if (code === undefined) throw new Error(`找不到渲染目标 ${target}`);
  const started = performance.now();
  const instance = await startWorker();
  if (signal.aborted) throw new Aborted();
  const id = `kernel-${++nextId}`;
  const output = view === '3d' ? '/output.off' : '/output.svg';
  const auxiliaryFiles = Object.fromEntries(Object.entries(files).filter(([path]) => path !== target));
  const result = await new Promise<WorkerResponse>((resolve, reject) => {
    const abort = () => {
      stopWorker();
      reject(new Aborted());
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
      threads: clampWebRenderThreads(navigator.hardwareConcurrency || 1, navigator.hardwareConcurrency),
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

async function snapshotPng(output: string, view: '2d' | '3d', camera: RenderCamera): Promise<string> {
  if (!output.trim()) return '';
  if (view === '2d') return svgPng(output, camera);
  const url = URL.createObjectURL(new Blob([output], { type: 'text/plain;charset=utf-8' }));
  try {
    const dataUrl = await captureOffscreen(url, {
      azimuth: camera.azimuth,
      elevation: camera.elevation,
      orthographic: camera.orthographic,
      width: camera.width,
      height: camera.height,
    });
    return dataUrl.replace(/^data:image\/png;base64,/, '');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function svgPng(svg: string, camera: RenderCamera): Promise<string> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = camera.width;
    canvas.height = camera.height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height) * 0.9;
    const w = image.width * scale;
    const h = image.height * scale;
    context.drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function inputFiles(params: RenderRunParams, files: Record<string, Uint8Array> = {}): Record<string, string> {
  const decoder = new TextDecoder();
  const result: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(files)) result[path] = decoder.decode(bytes);
  return { ...result, ...params.overrides };
}

let queue: Promise<unknown> = Promise.resolve();

async function handle(request: IncomingRequest, signal: AbortSignal): Promise<RenderRunResult | RenderSnapshotResult> {
  if (request.method !== 'render/run' && request.method !== 'render/snapshot') throw new Error('不是渲染请求');
  const params = request.params;
  const rendered = await runOpenScad(inputFiles(params, request.files), params.target, params.view, signal);
  if (request.method === 'render/run') {
    return { output: rendered.output, stderr: rendered.stderr, durationMs: rendered.durationMs };
  }
  const png = await snapshotPng(rendered.output, params.view, request.params.camera);
  return { png, stderr: rendered.stderr, durationMs: rendered.durationMs };
}

export function installRenderHost(): () => void {
  const bridge = desktopBridge();
  const active = new Map<string, AbortController>();
  const stopRequests = onServerRequest((request) => {
    if (request.method !== 'render/run' && request.method !== 'render/snapshot') return;
    const controller = new AbortController();
    active.set(request.id, controller);
    const job = queue.then(() => {
      if (controller.signal.aborted) throw new Aborted();
      return handle(request, controller.signal);
    });
    queue = job.catch(() => undefined);
    void job
      .then((result) => bridge.respond(request.id, result))
      .catch((error: unknown) => {
        // 取消的请求内核已经不等了，不用回。
        if (!(error instanceof Aborted)) {
          bridge.respondError(request.id, error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => active.delete(request.id));
  });
  const stopCancels = onAnyNotification((note) => {
    if (note.method === '$/cancelRequest') active.get(note.params.id)?.abort();
  });
  return () => {
    stopRequests();
    stopCancels();
    for (const controller of active.values()) controller.abort();
  };
}
