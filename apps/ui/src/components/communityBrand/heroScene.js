import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createDotMatrix } from './dotMatrix.js';
import { HERO_BUILDERS } from './heroModels.js';

// Original procedural design-study assets. No photos, network textures, or business APIs.
const TAU = Math.PI * 2;
const Y = new THREE.Vector3(0, 1, 0);
const material = (color, options = {}) =>
  new THREE.MeshStandardMaterial({
    color,
    roughness: 0.5,
    metalness: 0.03,
    envMapIntensity: 0.55,
    ...options,
  });
const mesh = (geometry, mat) => {
  const object = new THREE.Mesh(geometry, mat);
  object.castShadow = true;
  object.receiveShadow = true;
  return object;
};
function cylinder(radius, length, mat, segments = 64) {
  return mesh(new THREE.CylinderGeometry(radius, radius, length, segments), mat);
}
function sphere(radius, mat, scale = [1, 1, 1]) {
  const object = mesh(new THREE.SphereGeometry(radius, 32, 20), mat);
  object.scale.set(...scale);
  return object;
}
function tube(points, radius, mat, segments = 48) {
  const curve =
    points instanceof THREE.Curve
      ? points
      : new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  return mesh(new THREE.TubeGeometry(curve, segments, radius, 10, false), mat);
}
function torus(radius, thickness, mat) {
  return mesh(new THREE.TorusGeometry(radius, thickness, 12, 64), mat);
}
function put(parent, object, x = 0, y = 0, z = 0) {
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}

function vase(high) {
  const group = new THREE.Group();
  const blue = new THREE.MeshPhysicalMaterial({
    color: '#2450d6',
    roughness: 0.43,
    metalness: 0.025,
    clearcoat: 0.16,
    clearcoatRoughness: 0.48,
    envMapIntensity: 0.55,
  });
  const radial = high ? 360 : 216,
    rows = high ? 150 : 90,
    height = 3.25;
  const positions = [],
    indices = [];
  const radius = (t, theta, inner) => {
    const profile = 0.67 + 0.29 * Math.sin(Math.PI * t) + 0.11 * Math.sin(TAU * t - 0.18);
    const twist = 0.92 * t + 0.12 * Math.sin(Math.PI * t);
    const flutes = (inner ? 0.013 : 0.037) * Math.cos(36 * (theta - twist));
    return profile + flutes - (inner ? 0.075 : 0);
  };
  // Continuous outer shell, inner shell, thick lip and a closed floor: genuinely hollow.
  for (let side = 0; side < 2; side++) {
    const offset = positions.length / 3;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows,
        y = side ? 0.115 + t * (height - 0.115) : t * height;
      for (let i = 0; i <= radial; i++) {
        const theta = (i / radial) * TAU;
        const r = radius(y / height, theta, side);
        positions.push(r * Math.cos(theta), y, r * Math.sin(theta));
        if (j < rows && i < radial) {
          const a = offset + j * (radial + 1) + i,
            b = a + 1,
            c = a + radial + 1,
            d = c + 1;
          if (side) indices.push(a, b, c, b, d, c);
          else indices.push(a, c, b, b, c, d);
        }
      }
    }
  }
  const innerStart = (rows + 1) * (radial + 1);
  for (let i = 0; i < radial; i++) {
    const outerTop = rows * (radial + 1) + i,
      innerTop = innerStart + rows * (radial + 1) + i;
    indices.push(outerTop, innerTop, outerTop + 1, outerTop + 1, innerTop, innerTop + 1);
  }
  const floorCenter = positions.length / 3;
  positions.push(0, 0.115, 0);
  for (let i = 0; i < radial; i++) indices.push(floorCenter, innerStart + i + 1, innerStart + i);
  const bottomCenter = positions.length / 3;
  positions.push(0, 0, 0);
  for (let i = 0; i < radial; i++) indices.push(bottomCenter, i, i + 1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  group.add(mesh(geometry, blue));
  return group;
}

