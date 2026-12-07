import { useCallback, useEffect, useRef, useState } from 'react';
import { TbCopy, TbExternalLink, TbShare } from 'react-icons/tb';
import { Button, Input, Text } from './ui';
import { CommunityDialog } from './CommunityDialog';
import { communityModelShareUrl } from '../services/communitySharing';
import type { CommunityModelDetail } from '../types/community';

export function CommunityShareDialog({
  model,
  open,
  onClose,
  immersive = false,
}: {
  model: CommunityModelDetail;
  open: boolean;
  onClose: () => void;
  immersive?: boolean;
}) {
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const url = communityModelShareUrl(model, immersive);
  const generation = useRef(0);
  const invalidate = useCallback(() => {
    generation.current++;
  }, []);
  const current = useRef({ open, url });
  current.current = { open, url };
  useEffect(() => {
    generation.current++;
    setNotice('');
    return invalidate;
  }, [open, url, invalidate]);
  const isCurrent = (request: number) =>
    generation.current === request && current.current.open && current.current.url === url;
  const copy = async (request = ++generation.current) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(url);
      if (isCurrent(request)) setNotice('链接已复制');
    } catch {
      if (!isCurrent(request)) return;
      input.current?.focus();
      input.current?.select();
      setNotice('请复制上方已选中的链接');
    }
  };
  const share = async () => {
    const request = ++generation.current;
    try {
      await navigator.share({ title: model.title, url });
    } catch (error) {
      if (
        !isCurrent(request) ||
        (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError')
      )
        return;
      await copy(request);
    }
  };
  return (
    <CommunityDialog
      open={open}
      onClose={onClose}
      title="分享模型"
      className="community-share-dialog"
    >
      <div className="community-dialog-body">
        <Text variant="panel-title">{model.title}</Text>
        <Text variant="body" className="community-dialog-muted">
          任何人都可以通过链接查看这个已发布的模型。
        </Text>
        <label className="community-share-link">
          <span>模型链接</span>
          <Input ref={input} value={url} readOnly onFocus={(event) => event.target.select()} />
        </label>
        <div className="community-dialog-actions">
          <Button variant="primary" onClick={() => void copy()}>
            <TbCopy size={17} />
            复制链接
          </Button>
          <a href={url} target="_blank" rel="noopener noreferrer" className="community-dialog-link">
            <TbExternalLink size={17} />
            打开链接
          </a>
          {typeof navigator.share === 'function' && (
            <Button variant="ghost" onClick={() => void share()}>
              <TbShare size={17} />
              系统分享
            </Button>
          )}
        </div>
        <span role="status" className="community-dialog-notice">
          {notice}
        </span>
      </div>
    </CommunityDialog>
  );
}
