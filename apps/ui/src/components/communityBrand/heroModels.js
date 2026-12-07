import * as THREE from 'three';

// Original, static design-study geometry. Ordinary meshes keep disposal and dot rendering shared.
const TAU = Math.PI * 2;
const Y = new THREE.Vector3(0, 1, 0);
const V = (point) => new THREE.Vector3(...point);
const material = (color, metalness = 0.08, roughness = 0.48) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness, envMapIntensity: 0.55 });
function mesh(geometry, mat) {
  const object = new THREE.Mesh(geometry, mat);
  object.castShadow = object.receiveShadow = true;
  return object;
}
function put(group, object, x = 0, y = 0, z = 0) {
  object.position.set(x, y, z);
  group.add(object);
  return object;
}
function roundedShape(width, height, radius) {
  const x = -width / 2,
    y = -height / 2,
    r = Math.min(radius, width / 2, height / 2),
    shape = new THREE.Shape();
  shape.moveTo(x + r, y);
  shape.lineTo(x + width - r, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + r);
  shape.lineTo(x + width, y + height - r);
  shape.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  shape.lineTo(x + r, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}
function extrude(shape, depth, mat, bevel = 0.025, high = true) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelSegments: high ? 3 : 2,
    bevelSize: Math.min(bevel, depth * 0.24),
    bevelThickness: Math.min(bevel, depth * 0.24),
    curveSegments: high ? 18 : 10,
  });
  geometry.translate(0, 0, -depth / 2);
  return mesh(geometry, mat);
}
function box(width, height, depth, radius, mat, high = true) {
  return extrude(roundedShape(width, height, radius), depth, mat, 0.018, high);
}
function cylinder(radius, length, mat, segments = 32) {
  return mesh(new THREE.CylinderGeometry(radius, radius, length, segments), mat);
}
function faceCylinder(radius, depth, mat, segments = 32) {
  const object = cylinder(radius, depth, mat, segments);
  object.rotation.x = Math.PI / 2;
  return object;
}
function torus(radius, thickness, mat, high = true) {
  return mesh(new THREE.TorusGeometry(radius, thickness, high ? 10 : 6, high ? 40 : 24), mat);
}
function rod(a, b, radius, mat, segments = 16) {
  const from = V(a),
    to = V(b),
    direction = to.clone().sub(from),
    object = cylinder(radius, direction.length(), mat, segments);
  object.quaternion.setFromUnitVectors(Y, direction.normalize());
  object.position.copy(from.add(to).multiplyScalar(0.5));
  return object;
}
function bolt(group, x, y, z, mat, radius = 0.028) {
  put(group, faceCylinder(radius, 0.018, mat, 6), x, y, z);
}