function lamp() {
  const g = new THREE.Group(),
    cream = material('#eee5ce', { roughness: 0.38 });
  const brass = material('#a9894e', { metalness: 0.78, roughness: 0.28 });
  const charcoal = material('#3c4141', { roughness: 0.65 });
  put(g, cylinder(0.77, 0.13, cream), -0.35, 0.095, 0);
  put(g, cylinder(0.68, 0.05, charcoal), -0.35, 0.025, 0);
  put(g, cylinder(0.11, 0.14, brass), -0.74, 0.2, 0);
  g.add(
    tube(
      new THREE.CubicBezierCurve3(
        new THREE.Vector3(-0.74, 0.16, 0),
        new THREE.Vector3(-1.1, 3.4, 0),
        new THREE.Vector3(0.75, 3.6, 0),
        new THREE.Vector3(0.75, 2.75, 0)
      ),
      0.052,
      brass,
      80
    )
  );
  const shade = mesh(new THREE.SphereGeometry(0.74, 64, 32, 0, TAU, 0, Math.PI / 2), cream);
  put(g, shade, 0.75, 2.44, 0);
  const rim = torus(0.736, 0.018, brass);
  rim.rotation.x = Math.PI / 2;
  put(g, rim, 0.75, 2.44, 0);
  const light = mesh(
    new THREE.CircleGeometry(0.69, 64),
    material('#fff1cb', { emissive: '#e6bc68', emissiveIntensity: 0.22, side: THREE.DoubleSide })
  );
  light.rotation.x = Math.PI / 2;
  put(g, light, 0.75, 2.455, 0);
  put(g, sphere(0.085, brass), 0.75, 3.17, 0);
  const switchButton = cylinder(0.065, 0.045, brass);
  put(g, switchButton, -0.1, 0.19, 0.23);
  g.add(
    tube(
      [
        [-0.82, 0.1, -0.25],
        [-1, 0.025, -0.5],
        [-0.75, 0.025, -0.9],
        [-0.1, 0.025, -0.93],
      ],
      0.018,
      charcoal
    )
  );
  return g;
}

const BUILDERS = { vase, lamp, ...HERO_BUILDERS };

/**
 * Original branded demonstration geometry; no user source or catalogue requests.
 * @param {HTMLCanvasElement} canvas
 * @param {import('./heroScene').HeroModelKey} key
 * @returns {import('./heroScene').HeroSceneHandle}
 */
export function mountHeroScene(canvas, key) {
  return mountScene(canvas, key);
}

/** Reuse the brand dot treatment for derived public geometry, never private source. */
export function mountHeroObject(canvas, object, disposeObject) {
  return mountScene(canvas, 'publication', object, disposeObject);
}

