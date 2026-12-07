import { useEffect, useState } from 'react';
import { TbAlertTriangle, TbCircleX, TbInfoCircle } from 'react-icons/tb';
import type { IconType } from 'react-icons';
import { Button, Text } from '@ui/components/ui';
import type { ConfirmDialogOptions } from '@ui/platform/types';
import { t } from '@ui/i18n';
import { useMobileWebBackLayer } from '@ui/hooks/useMobileWebBackNavigation';

type DialogRequest = {
  id: number;
  message: string;
  options?: ConfirmDialogOptions;
  resolve: (value: boolean) => void;
};

let nextDialogId = 1;
let activeRequest: DialogRequest | null = null;
const queuedRequests: DialogRequest[] = [];
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) listener();
}

function setActiveRequest(request: DialogRequest | null) {
  activeRequest = request;
  notifyListeners();
}

function showNextRequest() {
  if (activeRequest || queuedRequests.length === 0) return;
  setActiveRequest(queuedRequests.shift() ?? null);
}

function resolveRequest(request: DialogRequest, value: boolean) {
  request.resolve(value);
  if (activeRequest?.id === request.id) {
    setActiveRequest(null);
    showNextRequest();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function confirmDialog(message: string, options?: ConfirmDialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const request: DialogRequest = {
      id: nextDialogId++,
      message,
      options,
      resolve,
    };

    if (activeRequest) {
      queuedRequests.push(request);
      return;
    }

    setActiveRequest(request);
  });
}

function getDialogIcon(kind: ConfirmDialogOptions['kind']): IconType {
  switch (kind) {
    case 'error':
      return TbCircleX;
    case 'warning':
      return TbAlertTriangle;
    default:
      return TbInfoCircle;
  }
}

function getAccentColor(kind: ConfirmDialogOptions['kind']): string {
  switch (kind) {
    case 'error':
      return 'var(--color-error)';
    case 'warning':
      return 'var(--color-warning)';
    default:
      return 'var(--accent-primary)';
  }
}

export function WebDialogHost() {
  const [request, setRequest] = useState(activeRequest);
  useMobileWebBackLayer(Boolean(request), () => {
    if (request) resolveRequest(request, false);
  });

  useEffect(() => subscribe(() => setRequest(activeRequest)), []);

  useEffect(() => {
    if (!request) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        resolveRequest(request, false);
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        resolveRequest(request, true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [request]);

  if (!request) return null;

  const { message, options } = request;
  const Icon = getDialogIcon(options?.kind);
  const accentColor = getAccentColor(options?.kind);
  const title = options?.title ?? t('dialog.confirmTitle');
  const okLabel = options?.okLabel ?? t('common.confirm');
  const cancelLabel = options?.cancelLabel ?? t('common.cancel');
  const isDestructiveAction = options?.kind === 'error' || okLabel === t('common.delete');

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center px-4"
      style={{ backgroundColor: 'rgb(0 0 0 / 48%)' }}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          resolveRequest(request, false);
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`web-dialog-title-${request.id}`}
        aria-describedby={`web-dialog-message-${request.id}`}
        className="w-full max-w-[440px] rounded-lg border p-5 shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-primary)',
          boxShadow: '0 24px 70px rgb(0 0 0 / 36%)',
        }}
      >
        <div className="flex items-start gap-3">
          <div
            className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: 'color-mix(in srgb, currentColor 14%, transparent)',
              color: accentColor,
            }}
          >
            <Icon size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <Text
              id={`web-dialog-title-${request.id}`}
              variant="section-heading"
              color="primary"
              weight="semibold"
            >
              {title}
            </Text>
            <Text
              id={`web-dialog-message-${request.id}`}
              variant="body"
              color="secondary"
              className="mt-2 whitespace-pre-wrap leading-6"
              as="div"
            >
              {message}
            </Text>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => resolveRequest(request, false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={isDestructiveAction ? 'danger' : 'primary'}
            onClick={() => resolveRequest(request, true)}
          >
            {okLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
