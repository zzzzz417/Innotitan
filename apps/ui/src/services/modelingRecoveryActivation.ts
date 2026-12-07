import { getAuthSession } from '../stores/authStore';
import {
  readAutoSaveRecoverySnapshot,
  validateAutoSaveRecoverySnapshot,
  type AutoSaveRecoverySnapshot,
} from './localAutoSave';

const PREFIX = 'innocad-modeling-recovery-activation:';
export function modelingRecoveryActivationRaw(ownerId: string): string | null {
  return localStorage.getItem(PREFIX + ownerId);
}
export function clearModelingRecoveryActivation(ownerId: string, expected: string): void {
  if (modelingRecoveryActivationRaw(ownerId) === expected)
    localStorage.removeItem(PREFIX + ownerId);
}
async function digest(raw: string | null): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(raw));
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (x) => x.toString(16).padStart(2, '0')).join('');
}
/** Written before journal deletion, so a crash cannot lose the selected recovery destination. */
export async function writeModelingRecoveryActivation(
  snapshot: AutoSaveRecoverySnapshot,
  guard: () => void
): Promise<void> {
  validateAutoSaveRecoverySnapshot(snapshot);
  const sourceDigest = await digest(snapshot.raw);
  guard();
  localStorage.setItem(
    PREFIX + snapshot.ownerId,
    JSON.stringify({
      schemaVersion: 1,
      ownerId: snapshot.ownerId,
      tabId: snapshot.tabId,
      sourceDigest,
    })
  );
}
/** A later source edit invalidates only the startup selection, never the saved source. */
export async function readModelingRecoveryActivation(ownerId: string, guard: () => void) {
  const raw = modelingRecoveryActivationRaw(ownerId);
  if (!raw) return null;
  const value = JSON.parse(raw);
  if (
    value?.schemaVersion !== 1 ||
    value.ownerId !== ownerId ||
    typeof value.tabId !== 'string' ||
    !value.tabId ||
    value.tabId.length > 512 ||
    !/^[a-f0-9]{64}$/.test(value.sourceDigest)
  )
    throw new Error('恢复启动记录无效；已保存的工程未被更改');
  const snapshot = await readAutoSaveRecoverySnapshot(ownerId, value.tabId);
  const actual = await digest(snapshot.raw);
  guard();
  if (getAuthSession()?.user.userId !== ownerId || modelingRecoveryActivationRaw(ownerId) !== raw)
    throw new Error('恢复启动状态已变化，请重试');
  if (actual !== value.sourceDigest) {
    clearModelingRecoveryActivation(ownerId, raw);
    return null;
  }
  return { snapshot, raw };
}
