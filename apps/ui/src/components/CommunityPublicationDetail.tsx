import { useEffect, useRef, useState } from 'react';
import { TbArrowLeft, TbExternalLink } from 'react-icons/tb';
import { Button } from './ui';
import { LoginButton } from './LoginButton';
import { CommunityDialog } from './CommunityDialog';
import { CommunityModelThumbnail } from './CommunityModelThumbnail';
import { getAuthSession } from '../stores/authStore';
import {
  getMyCommunityModel,
  submitCommunityModel,
  updateCommunityModel,
  withdrawCommunityModel,
} from '../services/communityService';
import type { CommunityModelDetail } from '../types/community';
import './CommunityPublicationDetail.css';

const STATUS: Record<string, { label: string; note: string }> = {
  published: {
    label: '已展示',
    note: '模型正在公开展示。修改信息后会暂时退出展示，重新审核通过后恢复。',
  },
  pending: {
    label: '待审核',
    note: '审核通过后会公开展示。你可以继续修改信息，管理员将审核最新内容。',
  },
  hidden: {
    label: '已隐藏',
    note: '模型当前未公开展示。请检查发布信息，修改后提交审核，或重新提交现有内容。',
  },
  withdrawn: {
    label: '已撤回',
    note: '模型当前未公开展示。保存修改仍保持撤回，需要你主动重新提交审核。',
  },
};

