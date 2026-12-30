// 管理 `innotitan app-server` 子进程：标准输入输出上的 JSON-RPC，崩溃后自动重启。
// 不依赖 Electron，可以单独测试。

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import type { InitializeParams, InitializeResult, RpcError } from '@bindings/index';
import type { KernelState } from '../shared/bridge.js';

/** 和内核的 `PROTOCOL_VERSION` 一致。 */
export const PROTOCOL_VERSION = 3;

/** 内核退出或没起来时，等着的请求收到的错误码。 */
export const KERNEL_GONE = -32099;
/** 内核的 `PROTOCOL_MISMATCH`。 */
const PROTOCOL_MISMATCH = -32005;

export class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
  }

  toRpcError(): RpcError {
    return { code: this.code, message: this.message, ...(this.data === undefined ? {} : { data: this.data as RpcError['data'] }) };
  }
}

export interface KernelOptions {
  binary: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  initialize: Omit<InitializeParams, 'protocolVersion'>;
  /** 连续重启的间隔，用完后一直用最后一个。 */
  restartDelays?: number[];
  /** 进程活过这么久就把重启间隔重置。 */
  stableAfterMs?: number;
  log?: (line: string) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: RpcFailure) => void;
}

export interface Kernel {
  on(event: 'state', listener: (state: KernelState) => void): this;
  on(event: 'notification', listener: (method: string, params: unknown) => void): this;
  on(event: 'request', listener: (id: string, method: string, params: unknown) => void): this;
}

/**
 * 事件：`state`（状态变化）、`notification`（方法名、参数）、`request`（内核发来的请求：ID、方法名、参数，
 * 用 `respond` 或 `respondError` 回）。
 */
export class Kernel extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 0;
  private state: KernelState = { status: 'starting' };
  private stopped = false;
  /** 内核起得来、协议对得上（没填密钥之类的配置问题不算起不来）。 */
  answered = false;
  private attempt = 0;
  private startedAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly options: KernelOptions) {
    super();
  }

  get current(): KernelState {
    return this.state;
  }

  start(): void {
    this.stopped = false;
    this.spawn();
  }

  /** 关掉内核：关标准输入让它中断在跑的轮次、落盘后自己退出，超时再杀。 */
  async stop(timeoutMs = 5000): Promise<void> {
    this.stopped = true;
    this.clearTimer();
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.once('exit', () => {
        clearTimeout(kill);
        resolve();
      });
      child.stdin.end();
    });
  }

  /** 失败状态下立即重试（重新起进程）。 */
  retry(): void {
    if (this.state.status !== 'failed') return;
    this.clearTimer();
    this.attempt = 0;
    if (this.child) {
      // 进程还在，只是 initialize 失败：重新初始化。
      void this.initialize();
    } else {
      this.spawn();
    }
  }

  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const child = this.child;
    if (!child || (method !== 'initialize' && this.state.status !== 'ready')) {
      return Promise.reject(new RpcFailure(KERNEL_GONE, '内核还没准备好'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const done = <T>(fn: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        this.pending.delete(id);
        fn(value);
      };
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) });
      if (timeoutMs) {
        timer = setTimeout(() => this.pending.get(id)?.reject(new RpcFailure(KERNEL_GONE, `${method} 超时`)), timeoutMs);
      }
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  respond(id: string, result: unknown): void {
    this.write({ jsonrpc: '2.0', id, result: result ?? null });
  }

  respondError(id: string, code: number, message: string): void {
    this.write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  private write(message: unknown): void {
    const child = this.child;
    if (!child || !child.stdin.writable) return;
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  private setState(state: KernelState): void {
    this.state = state;
    this.emit('state', state);
  }

  private log(line: string): void {
    this.options.log?.(line);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private delay(): number {
    const delays = this.options.restartDelays ?? [500, 1000, 2000, 5000, 10000, 30000];
    const delay = delays[Math.min(this.attempt, delays.length - 1)];
    this.attempt += 1;
    return delay;
  }

  private spawn(): void {
    this.clearTimer();
    this.setState({ status: 'starting' });
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.options.binary, this.options.args ?? ['app-server'], {
        env: this.options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      this.scheduleRestart(`启动内核失败：${String(error)}`);
      return;
    }
    this.child = child;
    this.startedAt = Date.now();
    createInterface({ input: child.stdout }).on('line', (line) => this.handleLine(line));
    createInterface({ input: child.stderr }).on('line', (line) => this.log(line));
    child.on('error', (error) => {
      // spawn 失败（找不到可执行文件）时只有 error 没有 exit。
      if (this.child === child && child.pid === undefined) {
        this.child = null;
        this.scheduleRestart(`启动内核失败（${this.options.binary}）：${error.message}`);
      }
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.failPending('内核已退出');
      if (this.stopped) return;
      const stable = Date.now() - this.startedAt > (this.options.stableAfterMs ?? 60_000);
      if (stable) this.attempt = 0;
      this.scheduleRestart(`内核意外退出（${signal ?? `退出码 ${code}`}）`);
    });
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    const params: InitializeParams = { ...this.options.initialize, protocolVersion: PROTOCOL_VERSION };
    try {
      const init = (await this.request('initialize', params)) as InitializeResult;
      this.attempt = 0;
      this.answered = true;
      this.setState({ status: 'ready', init });
    } catch (error) {
      const failure = error instanceof RpcFailure ? error : new RpcFailure(KERNEL_GONE, String(error));
      if (failure.code === KERNEL_GONE && !this.child) return; // 进程退出，由 exit 处理。
      if (failure.code === PROTOCOL_MISMATCH) {
        // 重试也没用，要换版本。
        this.setState({ status: 'failed', message: `内核和桌面端版本不匹配：${failure.message}` });
        return;
      }
      if (failure.code !== KERNEL_GONE) this.answered = true;
      const retryInMs = this.delay();
      this.setState({ status: 'failed', message: failure.message, retryInMs });
      this.timer = setTimeout(() => void this.initialize(), retryInMs);
    }
  }

  private scheduleRestart(message: string): void {
    this.log(message);
    if (this.stopped) return;
    const retryInMs = this.delay();
    this.setState({ status: 'failed', message, retryInMs });
    this.timer = setTimeout(() => this.spawn(), retryInMs);
  }

  private failPending(message: string): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const { reject } of pending) reject(new RpcFailure(KERNEL_GONE, message));
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let message: { id?: unknown; method?: string; params?: unknown; result?: unknown; error?: RpcError };
    try {
      message = JSON.parse(line);
    } catch {
      this.log(`无法解析内核输出：${line.slice(0, 200)}`);
      return;
    }
    if (message.method !== undefined) {
      if (message.id === undefined || message.id === null) {
        this.emit('notification', message.method, message.params);
      } else {
        this.emit('request', String(message.id), message.method, message.params);
      }
      return;
    }
    if (typeof message.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    if (message.error) {
      pending.reject(new RpcFailure(message.error.code, message.error.message, message.error.data));
    } else {
      pending.resolve(message.result);
    }
  }
}
