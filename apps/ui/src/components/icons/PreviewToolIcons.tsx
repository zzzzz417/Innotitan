import type { ReactNode, SVGProps } from 'react';

export interface PreviewToolIconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number;
}

interface PreviewIconProps extends PreviewToolIconProps {
  children: ReactNode;
  name: string;
}

function PreviewIcon({ children, name, size = 24, ...svgProps }: PreviewIconProps) {
  return (
    <svg
      {...svgProps}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-preview-icon={name}
    >
      {children}
    </svg>
  );
}

export function OrbitSelectIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="orbit-select" {...props}>
      <path d="m4.5 4.5 6.55 15.75 2.35-6.85 6.85-2.35z" />
    </PreviewIcon>
  );
}

export function DistanceMeasureIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="distance-measure" {...props}>
      <circle cx="6" cy="18" r="2.1" />
      <circle cx="18" cy="6" r="2.1" />
      <path d="m7.55 16.45 8.9-8.9" />
    </PreviewIcon>
  );
}

export function BoundsMeasureIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="bounds-measure" {...props}>
      <path d="M12 3.25 4.5 7.5v9l7.5 4.25 7.5-4.25v-9z" />
      <path d="m4.5 7.5 7.5 4.25L19.5 7.5M12 11.75v9" />
    </PreviewIcon>
  );
}

export function SectionPlaneIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="section-plane" {...props}>
      <circle cx="6" cy="6.25" r="2.35" />
      <circle cx="6" cy="17.75" r="2.35" />
      <path d="M8 7.9 19.75 19M8 16.1 19.75 5" />
    </PreviewIcon>
  );
}

export function AnnotateIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="annotate" {...props}>
      <path d="M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9.5l-5 4z" />
      <path d="M8.25 8.75h7.5M8.25 11.75h4.5" />
    </PreviewIcon>
  );
}

/** Reference axes with tick marks; crossed out while they are hidden. */
export function ReferenceAxesIcon({
  hidden = false,
  ...props
}: PreviewToolIconProps & { hidden?: boolean }) {
  return (
    <PreviewIcon name={hidden ? 'reference-axes-hidden' : 'reference-axes'} {...props}>
      <rect x="3.25" y="8.25" width="17.5" height="7.5" rx="1.5" />
      <path d="M7.25 8.25v2.75M11.25 8.25v4M15.25 8.25v2.75" />
      {hidden ? <path d="m4 4 16 16" /> : null}
    </PreviewIcon>
  );
}

export function FitViewIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="fit-view" {...props}>
      <circle cx="12" cy="12" r="6.5" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
    </PreviewIcon>
  );
}

export function OrthographicIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="orthographic" {...props}>
      <path d="M12 2.75 3.75 7.5v9L12 21.25l8.25-4.75v-9z" />
      <path d="M3.75 7.5 12 12.25l8.25-4.75M12 12.25v9" />
    </PreviewIcon>
  );
}

export function WireframeIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="wireframe" {...props}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 12h16" />
    </PreviewIcon>
  );
}

export function ParametersIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="parameters" {...props}>
      <path d="M4 8h9.75M18.25 8H20M4 16h1.75M10.25 16H20" />
      <circle cx="16" cy="8" r="2.25" />
      <circle cx="8" cy="16" r="2.25" />
    </PreviewIcon>
  );
}

export function ZoomInIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="zoom-in" {...props}>
      <path d="M12 5.5v13M5.5 12h13" />
    </PreviewIcon>
  );
}

export function ZoomOutIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="zoom-out" {...props}>
      <path d="M5.5 12h13" />
    </PreviewIcon>
  );
}

export function ZoomFitIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="zoom-fit" {...props}>
      <path d="M14.75 4H20v5.25M9.25 20H4v-5.25M20 4l-6.5 6.5M4 20l6.5-6.5" />
    </PreviewIcon>
  );
}

export function HomeIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="home" {...props}>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
    </PreviewIcon>
  );
}

export function SettingsGearIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="settings-gear" {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z" />
    </PreviewIcon>
  );
}

export function FullscreenExitIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="fullscreen-exit" {...props}>
      <path d="M14.75 9.25H20M14.75 9.25V4M9.25 14.75H4M9.25 14.75V20M20.5 3.5l-5.75 5.75M3.5 20.5l5.75-5.75" />
    </PreviewIcon>
  );
}

export function ShadowsIcon(props: PreviewToolIconProps) {
  return (
    <PreviewIcon name="shadows" {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.75 1.75M16.95 16.95l1.75 1.75M18.7 5.3l-1.75 1.75M7.05 16.95 5.3 18.7" />
    </PreviewIcon>
  );
}