/** Mounted by account + route identity so private drafts never survive an account switch. */
export function CommunityPublicationDetail({
  modelId,
  ownerId,
  onBack,
  onPublic,
}: {
  modelId: string;
  ownerId: string | null;
  onBack: () => void;
  onPublic: (model: CommunityModelDetail) => void;
}) {
  const [model, setModel] = useState<CommunityModelDetail | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const alive = useRef(true);
  const operation = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const isCurrent = () => alive.current && getAuthSession()?.user.userId === ownerId;
  function apply(value: CommunityModelDetail) {
    setModel(value);
    setTitle(value.title);
    setDescription(value.description ?? '');
  }
  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void getMyCommunityModel(modelId)
      .then((value) => {
        if (!cancelled && getAuthSession()?.user.userId === ownerId) apply(value);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '发布详情加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [modelId, ownerId, retry]);

  async function mutate(action: 'save' | 'submit' | 'withdraw') {
    if (!model || operation.current || !isCurrent() || !model.revision || !model.updatedAt) return;
    operation.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const guard = { expectedRevision: model.revision, expectedUpdatedAt: model.updatedAt };
    try {
      let next: CommunityModelDetail;
      if (action === 'withdraw') {
        await withdrawCommunityModel(model.id, guard);
        if (!isCurrent()) return;
        setConfirm(false);
        // Immediately reflect the confirmed withdrawal even if the following refresh fails.
        setModel({ ...model, status: 'withdrawn', updatedAt: undefined });
        next = await getMyCommunityModel(model.id);
      } else if (action === 'submit') {
        next = await submitCommunityModel(model.id, guard);
      } else {
        next = await updateCommunityModel(model.id, {
          ...guard,
          title: title.trim(),
          description: description.trim(),
        });
      }
      if (!isCurrent()) return;
      apply(next);
      setNotice(
        action === 'withdraw'
          ? '已撤回发布，私有工作区和已有副本不受影响。'
          : next.status === 'withdrawn'
            ? '修改已保存，模型仍保持撤回。'
            : '已提交审核，审核通过后会公开展示。'
      );
    } catch (reason) {
      if (isCurrent()) {
        setConfirm(false);
        setError(reason instanceof Error ? reason.message : '操作失败，请重试。');
      }
    } finally {
      operation.current = false;
      if (isCurrent()) setBusy(false);
    }
  }

  if (!ownerId)
    return (
      <main className="community-publication-detail">
        <h1>管理我的发布</h1>
        <p>请登录发布此模型的账号。</p>
        <LoginButton />
        <Button onClick={onBack}>返回我的发布</Button>
      </main>
    );
  if (loading)
    return (
      <main className="community-publication-detail" role="status">
        正在加载发布详情…
      </main>
    );
  const state = String(model?.status ?? 'pending').toLowerCase();
  const status = STATUS[state] ?? STATUS.pending;
  const dirty = Boolean(
    model && (title.trim() !== model.title || description.trim() !== (model.description ?? ''))
  );
  const editable = Boolean(model?.revision && model.updatedAt);
  return (
    <main className="community-publication-detail">
      <Button variant="ghost" size="sm" onClick={onBack}>
        <TbArrowLeft size={16} />
        返回我的发布
      </Button>
      <header className="community-publication-heading">
        <div>
          <p>我的发布 / 发布详情</p>
          <h1>{model?.title ?? '发布详情'}</h1>
        </div>
        {model ? (
          <span className={`community-publication-status is-${state}`}>{status.label}</span>
        ) : null}
      </header>
      {error ? (
        <div className="community-inline-error" role="alert">
          <p>{error}</p>
          <Button size="sm" disabled={busy} onClick={() => setRetry((value) => value + 1)}>
            重新加载发布信息
          </Button>
          <span>重新加载会放弃未保存的修改。</span>
        </div>
      ) : null}
      {notice ? (
        <p className="community-feedback" role="status">
          {notice}
        </p>
      ) : null}
      {model ? (
        <div className="community-publication-grid">
          <section className="community-publication-form" aria-label="编辑发布信息">
            <h2>发布信息</h2>
            <p className="community-publication-note">{status.note}</p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void mutate('save');
              }}
            >
              <label htmlFor="publication-title">
                模型名称 <span>{title.length}/160</span>
              </label>
              <input
                id="publication-title"
                value={title}
                maxLength={160}
                required
                disabled={busy}
                onChange={(event) => setTitle(event.target.value)}
              />
              <label htmlFor="publication-description">
                模型介绍 <span>{description.length}/2000</span>
              </label>
              <textarea
                id="publication-description"
                value={description}
                maxLength={2000}
                rows={9}
                disabled={busy}
                placeholder="介绍模型的用途、设计特点和制作建议。"
                onChange={(event) => setDescription(event.target.value)}
              />
              <p className="community-publication-note">
                这里只修改社区发布信息，模型几何、图片和私有工作区保持不变。
              </p>
              <div className="community-publication-actions">
                <Button
                  variant="primary"
                  type="submit"
                  disabled={busy || !editable || !dirty || !title.trim()}
                >
                  {busy ? '正在处理…' : state === 'withdrawn' ? '保存修改' : '保存并提交审核'}
                </Button>
                {dirty ? (
                  <Button variant="ghost" disabled={busy} onClick={() => apply(model)}>
                    放弃修改
                  </Button>
                ) : null}
              </div>
            </form>
            {state === 'withdrawn' || state === 'hidden' ? (
              <section className="community-publication-resubmit" aria-label="重新提交">
                <h3>重新提交审核</h3>
                <p>
                  {dirty
                    ? '请先保存或放弃修改，再提交审核。'
                    : '提交当前发布快照，审核通过后恢复公开展示。'}
                </p>
                <Button disabled={busy || dirty || !editable} onClick={() => void mutate('submit')}>
                  重新提交审核
                </Button>
              </section>
            ) : null}
            {state !== 'withdrawn' ? (
              <details className="community-publication-operations">
                <summary>模型操作</summary>
                <div>
                  <h3>撤回发布</h3>
                  <p>撤回后停止公开展示并退出审核。私有工作区和其他用户已有的副本不会被删除。</p>
                  {dirty ? <p>请先保存或放弃修改，再撤回发布。</p> : null}
                  <Button
                    variant="danger"
                    disabled={busy || dirty || !editable}
                    onClick={() => setConfirm(true)}
                  >
                    撤回发布
                  </Button>
                </div>
              </details>
            ) : null}
          </section>
          <aside className="community-publication-snapshot" aria-label="发布快照">
            <CommunityModelThumbnail model={model} large />
            <div>
              <h2>发布快照 · v{model.revision ?? 1}</h2>
              <p>编辑发布信息不会生成新的模型版本。</p>
              {state === 'published' ? (
                <Button size="sm" onClick={() => onPublic(model)}>
                  <TbExternalLink size={16} />
                  查看公开详情
                </Button>
              ) : (
                <p>当前仅你和管理员可查看此发布记录。</p>
              )}
            </div>
            {model.introductionImages?.length ? (
              <div className="community-introduction-gallery" aria-label="介绍图片">
                {model.introductionImages.map((url, index) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer">
                    <img src={url} alt={`介绍图片 ${index + 1}`} loading="lazy" />
                  </a>
                ))}
              </div>
            ) : null}
          </aside>
        </div>
      ) : null}
      <CommunityDialog
        open={confirm}
        title="确认撤回发布"
        onClose={() => {
          if (!busy) setConfirm(false);
        }}
      >
        <div className="community-publication-confirm">
          <p>确定撤回“{model?.title}”？撤回后将停止公开展示并退出审核，之后可以重新提交审核。</p>
          <p>私有工作区和已有副本不会被删除。</p>
          <div className="community-publication-actions">
            <Button disabled={busy} onClick={() => setConfirm(false)}>
              取消
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void mutate('withdraw')}>
              {busy ? '正在撤回…' : '确认撤回'}
            </Button>
          </div>
        </div>
      </CommunityDialog>
    </main>
  );
}
