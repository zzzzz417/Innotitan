import { useLayoutEffect } from 'react';
import { useThree } from '@react-three/fiber';
import type * as THREE from 'three';

/**
 * The viewer renders on demand, and the WebGPU section cut lives in a uniform that React does
 * not see: draw again whenever the section plane changes.
 */
export function SectionClipRedraw({ plane }: { plane: THREE.Plane | null }) {
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    invalidate();
  }, [invalidate, plane]);
  return null;
}
