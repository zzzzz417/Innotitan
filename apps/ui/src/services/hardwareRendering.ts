export const RENDER_BACKEND_PREFERENCES = ['auto', 'webgl', 'webgpu'] as const;
export type RenderBackendPreference = (typeof RENDER_BACKEND_PREFERENCES)[number];
export type RenderBackend = 'webgl' | 'webgpu';
export type HardwareAccelerationStatus = 'available' | 'unavailable' | 'unknown';

export interface HardwareRenderingCapabilities {
  webgl2: boolean;
  webgpuApi: boolean;
  webgpuAdapter: boolean;
  secureContext: boolean;
  webglRenderer: string | null;
  hardwareAcceleration: HardwareAccelerationStatus;
}

// Renderer identity is only evidence of acceleration, not access to the browser's
// global setting. Redacted/unrecognized identities must not unlock the selector.
function classifyRenderer(identity: string | null): HardwareAccelerationStatus {
  if (!identity) return 'unknown';
  if (
    /swiftshader|llvmpipe|softpipe|software|lavapipe|\bwarp\b|basic render|microsoft.*render/i.test(
      identity
    )
  ) {
    return 'unavailable';
  }
  return /apple|nvidia|geforce|quadro|\bamd\b|radeon|intel|adreno|mali|powervr|qualcomm|vivante|samsung/i.test(
    identity
  )
    ? 'available'
    : 'unknown';
}

function classifyAdapter(adapter: unknown): HardwareAccelerationStatus {
  if (!adapter || typeof adapter !== 'object') return 'unavailable';
  try {
    const candidate = adapter as {
      isFallbackAdapter?: boolean;
      info?: {
        isFallbackAdapter?: boolean;
        vendor?: string;
        architecture?: string;
        description?: string;
      };
    };
    const info = candidate.info;
    const identity = classifyRenderer(
      [info?.vendor, info?.architecture, info?.description].join(' ')
    );
    const fallback = info?.isFallbackAdapter ?? candidate.isFallbackAdapter;
    if (fallback === true || identity === 'unavailable') return 'unavailable';
    if (fallback === false || identity === 'available') return 'available';
  } catch {
    // Browser privacy settings may hide adapter information.
  }
  return 'unknown';
}

async function requestAdapterWithTimeout(
  gpu: NonNullable<NonNullable<CapabilityEnvironment['navigator']>['gpu']>
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      gpu.requestAdapter({ powerPreference: 'high-performance' }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('GPU adapter probe timed out')), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export interface CapabilityEnvironment {
  document?: Pick<Document, 'createElement'>;
  navigator?: {
    gpu?: {
      requestAdapter: (options?: {
        powerPreference?: 'low-power' | 'high-performance';
      }) => Promise<unknown>;
    };
  };
  isSecureContext?: boolean;
}

function getEnvironment(): CapabilityEnvironment {
  return {
    document: typeof document === 'undefined' ? undefined : document,
    // Some consumers (including Admin) compile without WebGPU's Navigator
    // augmentation. Keep this optional API typed locally at the browser boundary.
    navigator:
      typeof navigator === 'undefined'
        ? undefined
        : (navigator as Navigator & NonNullable<CapabilityEnvironment['navigator']>),
    isSecureContext: typeof window === 'undefined' ? undefined : window.isSecureContext,
  };
}

function readWebglRenderer(gl: WebGL2RenderingContext): string | null {
  try {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (!debugInfo) return null;
    return (gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) as string | null) || null;
  } catch {
    return null;
  }
}

/**
 * Probe browser capabilities without changing the application's active renderer.
 * The adapter check is intentionally separate from the API check: browsers can
 * expose navigator.gpu while policy, security context, or the GPU blocklist
 * prevents an adapter from being created.
 */
export async function detectHardwareRenderingCapabilities(
  environment: CapabilityEnvironment = getEnvironment()
): Promise<HardwareRenderingCapabilities> {
  let webgl2 = false;
  let webglRenderer: string | null = null;
  let webglAcceleration: HardwareAccelerationStatus = 'unavailable';
  let gl: WebGL2RenderingContext | null = null;
  try {
    const canvas = environment.document?.createElement('canvas');
    if (canvas) {
      gl = canvas.getContext('webgl2', {
        antialias: false,
        powerPreference: 'high-performance',
      });
      if (gl) {
        webgl2 = true;
        webglRenderer = readWebglRenderer(gl);
        webglAcceleration = classifyRenderer(webglRenderer);
      }
    }
  } catch {
    webglAcceleration = 'unknown';
  } finally {
    try {
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // A diagnostic context must not keep a GPU resource alive after the probe.
    }
  }

  const gpu = environment.navigator?.gpu;
  const webgpuApi = Boolean(gpu);
  let webgpuAdapter = false;
  let webgpuAcceleration: HardwareAccelerationStatus = 'unavailable';
  if (gpu && (environment.isSecureContext ?? true)) {
    try {
      const adapter = await requestAdapterWithTimeout(gpu);
      webgpuAdapter = Boolean(adapter);
      webgpuAcceleration = classifyAdapter(adapter);
    } catch {
      webgpuAdapter = false;
      webgpuAcceleration = 'unknown';
    }
  }

  return {
    webgl2,
    webgpuApi,
    webgpuAdapter,
    secureContext: environment.isSecureContext ?? true,
    webglRenderer,
    hardwareAcceleration:
      webglAcceleration === 'available' || webgpuAcceleration === 'available'
        ? 'available'
        : webglAcceleration === 'unknown' || webgpuAcceleration === 'unknown'
          ? 'unknown'
          : 'unavailable',
  };
}

export function resolveRenderBackend(
  preference: RenderBackendPreference,
  capabilities: Pick<HardwareRenderingCapabilities, 'webgl2' | 'webgpuAdapter'>
): RenderBackend {
  if (preference === 'webgpu' && capabilities.webgpuAdapter) return 'webgpu';
  if (preference === 'auto' && capabilities.webgpuAdapter) return 'webgpu';
  return 'webgl';
}
