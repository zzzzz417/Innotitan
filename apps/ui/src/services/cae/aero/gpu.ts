// Import the WebGPU ambient types already provided by Three.js, without runtime renderer coupling.
import type {} from 'three/src/renderers/webgpu/WebGPUBackend.js';
import { C, W, OPP, MOMENTS, equilibrium } from './lattice';
import type { AeroDomain } from './types';

const f32 = (n: number) => `${Number(n.toPrecision(10))}${Number.isInteger(n) ? '.0' : ''}`;
export const LBM_SHADER = `
struct Config { size: vec4u, physical: vec4f, acceleration: vec4f }
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@group(0) @binding(2) var<storage, read> solid: array<u32>;
@group(0) @binding(3) var<storage, read_write> flowState: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> forces: array<vec4f>;
@group(0) @binding(5) var<uniform> cfg: Config;
const C = array<vec3i, 19>(${C.map((c) => `vec3i(${c.join(',')})`).join(',')});
const W = array<f32, 19>(${W.map(f32).join(',')});
const OPP = array<u32, 19>(${OPP.map((v) => `${v}u`).join(',')});
const M = array<f32, 114>(${MOMENTS.slice(4).flat().map(f32).join(',')});
fn eq(q: u32, rho: f32, u: vec3f) -> f32 {
  let cu = dot(vec3f(C[q]), u);
  return W[q] * rho * (1.0 + 3.0*cu + 4.5*cu*cu - 1.5*dot(u,u));
}
@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let n = gid.x;
  if (n >= cfg.size.w) { return; }
  forces[n] = vec4f(0.0);
  if (solid[n] != 0u) {
    flowState[n] = vec4f(0.0);
    for (var q=0u; q<19u; q++) { dst[n*19u+q] = 0.0; }
    return;
  }
  let dims = vec3i(cfg.size.xyz);
  let p = vec3i(i32(n % cfg.size.x), i32((n/cfg.size.x)%cfg.size.y), i32(n/(cfg.size.x*cfg.size.y)));
  let wind = vec3f(cfg.physical.y, 0.0, 0.0);
  let periodic = cfg.physical.z > 0.5;
  // Prescribed far field and inflow; pressure outlet uses non-equilibrium extrapolation.
  if (!periodic && (p.x == 0 || p.y == 0 || p.z == 0 || p.y == dims.y-1 || p.z == dims.z-1)) {
    for (var q=0u; q<19u; q++) { dst[n*19u+q] = eq(q,1.0,wind); }
    flowState[n] = vec4f(wind,1.0);
    return;
  }
  if (!periodic && p.x == dims.x-1) {
    var rho=0.0; var momentum=vec3f(0.0);
    for (var q=0u; q<19u; q++) { let f=src[(n-1u)*19u+q]; rho+=f; momentum+=vec3f(C[q])*f; }
    let u=momentum/rho;
    for (var q=0u; q<19u; q++) { dst[n*19u+q]=eq(q,1.0,u)+src[(n-1u)*19u+q]-eq(q,rho,u); }
    flowState[n]=vec4f(u,1.0);
    return;
  }
  var f: array<f32,19>; var rho=0.0; var momentum=vec3f(0.0); var force=vec3f(0.0);
  for(var q=0u;q<19u;q++) {
    let a=(p-C[q]+dims)%dims;
    let j=u32(a.x+dims.x*(a.y+dims.y*a.z));
    var value=src[j*19u+q];
    if(solid[j]!=0u) {
      // Half-way no-slip bounce-back on the voxel wall; curved walls remain a staircase approximation.
      value=src[n*19u+OPP[q]];
      force-=2.0*value*vec3f(C[q]);
    }
    f[q]=value; rho+=value; momentum+=vec3f(C[q])*value;
  }
  let u=momentum/rho;
  var moments: array<f32,6>;
  for(var k=0u;k<6u;k++) {
    var value=0.0;
    for(var q=0u;q<19u;q++) { value+=M[k*19u+q]*(f[q]-eq(q,rho,u)); }
    moments[k]=value;
  }
  for(var q=0u;q<19u;q++) {
    var projected=0.0;
    for(var k=0u;k<6u;k++) { projected+=M[k*19u+q]*moments[k]; }
    dst[n*19u+q]=eq(q,rho,u+cfg.acceleration.xyz)+W[q]*(1.0-1.0/cfg.physical.x)*projected;
  }
  flowState[n]=vec4f(u+0.5*cfg.acceleration.xyz,rho);
  forces[n]=vec4f(force,0.0);
}`;

