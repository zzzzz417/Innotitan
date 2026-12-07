import { createContext, useContext } from 'react';
import type { ModelSelectionSurface } from '../analytics/runtime';
import type { Diagnostic } from '../platform/historyService';
import type { RenderKind } from '../hooks/useOpenScad';
import type { AddDraftFilesResult } from '../hooks/useAiAgent';
import type { PromptAssistController } from '../hooks/usePromptAssist';
import type { AiPromptPanelRef } from '../components/AiPromptPanel';
import type { PreviewTarget } from '../components/Preview';
import type { ViewerAnnotationAttachResult } from '../components/viewer-annotation';
import type { Settings } from '../stores/settingsStore';
import type { WorkspaceTab } from '../stores/workspaceTypes';
import type {
  AiDraft,
  AiRetryStatus,
  AttachmentStore,
  Message,
  ToolCall,
  VisionSupport,
} from '../types/aiChat';

export interface WorkspaceState {
  // Editor
  source: string;
  updateSource: (code: string) => void;
  diagnostics: Diagnostic[];
  onManualRender: ((sourceCode?: string) => void) | undefined;
  settings: Settings;
  editorFocusRequestKey: number;

  // Tabs
  tabs: WorkspaceTab[];
  activeTabId: string;
  onTabClick: (id: string) => void;
  onTabClose: (id: string) => void;
  onNewTab: () => void;
  onReorderTabs: (tabs: WorkspaceTab[]) => void;

  // Preview
  previewSrc: string;
  previewKind: RenderKind;
  previewTargets: PreviewTarget[];
  isRendering: boolean;
  error: string | undefined;
  renderReady: boolean;
  onPreviewVisualReady?: () => void;
  onCancelRender?: () => void;
  isParameterPanelOpen: boolean;
  openParameterPanel: () => void;
  closeParameterPanel: () => void;
  toggleParameterPanel: () => void;

  // AI
  promptAssist?: PromptAssistController;
  isStreaming: boolean;
  streamingResponse: string | null;
  aiRetryStatus: AiRetryStatus | null;
  proposedDiff: unknown;
  aiError: string | null;
  isApplyingDiff: boolean;
  messages: Message[];
  draft: AiDraft;
  attachments: AttachmentStore;
  draftErrors: string[];
  draftVisionBlockMessage: string | null;
  draftVisionWarningMessage: string | null;
  canSubmitDraft: boolean;
  isProcessingAttachments: boolean;
  currentToolCalls: ToolCall[];
  currentModel: string;
  currentModelVisionSupport: VisionSupport;
  requiresVisionModel: boolean;
  availableProviders: string[];
  submitDraft: (draftOverride?: AiDraft) => void | Promise<void>;
  setDraftText: (text: string) => void;
  setDraft: (draft: AiDraft) => void;
  addDraftFiles: (
    files: File[],
    sourceSurface?: ModelSelectionSurface
  ) => Promise<AddDraftFilesResult | undefined>;
  removeDraftAttachment: (attachmentId: string, sourceSurface?: ModelSelectionSurface) => void;
  hasCurrentModelApiKey: boolean;
  canAttachViewerAnnotation: boolean;
  attachViewerAnnotationFile: (file: File) => Promise<ViewerAnnotationAttachResult>;
  cancelStream: () => void;
  acceptDiff: () => void;
  rejectDiff: () => void;
  clearAiError: () => void;
  newConversation: () => void;
  canUndoNewConversation: boolean;
  undoNewConversation: () => boolean;
  loadConversation: (conversationId: string) => void;
  saveConversation: () => Promise<void>;
  setCurrentModel: (model: string, sourceSurface?: ModelSelectionSurface) => void;
  handleRestoreCheckpoint: (checkpointId: string, truncatedMessages: Message[]) => void;
  branchConversation: (checkpointId: string | undefined, truncatedMessages: Message[]) => void;
  aiPromptPanelRef: React.RefObject<AiPromptPanelRef | null>;

  onAcceptDiff: () => void;
  onRejectDiff: () => void;
  onOpenAiSettings: () => void;
  onOpenCustomizerAiRefine: () => void;
  onOpenEditorPanel: () => void;
  onOpenEditorFromAi: () => void;
  onOpenAiConversation: () => void;
  onOpenExportDialog: () => void;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export const WorkspaceProvider = WorkspaceContext.Provider;

// eslint-disable-next-line react-refresh/only-export-components
export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return ctx;
}
