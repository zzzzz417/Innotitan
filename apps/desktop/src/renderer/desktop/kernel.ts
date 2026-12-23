// 界面调内核：`window.innotitan`（preload 暴露）的类型化包装。

import type { RpcError, ServerNotification } from '@bindings/index';
import type {
  ClientMethod,
  ClientParams,
  ClientResult,
  DesktopBridge,
  IncomingRequest,
  KernelState,
} from '../../shared/bridge';

declare global {
  interface Window {
    innotitan?: DesktopBridge;
  }
}

export function desktopBridge(): DesktopBridge {
  const bridge = window.innotitan;
  if (!bridge) throw new Error('桌面端桥接不可用');
  return bridge;
}

/** 内核错误码（同 innotitan-protocol `error_code`）。 */
export const ErrorCode = {
  threadNotFound: -32002,
  turnInProgress: -32003,
  projectBusy: -32004,
  fileConflict: -32006,
  fileNotFound: -32007,
  kernelGone: -32099,
} as const;

export class KernelError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: RpcError['data']
  ) {
    super(message);
    this.name = 'KernelError';
  }
}

export async function call<M extends ClientMethod>(method: M, params: ClientParams<M>): Promise<ClientResult<M>> {
  const envelope = await desktopBridge().request(method, params);
  if (!envelope.ok) throw new KernelError(envelope.error.code, envelope.error.message, envelope.error.data);
  return envelope.result;
}

type NotificationOf<M extends ServerNotification['method']> = Extract<ServerNotification, { method: M }>;

/** 订阅某一种内核通知。 */
export function onNotification<M extends ServerNotification['method']>(
  method: M,
  listener: (params: NotificationOf<M>['params']) => void
): () => void {
  return desktopBridge().onNotification((note) => {
    if (note.method === method) (listener as (params: unknown) => void)(note.params);
  });
}

export function onAnyNotification(listener: (note: ServerNotification) => void): () => void {
  return desktopBridge().onNotification(listener);
}

export function onServerRequest(listener: (request: IncomingRequest) => void): () => void {
  return desktopBridge().onServerRequest(listener);
}

let readyState: Extract<KernelState, { status: 'ready' }> | null = null;
const readyWaiters: Array<(state: Extract<KernelState, { status: 'ready' }>) => void> = [];

/** 内核就绪后的 initialize 结果（模型等）。 */
export function kernelReady(): Promise<Extract<KernelState, { status: 'ready' }>> {
  if (readyState) return Promise.resolve(readyState);
  return new Promise((resolve) => readyWaiters.push(resolve));
}

export function installKernelState(): void {
  const bridge = desktopBridge();
  const apply = (state: KernelState) => {
    readyState = state.status === 'ready' ? state : null;
    if (readyState) for (const waiter of readyWaiters.splice(0)) waiter(readyState);
  };
  bridge.onKernelState(apply);
  void bridge.kernelState().then(apply);
}

/** 等内核就绪；等的过程中每次失败都把原因交给 `onFailure`。 */
export function waitForKernel(onFailure: (message: string) => void): Promise<void> {
  const bridge = desktopBridge();
  return new Promise((resolve) => {
    const apply = (state: KernelState) => {
      if (state.status === 'failed') onFailure(state.message);
      if (state.status !== 'ready') return;
      stop();
      resolve();
    };
    const stop = bridge.onKernelState(apply);
    void bridge.kernelState().then(apply);
  });
}
