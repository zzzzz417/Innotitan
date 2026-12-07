import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { KernelState } from '../shared/bridge';
import { Kernel, KERNEL_GONE, PROTOCOL_VERSION, RpcFailure } from './kernel';

const fake = fileURLToPath(new URL('../../tests/fake-kernel.mjs', import.meta.url));

function kernel(env: Record<string, string> = {}) {
  return new Kernel({
    binary: process.execPath,
    args: [fake],
    env: { ...process.env, ...env },
    initialize: { clientInfo: { name: 'test', version: '0' } },
    restartDelays: [20],
  });
}

async function until(k: Kernel, status: KernelState['status']): Promise<KernelState> {
  if (k.current.status === status) return k.current;
  for (;;) {
    const [state] = (await once(k, 'state')) as [KernelState];
    if (state.status === status) return state;
  }
}

test('初始化后转发请求、通知和内核发来的请求', async () => {
  const k = kernel();
  k.start();
  const ready = await until(k, 'ready');
  assert.equal(ready.status === 'ready' && ready.init.protocolVersion, PROTOCOL_VERSION);
  assert.deepEqual(await k.request('echo', { a: 1 }), { a: 1 });

  const notified = once(k, 'notification');
  await k.request('notify', {});
  assert.deepEqual(await notified, ['turn/started', { threadId: 't1', turnId: 'u1' }]);

  k.once('request', (id: string, method: string) => {
    assert.equal(method, 'item/tool/requestUserInput');
    k.respond(id, { answers: [] });
  });
  assert.deepEqual(await k.request('ask', {}), { answers: [] });
  await k.stop();
});

test('内核崩溃时等着的请求失败，随后自动重启', async () => {
  const k = kernel();
  k.start();
  const first = await until(k, 'ready');
  await assert.rejects(k.request('crash', {}), (e: RpcFailure) => e.code === KERNEL_GONE);
  const failed = await until(k, 'failed');
  assert.match(failed.status === 'failed' ? failed.message : '', /退出码 3/);
  const second = await until(k, 'ready');
  const pid = (s: KernelState) => (s.status === 'ready' ? (s.init as unknown as { pid: number }).pid : 0);
  assert.notEqual(pid(first), pid(second));
  await k.stop();
});

test('initialize 失败时稍后重试；协议版本不一致时不重试', async () => {
  const k = kernel({ FAKE_INIT_FAIL: '1' });
  k.start();
  const failed = await until(k, 'failed');
  assert.equal(failed.status === 'failed' && failed.message, '后端连不上');
  await until(k, 'ready');
  await k.stop();

  const old = kernel({ FAKE_PROTOCOL: '2' });
  old.start();
  const mismatch = await until(old, 'failed');
  assert.ok(mismatch.status === 'failed' && mismatch.retryInMs === undefined);
  assert.match(mismatch.status === 'failed' ? mismatch.message : '', /版本不匹配/);
  await old.stop();
});

test('找不到内核可执行文件时报错并等待重试', async () => {
  const k = new Kernel({ binary: '/nonexistent/innotitan', initialize: {}, restartDelays: [10_000] });
  k.start();
  const failed = await until(k, 'failed');
  assert.match(failed.status === 'failed' ? failed.message : '', /启动内核失败/);
  await assert.rejects(k.request('echo', {}), (e: RpcFailure) => e.code === KERNEL_GONE);
  await k.stop();
});
