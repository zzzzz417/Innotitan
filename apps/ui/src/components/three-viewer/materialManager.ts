import * as THREE from 'three';
import { Fn, materialColor, positionWorld, uniform } from 'three/tsl';

interface MaterialSnapshot {
  side: THREE.Side;
  clippingPlanes: THREE.Plane[] | null;
  transparent: boolean;
  opacity: number;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
}

function forEachMaterial(root: THREE.Object3D, callback: (material: THREE.Material) => void) {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) {
      return;
    }

    const materials = Array.isArray(child.material) ? child.material : [child.material];
    materials.filter(Boolean).forEach(callback);
  });
}

/** World-space plane (normal, constant) a kilometre below the model: it clips nothing. */
const KEEP_EVERYTHING = new THREE.Vector4(0, 1, 0, 1_000_000);

type ClippableMaterial = THREE.Material & { colorNode?: unknown };

export class ViewerMaterialManager {
  private originals = new WeakMap<THREE.Material, MaterialSnapshot>();

  /**
   * The section plane for the WebGPU renderer, as a world-space (normal, constant) uniform.
   * WebGPU ignores `material.clippingPlanes`, and three r171's clipping groups bind compiled
   * shaders to whichever render context built them first, so parts of a model stayed uncut.
   * This viewer's own uniform is read by a color node on every model material instead.
   */
  readonly sectionPlane = uniform(KEEP_EVERYTHING.clone());

  /** Discards the fragments behind the section plane, then shades with the material's color. */
  private readonly sectionClipColorNode = Fn(() => {
    positionWorld.dot(this.sectionPlane.xyz).add(this.sectionPlane.w).lessThan(0).discard();
    return materialColor;
  })();

  private remember(material: THREE.Material) {
    if (this.originals.has(material)) {
      return;
    }

    const snapshot: MaterialSnapshot = {
      side: material.side,
      clippingPlanes: material.clippingPlanes ? [...material.clippingPlanes] : null,
      transparent: material.transparent,
      opacity: material.opacity,
    };

    if (material instanceof THREE.MeshStandardMaterial) {
      snapshot.emissive = material.emissive.clone();
      snapshot.emissiveIntensity = material.emissiveIntensity;
    }

    this.originals.set(material, snapshot);
  }

  apply(
    root: THREE.Object3D | null,
    args: { clippingPlane: THREE.Plane | null; selected: boolean }
  ) {
    if (!root) {
      return;
    }

    const plane = args.clippingPlane;
    if (plane) {
      this.sectionPlane.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    } else {
      this.sectionPlane.value.copy(KEEP_EVERYTHING);
    }

    forEachMaterial(root, (material) => {
      this.remember(material);
      // Always attached, so turning the section on or off only changes the uniform. WebGL
      // ignores color nodes and clips through `clippingPlanes` below.
      (material as ClippableMaterial).colorNode = this.sectionClipColorNode;
      const original = this.originals.get(material);
      if (!original) {
        return;
      }

      material.clippingPlanes = args.clippingPlane ? [args.clippingPlane] : [];
      material.side = args.clippingPlane ? THREE.DoubleSide : original.side;

      if (material instanceof THREE.MeshStandardMaterial) {
        material.emissive.copy(original.emissive ?? new THREE.Color(0x000000));
        material.emissiveIntensity = original.emissiveIntensity ?? 0;
        if (args.selected) {
          material.emissive.set('#3b82f6');
          material.emissiveIntensity = 0.35;
        }
      }

      material.needsUpdate = true;
    });
  }

  restore(root: THREE.Object3D | null) {
    if (!root) {
      return;
    }

    forEachMaterial(root, (material) => {
      const original = this.originals.get(material);
      if (!original) {
        return;
      }

      material.side = original.side;
      material.clippingPlanes = original.clippingPlanes ? [...original.clippingPlanes] : [];
      material.transparent = original.transparent;
      material.opacity = original.opacity;

      if (material instanceof THREE.MeshStandardMaterial) {
        material.emissive.copy(original.emissive ?? new THREE.Color(0x000000));
        material.emissiveIntensity = original.emissiveIntensity ?? 0;
      }

      material.needsUpdate = true;
    });
  }
}
