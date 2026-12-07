import { useEffect, useState } from 'react';
import type { LoadedPreviewModel } from '../components/three-viewer/types';
import { captureProductionBuffers } from '../services/production/mesh';
import type { MeshPreparation } from '../services/production/prepareMesh';
import type { SectionDrawing } from '../services/production/exports';
import type { Axis } from '../services/production/types';
import { startProductionJob } from '../services/production/workerJob';

export function useProductionMesh(
  model: LoadedPreviewModel,
  active: boolean,
  drawingActive: boolean,
  axis: Axis,
  ratio: number
) {
  const [preparation, setPreparation] = useState<MeshPreparation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [sectionState, setSectionState] = useState<{
    key: string;
    drawing: SectionDrawing | null;
    error: string | null;
  } | null>(null);
  const mesh = preparation?.mesh ?? null;
  useEffect(() => {
    if (!active || preparation) return;
    setError(null);
    try {
      const capture = captureProductionBuffers(model);
      const worker = new Worker(
        new URL('../services/production/preparation.worker.ts', import.meta.url),
        { type: 'module' }
      );
      return startProductionJob<MeshPreparation>(
        worker,
        { type: 'prepare', capture },
        setPreparation,
        setError,
        60000,
        capture.meshes.flatMap((m) =>
          m.indices ? [m.positions.buffer, m.indices.buffer] : [m.positions.buffer]
        ) as ArrayBuffer[]
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [model, active, preparation, attempt]);
  const sectionKey = JSON.stringify([mesh?.version, axis, ratio]);
  useEffect(() => {
    if (!active || !drawingActive || !mesh || sectionState?.key === sectionKey) return;
    try {
      const worker = new Worker(
        new URL('../services/production/preparation.worker.ts', import.meta.url),
        { type: 'module' }
      );
      return startProductionJob<SectionDrawing>(
        worker,
        { type: 'section', mesh, axis, ratio },
        (drawing) => setSectionState({ key: sectionKey, drawing, error: null }),
        (error) => setSectionState({ key: sectionKey, drawing: null, error })
      );
    } catch (e) {
      setSectionState({ key: sectionKey, drawing: null, error: String(e) });
    }
  }, [active, drawingActive, mesh, axis, ratio, sectionKey, sectionState?.key, attempt]);
  const section = sectionState?.key === sectionKey ? sectionState : { drawing: null, error: null };
  return {
    snapshot: { mesh, preparation, error },
    preparing: active && !preparation && !error,
    section: {
      ...section,
      busy: active && drawingActive && !!mesh && sectionState?.key !== sectionKey,
    },
    retry: () => {
      setError(null);
      setSectionState(null);
      setAttempt((n) => n + 1);
    },
  };
}
