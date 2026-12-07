import * as THREE from 'three';

// Sample the shaded, depth-tested model on a regular screen-space grid. This keeps
// holes and silhouettes intact instead of revealing the back faces of a point cloud.
/** @param {import('three').WebGLRenderer} renderer @param {HTMLCanvasElement} canvas */
export function createDotMatrix(renderer, canvas) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });
  const uniforms = {
    source: { value: target.texture },
    resolution: { value: new THREE.Vector2(1, 1) },
    pitch: { value: 3 },
    ink: { value: new THREE.Color() },
    darkTheme: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    toneMapped: false,
    vertexShader: `
      void main() {
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D source;
      uniform vec2 resolution;
      uniform float pitch;
      uniform vec3 ink;
      uniform float darkTheme;
      void main() {
        vec2 cell = floor(gl_FragCoord.xy / pitch);
        vec2 center = (cell + 0.5) * pitch;
        vec4 model = texture2D(source, center / resolution);
        if (model.a < 0.45) discard;
        // Compress HDR lighting before translating light/shadow into dot area.
        vec3 mapped = model.rgb / (model.rgb + vec3(1.0));
        float light = pow(dot(mapped, vec3(0.2126, 0.7152, 0.0722)), 0.4545);
        light = smoothstep(0.45, 0.86, light);
        float density = mix(1.0 - light, light, darkTheme);
        float radius = mix(0.13, 0.47, sqrt(density));
        float distanceToCenter = length((gl_FragCoord.xy - center) / pitch);
        float aa = 0.65 / pitch;
        float alpha = 1.0 - smoothstep(radius - aa, radius + aa, distanceToCenter);
        gl_FragColor = vec4(ink, alpha * model.a);
      }
    `,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.Camera();
  return {
    resize(width, height, pixelRatio) {
      const w = Math.max(1, Math.round(width * pixelRatio));
      const h = Math.max(1, Math.round(height * pixelRatio));
      target.setSize(w, h);
      uniforms.resolution.value.set(w, h);
      uniforms.pitch.value = (width < 400 ? 2.65 : 2.8) * pixelRatio;
    },
    render(modelScene, modelCamera) {
      const dark = getComputedStyle(canvas).colorScheme === 'dark';
      uniforms.darkTheme.value = dark ? 1 : 0;
      const color = getComputedStyle(canvas).getPropertyValue('--intro-dot-ink').trim();
      uniforms.ink.value.set(color || (dark ? '#d7e3e2' : '#25394d')).convertLinearToSRGB();
      renderer.setRenderTarget(target);
      renderer.render(modelScene, modelCamera);
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    },
    dispose() {
      target.dispose();
      material.dispose();
      geometry.dispose();
    },
  };
}
