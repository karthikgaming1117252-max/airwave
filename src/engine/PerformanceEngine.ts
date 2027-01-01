import type { HardwareProfile, PerformanceTier } from '../types/studio';

export function detectHardwareProfile(): HardwareProfile {
  const ua = navigator.userAgent.toLowerCase();
  const isAndroid = ua.includes('android');
  const isMobileUa = isAndroid || /iphone|ipad|mobile/.test(ua);
  const isLinuxDesktop = !isMobileUa && (ua.includes('linux') || ua.includes('ubuntu') || ua.includes('x11'));

  const platform: HardwareProfile['platform'] = isAndroid
    ? 'android-mobile'
    : isLinuxDesktop
      ? 'ubuntu-desktop'
      : isMobileUa
        ? 'mobile'
        : 'desktop';

  const cpuCores = navigator.hardwareConcurrency || 4;
  const memoryGb = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? null;

  let webgl2 = false;
  let gpuRenderer = 'Software / Unknown';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (gl) {
      webgl2 = gl instanceof WebGL2RenderingContext;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        gpuRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'WebGL GPU');
      } else {
        gpuRenderer = webgl2 ? 'WebGL 2.0 GPU' : 'WebGL 1.0 GPU';
      }
    }
  } catch {
    // ignore
  }

  const webgpu = typeof navigator !== 'undefined' && 'gpu' in navigator;

  // Estimate tier without artificially crippling either platform
  let recommendedTier: HardwareProfile['recommendedTier'] = 'balanced';
  if (!isMobileUa && cpuCores >= 8 && (memoryGb === null || memoryGb >= 8) && webgl2) {
    recommendedTier = 'ultra';
  } else if (isMobileUa && (cpuCores <= 4 || (memoryGb !== null && memoryGb <= 3))) {
    recommendedTier = 'mobile';
  } else if (!webgl2) {
    recommendedTier = 'mobile';
  }

  return buildProfileForTier(recommendedTier, {
    platform,
    cpuCores,
    memoryGb,
    gpuRenderer,
    webgl2,
    webgpu,
    refreshRate: 60,
    recommendedTier,
  });
}

export function buildProfileForTier(
  tier: Exclude<PerformanceTier, 'auto'>,
  base: Omit<HardwareProfile, 'delegate' | 'targetFps' | 'pixelRatio' | 'inferenceWidth'>
): HardwareProfile {
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  switch (tier) {
    case 'ultra':
      return {
        ...base,
        delegate: base.webgl2 ? 'GPU' : 'CPU',
        targetFps: 60,
        pixelRatio: Math.min(dpr, 2),
        inferenceWidth: 1280,
      };
    case 'balanced':
      return {
        ...base,
        delegate: base.webgl2 ? 'GPU' : 'CPU',
        targetFps: 45,
        pixelRatio: Math.min(dpr, 1.5),
        inferenceWidth: 960,
      };
    case 'mobile':
      return {
        ...base,
        delegate: base.webgl2 ? 'GPU' : 'CPU',
        targetFps: 30,
        pixelRatio: Math.min(dpr, 1.25),
        inferenceWidth: 640,
      };
  }
}

export function measureRefreshRate(): Promise<number> {
  return new Promise((resolve) => {
    let frames = 0;
    const start = performance.now();
    const step = () => {
      frames++;
      const elapsed = performance.now() - start;
      if (elapsed >= 350 || frames >= 30) {
        const hz = Math.round((frames / elapsed) * 1000);
        resolve(Math.max(30, Math.min(240, hz)));
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });
}
