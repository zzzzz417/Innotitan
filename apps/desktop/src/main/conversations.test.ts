import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConversationRecord } from '../shared/bridge.js';
import {
  loadConversationImage,
  loadConversations,
  removeConversation,
  saveConversation,
  saveConversationImage,
} from './conversations.js';

function record(conversationId: string, title = '对话'): ConversationRecord {
  return {
    version: 1,
    conversationId,
    title,
    messagesJson: '[]',
    projectFileId: 'f1',
    threadId: 't1',
    createTime: '2026-01-01T00:00:00.000Z',
    updateTime: '2026-01-01T00:00:00.000Z',
  };
}

test('对话一个文件：存、读、覆盖、删', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'conversations-')), 'conversations');
  assert.deepEqual(await loadConversations(dir), []);

  // ID 里的冒号、斜杠、开头的点都不会变成路径。
  const ids = ['web-project-conv:f1:abc', '../escape', '.hidden'];
  for (const id of ids) await saveConversation(dir, record(id));
  await saveConversation(dir, record(ids[0]!, '改过的标题'));
  const names = await readdir(dir);
  assert.equal(names.length, 3);
  assert.ok(names.every((name) => !name.startsWith('.') && !name.includes('/')), names.join(', '));

  const loaded = await loadConversations(dir);
  assert.deepEqual(loaded.map((r) => r.conversationId).sort(), [...ids].sort());
  assert.equal(loaded.find((r) => r.conversationId === ids[0])?.title, '改过的标题');

  await removeConversation(dir, ids[1]);
  await removeConversation(dir, 'never-existed');
  assert.equal((await loadConversations(dir)).length, 2);
});

test('读的时候跳过坏文件和不认识的记录；存之前检查记录', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conversations-'));
  await saveConversation(dir, record('good'));
  await writeFile(join(dir, 'broken.json'), '{not json');
  await writeFile(join(dir, 'other.json'), JSON.stringify({ ...record('mismatch') }));
  assert.deepEqual((await loadConversations(dir)).map((r) => r.conversationId), ['good']);

  await assert.rejects(saveConversation(dir, { ...record('x'), version: 2 }), /对话记录无效/);
  await assert.rejects(removeConversation(dir, ''), /对话 ID 无效/);
});

test('截图存在对话旁边，读得回来，删对话时一起删', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conversations-'));
  const id = 'web-project-conv:f1:abc';
  await saveConversation(dir, record(id));
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  await saveConversationImage(dir, id, 'call_1', { mimeType: 'image/png', bytes: png });
  await saveConversationImage(dir, id, '../call_2', { mimeType: 'image/jpeg', bytes: new Uint8Array([1]) });

  // 截图目录不会被当成对话。
  assert.deepEqual((await loadConversations(dir)).map((r) => r.conversationId), [id]);
  assert.deepEqual(await loadConversationImage(dir, id, 'call_1'), { mimeType: 'image/png', bytes: png });
  assert.equal((await loadConversationImage(dir, id, '../call_2'))?.mimeType, 'image/jpeg');
  assert.equal(await loadConversationImage(dir, id, 'missing'), null);

  // 同一个 ID 换了格式：只留新的。
  await saveConversationImage(dir, id, 'call_1', { mimeType: 'image/webp', bytes: new Uint8Array([9]) });
  assert.equal((await loadConversationImage(dir, id, 'call_1'))?.mimeType, 'image/webp');

  await assert.rejects(saveConversationImage(dir, id, 'x', { mimeType: 'image/svg+xml', bytes: png }), /图片无效/);
  await assert.rejects(saveConversationImage(dir, id, 'x', { mimeType: 'image/png', bytes: 'abc' }), /图片无效/);

  await removeConversation(dir, id);
  assert.deepEqual(await readdir(dir), []);
  assert.equal(await loadConversationImage(dir, id, 'call_1'), null);
});
