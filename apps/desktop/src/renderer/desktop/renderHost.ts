// 内核的渲染请求（`render/run`、`render/snapshot`）在界面里做：编译交给渲染引擎（现在是 OpenSCAD WASM），
// 截图用 Web 端的 three.js 离屏渲染。内核拿原始输出和 stderr 自己做几何检查。
// 一次一个；收到 `$/cancelRequest` 时取消正在跑的那个。

import type { RenderCamera, RenderRunParams, RenderRunResult, RenderSnapshotResult } from '@bindings/index';
import { captureOffscreen } from '@ui/services/offscreenRenderer';
import type { IncomingRequest } from '../../shared/bridge';
import { desktopBridge, onAnyNotification, onServerRequest } from './kernel';
import { openScadEngine } from './openscadEngine';
import { RenderAborted, type RenderEngine } from './renderEngine';

const engine: RenderEngine = openScadEngine;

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
  const rendered = await engine.render(
    { files: inputFiles(params, request.files), target: params.target, view: params.view },
    signal
  );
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
      if (controller.signal.aborted) throw new RenderAborted();
      return handle(request, controller.signal);
    });
    queue = job.catch(() => undefined);
    void job
      .then((result) => bridge.respond(request.id, result))
      .catch((error: unknown) => {
        // 取消的请求内核已经不等了，不用回。
        if (!(error instanceof RenderAborted)) {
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