function mountScene(canvas, key, publishedObject, disposeObject) {
  const high = canvas.getBoundingClientRect().width >= 420;
  const dotted = true;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: high ? 'high-performance' : 'low-power',
  });
  try {
    renderer.setClearColor(0, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    // Dot coverage comes from shaded surfaces; a shadow-map pass adds no useful information.
    renderer.shadowMap.enabled = false;
    renderer.shadowMap.type = THREE.VSMShadowMap;
    const scene = new THREE.Scene(),
      camera = new THREE.PerspectiveCamera(36, 1, 0.01, 100);
    const object = publishedObject ?? (BUILDERS[key] || BUILDERS.vase)(high);
    if (dotted) {
      const recolored = new Set();
      object.traverse((child) => {
        for (const mat of Array.isArray(child.material) ? child.material : [child.material]) {
          if (!mat?.color || recolored.has(mat)) continue;
          recolored.add(mat);
          const gray =
            0.22 +
            0.52 *
              Math.sqrt(
                mat.color.getLuminance?.() ??
                  mat.color.r * 0.2126 + mat.color.g * 0.7152 + mat.color.b * 0.0722
              );
          mat.color.setRGB(gray, gray, gray);
          mat.metalness = Math.min(mat.metalness ?? 0, 0.12);
          mat.roughness = 0.65;
        }
      });
    }
    scene.add(object);
    const bounds = new THREE.Box3().setFromObject(object),
      center = bounds.getCenter(new THREE.Vector3());
    object.position.x -= center.x;
    object.position.z -= center.z;
    object.position.y -= bounds.min.y;
    bounds.setFromObject(object);
    const size = bounds.getSize(new THREE.Vector3()),
      target = bounds.getCenter(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z);
    const room = new RoomEnvironment(),
      pmrem = new THREE.PMREMGenerator(renderer);
    const environment = pmrem.fromScene(room, 0.04);
    scene.environment = environment.texture;
    scene.add(new THREE.HemisphereLight('#fff9e9', '#c0c6cc', 1.15));
    const keyLight = new THREE.DirectionalLight('#fff1d5', 2.1);
    keyLight.position.set(-3.5, 8, 4.5);
    keyLight.castShadow = false;
    keyLight.shadow.mapSize.set(high ? 1024 : 512, high ? 1024 : 512);
    keyLight.shadow.camera.left = -span * 1.4;
    keyLight.shadow.camera.right = span * 1.4;
    keyLight.shadow.camera.top = span * 1.8;
    keyLight.shadow.camera.bottom = -span;
    keyLight.shadow.camera.near = 0.1;
    keyLight.shadow.camera.far = 18;
    keyLight.shadow.normalBias = 0.025;
    keyLight.shadow.bias = -0.0001;
    keyLight.shadow.radius = 6;
    keyLight.shadow.blurSamples = 8;
    scene.add(keyLight);
    const fill = new THREE.DirectionalLight('#dae7ff', 0.65);
    fill.position.set(4, 3, -4);
    scene.add(fill);
    const dotMatrix = dotted ? createDotMatrix(renderer, canvas) : undefined;
    let width = 1,
      height = 1,
      frame = 0,
      disposed = false;
    let motionActive = false,
      motionFrame = 0,
      lastMotionTime = 0,
      motionTime = 0;
    let yaw = key === 'lamp' ? 0.55 : 0.64,
      elevation = key === 'drone' ? 0.6 : 0.34;
    if (dotted) {
      yaw += (Math.random() - 0.5) * 0.75;
      elevation += (Math.random() - 0.5) * 0.14;
    }
    // Pick a direction and pace once per appearance, never jitter between frames.
    const motionDirection = Math.random() < 0.5 ? -1 : 1,
      motionSpeed = 0.0002 + Math.random() * 0.00012,
      motionPhase = Math.random() * TAU,
      motionElevation = elevation;
    const originalYaw = yaw,
      originalElevation = elevation;
    let hoverX = 0,
      hoverY = 0,
      dragging = false,
      lastX = 0,
      lastY = 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const corners = [];
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z])
          corners.push(new THREE.Vector3(x, y, z).sub(target));
    function render() {
      frame = 0;
      if (disposed) return;
      const az = yaw + hoverX,
        el = elevation + hoverY;
      const direction = new THREE.Vector3(
        Math.sin(az) * Math.cos(el),
        Math.sin(el),
        Math.cos(az) * Math.cos(el)
      );
      const right = new THREE.Vector3().crossVectors(Y, direction).normalize();
      if (right.lengthSq() < 0.001) right.set(1, 0, 0);
      const up = new THREE.Vector3().crossVectors(direction, right).normalize();
      const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)),
        tanH = (tanV * width) / height;
      let distance = 0;
      for (const point of corners)
        distance = Math.max(
          distance,
          Math.abs(point.dot(right)) / tanH + point.dot(direction),
          Math.abs(point.dot(up)) / tanV + point.dot(direction)
        );
      distance *= high ? 1.16 : 1.12;
      camera.aspect = width / height;
      camera.position.copy(target).addScaledVector(direction, distance);
      camera.near = Math.max(span / 1000, 0.001);
      camera.far = distance + span * 15;
      camera.up.copy(up);
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      if (dotMatrix) dotMatrix.render(scene, camera);
      else renderer.render(scene, camera);
    }
    function requestRender() {
      if (!disposed && !frame) frame = requestAnimationFrame(render);
    }
    function animate(time) {
      motionFrame = 0;
      if (!motionActive || disposed || reduced.matches) return;
      if (!lastMotionTime) lastMotionTime = time;
      const elapsed = time - lastMotionTime;
      // Smooth rotation with a small elevation sway; no particle regeneration.
      if (elapsed >= 1000 / 30) {
        const step = Math.min(elapsed, 80);
        motionTime += step;
        yaw += step * motionSpeed * motionDirection;
        elevation = motionElevation + Math.sin(motionTime * 0.0022 + motionPhase) * 0.045;
        lastMotionTime = time;
        requestRender();
      }
      motionFrame = requestAnimationFrame(animate);
    }
    function setMotionActive(next) {
      motionActive = dotted && Boolean(next) && !reduced.matches && !disposed;
      if (motionFrame) cancelAnimationFrame(motionFrame);
      motionFrame = 0;
      lastMotionTime = 0;
      if (motionActive) motionFrame = requestAnimationFrame(animate);
    }
    function resize() {
      if (disposed) return;
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const ratio = Math.min(window.devicePixelRatio || 1, dotted ? 1.6 : high ? 2 : 1.6);
      renderer.setPixelRatio(ratio);
      renderer.setSize(width, height, false);
      dotMatrix?.resize(width, height, ratio);
      requestRender();
    }
    function down(event) {
      if (!high || event.button !== 0) return;
      dragging = true;
      lastX = event.clientX;
      lastY = event.clientY;
      hoverX = hoverY = 0;
      canvas.setPointerCapture?.(event.pointerId);
      canvas.style.cursor = 'grabbing';
    }
    function move(event) {
      if (dragging) {
        yaw -= (event.clientX - lastX) * 0.008;
        elevation = Math.max(-0.1, Math.min(1.45, elevation + (event.clientY - lastY) * 0.006));
        lastX = event.clientX;
        lastY = event.clientY;
        requestRender();
      } else if (!reduced.matches && event.pointerType !== 'touch') {
        const rect = canvas.getBoundingClientRect();
        hoverX = ((event.clientX - rect.left) / rect.width - 0.5) * 0.09;
        hoverY = ((event.clientY - rect.top) / rect.height - 0.5) * 0.035;
        requestRender();
      }
    }
    function up() {
      dragging = false;
      canvas.style.cursor = high ? 'grab' : '';
    }
    function leave() {
      if (!dragging) {
        hoverX = hoverY = 0;
        requestRender();
      }
    }
    function motionChanged() {
      if (reduced.matches) {
        setMotionActive(false);
        hoverX = hoverY = 0;
        requestRender();
      }
    }
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', leave);
    reduced.addEventListener?.('change', motionChanged);
    const previousTouchAction = canvas.style.touchAction,
      previousCursor = canvas.style.cursor;
    if (high) {
      canvas.style.cursor = 'grab';
      canvas.style.touchAction = 'pan-y';
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const themeObserver = dotted ? new MutationObserver(requestRender) : undefined;
    themeObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class', 'data-theme'],
    });
    resize();
    return {
      setMotionActive,
      setView(view = 'isometric') {
        hoverX = hoverY = 0;
        if (view === 'front') {
          yaw = 0;
          elevation = 0;
        } else if (view === 'right' || view === 'side') {
          yaw = Math.PI / 2;
          elevation = 0;
        } else if (view === 'top') {
          yaw = 0;
          elevation = Math.PI / 2 - 0.0001;
        } else {
          yaw = originalYaw;
          elevation = originalElevation;
        }
        requestRender();
      },
      rotate(amount = 0.25) {
        yaw += amount;
        requestRender();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (frame) cancelAnimationFrame(frame);
        if (motionFrame) cancelAnimationFrame(motionFrame);
        observer.disconnect();
        themeObserver?.disconnect();
        canvas.removeEventListener('pointerdown', down);
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        canvas.removeEventListener('pointercancel', up);
        canvas.removeEventListener('pointerleave', leave);
        reduced.removeEventListener?.('change', motionChanged);
        canvas.style.touchAction = previousTouchAction;
        canvas.style.cursor = previousCursor;
        const geometries = new Set(),
          materials = new Set();
        scene.traverse((child) => {
          if (child.geometry) geometries.add(child.geometry);
          if (child.material)
            (Array.isArray(child.material) ? child.material : [child.material]).forEach((m) =>
              materials.add(m)
            );
        });
        if (disposeObject) disposeObject();
        else {
          geometries.forEach((geometry) => geometry.dispose());
          materials.forEach((mat) => mat.dispose());
        }
        dotMatrix?.dispose();
        environment.dispose();
        pmrem.dispose();
        room.traverse((child) => {
          child.geometry?.dispose();
          if (child.material)
            (Array.isArray(child.material) ? child.material : [child.material]).forEach((mat) =>
              mat.dispose()
            );
        });
        renderer.dispose();
        renderer.forceContextLoss();
      },
    };
  } catch (error) {
    renderer.dispose();
    renderer.forceContextLoss();
    throw error;
  }
}
