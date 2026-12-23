// 渲染宿主用的引擎接口。换引擎时写一个新的实现，再改 renderHost.ts 里选用的那个。

export interface RenderEngineJob {
  /** 项目文件：相对路径 → 内容，`include`/`use` 按这些路径解析。 */
  files: Record<string, string>;
  /** 入口文件。 */
  target: string;
  view: '2d' | '3d';
}

export interface RenderEngineResult {
  /** OFF（3D）或 SVG（2D）；源码有错时为空。 */
  output: string;
  /** OpenSCAD 格式的错误输出（`ERROR:`、`WARNING:` 开头的行），内核从中解析诊断。 */
  stderr: string;
  durationMs: number;
}

export interface RenderEngine {
  /** `signal` 取消时尽快停下，并抛出 `RenderAborted`。 */
  render(job: RenderEngineJob, signal: AbortSignal): Promise<RenderEngineResult>;
}

export class RenderAborted extends Error {}
