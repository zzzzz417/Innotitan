import type { ProductionMesh } from '../../production/types';
import type { AeroSample } from './types';

export function geometryIdentity(meshes: ProductionMesh[]) {
  let hash = 2166136261;
  const scratch = new DataView(new ArrayBuffer(8));
  for (const mesh of meshes)
    for (const values of [mesh.positions, mesh.triangles]) {
      for (const value of values) {
        scratch.setFloat64(0, value);
        for (let b = 0; b < 8; b++) hash = Math.imul(hash ^ scratch.getUint8(b), 16777619);
      }
      hash = Math.imul(hash ^ values.length, 16777619);
    }
  return (hash >>> 0).toString(16);
}
const vector = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
export function validAeroSnapshot(value: unknown): value is AeroSample {
  if (!value || typeof value !== 'object') return false;
  const s = value as AeroSample,
    g = s.grid;
  if (
    !g ||
    !Number.isInteger(g.cells) ||
    g.cells < 1 ||
    g.cells > 1_000_000 ||
    !vector(g.counts) ||
    g.counts.some((n) => !Number.isInteger(n) || n < 1) ||
    g.counts.reduce((a, b) => a * b, 1) !== g.cells ||
    ![g.dx, g.dt, g.length].every((n) => Number.isFinite(n) && n > 0) ||
    ![g.min, g.bodyMin, g.bodyMax].every(vector) ||
    !Array.isArray(g.basis) ||
    g.basis.length !== 3 ||
    !g.basis.every(vector) ||
    !(s.velocity instanceof Float32Array) ||
    s.velocity.length !== g.cells * 4 ||
    !s.velocity.every(Number.isFinite) ||
    !(s.solid instanceof Uint32Array) ||
    s.solid.length !== g.cells ||
    !s.solid.every((v) => v === 0 || v === 1) ||
    !Number.isFinite(s.referenceArea) ||
    s.referenceArea <= 0 ||
    !Number.isFinite(s.volumeError) ||
    s.volumeError < 0 ||
    !Array.isArray(s.history) ||
    s.history.length > 200
  )
    return false;
  if (
    s.meshReport &&
    (![s.meshReport.requestedResolution, s.meshReport.resolvedResolution].every((n) =>
      [6, 8, 12, 16].includes(n)
    ) ||
      s.meshReport.resolvedResolution < s.meshReport.requestedResolution ||
      !Number.isInteger(s.meshReport.ignoredCavityShells) ||
      s.meshReport.ignoredCavityShells < 0 ||
      !Array.isArray(s.meshReport.attempts) ||
      s.meshReport.attempts.length > 4 ||
      s.meshReport.attempts.some(
        (a) =>
          !a ||
          ![6, 8, 12, 16].includes(a.resolution) ||
          typeof a.reason !== 'string' ||
          a.reason.length > 4000
      ))
  )
    return false;
  return [s.diagnostics, ...s.history].every(
    (d) =>
      d &&
      vector(d.force) &&
      [
        d.step,
        d.seconds,
        d.cd,
        d.cl,
        d.mass,
        d.maxMach,
        d.densityMin,
        d.densityMax,
        d.relativeChange,
      ].every(Number.isFinite) &&
      Number.isInteger(d.step) &&
      d.step >= 0 &&
      typeof d.stable === 'boolean'
  );
}
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('innocad-aero-v1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('result');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
// A single bounded, account-and-geometry-checked snapshot. It is a viewable result, not a restart checkpoint.
export async function saveAeroResult(identity: string, sample: AeroSample) {
  if (sample.velocity.byteLength + sample.solid.byteLength > 24 * 1024 * 1024)
    throw new Error('Result exceeds local snapshot budget / 结果超过本机快照预算');
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('result', 'readwrite');
      tx.objectStore('result').put({ identity, sample }, 'latest');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function loadAeroResult(identity: string): Promise<AeroSample | null> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction('result').objectStore('result').get('latest');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const record = req.result;
        if (!record || record.identity !== identity) return resolve(null);
        resolve(validAeroSnapshot(record.sample) ? record.sample : null);
      };
    });
  } finally {
    db.close();
  }
}