export interface GpuOptions {
  periodic?: boolean;
  initial?: Float32Array;
  acceleration?: number[];
}
/** Isolated compute device: renderer stays on its existing WebGL context. */
export class LbmGpu {
  private buffers: GPUBuffer[] = [];
  private populations: GPUBuffer[] = [];
  private fields: GPUBuffer[] = [];
  private staging: GPUBuffer[] = [];
  private groups: GPUBindGroup[] = [];
  private pipeline!: GPUComputePipeline;
  private ping = 0;
  private dead = false;
  private failure = '';
  private constructor(
    private device: GPUDevice,
    private cells: number
  ) {
    void device.lost.then((info) => {
      if (!this.dead) this.failure = `GPU device lost / GPU 设备中断：${info.message}`;
    });
    device.addEventListener('uncapturederror', (event) => {
      this.failure = event.error.message;
    });
  }
  static async create(domain: AeroDomain, options: GpuOptions = {}) {
    if (!navigator.gpu)
      throw new Error(
        'WebGPU unavailable / 当前浏览器不支持 WebGPU，请使用支持 WebGPU 的浏览器和 HTTPS 或 localhost'
      );
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('No WebGPU adapter / 无法取得 GPU，请检查浏览器硬件加速');
    const bytes = domain.grid.cells * 19 * 4;
    if (
      bytes > adapter.limits.maxStorageBufferBindingSize ||
      bytes > adapter.limits.maxBufferSize ||
      Math.ceil(domain.grid.cells / 128) > adapter.limits.maxComputeWorkgroupsPerDimension
    ) {
      throw new Error('Grid exceeds GPU limits / 网格超过当前 GPU 缓冲区限制，请降低分辨率');
    }
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxStorageBufferBindingSize: Math.max(bytes, 128 * 1024 * 1024),
        maxBufferSize: Math.max(bytes, 256 * 1024 * 1024),
      },
    });
    const engine = new LbmGpu(device, domain.grid.cells);
    try {
      await engine.init(domain, options);
      return engine;
    } catch (error) {
      engine.destroy();
      throw error;
    }
  }
  private buffer(size: number, usage: GPUBufferUsageFlags) {
    const b = this.device.createBuffer({ size, usage });
    this.buffers.push(b);
    return b;
  }
  private async init(domain: AeroDomain, options: GpuOptions) {
    const d = this.device,
      n = this.cells;
    d.pushErrorScope('out-of-memory');
    d.pushErrorScope('validation');
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.populations = [this.buffer(n * 76, storage), this.buffer(n * 76, storage)];
    this.fields = [this.buffer(n * 16, storage), this.buffer(n * 16, storage)];
    this.staging = [
      this.buffer(n * 16, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
      this.buffer(n * 16, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
    ];
    const mask = this.buffer(n * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const config = this.buffer(48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const values = new Float32Array(12),
      integers = new Uint32Array(values.buffer);
    integers.set([...domain.grid.counts, n]);
    values.set([domain.grid.tau, domain.grid.latticeSpeed, options.periodic ? 1 : 0, 0], 4);
    values.set(options.acceleration ?? [0, 0, 0], 8);
    d.queue.writeBuffer(config, 0, values.buffer);
    d.queue.writeBuffer(mask, 0, domain.solid.buffer as ArrayBuffer);
    const initial = options.initial ?? new Float32Array(n * 19);
    if (!options.initial) {
      const eq = equilibrium(1, [domain.grid.latticeSpeed, 0, 0]);
      for (let i = 0; i < n; i++) if (!domain.solid[i]) initial.set(eq, i * 19);
    }
    if (initial.length !== n * 19) throw new Error('Invalid initial population length');
    d.queue.writeBuffer(
      this.populations[0],
      0,
      initial.buffer as ArrayBuffer,
      initial.byteOffset,
      initial.byteLength
    );
    const module = d.createShaderModule({ code: LBM_SHADER });
    const compilation = await module.getCompilationInfo();
    const errors = compilation.messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}: ${m.message}`).join('\n'));
    this.pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    this.groups = [0, 1].map((i) =>
      d.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [this.populations[i], this.populations[1 - i], mask, ...this.fields, config].map(
          (buffer, binding) => ({ binding, resource: { buffer } })
        ),
      })
    );
    const validation = await d.popErrorScope(),
      memory = await d.popErrorScope();
    if (validation || memory)
      throw new Error(`GPU allocation failed / GPU 分配失败：${(validation ?? memory)!.message}`);
  }
  private check() {
    if (this.dead || this.failure) throw new Error(this.failure || 'GPU computation stopped');
  }
  async step(count: number) {
    this.check();
    const encoder = this.device.createCommandEncoder();
    for (let i = 0; i < count; i++) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.groups[this.ping]);
      pass.dispatchWorkgroups(Math.ceil(this.cells / 128));
      pass.end();
      this.ping = 1 - this.ping;
    }
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    this.check();
  }
  async readFrame() {
    this.check();
    const encoder = this.device.createCommandEncoder();
    this.fields.forEach((b, i) =>
      encoder.copyBufferToBuffer(b, 0, this.staging[i], 0, this.cells * 16)
    );
    this.device.queue.submit([encoder.finish()]);
    await Promise.all(this.staging.map((b) => b.mapAsync(GPUMapMode.READ)));
    const values = this.staging.map((b) => {
      const v = new Float32Array(b.getMappedRange().slice(0));
      b.unmap();
      return v;
    });
    this.check();
    return { macro: values[0], forces: values[1] };
  }
  async readPopulations() {
    this.check();
    const size = this.cells * 76;
    const staging = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(this.populations[this.ping], 0, staging, 0, size);
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      return new Float32Array(staging.getMappedRange().slice(0));
    } finally {
      staging.destroy();
    }
  }
  destroy() {
    if (this.dead) return;
    this.dead = true;
    for (const b of this.buffers) b.destroy();
    this.device.destroy();
  }
}