function powerbank(high = true) {
  const group = new THREE.Group(),
    shell = material('#657266', 0.22),
    edge = material('#37443d', 0.18),
    rubber = material('#28332f', 0.03, 0.8),
    panel = material('#303c39', 0.1, 0.6),
    silver = material('#aab5ae', 0.65, 0.32),
    screen = material('#668d8a', 0.3, 0.25),
    amber = material('#ddaf60', 0.25);
  put(group, box(2.23, 1.94, 1.35, 0.17, shell, high), 0, 1.12, 0);
  put(group, box(2.26, 0.16, 1.39, 0.09, edge, high), 0, 0.21, 0);
  for (const x of [-0.8, 0.8]) {
    put(group, box(0.4, 0.14, 0.9, 0.04, rubber, high), x, 0.08, 0);
    put(group, box(0.16, 1.7, 1.37, 0.06, edge, high), x * 1.29, 1.13, 0);
  }
  // A real open handle: two stanchions and a rounded rectangular tube, not a filled block.
  for (const x of [-0.71, 0.71]) put(group, box(0.16, 0.48, 0.2, 0.04, edge, high), x, 2.17, 0);
  const handlePath = new THREE.CatmullRomCurve3([
    V([-0.71, 2.23, 0]),
    V([-0.71, 2.59, 0]),
    V([-0.55, 2.68, 0]),
    V([0.55, 2.68, 0]),
    V([0.71, 2.59, 0]),
    V([0.71, 2.23, 0]),
  ]);
  group.add(mesh(new THREE.TubeGeometry(handlePath, high ? 52 : 28, 0.085, 10, false), edge));
  put(group, box(0.91, 0.15, 0.2, 0.05, rubber, high), 0, 2.68, 0);
  put(group, box(1.82, 1.49, 0.05, 0.095, panel, high), 0, 1.12, 0.7);
  put(group, box(0.91, 0.39, 0.035, 0.035, screen, high), -0.28, 1.57, 0.746);
  // Raised battery bars remain legible when the hero is rendered as a monochrome dot matrix.
  for (let i = 0; i < 5; i++)
    put(
      group,
      box(0.086, 0.16 + (i % 2) * 0.04, 0.014, 0.008, silver, high),
      -0.57 + i * 0.13,
      1.57,
      0.776
    );
  put(group, faceCylinder(0.084, 0.035, amber), 0.63, 1.58, 0.751);
  for (const x of [-0.5, 0.3]) {
    put(group, box(0.54, 0.45, 0.045, 0.075, rubber, high), x, 0.76, 0.755);
    put(group, faceCylinder(0.175, 0.018, edge), x, 0.76, 0.793);
    for (const dx of [-0.058, 0.058])
      put(group, box(0.035, 0.088, 0.016, 0.009, silver, high), x + dx, 0.79, 0.812);
    put(group, faceCylinder(0.026, 0.018, silver), x, 0.69, 0.812);
  }
  for (const y of [1.22, 1.06]) {
    put(group, box(0.33, 0.105, 0.03, 0.021, rubber, high), 0.43, y, 0.752);
    put(group, box(0.21, 0.032, 0.018, 0.008, silver, high), 0.43, y, 0.78);
  }
  for (const x of [-0.78, 0.78]) for (const y of [0.49, 1.76]) bolt(group, x, y, 0.755, silver);
  // Raised side louvers make the side panel visibly ventilated from the default camera.
  for (let i = 0; i < 7; i++)
    put(group, box(0.035, 0.065, 0.72, 0.008, rubber, high), 1.144, 0.77 + i * 0.105, 0);
  return group;
}

function clamp(high = true) {
  const group = new THREE.Group(),
    enamel = material('#3e7180', 0.35, 0.42),
    edge = material('#2c4b57', 0.28),
    steel = material('#b6bfc3', 0.8, 0.29),
    thread = material('#77878d', 0.75, 0.32),
    grip = material('#34404a', 0.07, 0.72);
  const c = new THREE.Shape();
  c.moveTo(0.96, 2.59);
  c.lineTo(-0.71, 2.59);
  c.quadraticCurveTo(-1.22, 2.59, -1.22, 2.08);
  c.lineTo(-1.22, 0.94);
  c.quadraticCurveTo(-1.22, 0.47, -0.72, 0.47);
  c.lineTo(1.03, 0.47);
  c.lineTo(1.03, 0.94);
  c.lineTo(-0.54, 0.94);
  c.quadraticCurveTo(-0.7, 0.94, -0.7, 1.15);
  c.lineTo(-0.7, 1.94);
  c.quadraticCurveTo(-0.7, 2.13, -0.52, 2.13);
  c.lineTo(0.96, 2.13);
  c.closePath();
  group.add(extrude(c, 0.51, enamel, 0.05, high));
  // The raised forging rib follows the outside of the C and catches the key light.
  const rib = new THREE.CatmullRomCurve3([
    V([0.72, 2.36, 0.28]),
    V([-0.74, 2.36, 0.28]),
    V([-0.97, 2.1, 0.28]),
    V([-0.97, 1.02, 0.28]),
    V([-0.73, 0.72, 0.28]),
    V([0.43, 0.72, 0.28]),
  ]);
  group.add(mesh(new THREE.TubeGeometry(rib, high ? 58 : 32, 0.046, 8, false), edge));
  put(group, box(0.56, 0.16, 0.66, 0.025, steel, high), 0.78, 2.08, 0);
  put(group, cylinder(0.245, 0.59, enamel, 32), 0.78, 0.72, 0);
  put(group, cylinder(0.09, 1.52, steel, high ? 40 : 24), 0.78, 1.01, 0);
  const points = [];
  for (let i = 0; i <= (high ? 624 : 312); i++) {
    const fraction = i / (high ? 624 : 312),
      angle = fraction * TAU * 13;
    points.push(
      V([0.78 + Math.cos(angle) * 0.102, 0.39 + fraction * 1.18, Math.sin(angle) * 0.102])
    );
  }
  group.add(
    mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), high ? 624 : 312, 0.019, 5, false),
      thread
    )
  );
  put(group, cylinder(0.14, 0.08, thread), 0.78, 1.74, 0);
  put(group, cylinder(0.25, 0.1, steel, 40), 0.78, 1.81, 0);
  put(group, cylinder(0.13, 0.23, grip), 0.78, 0.245, 0);
  group.add(rod([0.13, 0.22, 0], [1.43, 0.22, 0], 0.059, steel));
  for (const x of [0.12, 1.44]) {
    const cap = cylinder(0.095, 0.13, grip);
    cap.rotation.z = Math.PI / 2;
    put(group, cap, x, 0.22, 0);
  }
  return group;
}

