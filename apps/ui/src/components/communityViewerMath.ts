import { MathUtils, Spherical, Vector3 } from 'three';
import type { ModelFrame } from '../services/previewFraming';

export type CommunityView = 'front' | 'right' | 'top' | 'isometric';
export type CommunityCameraAction =
  | CommunityView
  | 'fit'
  | 'zoom-in'
  | 'zoom-out'
  | 'left'
  | 'rightward'
  | 'up'
  | 'down';
export const COMMUNITY_VIEW_DIRECTIONS: Record<CommunityView, [number, number, number]> = {
  front: [0, 0, 1],
  right: [1, 0, 0],
  top: [0, 1, 0],
  isometric: [1, 0.8, 1],
};

export function communityFitDistance(frame: ModelFrame, aspect: number, fov: number): number {
  const vertical = MathUtils.degToRad(fov);
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * Math.max(0.01, aspect));
  const radius = Math.max(frame.size.length() / 2, 0.001);
  return (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.12;
}

export function orbitCommunityCamera(offset: Vector3, action: CommunityCameraAction): Vector3 {
  const spherical = new Spherical().setFromVector3(offset);
  const step = Math.PI / 18;
  if (action === 'left') spherical.theta -= step;
  if (action === 'rightward') spherical.theta += step;
  if (action === 'up') spherical.phi -= step;
  if (action === 'down') spherical.phi += step;
  spherical.phi = MathUtils.clamp(spherical.phi, 0.01, Math.PI - 0.01);
  return new Vector3().setFromSpherical(spherical);
}

export interface CommunitySvgTransform {
  zoom: number;
  x: number;
  y: number;
}
export const COMMUNITY_SVG_FIT: CommunitySvgTransform = { zoom: 1, x: 0, y: 0 };
export function zoomCommunitySvg(
  current: CommunitySvgTransform,
  factor: number,
  anchor = { x: 0, y: 0 }
): CommunitySvgTransform {
  const zoom = MathUtils.clamp(current.zoom * factor, 0.25, 8);
  const ratio = zoom / current.zoom;
  return {
    zoom,
    x: anchor.x - (anchor.x - current.x) * ratio,
    y: anchor.y - (anchor.y - current.y) * ratio,
  };
}
