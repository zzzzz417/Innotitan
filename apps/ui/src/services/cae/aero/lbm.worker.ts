import { prepareAeroDomain } from './meshRecovery';
import { AeroMeshResolutionError } from './meshErrors';
import { LbmGpu } from './gpu';
import { sampleFrame } from './results';
import type { AeroCommand, AeroDiagnostics, AeroEvent } from './types';

let activeJob = '',
  paused = false;
let gpu: LbmGpu | null = null;
const send = (event: AeroEvent) => self.postMessage(event);
const yieldTask = () => new Promise((resolve) => setTimeout(resolve, 0));
self.onmessage = (event: MessageEvent<AeroCommand>) => {
  const command = event.data;
  if (command.type === 'start') {
    if (activeJob) return;
    activeJob = command.jobId;
    paused = false;
    void run(command);
  } else if (command.jobId === activeJob) {
    if (command.type === 'cancel') {
      activeJob = '';
      gpu?.destroy();
      gpu = null;
    }
    if (command.type === 'pause') {
      paused = true;
      send({ type: 'paused', jobId: activeJob });
    }
    if (command.type === 'resume') {
      paused = false;
    }
  }
};
async function run(command: Extract<AeroCommand, { type: 'start' }>) {
  const { jobId, settings } = command;
  let engine: LbmGpu | null = null;
  try {
    send({ type: 'stage', jobId, stage: 'Preparing exterior fluid grid / 正在构建外部流体网格' });
    const domain = prepareAeroDomain(command.meshes, settings, (resolution) => {
      send({
        type: 'stage',
        jobId,
        stage: `Resolving geometry · ${resolution} / 正在解析几何 · ${resolution}${resolution > settings.resolution ? ' · 自动加密重试' : ''}`,
      });
    });
    send({ type: 'mesh', jobId, grid: domain.grid, report: domain.meshReport });
    await yieldTask();
    if (activeJob !== jobId) return;
    send({ type: 'stage', jobId, stage: 'Initializing WebGPU / 正在初始化本机 WebGPU' });
    engine = await LbmGpu.create(domain);
    if (activeJob !== jobId) return;
    gpu = engine;
    send({ type: 'stage', jobId, stage: 'Browser GPU solving / 本机 GPU 求解中' });
    let history: AeroDiagnostics[] = [],
      step = 0,
      batch = 2;
    while (step < settings.steps && activeJob === jobId) {
      if (paused) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      const count = Math.min(batch, settings.steps - step),
        started = performance.now();
      await engine.step(count);
      step += count;
      const elapsed = performance.now() - started;
      batch = Math.max(1, Math.min(8, Math.floor((count * 40) / Math.max(elapsed, 1))));
      if (
        step === count ||
        step >= settings.steps ||
        step - (history[history.length - 1]?.step ?? 0) >= 64
      ) {
        const frame = await engine.readFrame();
        if (activeJob !== jobId) return;
        const sample = sampleFrame(domain, settings, frame.macro, frame.forces, step, history);
        history = sample.history;
        // Low-frequency readback keeps the existing WebGL viewer independent of the compute device.
        send({ type: step >= settings.steps ? 'completed' : 'sample', jobId, sample });
      }
      await yieldTask();
    }
  } catch (error) {
    if (activeJob === jobId)
      send({
        type: 'error',
        jobId,
        error: error instanceof Error ? error.message : String(error),
        bodyIndex: error instanceof AeroMeshResolutionError ? error.bodyIndex : undefined,
      });
  } finally {
    engine?.destroy();
    if (activeJob === jobId) {
      activeJob = '';
      gpu = null;
    }
  }
}