function robot(high = true) {
  const group = new THREE.Group(),
    orange = material('#d88c43', 0.25, 0.38),
    graphite = material('#3e4c56', 0.38, 0.4),
    silver = material('#b7bfc2', 0.76, 0.28),
    recess = material('#26343f', 0.12, 0.62),
    blue = material('#749b9e', 0.22);
  put(group, box(1.48, 0.22, 1.18, 0.13, graphite, high), 0, 0.13, 0);
  for (const x of [-0.56, 0.56])
    for (const z of [-0.4, 0.4]) {
      put(group, cylinder(0.055, 0.018, silver, 6), x, 0.25, z);
      put(group, cylinder(0.09, 0.04, recess, 24), x, 0.025, z);
    }
  put(group, cylinder(0.47, 0.17, silver, 48), 0, 0.32, 0);
  put(group, cylinder(0.405, 0.23, orange, 48), 0, 0.5, 0);
  put(group, box(0.59, 0.54, 0.53, 0.13, orange, high), 0, 0.75, 0);
  const shoulder = [0, 0.86, 0],
    elbow = [-0.68, 1.94, 0],
    wrist = [0.34, 2.48, 0.08],
    tool = [0.88, 2.12, 0.32];
  function link(a, b, width, depth) {
    const from = V(a),
      to = V(b),
      direction = to.clone().sub(from),
      shell = box(width, direction.length() + 0.06, depth, width * 0.42, orange, high);
    shell.quaternion.setFromUnitVectors(Y, direction.clone().normalize());
    shell.position.copy(from.clone().add(to).multiplyScalar(0.5));
    group.add(shell);
    const strip = box(width * 0.3, direction.length() * 0.62, 0.025, 0.025, graphite, high);
    strip.quaternion.copy(shell.quaternion);
    strip.position.copy(shell.position).add(new THREE.Vector3(0, 0, depth / 2 + 0.035));
    group.add(strip);
  }
  function joint(position, radius, depth) {
    put(group, faceCylinder(radius, depth, graphite, high ? 48 : 28), ...position);
    put(
      group,
      faceCylinder(radius * 0.74, 0.045, silver, high ? 40 : 24),
      position[0],
      position[1],
      position[2] + depth / 2 + 0.026
    );
    put(
      group,
      faceCylinder(radius * 0.39, 0.055, recess, 32),
      position[0],
      position[1],
      position[2] + depth / 2 + 0.062
    );
    for (let i = 0; i < 4; i++) {
      const angle = (i * TAU) / 4 + Math.PI / 4;
      bolt(
        group,
        position[0] + Math.cos(angle) * radius * 0.55,
        position[1] + Math.sin(angle) * radius * 0.55,
        position[2] + depth / 2 + 0.057,
        graphite,
        0.022
      );
    }
  }
  link(shoulder, elbow, 0.37, 0.38);
  link(elbow, wrist, 0.31, 0.34);
  link(wrist, tool, 0.25, 0.29);
  joint(shoulder, 0.3, 0.58);
  joint(elbow, 0.265, 0.51);
  joint(wrist, 0.215, 0.43);
  joint(tool, 0.185, 0.34);
  // Wrist roll and the independent parallel jaws complete the six-axis silhouette.
  put(group, faceCylinder(0.14, 0.31, silver, 32), 0.88, 2.12, 0.64);
  put(group, faceCylinder(0.177, 0.055, graphite, 40), 0.88, 2.12, 0.8);
  put(group, box(0.53, 0.24, 0.27, 0.035, graphite, high), 0.88, 2.12, 0.95);
  for (const x of [0.62, 1.14]) {
    put(group, box(0.11, 0.19, 0.45, 0.025, silver, high), x, 2.11, 1.23);
    put(
      group,
      box(0.17, 0.24, 0.1, 0.024, recess, high),
      x + (x < 0.88 ? 0.04 : -0.04),
      2.075,
      1.47
    );
  }
  const cable = new THREE.CatmullRomCurve3([
    V([0.16, 0.67, -0.29]),
    V([-0.93, 1.19, -0.25]),
    V([-0.96, 1.94, -0.23]),
    V([0.2, 2.71, -0.18]),
    V([0.69, 2.4, 0.16]),
  ]);
  group.add(mesh(new THREE.TubeGeometry(cable, high ? 48 : 28, 0.038, 8, false), recess));
  put(group, box(0.14, 0.07, 0.018, 0.015, blue, high), 0.25, 0.55, 0.374);
  return group;
}

