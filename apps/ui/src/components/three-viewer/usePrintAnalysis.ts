import { useMemo } from 'react';
import {
  analyzePrintability,
  type PrintEnvironment,
  type PrintIssue,
} from '../../services/printAnalysis';
import type { LoadedPreviewModel } from './types';

interface UsePrintAnalysisOptions {
  model: LoadedPreviewModel | null;
  environment: PrintEnvironment;
  issue: PrintIssue;
  revision: number;
  enabled: boolean;
}

export function usePrintAnalysis({
  model,
  environment,
  issue,
  revision,
  enabled,
}: UsePrintAnalysisOptions) {
  return useMemo(() => {
    // Topology and printability scan every triangle. They are only needed by
    // the open Print Check panel, and must never inspect a temporary proxy.
    if (!enabled || !model || model.isComplete === false) return null;

    try {
      model.root.updateMatrixWorld(revision >= 0);
      return analyzePrintability(model, environment, issue);
    } catch (error) {
      console.error('[PrintCheck] Failed to analyze preview geometry:', error);
      return null;
    }
  }, [enabled, environment, issue, model, revision]);
}
