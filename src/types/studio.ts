export type InstrumentId = 'piano' | 'synth' | 'guitar' | 'harp' | 'custom-string';

export type InteractionMode = 'direct' | 'pinch';

export type PerformanceTier = 'auto' | 'ultra' | 'balanced' | 'mobile';

export interface CustomStringParams {
  brightness: number; // 0..1
  damping: number;    // 0..1
  attack: number;     // 0.005..0.2
  harmonics: number;  // 0..1
  detune: number;     // 0..1
}

export interface AudioEffectsConfig {
  masterVolume: number; // 0..1
  sustain: boolean;
  reverbMix: number;    // 0..1
  chorusMix: number;    // 0..1
  delayMix: number;     // 0..1
  delayTime: number;    // 0.08..0.65 sec
  eqLow: number;        // -12..+12 dB
  eqMid: number;        // -12..+12 dB
  eqHigh: number;       // -12..+12 dB
}

export interface CalibrationConfig {
  pinchThreshold: number;       // normalized distance, default 0.055
  smoothingFactor: number;      // 0 (raw) .. 0.85 (heavy), default 0.22
  minDetectionConfidence: number; // 0.3 .. 0.9, default 0.55
  triggerZoneY: number;         // normalized 0..1 where keys sit, default 0.62
  expansionEnabled: boolean;    // two-hand expansion gesture
  expansionSensitivity: number; // 0.5 .. 2.0
  mirrorCamera: boolean;
}

export interface CustomKeyConfig {
  id: string;
  midi: number;
  label: string;
  isBlack: boolean;
  // Normalized screen coordinates (0..1)
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HardwareProfile {
  platform: 'ubuntu-desktop' | 'android-mobile' | 'desktop' | 'mobile';
  cpuCores: number;
  memoryGb: number | null;
  gpuRenderer: string;
  webgl2: boolean;
  webgpu: boolean;
  refreshRate: number;
  recommendedTier: 'ultra' | 'balanced' | 'mobile';
  delegate: 'GPU' | 'CPU';
  targetFps: number;
  pixelRatio: number;
  inferenceWidth: number;
}

export interface TelemetrySnapshot {
  trackingFps: number;
  renderFps: number;
  inferenceMs: number;
  audioLatencyMs: number;
  activeVoices: number;
  handsDetected: number;
  droppedFrames: number;
  activeTier: 'ultra' | 'balanced' | 'mobile';
}

export interface NoteEvent {
  timestampMs: number;
  type: 'on' | 'off';
  midi: number;
  velocity: number;
  instrument: InstrumentId;
}

export interface RecordingClip {
  id: string;
  name: string;
  createdAt: number;
  durationMs: number;
  audioUrl: string;
  mimeType: string;
  events: NoteEvent[];
}

export interface HandLandmarkPoint {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  z: number; // relative depth
}

export interface TrackedHand {
  id: number;
  handedness: 'Left' | 'Right';
  score: number;
  landmarks: HandLandmarkPoint[];
  pinchActive: boolean;
  pinchDistance: number;
  pinchPoint: HandLandmarkPoint;
  fingertipVelocities: number[]; // indices for tips [4, 8, 12, 16, 20]
}
