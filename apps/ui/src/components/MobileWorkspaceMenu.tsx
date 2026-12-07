import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  TbArrowBackUp,
  TbArrowForwardUp,
  TbDownload,
  TbHome,
  TbMenu2,
  TbPlayerPlayFilled,
  TbSettings,
  TbShare3,
  TbX,
  TbUpload,
  TbUsers,
} from 'react-icons/tb';
import { t } from '../i18n';
import { Button, IconButton } from './ui';

interface MobileWorkspaceMenuProps {
  canRender: boolean;
  canExport: boolean;
  onRender: () => void;
  onSave: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onExport: () => void;
  onShare?: () => void;
  onPublish?: () => void;
  onSettings: () => void;
  onHome: () => void;
  onCommunity?: () => void;
  announcementControl: ReactNode;
  cloudControl?: ReactNode;
  loginControl?: ReactNode;
}

interface MobileActionProps {
  children: ReactNode;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  testId?: string;
}

function MobileAction({
  children,
  icon,
  onClick,
  disabled = false,
  primary = false,
  testId,
}: MobileActionProps) {
  return (
    <Button
      type="button"
      variant={primary ? 'primary' : 'secondary'}
      size="md"
      className="mobile-workspace-sheet__action"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      {icon}
      <span>{children}</span>
    </Button>
  );
}

export function MobileWorkspaceMenu({
  canRender,
  canExport,
  onRender,
  onSave,
  onUndo,
  onRedo,
  onExport,
  onShare,
  onPublish,
  onSettings,
  onHome,
  onCommunity,
  announcementControl,
  cloudControl,
  loginControl,
}: MobileWorkspaceMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    const trigger = triggerRef.current;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      trigger?.focus();
    };
  }, [open]);

  const runAndClose = (action: () => void) => {
    setOpen(false);
    action();
  };

  return (
    <>
      <IconButton
        ref={triggerRef}
        type="button"
        size="md"
        className="mobile-workspace-menu__trigger"
        onClick={() => setOpen(true)}
        aria-label={t('mobileWorkspace.moreActions')}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="mobile-workspace-menu-button"
      >
        <TbMenu2 size={21} />
      </IconButton>

      {open
        ? createPortal(
            <div
              className="mobile-workspace-sheet__backdrop"
              onMouseDown={(event) => {
                if (event.currentTarget === event.target) setOpen(false);
              }}
            >
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="mobile-workspace-sheet-title"
                className="mobile-workspace-sheet"
                data-testid="mobile-workspace-menu"
              >
                <div className="mobile-workspace-sheet__handle" aria-hidden />
                <header className="mobile-workspace-sheet__header">
                  <div>
                    <h2 id="mobile-workspace-sheet-title">{t('mobileWorkspace.title')}</h2>
                    <p>{t('mobileWorkspace.description')}</p>
                  </div>
                  <IconButton
                    ref={closeRef}
                    type="button"
                    size="md"
                    className="mobile-workspace-sheet__close"
                    onClick={() => setOpen(false)}
                    aria-label={t('common.close')}
                  >
                    <TbX size={20} />
                  </IconButton>
                </header>

                <div className="mobile-workspace-sheet__scroll">
                  <MobileAction
                    icon={<TbPlayerPlayFilled size={18} />}
                    onClick={() => runAndClose(onRender)}
                    disabled={!canRender}
                    primary
                    testId="mobile-render-action"
                  >
                    {t('menu.render')}
                  </MobileAction>

                  <div className="mobile-workspace-sheet__section">
                    <h3>{t('mobileWorkspace.files')}</h3>
                    <div className="mobile-workspace-sheet__grid">
                      <MobileAction
                        icon={<TbDownload size={18} />}
                        onClick={() => runAndClose(onSave)}
                      >
                        {t('menu.save')}
                      </MobileAction>
                    </div>
                  </div>

                  <div className="mobile-workspace-sheet__section">
                    <h3>{t('mobileWorkspace.model')}</h3>
                    <div className="mobile-workspace-sheet__grid">
                      <MobileAction
                        icon={<TbArrowBackUp size={18} />}
                        onClick={() => runAndClose(onUndo)}
                      >
                        {t('menu.undo')}
                      </MobileAction>
                      <MobileAction
                        icon={<TbArrowForwardUp size={18} />}
                        onClick={() => runAndClose(onRedo)}
                      >
                        {t('menu.redo')}
                      </MobileAction>
                      <MobileAction
                        icon={<TbDownload size={18} />}
                        onClick={() => runAndClose(onExport)}
                        disabled={!canExport}
                        testId="mobile-export-action"
                      >
                        {t('menu.export')}
                      </MobileAction>
                      {onShare ? (
                        <MobileAction
                          icon={<TbShare3 size={18} />}
                          onClick={() => runAndClose(onShare)}
                          disabled={!canExport}
                        >
                          {t('menu.share')}
                        </MobileAction>
                      ) : null}
                      {onPublish ? (
                        <MobileAction
                          icon={<TbUpload size={18} />}
                          onClick={() => runAndClose(onPublish)}
                          disabled={!canExport}
                        >
                          发布到社区
                        </MobileAction>
                      ) : null}
                    </div>
                  </div>

                  <div className="mobile-workspace-sheet__section">
                    <h3>{t('mobileWorkspace.workspace')}</h3>
                    <div className="mobile-workspace-sheet__grid">
                      <MobileAction icon={<TbHome size={18} />} onClick={() => runAndClose(onHome)}>
                        {t('mobileWorkspace.home')}
                      </MobileAction>
                      <MobileAction
                        icon={<TbSettings size={18} />}
                        onClick={() => runAndClose(onSettings)}
                      >
                        {t('menu.settings')}
                      </MobileAction>
                      {onCommunity ? (
                        <MobileAction
                          icon={<TbUsers size={18} />}
                          onClick={() => runAndClose(onCommunity)}
                        >
                          模型社区
                        </MobileAction>
                      ) : null}
                    </div>
                    <div className="mobile-workspace-sheet__embedded">
                      {announcementControl}
                      {cloudControl}
                      {loginControl}
                    </div>
                  </div>
                </div>
              </section>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
