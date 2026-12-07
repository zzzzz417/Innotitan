import type { Vec3 } from '../../production/types';
import type { AeroDiagnostics, AeroDomain, AeroSample, AeroSettings } from './types';

export function sampleFrame(
  domain: AeroDomain,
  settings: AeroSettings,
  macro: Float32Array,
  forces: Float32Array,
  step: number,
  history: AeroDiagnostics[]
): AeroSample {
  const g = domain.grid,
    scale = g.dx / g.dt;
  const forceScale = (settings.density * g.dx ** 4) / g.dt ** 2;
  const velocity = new Float32Array(macro.length),
    force: Vec3 = [0, 0, 0];
  let mass = 0,
    maxMach = 0,
    densityMin = Infinity,
    densityMax = -Infinity;
  for (let n = 0; n < g.cells; n++) {
    if (domain.solid[n]) continue;
    const rho = macro[n * 4 + 3],
      speed = Math.hypot(macro[n * 4], macro[n * 4 + 1], macro[n * 4 + 2]);
    if (
      !Number.isFinite(rho) ||
      !Number.isFinite(speed) ||
      rho < 0.8 ||
      rho > 1.2 ||
      speed * Math.sqrt(3) > 0.2
    ) {
      throw new Error(
        'Flow became unstable / 流场数值发散，已停止；请提高对象分辨率或降低风速后重新计算'
      );
    }
    mass += rho;
    maxMach = Math.max(maxMach, speed * Math.sqrt(3));
    densityMin = Math.min(densityMin, rho);
    densityMax = Math.max(densityMax, rho);
    for (let a = 0; a < 3; a++) {
      velocity[n * 4 + a] = macro[n * 4 + a] * scale;
      force[a] += forces[n * 4 + a] * forceScale;
    }
    velocity[n * 4 + 3] = (settings.density * scale * scale * (rho - 1)) / 3;
    if (![0, 1, 2, 3].every((a) => Number.isFinite(velocity[n * 4 + a]))) {
      throw new Error(
        'Physical field out of range / 换算后的速度或压力超出数值范围，请检查空气参数和模型单位'
      );
    }
  }
  if (!force.every(Number.isFinite)) throw new Error('Invalid GPU force / GPU 力积分无效，已停止');
  const reference = 0.5 * settings.density * settings.speed ** 2 * domain.referenceArea;
  if (!Number.isFinite(reference) || reference <= 0)
    throw new Error('Invalid force scale / 风速、密度或参考面积无法形成有效的力标度');
  const previous = history[history.length - 1];
  const relativeChange = previous
    ? Math.hypot(...force.map((v, a) => v - previous.force[a])) /
      Math.max(Math.hypot(...force), reference * 1e-6)
    : 1;
  // A plateau indicator is not a convergence certificate or a validation of the spatial resolution.
  const stable =
    step >= 2 * g.flowThroughSteps &&
    history.length >= 10 &&
    relativeChange < 0.01 &&
    history.slice(-9).every((d) => d.relativeChange < 0.01);
  const diagnostics: AeroDiagnostics = {
    step,
    seconds: step * g.dt,
    force,
    cd: force[0] / reference,
    cl: force[2] / reference,
    mass,
    maxMach,
    densityMin,
    densityMax,
    relativeChange,
    stable,
  };
  return {
    grid: g,
    velocity,
    solid: domain.solid,
    diagnostics,
    referenceArea: domain.referenceArea,
    volumeError: domain.volumeError,
    meshReport: domain.meshReport,
    history: [...history.slice(-199), diagnostics],
  };
}
