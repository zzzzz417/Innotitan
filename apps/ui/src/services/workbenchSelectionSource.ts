import type { WorkbenchComponent } from './componentWorkbench';
import { applyWorkbenchOccurrenceEdits } from './workbenchOccurrenceEdits';

function keepWorkbenchSelectionPath(
  component: WorkbenchComponent,
  selectedIds: ReadonlySet<string>
): boolean {
  return [...selectedIds].some(
    (id) =>
      component.id === id || component.id.startsWith(`${id}/`) || id.startsWith(`${component.id}/`)
  );
}

/**
 * Keep the selected component and its evaluated descendants while hiding the
 * rest of the source. Unlike the normal workbench visibility pass this also
 * hides boolean operands, which lets the exact renderer isolate a nested
 * component instead of always rendering its boolean parent.
 */
export function applyWorkbenchSelectionVisibility(
  source: string,
  components: WorkbenchComponent[],
  selectedIds: ReadonlySet<string>
): string {
  const hidden = components.filter(
    (component) => !component.disabled && !keepWorkbenchSelectionPath(component, selectedIds)
  );
  const hiddenIds = new Set(hidden.map((component) => component.id));
  const edits = hidden
    .filter(
      (component) =>
        !components.some(
          (parent) =>
            parent.id !== component.id &&
            hiddenIds.has(parent.id) &&
            component.id.startsWith(`${parent.id}/`)
        )
    )
    .map((component) => ({
      range: component,
      replacement: `*${component.source}`,
      scopes: component.editScopes,
    }));
  return applyWorkbenchOccurrenceEdits(source, edits);
}
