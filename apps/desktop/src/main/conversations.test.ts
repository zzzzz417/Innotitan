import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConversationRecord } from '../shared/bridge.js';
import { loadConversations, removeConversation, saveConversation } from './conversations.js';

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