function drone(high = true) {
  const group = new THREE.Group(),
    shell = material('#c8ced0', 0.28, 0.4),
    graphite = material('#354450', 0.36, 0.44),
    black = material('#25343f', 0.16, 0.65),
    silver = material('#9aa9af', 0.7, 0.3),
    accent = material('#db9754', 0.16),
    lens = material('#547f91', 0.6, 0.2);
  const body = mesh(new THREE.SphereGeometry(1, high ? 40 : 24, high ? 24 : 16), shell);
  body.scale.set(0.54, 0.24, 0.69);
  put(group, body, 0, 0.69, 0);
  put(group, box(0.54, 0.13, 0.8, 0.12, graphite, high), 0, 0.9, -0.02);
  put(group, box(0.29, 0.035, 0.37, 0.05, shell, high), 0, 0.985, -0.07);
  for (const x of [-1.05, 1.05])
    for (const z of [-0.89, 0.89]) {
      group.add(rod([x * 0.28, 0.67, z * 0.32], [x, 0.7, z], 0.1, graphite, 16));
      group.add(rod([x * 0.32, 0.73, z * 0.36], [x * 0.93, 0.76, z * 0.96], 0.036, shell, 12));
      put(group, cylinder(0.155, 0.24, graphite, high ? 40 : 24), x, 0.77, z);
      put(group, cylinder(0.16, 0.045, silver, 32), x, 0.91, z);
      const rotor = new THREE.Group();
      rotor.rotation.y = x * z > 0 ? 0.28 : -0.36;
      for (const direction of [-1, 1]) {
        const blade = new THREE.Shape();
        blade.moveTo(0.045, -0.035);
        blade.bezierCurveTo(0.18, -0.065, 0.43, -0.15, 0.59, -0.083);
        blade.quadraticCurveTo(0.67, -0.031, 0.6, 0.026);
        blade.bezierCurveTo(0.43, 0.08, 0.24, 0.068, 0.055, 0.029);
        blade.closePath();
        const object = extrude(blade, 0.018, black, 0.002, high);
        object.rotation.x = -Math.PI / 2;
        object.rotation.z = direction < 0 ? Math.PI : 0;
        rotor.add(object);
      }
      put(rotor, cylinder(0.075, 0.055, silver, 24), 0, 0.018, 0);
      put(group, rotor, x, 0.955, z);
      if (z > 0) put(group, box(0.13, 0.07, 0.12, 0.025, accent, high), x * 0.81, 0.735, z * 0.83);
    }
  // Two complete landing skids and four slanted supports leave the camera clear of the ground.
  for (const x of [-0.43, 0.43]) {
    group.add(rod([x, 0.1, -0.69], [x, 0.1, 0.69], 0.048, graphite));
    for (const z of [-0.38, 0.38])
      group.add(rod([x * 0.75, 0.62, z], [x, 0.12, z * 1.33], 0.039, graphite));
    for (const z of [-0.54, 0.54])
      put(group, box(0.12, 0.07, 0.18, 0.025, black, high), x, 0.045, z);
  }
  put(group, box(0.4, 0.32, 0.31, 0.075, graphite, high), 0, 0.43, 0.68);
  put(group, faceCylinder(0.158, 0.15, black, 40), 0, 0.43, 0.88);
  put(group, torus(0.122, 0.022, silver, high), 0, 0.43, 0.968);
  put(group, faceCylinder(0.107, 0.014, lens, 40), 0, 0.43, 0.977);
  for (const x of [-0.19, 0.19]) put(group, faceCylinder(0.035, 0.025, black, 20), x, 0.71, 0.651);
  for (let i = 0; i < 4; i++)
    put(group, box(0.025, 0.029, 0.25, 0.008, graphite, high), -0.17 + i * 0.112, 0.914, -0.4);
  return group;
}

export const HERO_BUILDERS = { powerbank, clamp, robot, drone };
