import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { CalibrationConfig, HandLandmarkPoint, TrackedHand } from '../types/studio';

export const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [0, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [0, 13], [13, 14], [14, 15], [15, 16],// Ring
  [0, 17], [17, 18], [18, 19], [19, 20],// Pinky
  [5, 9], [9, 13], [13, 17],            // Palm
];

export const FINGERTIP_INDICES = [4, 8, 12, 16, 20] as const;

interface HandHistory {
  smoothed: HandLandmarkPoint[];
  prevTips: HandLandmarkPoint[];
  prevTimeMs: number;
  pinchActive: boolean;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private isInitializing = false;
  private activeDelegate: 'GPU' | 'CPU' = 'GPU';
  private history = new Map<string, HandHistory>();
  private lastInferenceMs = 0;

  public async init(delegate: 'GPU' | 'CPU', minConfidence = 0.55): Promise<void> {
    if (this.isInitializing) return;
    this.isInitializing = true;
    try {
      if (this.landmarker) {
        this.landmarker.close();
        this.landmarker = null;
      }
      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/mediapipe/models/hand_landmarker.task',
            delegate,
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: minConfidence,
          minHandPresenceConfidence: minConfidence,
          minTrackingConfidence: minConfidence,
        });
        this.activeDelegate = delegate;
      } catch (gpuErr) {
        if (delegate === 'GPU') {
          console.warn('MediaPipe GPU delegate unavailable, falling back to CPU:', gpuErr);
          this.landmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: '/mediapipe/models/hand_landmarker.task',
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: minConfidence,
            minHandPresenceConfidence: minConfidence,
            minTrackingConfidence: minConfidence,
          });
          this.activeDelegate = 'CPU';
        } else {
          throw gpuErr;
        }
      }
    } finally {
      this.isInitializing = false;
    }
  }

  public isReady(): boolean {
    return this.landmarker !== null;
  }

  public getDelegate(): 'GPU' | 'CPU' {
    return this.activeDelegate;
  }

  public getLastInferenceMs(): number {
    return this.lastInferenceMs;
  }

  public detect(
    video: HTMLVideoElement,
    timestampMs: number,
    calibration: CalibrationConfig
  ): TrackedHand[] {
    if (!this.landmarker || video.readyState < 2 || video.videoWidth === 0) {
      return [];
    }

    const t0 = performance.now();
    const result = this.landmarker.detectForVideo(video, timestampMs);
    this.lastInferenceMs = Math.round((performance.now() - t0) * 10) / 10;

    if (!result.landmarks || result.landmarks.length === 0) {
      return [];
    }

    const alpha = Math.max(0.15, 1 - calibration.smoothingFactor); // 1 = raw, lower = smoother
    const tracked: TrackedHand[] = [];
    const seenKeys = new Set<string>();

    for (let i = 0; i < result.landmarks.length; i++) {
      const rawLandmarks = result.landmarks[i];
      const handednessInfo = result.handednesses?.[i]?.[0];
      const rawSide = handednessInfo?.categoryName === 'Left' ? 'Left' : 'Right';
      // When mirrored in selfie view, flip logical handedness label
      const handedness: 'Left' | 'Right' = calibration.mirrorCamera
        ? rawSide === 'Left'
          ? 'Right'
          : 'Left'
        : rawSide;

      const key = `${handedness}-${i}`;
      seenKeys.add(key);
      const prev = this.history.get(key);

      const landmarks: HandLandmarkPoint[] = rawLandmarks.map((pt, idx) => {
        const x = calibration.mirrorCamera ? 1 - pt.x : pt.x;
        const y = pt.y;
        const z = pt.z;
        if (!prev || !prev.smoothed[idx]) {
          return { x, y, z };
        }
        const p = prev.smoothed[idx];
        return {
          x: p.x + alpha * (x - p.x),
          y: p.y + alpha * (y - p.y),
          z: p.z + alpha * (z - p.z),
        };
      });

      const dtSec = prev ? Math.max(0.008, (timestampMs - prev.prevTimeMs) / 1000) : 0.033;
      const currentTips = FINGERTIP_INDICES.map((idx) => landmarks[idx]);
      const fingertipVelocities = currentTips.map((tip, tipIdx) => {
        if (!prev || !prev.prevTips[tipIdx]) return 0;
        const pt = prev.prevTips[tipIdx];
        const dx = tip.x - pt.x;
        const dy = tip.y - pt.y;
        return Math.hypot(dx, dy) / dtSec;
      });

      const thumbTip = landmarks[4];
      const indexTip = landmarks[8];
      const pinchDistance = Math.hypot(thumbTip.x - indexTip.x, thumbTip.y - indexTip.y);
      const threshold = calibration.pinchThreshold;
      const wasPinching = prev?.pinchActive ?? false;
      // Hysteresis: release at 1.28x threshold to prevent chatter
      const pinchActive = wasPinching
        ? pinchDistance < threshold * 1.28
        : pinchDistance < threshold;

      const pinchPoint: HandLandmarkPoint = {
        x: (thumbTip.x + indexTip.x) * 0.5,
        y: (thumbTip.y + indexTip.y) * 0.5,
        z: (thumbTip.z + indexTip.z) * 0.5,
      };

      this.history.set(key, {
        smoothed: landmarks,
        prevTips: currentTips,
        prevTimeMs: timestampMs,
        pinchActive,
      });

      tracked.push({
        id: i,
        handedness,
        score: handednessInfo?.score ?? 0.9,
        landmarks,
        pinchActive,
        pinchDistance,
        pinchPoint,
        fingertipVelocities,
      });
    }

    // Prune stale hand histories
    for (const k of this.history.keys()) {
      if (!seenKeys.has(k)) {
        this.history.delete(k);
      }
    }

    return tracked;
  }

  public dispose(): void {
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
    this.history.clear();
  }
}
