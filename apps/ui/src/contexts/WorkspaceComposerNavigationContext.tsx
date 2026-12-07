import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

interface ComposerNavigationContextValue {
  host: HTMLDivElement | null;
  registerHost: (host: HTMLDivElement | null) => void;
  headingHost: HTMLDivElement | null;
  registerHeadingHost: (host: HTMLDivElement | null) => void;
}

const ComposerNavigationContext = createContext<ComposerNavigationContextValue | null>(null);

/** Shares the composer mount point with the Web project controller outside Dockview. */
export function WorkspaceComposerNavigationProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [host, registerHost] = useState<HTMLDivElement | null>(null);
  const [headingHost, registerHeadingHost] = useState<HTMLDivElement | null>(null);
  const value = useMemo(
    () => ({ host, registerHost, headingHost, registerHeadingHost }),
    [host, headingHost]
  );
  return (
    <ComposerNavigationContext.Provider value={enabled ? value : null}>
      {children}
    </ComposerNavigationContext.Provider>
  );
}

export function useWorkspaceComposerNavigationHost() {
  return useContext(ComposerNavigationContext)?.host ?? null;
}

export function useWorkspaceProjectHeadingHost() {
  return useContext(ComposerNavigationContext)?.headingHost ?? null;
}

export function useWorkspaceProjectHeadingEnabled() {
  return useContext(ComposerNavigationContext) !== null;
}

export function WorkspaceProjectHeadingSlot() {
  const context = useContext(ComposerNavigationContext);
  if (!context) return null;
  return <div ref={context.registerHeadingHost} data-testid="workspace-project-heading-slot" />;
}

export function WorkspaceComposerNavigationSlot() {
  const context = useContext(ComposerNavigationContext);
  if (!context) return null;
  return <div ref={context.registerHost} data-testid="workspace-composer-navigation-slot" />;
}
