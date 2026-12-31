import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { TbHistory, TbTrash, TbChevronRight } from 'react-icons/tb';
import { IconButton, Button, Text } from '@ui/components/ui';
import { listAiConversations, deleteAiConversation } from './aiConversationService.web';
import type { AiConversationListItem } from '@ui/types/aiConversation';
import { confirmDialog } from './dialogService.web';
import { getStoredLocale, t } from '@ui/i18n';
import { formatConversationTimestamp } from '@ui/utils/conversationPresentation';
import { useProjectStore } from '@ui/stores/projectStore';
import { useWorkspaceStore } from '@ui/stores/workspaceStore';
import { useProjectCloudBinding } from '@ui/stores/cloudWorkspaceStore';
import { mainOf } from './desktop/projectPaths';
import { getWebFileConversationId } from './webConversationScope';
import { getProjectConversationIdPrefix } from './projectConversationScope.web';
import { useMobileWebBackLayer } from '@ui/hooks/useMobileWebBackNavigation';
import { ConversationListState } from '@ui/components/ConversationListState';

interface ConversationHistoryProps {
  isOpen: boolean;
  onClose: () => void;
  onLoadConversation: (conversationId: string) => void;
  variant?: 'modal' | 'embedded';
}

export function ConversationHistory({
  isOpen,
  onClose,
  onLoadConversation,
  variant = 'modal',
}: ConversationHistoryProps) {
  useMobileWebBackLayer(isOpen && variant === 'modal', onClose);
  const [conversations, setConversations] = useState<AiConversationListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const activeTab = useWorkspaceStore((workspace) =>
    workspace.activeTabId
      ? (workspace.tabs.find((tab) => tab.id === workspace.activeTabId) ?? null)
      : null
  );
  const activeFileId = useProjectStore((project) => {
    const main = mainOf(activeTab?.projectPath ?? null, project.files);
    return main ? (project.files[main]?.id ?? null) : null;
  });
  const cloudBinding = useProjectCloudBinding(activeFileId);
  const currentConversationId = useMemo(
    () => getWebFileConversationId(activeFileId),
    [activeFileId]
  );

  const fetchConversations = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (!currentConversationId) {
      if (requestId === requestIdRef.current) {
        setConversations([]);
        setError(null);
        setLoading(false);
      }
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const list = await listAiConversations(
        1,
        50,
        cloudBinding?.projectId && activeFileId
          ? { projectId: cloudBinding.projectId, projectFileId: activeFileId }
          : undefined
      );
      const projectConversationPrefix = getProjectConversationIdPrefix(activeFileId);
      if (requestId === requestIdRef.current) {
        setConversations(
          list.filter(
            (item) =>
              item.projectId === cloudBinding?.projectId ||
              (projectConversationPrefix !== null &&
                item.conversationId.startsWith(projectConversationPrefix)) ||
              item.conversationId === currentConversationId
          )
        );
      }
    } catch (err) {
      if (requestId === requestIdRef.current) {
        setError(err instanceof Error ? err.message : '加载对话历史失败');
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [activeFileId, cloudBinding?.projectId, currentConversationId]);

  useEffect(() => {
    if (isOpen) {
      void fetchConversations();
      return;
    }
    requestIdRef.current += 1;
    setLoading(true);
  }, [isOpen, fetchConversations]);

  const handleDelete = async (conversationId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const confirmed = await confirmDialog(t('dialog.deleteConversationConfirm'), {
      title: t('dialog.deleteConversationTitle'),
      kind: 'warning',
      okLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
    });
    if (!confirmed) return;
    try {
      await deleteAiConversation(conversationId);
      setConversations((prev) => prev.filter((c) => c.conversationId !== conversationId));
    } catch {
      // Silently fail
    }
  };

  const handleLoad = (conversationId: string) => {
    if (!currentConversationId) return;
    onLoadConversation(conversationId);
    if (variant === 'modal') {
      onClose();
    }
  };

  if (!isOpen) return null;

  const content = (
    <>
      <div
        className="flex items-center justify-between px-6 py-4 shrink-0"
        style={{ borderBottom: '1px solid var(--border-primary)' }}
      >
        <div className="flex items-center gap-2">
          <TbHistory size={16} style={{ color: 'var(--text-tertiary)' }} />
          <Text variant="section-heading" weight="medium" color="tertiary">
            对话历史
          </Text>
        </div>
        {variant === 'modal' ? (
          <IconButton size="sm" onClick={onClose} title="关闭">
            <span style={{ fontSize: 16 }}>✕</span>
          </IconButton>
        ) : null}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        <ConversationListState
          isLoading={loading && conversations.length === 0}
          isEmpty={!loading && !error && conversations.length === 0}
          loadingLabel="正在载入对话历史…"
        />
        {error && (
          <div
            className="flex items-center gap-2 px-4 py-3 rounded-lg text-sm mb-3"
            style={{
              backgroundColor: 'rgba(220, 50, 47, 0.1)',
              border: '1px solid rgba(220, 50, 47, 0.3)',
              color: 'var(--color-error)',
            }}
          >
            {error}
          </div>
        )}
        {conversations.map((conv) => (
          <div
            key={conv.conversationId}
            onClick={() => handleLoad(conv.conversationId)}
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors mb-1"
            style={{
              backgroundColor: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--text-primary)',
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                handleLoad(conv.conversationId);
              }
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            <div className="flex-1 min-w-0">
              <div
                className="text-sm font-medium truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {conv.title}
              </div>
              <div className="text-xs mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
                {conv.messageCount} 条消息 ·{' '}
                {formatConversationTimestamp(
                  conv.lastMessageTime ?? conv.updateTime,
                  getStoredLocale() === 'zh-CN' ? 'zh-CN' : 'en'
                )}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <IconButton
                size="sm"
                onClick={(e) => void handleDelete(conv.conversationId, e)}
                title="删除对话"
              >
                <TbTrash size={13} />
              </IconButton>
              <TbChevronRight size={14} style={{ color: 'var(--text-tertiary)' }} />
            </div>
          </div>
        ))}
      </div>

      {variant === 'modal' ? (
        <div
          className="flex items-center justify-end px-6 py-3 shrink-0"
          style={{ borderTop: '1px solid var(--border-primary)' }}
        >
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </div>
      ) : null}
    </>
  );

  if (variant === 'embedded') {
    return (
      <div
        className="flex h-full flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        {content}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 flex items-center justify-center z-50"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="rounded-xl shadow-2xl w-full max-w-lg mx-4 flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-primary)',
          maxHeight: '70vh',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {content}
      </div>
    </div>
  );
}
