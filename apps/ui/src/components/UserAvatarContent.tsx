import { useState, type CSSProperties } from 'react';

interface UserAvatarContentProps {
  src?: string;
  initials: string;
  imageClassName?: string;
  imageStyle?: CSSProperties;
}

export function UserAvatarContent({
  src,
  initials,
  imageClassName,
  imageStyle,
}: UserAvatarContentProps) {
  const normalizedSrc = src?.trim() ?? '';
  const [failedSrc, setFailedSrc] = useState('');

  if (!normalizedSrc || failedSrc === normalizedSrc) return <>{initials}</>;

  return (
    <img
      alt=""
      aria-hidden
      className={imageClassName}
      draggable={false}
      src={normalizedSrc}
      style={imageStyle}
      onError={() => setFailedSrc(normalizedSrc)}
    />
  );
}
