const DOM_MUTATION_METHOD_PATTERN = /\b(?:insertBefore|removeChild)\b/i;
const PARENT_CHILD_MISMATCH_PATTERN =
  /not (?:a )?child|node before which the new node is to be inserted/i;

/**
 * React can raise this DOMException after a browser translator or extension
 * moves text nodes outside the parent tracked by React's reconciler.
 */
export function isExternalDomMutationError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as { name?: unknown; message?: unknown };
  if (candidate.name !== 'NotFoundError' || typeof candidate.message !== 'string') {
    return false;
  }

  return (
    DOM_MUTATION_METHOD_PATTERN.test(candidate.message) &&
    PARENT_CHILD_MISMATCH_PATTERN.test(candidate.message)
  );
}
