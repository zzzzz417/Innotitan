import { useEffect, useRef, useState } from 'react';
import { TbMessageCheck, TbMessageReport } from 'react-icons/tb';
import { t } from '../../i18n';
import { submitUserFeedback } from '../../services/feedbackService';
import { uploadUserImage } from '../../services/userAssetService';
import { useAuthSession } from '../../stores/authStore';
import type { AiDraft, AttachmentStore } from '../../types/aiChat';
import { getReadyAttachmentIds, processAttachmentFiles } from '../../utils/aiAttachments';
import { AiComposer } from '../AiComposer';
import { Text } from '../ui';
import { SettingsCard, SettingsCardHeader, SettingsCardSection } from './SettingsPrimitives';

const EMPTY_DRAFT: AiDraft = { text: '', attachmentIds: [] };

function revokePreviews(attachments: AttachmentStore): void {
  for (const attachment of Object.values(attachments)) {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }
}

export function FeedbackSettings() {
  const session = useAuthSession();
  const [draft, setDraft] = useState<AiDraft>(EMPTY_DRAFT);
  const [attachments, setAttachments] = useState<AttachmentStore>({});
  const [processing, setProcessing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const attachmentsRef = useRef<AttachmentStore>({});

  attachmentsRef.current = attachments;
  useEffect(() => () => revokePreviews(attachmentsRef.current), []);

  const addFiles = async (files: File[]) => {
    setProcessing(true);
    setErrors([]);
    try {
      const result = await processAttachmentFiles(files, draft, attachments, 'unknown');
      setAttachments((current) => ({
        ...current,
        ...Object.fromEntries(result.attachments.map((attachment) => [attachment.id, attachment])),
      }));
      setDraft((current) => ({
        ...current,
        attachmentIds: [...current.attachmentIds, ...result.attachments.map(({ id }) => id)],
      }));
      const attachmentErrors = result.attachments.flatMap((attachment) =>
        attachment.errorMessage ? [attachment.errorMessage] : []
      );
      setErrors([...result.errors, ...attachmentErrors]);
    } finally {
      setProcessing(false);
    }
  };

  const removeAttachment = (attachmentId: string) => {
    const attachment = attachments[attachmentId];
    if (attachment?.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    setAttachments((current) => {
      const next = { ...current };
      delete next[attachmentId];
      return next;
    });
    setDraft((current) => ({
      ...current,
      attachmentIds: current.attachmentIds.filter((id) => id !== attachmentId),
    }));
    setErrors([]);
  };

  const submit = async () => {
    if (!session || !draft.text.trim() || submitting) return;
    setSubmitting(true);
    setErrors([]);
    setSubmittedId(null);
    try {
      const readyIds = getReadyAttachmentIds(draft, attachments);
      const uploaded = await Promise.all(
        readyIds.map(async (attachmentId) => {
          const attachment = attachments[attachmentId]!;
          if (attachment.assetId) return attachment.assetId;
          if (!attachment.normalizedData || !attachment.normalizedMimeType) {
            throw new Error(t('settings.feedbackImageProcessingFailed'));
          }
          const asset = await uploadUserImage({
            kind: 'feedback',
            mimeType: attachment.normalizedMimeType,
            dataBase64: attachment.normalizedData,
            filename: attachment.filename,
            width: attachment.width,
            height: attachment.height,
          });
          setAttachments((current) => ({
            ...current,
            [attachmentId]: { ...current[attachmentId]!, assetId: asset.id, assetUrl: asset.url },
          }));
          return asset.id;
        })
      );
      const result = await submitUserFeedback({
        content: draft.text.trim(),
        imageAssetIds: uploaded,
      });
      revokePreviews(attachments);
      setAttachments({});
      setDraft(EMPTY_DRAFT);
      setSubmittedId(result.id);
    } catch (error) {
      setErrors([error instanceof Error ? error.message : t('settings.feedbackSubmitFailed')]);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4" data-testid="feedback-settings">
      <SettingsCard>
        <SettingsCardHeader
          title={t('settings.feedbackTitle')}
          description={t('settings.feedbackDescription')}
          action={<TbMessageReport size={20} style={{ color: 'var(--accent-primary)' }} />}
        />
        <SettingsCardSection>
          {submittedId ? (
            <div
              className="mb-3 flex items-start gap-3 rounded-lg border px-3 py-2.5"
              style={{
                borderColor: 'color-mix(in srgb, var(--color-success) 45%, var(--border-primary))',
                backgroundColor: 'color-mix(in srgb, var(--color-success) 9%, var(--bg-primary))',
              }}
              role="status"
            >
              <TbMessageCheck size={20} style={{ color: 'var(--color-success)', flexShrink: 0 }} />
              <div className="min-w-0">
                <Text variant="body" color="primary">
                  {t('settings.feedbackSubmitted')}
                </Text>
                <Text variant="caption" color="tertiary" className="mt-1 block break-all">
                  {t('settings.feedbackReference', { id: submittedId })}
                </Text>
              </div>
            </div>
          ) : null}
          <AiComposer
            variant="welcome"
            draft={draft}
            attachments={attachments}
            disabled={!session || submitting}
            isProcessingAttachments={processing}
            canSubmit={Boolean(session && draft.text.trim())}
            blockedMessage={!session ? t('settings.feedbackSignInRequired') : null}
            errors={errors}
            placeholder={t('settings.feedbackPlaceholder')}
            rows={7}
            maxRows={10}
            submitLabel={t('settings.feedbackSubmit')}
            submitTitle={t('settings.feedbackSubmit')}
            onTextChange={(text) => {
              setDraft((current) => ({ ...current, text: text.slice(0, 5000) }));
              setSubmittedId(null);
            }}
            onFilesSelected={(files) => void addFiles(files)}
            onRemoveAttachment={removeAttachment}
            onSubmit={() => void submit()}
          />
          <div className="mt-2 flex justify-between gap-3">
            <Text variant="caption" color="tertiary">
              {t('settings.feedbackPrivacy')}
            </Text>
            <Text variant="caption" color="tertiary">
              {draft.text.length} / 5000
            </Text>
          </div>
        </SettingsCardSection>
      </SettingsCard>
    </div>
  );
}
