import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Maximize2,
  Minimize2,
  Mic,
  Music,
  Play,
  Sliders,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import { audioEngine, DEFAULT_CUSTOM_STRING, DEFAULT_EFFECTS } from './audio/AudioEngine';
import { ARScene } from './ar/ARScene';
import { buildProfileForTier, detectHardwareProfile, measureRefreshRate } from './engine/PerformanceEngine';
import { InteractionEngine } from './instruments/InteractionEngine';
import {
  createDefaultPianoLayout,
  createStringLayout,
  isBlackMidi,
  midiToNoteName,
  scaleKeyLayout,
} from './instruments/KeyLayout';
import { HandTracker } from './tracking/HandTracker';
import type {
  AudioEffectsConfig,
  CalibrationConfig,
  CustomKeyConfig,
  CustomStringParams,
  HardwareProfile,
  InstrumentId,
  InteractionMode,
  PerformanceTier,
  RecordingClip,
  TelemetrySnapshot,
  TrackedHand,
} from './types/studio';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const INSTRUMENTS: Array<{ id: InstrumentId; label: string }> = [
  { id: 'piano', label: 'Piano' },
  { id: 'synth', label: 'Synth' },
  { id: 'guitar', label: 'Guitar' },
  { id: 'harp', label: 'Harp' },
  { id: 'custom-string', label: 'Custom String' },
];

const DEFAULT_CALIBRATION: CalibrationConfig = {
  pinchThreshold: 0.055,
  smoothingFactor: 0.22,
  minDetectionConfidence: 0.55,
  triggerZoneY: 0.62,
  expansionEnabled: true,
  expansionSensitivity: 1.0,
  mirrorCamera: true,
};

const STORAGE_KEYS_KEY = 'airwave_custom_piano_keys_v1';

export function App() {
  // Core studio state
  const [studioStarted, setStudioStarted] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [instrument, setInstrument] = useState<InstrumentId>('piano');
  const [interactionMode, setInteractionMode] = useState<InteractionMode>('direct');
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [editMode, setEditMode] = useState(false);
  const [selectedKeyId, setSelectedKeyId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > 820 : true
  );
  const [drawerTab, setDrawerTab] = useState<'audio' | 'camera' | 'calibrate' | 'perf' | 'rec' | 'install'>('audio');
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Audio & FX state
  const [effects, setEffects] = useState<AudioEffectsConfig>(DEFAULT_EFFECTS);
  const [customString, setCustomString] = useState<CustomStringParams>(DEFAULT_CUSTOM_STRING);

  // Calibration & Layout state
  const [calibration, setCalibration] = useState<CalibrationConfig>(DEFAULT_CALIBRATION);
  const [baseKeys, setBaseKeys] = useState<CustomKeyConfig[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS_KEY);
      if (saved) return JSON.parse(saved) as CustomKeyConfig[];
    } catch {
      // ignore
    }
    return createDefaultPianoLayout(60, 14, DEFAULT_CALIBRATION.triggerZoneY);
  });
  const [expansionScale, setExpansionScale] = useState(1.0);

  // Camera state
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [resolution, setResolution] = useState<'1280x720' | '1920x1080' | '640x480'>('1280x720');

  // Performance state
  const [hwBase, setHwBase] = useState<HardwareProfile>(() => detectHardwareProfile());
  const [perfTier, setPerfTier] = useState<PerformanceTier>('auto');
  const activeProfile = useMemo(() => {
    const resolvedTier = perfTier === 'auto' ? hwBase.recommendedTier : perfTier;
    return buildProfileForTier(resolvedTier, hwBase);
  }, [hwBase, perfTier]);

  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>({
    trackingFps: 0,
    renderFps: 0,
    inferenceMs: 0,
    audioLatencyMs: 0,
    activeVoices: 0,
    handsDetected: 0,
    droppedFrames: 0,
    activeTier: hwBase.recommendedTier,
  });

  // Recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsed, setRecordElapsed] = useState(0);
  const [recordings, setRecordings] = useState<RecordingClip[]>([]);
  const [playingClipId, setPlayingClipId] = useState<string | null>(null);

  // PWA install prompt
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalledPwa, setIsInstalledPwa] = useState(false);

  // Refs for real-time loop (avoid React re-renders per frame)
  const shellRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const threeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const trackerRef = useRef<HandTracker | null>(null);
  const arSceneRef = useRef<ARScene | null>(null);
  const interactionRef = useRef<InteractionEngine>(new InteractionEngine());
  const streamRef = useRef<MediaStream | null>(null);

  // Live mutable refs read inside rAF
  const instrumentRef = useRef(instrument);
  const modeRef = useRef(interactionMode);
  const skeletonRef = useRef(showSkeleton);
  const editModeRef = useRef(editMode);
  const selectedKeyRef = useRef(selectedKeyId);
  const calibrationRef = useRef(calibration);

  const scaledKeys = useMemo(
    () => scaleKeyLayout(baseKeys, expansionScale),
    [baseKeys, expansionScale]
  );
  const keysRef = useRef(scaledKeys);
  const strings = useMemo(() => createStringLayout(instrument), [instrument]);
  const stringsRef = useRef(strings);

  useEffect(() => {
    instrumentRef.current = instrument;
    audioEngine.setInstrument(instrument);
  }, [instrument]);
  useEffect(() => {
    modeRef.current = interactionMode;
  }, [interactionMode]);
  useEffect(() => {
    skeletonRef.current = showSkeleton;
  }, [showSkeleton]);
  useEffect(() => {
    editModeRef.current = editMode;
  }, [editMode]);
  useEffect(() => {
    selectedKeyRef.current = selectedKeyId;
  }, [selectedKeyId]);
  useEffect(() => {
    calibrationRef.current = calibration;
  }, [calibration]);
  useEffect(() => {
    keysRef.current = scaledKeys;
    arSceneRef.current?.syncKeys(scaledKeys);
  }, [scaledKeys]);
  useEffect(() => {
    stringsRef.current = strings;
    arSceneRef.current?.syncStrings(strings);
  }, [strings]);

  useEffect(() => {
    audioEngine.applyEffects(effects);
  }, [effects]);

  useEffect(() => {
    audioEngine.setCustomStringParams(customString);
  }, [customString]);

  // Detect refresh rate & PWA install prompt on mount
  useEffect(() => {
    measureRefreshRate().then((hz) => {
      setHwBase((prev) => ({ ...prev, refreshRate: hz }));
    });
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalledPwa(standalone);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  // Recording timer
  useEffect(() => {
    if (!isRecording) {
      setRecordElapsed(0);
      return;
    }
    const t0 = Date.now();
    const id = window.setInterval(() => setRecordElapsed(Date.now() - t0), 100);
    return () => clearInterval(id);
  }, [isRecording]);

  const refreshCameras = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === 'videoinput');
      setCameras(videoInputs);
      if (videoInputs.length > 0 && !selectedCameraId) {
        setSelectedCameraId(videoInputs[0].deviceId);
      }
    } catch {
      // ignore
    }
  }, [selectedCameraId]);

  const startCameraStream = useCallback(
    async (camId?: string, facing?: 'user' | 'environment', res?: string) => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      const [wStr, hStr] = (res || resolution).split('x');
      const width = Number(wStr) || 1280;
      const height = Number(hStr) || 720;

      const videoConstraints: MediaTrackConstraints = camId
        ? { deviceId: { exact: camId }, width: { ideal: width }, height: { ideal: height } }
        : { facingMode: facing || facingMode, width: { ideal: width }, height: { ideal: height } };

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      await refreshCameras();
    },
    [facingMode, refreshCameras, resolution]
  );

  // Initialize Three.js ARScene + MediaPipe HandTracker + AudioEngine
  const handleStartStudio = useCallback(async () => {
    setCameraError(null);
    try {
      await audioEngine.resume();
      await startCameraStream(selectedCameraId || undefined, facingMode, resolution);

      if (!trackerRef.current) {
        trackerRef.current = new HandTracker();
      }
      await trackerRef.current.init(activeProfile.delegate, calibration.minDetectionConfidence);

      if (!arSceneRef.current && threeCanvasRef.current && overlayCanvasRef.current) {
        arSceneRef.current = new ARScene(
          threeCanvasRef.current,
          overlayCanvasRef.current,
          activeProfile.pixelRatio
        );
        arSceneRef.current.syncKeys(keysRef.current);
        arSceneRef.current.syncStrings(stringsRef.current);
        if (viewportRef.current) {
          arSceneRef.current.resize(
            viewportRef.current.clientWidth,
            viewportRef.current.clientHeight
          );
        }
      }

      setStudioStarted(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start camera or tracking engine.';
      setCameraError(msg);
    }
  }, [activeProfile.delegate, activeProfile.pixelRatio, calibration.minDetectionConfidence, facingMode, resolution, selectedCameraId, startCameraStream]);

  // Re-init tracker when performance tier changes
  useEffect(() => {
    if (!studioStarted || !trackerRef.current) return;
    arSceneRef.current?.setPixelRatio(activeProfile.pixelRatio);
    void trackerRef.current.init(activeProfile.delegate, calibration.minDetectionConfidence);
  }, [activeProfile.delegate, activeProfile.pixelRatio, calibration.minDetectionConfidence, studioStarted]);

  // ResizeObserver for AR viewport
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => {
      arSceneRef.current?.resize(vp.clientWidth, vp.clientHeight);
    });
    ro.observe(vp);
    return () => ro.disconnect();
  }, []);

  // Main real-time tracking, collision & AR render loop
  useEffect(() => {
    if (!studioStarted) return;
    let rafId = 0;
    let lastTime = performance.now();
    let lastVideoTime = -1;
    let lastHands: TrackedHand[] = [];
    let trackCount = 0;
    let renderCount = 0;
    let droppedFrames = 0;
    let telemetryTimer = performance.now();
    const waveBuf = new Uint8Array(new ArrayBuffer(128));

    const loop = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      renderCount++;

      const video = videoRef.current;
      const tracker = trackerRef.current;

      // Only run inference when a new camera frame has arrived (never queue stale frames)
      if (video && tracker && tracker.isReady() && video.readyState >= 2) {
        if (video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          lastHands = tracker.detect(video, now, calibrationRef.current);
          trackCount++;
        } else {
          droppedFrames++;
        }
      }

      const activeKeyIds = interactionRef.current.processFrame(
        lastHands,
        instrumentRef.current,
        modeRef.current,
        keysRef.current,
        stringsRef.current,
        calibrationRef.current,
        {
          onNoteOn: (midi, vel) => audioEngine.noteOn(midi, vel),
          onNoteOff: (midi) => audioEngine.noteOff(midi),
          onStringPluck: (stringId, midi, vel) => {
            audioEngine.noteOn(midi, vel);
            arSceneRef.current?.triggerStringVibration(stringId, vel);
          },
          onExpansionScale: (scale) => {
            setExpansionScale((prev) => (Math.abs(prev - scale) > 0.012 ? scale : prev));
          },
        }
      );

      arSceneRef.current?.render(
        instrumentRef.current,
        activeKeyIds,
        lastHands,
        skeletonRef.current,
        editModeRef.current,
        selectedKeyRef.current,
        dtSec
      );

      // Update waveform & telemetry every 350ms
      if (now - telemetryTimer >= 350) {
        const elapsedSec = (now - telemetryTimer) / 1000;
        setTelemetry({
          trackingFps: Math.round(trackCount / elapsedSec),
          renderFps: Math.round(renderCount / elapsedSec),
          inferenceMs: tracker?.getLastInferenceMs() ?? 0,
          audioLatencyMs: audioEngine.getLatencyMs(),
          activeVoices: audioEngine.getActiveVoiceCount(),
          handsDetected: lastHands.length,
          droppedFrames,
          activeTier: perfTier === 'auto' ? hwBase.recommendedTier : perfTier,
        });
        trackCount = 0;
        renderCount = 0;
        droppedFrames = 0;
        telemetryTimer = now;

        const wCanvas = waveformCanvasRef.current;
        if (wCanvas) {
          const wCtx = wCanvas.getContext('2d');
          if (wCtx) {
            audioEngine.getWaveformData(waveBuf);
            wCtx.clearRect(0, 0, wCanvas.width, wCanvas.height);
            wCtx.strokeStyle = '#22d3ee';
            wCtx.lineWidth = 1.6;
            wCtx.beginPath();
            const slice = wCanvas.width / waveBuf.length;
            for (let i = 0; i < waveBuf.length; i++) {
              const v = waveBuf[i] / 128.0;
              const y = (v * wCanvas.height) / 2;
              if (i === 0) wCtx.moveTo(0, y);
              else wCtx.lineTo(i * slice, y);
            }
            wCtx.stroke();
          }
        }
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      interactionRef.current.reset({
        onNoteOn: () => {},
        onNoteOff: (midi) => audioEngine.noteOff(midi),
        onStringPluck: () => {},
      });
    };
  }, [hwBase.recommendedTier, perfTier, studioStarted]);

  // Toggle Recording
  const handleToggleRecord = useCallback(async () => {
    await audioEngine.resume();
    if (!isRecording) {
      audioEngine.startRecording();
      setIsRecording(true);
    } else {
      const clip = await audioEngine.stopRecording();
      setIsRecording(false);
      setRecordings((prev) => [clip, ...prev]);
      setDrawerOpen(true);
      setDrawerTab('rec');
    }
  }, [isRecording]);

  // Toggle Fullscreen
  const handleToggleFullscreen = useCallback(async () => {
    if (!document.fullscreenElement) {
      await shellRef.current?.requestFullscreen?.();
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen?.();
      setIsFullscreen(false);
    }
  }, []);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setEffects((prev) => ({ ...prev, sustain: !prev.sustain }));
      } else if (e.key === 'r' || e.key === 'R') {
        void handleToggleRecord();
      } else if (e.key === 's' || e.key === 'S') {
        setShowSkeleton((v) => !v);
      } else if (e.key === 'e' || e.key === 'E') {
        setEditMode((v) => !v);
      } else if (e.key === 'm' || e.key === 'M') {
        setCalibration((c) => ({ ...c, mirrorCamera: !c.mirrorCamera }));
      } else if (e.key === 'f' || e.key === 'F') {
        void handleToggleFullscreen();
      } else if (['1', '2', '3', '4', '5'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (INSTRUMENTS[idx]) setInstrument(INSTRUMENTS[idx].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleFullscreen, handleToggleRecord]);

  // Custom Key Pointer/Touch Editing
  const dragStateRef = useRef<{ keyId: string; offsetX: number; offsetY: number } | null>(null);

  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!editMode || !overlayCanvasRef.current) return;
    const rect = overlayCanvasRef.current.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const hit =
      baseKeys.find((k) => k.isBlack && nx >= k.x && nx <= k.x + k.width && ny >= k.y && ny <= k.y + k.height) ||
      baseKeys.find((k) => !k.isBlack && nx >= k.x && nx <= k.x + k.width && ny >= k.y && ny <= k.y + k.height);
    if (hit) {
      setSelectedKeyId(hit.id);
      dragStateRef.current = { keyId: hit.id, offsetX: nx - hit.x, offsetY: ny - hit.y };
      e.currentTarget.setPointerCapture(e.pointerId);
    } else {
      setSelectedKeyId(null);
    }
  };

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!editMode || !dragStateRef.current || !overlayCanvasRef.current) return;
    const rect = overlayCanvasRef.current.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const { keyId, offsetX, offsetY } = dragStateRef.current;
    setBaseKeys((prev) =>
      prev.map((k) =>
        k.id === keyId
          ? {
              ...k,
              x: Math.max(0, Math.min(1 - k.width, nx - offsetX)),
              y: Math.max(0.05, Math.min(0.95 - k.height, ny - offsetY)),
            }
          : k
      )
    );
  };

  const handleOverlayPointerUp = () => {
    if (dragStateRef.current) {
      dragStateRef.current = null;
      try {
        localStorage.setItem(STORAGE_KEYS_KEY, JSON.stringify(baseKeys));
      } catch {
        // ignore
      }
    }
  };

  const selectedKey = useMemo(
    () => baseKeys.find((k) => k.id === selectedKeyId) || null,
    [baseKeys, selectedKeyId]
  );

  const handleFlipCamera = async () => {
    const next = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(next);
    setSelectedCameraId('');
    setCalibration((c) => ({ ...c, mirrorCamera: next === 'user' }));
    if (studioStarted) {
      await startCameraStream(undefined, next, resolution);
    }
  };

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  const handlePlayClip = (clip: RecordingClip) => {
    if (playingClipId === clip.id) {
      audioEngine.stopEventPlayback();
      setPlayingClipId(null);
      return;
    }
    setPlayingClipId(clip.id);
    if (clip.events.length > 0) {
      audioEngine.playEvents(clip.events, () => setPlayingClipId(null));
    } else if (clip.audioUrl) {
      const audio = new Audio(clip.audioUrl);
      audio.onended = () => setPlayingClipId(null);
      void audio.play();
    } else {
      setPlayingClipId(null);
    }
  };

  return (
    <div ref={shellRef} className="studio-shell">
      {/* Top Transport Bar */}
      <header className="transport-bar">
        <div className="brand-group">
          <h1 className="brand-title">AIRWAVE</h1>
          <div className="telemetry-pill" title="Real-time Engine Telemetry">
            <span className="telemetry-dot" />
            <span>{telemetry.trackingFps} FPS</span>
            <span>|</span>
            <span>{telemetry.inferenceMs}ms CV</span>
            <span>|</span>
            <span>{telemetry.audioLatencyMs}ms Audio</span>
            <span>|</span>
            <span>{telemetry.handsDetected} Hands</span>
          </div>
        </div>

        <nav className="instrument-strip" aria-label="Instruments">
          {INSTRUMENTS.map((inst) => (
            <button
              key={inst.id}
              id={`inst-${inst.id}`}
              className={`studio-btn ${instrument === inst.id ? 'active' : ''}`}
              onClick={() => setInstrument(inst.id)}
            >
              <Music size={14} />
              {inst.label}
            </button>
          ))}
        </nav>

        <div className="action-strip">
          <button
            id="btn-interaction-mode"
            className={`studio-btn ${interactionMode === 'pinch' ? 'amber' : 'active'}`}
            onClick={() => setInteractionMode((m) => (m === 'direct' ? 'pinch' : 'direct'))}
            title="Switch between Direct Fingertip and Pinch interaction"
          >
            {interactionMode === 'direct' ? 'Direct Touch' : 'Pinch Mode'}
          </button>

          <button
            id="btn-skeleton"
            className={`studio-btn ${showSkeleton ? 'active' : ''}`}
            onClick={() => setShowSkeleton((v) => !v)}
            title="Toggle Hand Skeleton (S)"
          >
            {showSkeleton ? <Eye size={14} /> : <EyeOff size={14} />}
            Skeleton
          </button>

          <button
            id="btn-sustain"
            className={`studio-btn ${effects.sustain ? 'active' : ''}`}
            onClick={() => setEffects((e) => ({ ...e, sustain: !e.sustain }))}
            title="Sustain Pedal (Space)"
          >
            Sustain
          </button>

          <button
            id="btn-edit-keys"
            className={`studio-btn ${editMode ? 'amber' : ''}`}
            onClick={() => setEditMode((v) => !v)}
            title="Custom Key Placement (E)"
          >
            <Edit3 size={14} />
            Edit Keys
          </button>

          <button
            id="btn-record"
            className={`studio-btn ${isRecording ? 'recording' : ''}`}
            onClick={() => void handleToggleRecord()}
            title="Record Performance (R)"
          >
            {isRecording ? <Square size={14} /> : <Mic size={14} />}
            {isRecording ? `${(recordElapsed / 1000).toFixed(1)}s` : 'Record'}
          </button>

          <button
            id="btn-flip-camera"
            className="studio-btn"
            onClick={() => void handleFlipCamera()}
            title="Switch Front / Rear Camera"
          >
            <FlipHorizontal2 size={14} />
          </button>

          <button
            id="btn-fullscreen"
            className="studio-btn"
            onClick={() => void handleToggleFullscreen()}
            title="Toggle Fullscreen (F)"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          <button
            id="btn-drawer-toggle"
            className={`studio-btn ${drawerOpen ? 'active' : ''}`}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <Sliders size={14} />
            Studio
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="workspace-body">
        <div ref={viewportRef} className="ar-viewport">
          <video
            ref={videoRef}
            className={`ar-video ${calibration.mirrorCamera ? 'mirrored' : ''}`}
            playsInline
            muted
          />
          <canvas ref={threeCanvasRef} className="ar-canvas passthrough" />
          <canvas
            ref={overlayCanvasRef}
            className={`ar-canvas ${editMode ? '' : 'passthrough'}`}
            onPointerDown={handleOverlayPointerDown}
            onPointerMove={handleOverlayPointerMove}
            onPointerUp={handleOverlayPointerUp}
          />

          {!studioStarted && (
            <div className="ar-start-overlay">
              <div className="ar-start-card">
                <h2 style={{ margin: '0 0 8px', fontSize: 22, color: '#22d3ee' }}>
                  AIRWAVE AR Studio
                </h2>
                <p style={{ margin: '0 0 16px', fontSize: 13, color: '#94a3b8', lineHeight: 1.55 }}>
                  Local, zero-cloud AR musical instrument studio. Play polyphonic Piano, Synth,
                  Guitar, Harp, and Custom Strings using real-time 21-landmark two-hand tracking.
                </p>
                {cameraError && (
                  <p style={{ color: '#fb7185', fontSize: 12, marginBottom: 12 }}>
                    Camera Error: {cameraError}
                  </p>
                )}
                <button id="btn-start-studio" className="primary-cta" onClick={() => void handleStartStudio()}>
                  <Camera size={18} />
                  Enable Camera & Audio Engine
                </button>
                <p style={{ margin: '12px 0 0', fontSize: 11, color: '#64748b' }}>
                  Detected Hardware: {hwBase.platform} ({hwBase.cpuCores} cores, {hwBase.recommendedTier.toUpperCase()} tier)
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Responsive Studio Drawer */}
        {studioStarted && drawerOpen && (
          <aside className="studio-drawer" aria-label="Studio Controls">
            <div className="drawer-tabs">
              {(
                [
                  ['audio', 'Audio & FX'],
                  ['camera', 'Camera'],
                  ['calibrate', 'Calibrate'],
                  ['perf', 'Perf'],
                  ['rec', `Takes (${recordings.length})`],
                  ['install', 'Install'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  id={`tab-${id}`}
                  className={`drawer-tab ${drawerTab === id ? 'active' : ''}`}
                  onClick={() => setDrawerTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="drawer-content">
              {drawerTab === 'audio' && (
                <>
                  <div className="control-group">
                    <h3>Master & Output</h3>
                    <canvas ref={waveformCanvasRef} width={300} height={44} className="waveform-canvas" />
                    <div className="slider-row">
                      <div className="slider-label">
                        <span><Volume2 size={12} style={{ verticalAlign: 'middle' }} /> Volume</span>
                        <span>{Math.round(effects.masterVolume * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={effects.masterVolume}
                        onChange={(e) => setEffects({ ...effects, masterVolume: Number(e.target.value) })}
                      />
                    </div>
                  </div>

                  <div className="control-group">
                    <h3>Studio Effects</h3>
                    {(
                      [
                        ['Reverb', 'reverbMix', 0, 1, 0.01],
                        ['Chorus', 'chorusMix', 0, 1, 0.01],
                        ['Delay Mix', 'delayMix', 0, 1, 0.01],
                        ['Delay Time', 'delayTime', 0.08, 0.65, 0.01],
                      ] as const
                    ).map(([label, key, min, max, step]) => (
                      <div key={key} className="slider-row">
                        <div className="slider-label">
                          <span>{label}</span>
                          <span>
                            {key === 'delayTime'
                              ? `${Math.round(effects[key] * 1000)}ms`
                              : `${Math.round(effects[key] * 100)}%`}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={min}
                          max={max}
                          step={step}
                          value={effects[key]}
                          onChange={(e) => setEffects({ ...effects, [key]: Number(e.target.value) })}
                        />
                      </div>
                    ))}
                  </div>

                  <div className="control-group">
                    <h3>3-Band Equalizer</h3>
                    {(
                      [
                        ['Low (220Hz)', 'eqLow'],
                        ['Mid (1.2kHz)', 'eqMid'],
                        ['High (4.8kHz)', 'eqHigh'],
                      ] as const
                    ).map(([label, key]) => (
                      <div key={key} className="slider-row">
                        <div className="slider-label">
                          <span>{label}</span>
                          <span>{effects[key] > 0 ? `+${effects[key]}` : effects[key]} dB</span>
                        </div>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={effects[key]}
                          onChange={(e) => setEffects({ ...effects, [key]: Number(e.target.value) })}
                        />
                      </div>
                    ))}
                  </div>

                  {instrument === 'custom-string' && (
                    <div className="control-group">
                      <h3>Custom String DSP</h3>
                      {(
                        [
                          ['Brightness', 'brightness', 0, 1, 0.01],
                          ['Damping', 'damping', 0, 1, 0.01],
                          ['Attack', 'attack', 0.005, 0.2, 0.005],
                          ['Harmonics', 'harmonics', 0, 1, 0.01],
                        ] as const
                      ).map(([label, key, min, max, step]) => (
                        <div key={key} className="slider-row">
                          <div className="slider-label">
                            <span>{label}</span>
                            <span>{customString[key].toFixed(2)}</span>
                          </div>
                          <input
                            type="range"
                            min={min}
                            max={max}
                            step={step}
                            value={customString[key]}
                            onChange={(e) =>
                              setCustomString({ ...customString, [key]: Number(e.target.value) })
                            }
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {editMode && selectedKey && (
                    <div className="control-group">
                      <h3>Selected Key: {selectedKey.label}</h3>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          className="studio-btn"
                          onClick={() =>
                            setBaseKeys((prev) =>
                              prev.map((k) =>
                                k.id === selectedKey.id
                                  ? {
                                      ...k,
                                      midi: k.midi - 1,
                                      label: midiToNoteName(k.midi - 1),
                                      isBlack: isBlackMidi(k.midi - 1),
                                    }
                                  : k
                              )
                            )
                          }
                        >
                          Pitch -1
                        </button>
                        <button
                          className="studio-btn"
                          onClick={() =>
                            setBaseKeys((prev) =>
                              prev.map((k) =>
                                k.id === selectedKey.id
                                  ? {
                                      ...k,
                                      midi: k.midi + 1,
                                      label: midiToNoteName(k.midi + 1),
                                      isBlack: isBlackMidi(k.midi + 1),
                                    }
                                  : k
                              )
                            )
                          }
                        >
                          Pitch +1
                        </button>
                        <button
                          className="studio-btn"
                          onClick={() => {
                            const reset = createDefaultPianoLayout(60, 14, calibration.triggerZoneY);
                            setBaseKeys(reset);
                            localStorage.removeItem(STORAGE_KEYS_KEY);
                          }}
                        >
                          Reset All
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {drawerTab === 'camera' && (
                <>
                  <div className="control-group">
                    <h3>Camera Source</h3>
                    <select
                      className="studio-select"
                      value={selectedCameraId}
                      onChange={(e) => {
                        setSelectedCameraId(e.target.value);
                        if (studioStarted) void startCameraStream(e.target.value, facingMode, resolution);
                      }}
                    >
                      {cameras.length === 0 && <option value="">Default Camera</option>}
                      {cameras.map((cam, idx) => (
                        <option key={cam.deviceId || idx} value={cam.deviceId}>
                          {cam.label || `Camera ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                    <button className="studio-btn" onClick={() => void handleFlipCamera()}>
                      <FlipHorizontal2 size={14} />
                      Flip Front / Rear ({facingMode})
                    </button>
                  </div>

                  <div className="control-group">
                    <h3>Resolution & Mirror</h3>
                    <select
                      className="studio-select"
                      value={resolution}
                      onChange={(e) => {
                        const res = e.target.value as typeof resolution;
                        setResolution(res);
                        if (studioStarted) void startCameraStream(selectedCameraId || undefined, facingMode, res);
                      }}
                    >
                      <option value="1920x1080">1920 x 1080 (Full HD)</option>
                      <option value="1280x720">1280 x 720 (HD Optimal)</option>
                      <option value="640x480">640 x 480 (Low Latency)</option>
                    </select>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={calibration.mirrorCamera}
                        onChange={(e) =>
                          setCalibration({ ...calibration, mirrorCamera: e.target.checked })
                        }
                      />
                      Mirror Camera Feed (Selfie View)
                    </label>
                  </div>
                </>
              )}

              {drawerTab === 'calibrate' && (
                <>
                  <div className="control-group">
                    <h3>Tracking & Gesture Calibration</h3>
                    <div className="slider-row">
                      <div className="slider-label">
                        <span>Pinch Threshold</span>
                        <span>{calibration.pinchThreshold.toFixed(3)}</span>
                      </div>
                      <input
                        type="range"
                        min={0.025}
                        max={0.11}
                        step={0.005}
                        value={calibration.pinchThreshold}
                        onChange={(e) =>
                          setCalibration({ ...calibration, pinchThreshold: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="slider-row">
                      <div className="slider-label">
                        <span>Smoothing (Lower = Faster)</span>
                        <span>{Math.round(calibration.smoothingFactor * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={0.75}
                        step={0.05}
                        value={calibration.smoothingFactor}
                        onChange={(e) =>
                          setCalibration({ ...calibration, smoothingFactor: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="slider-row">
                      <div className="slider-label">
                        <span>Key Vertical Zone</span>
                        <span>{Math.round(calibration.triggerZoneY * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.25}
                        max={0.75}
                        step={0.02}
                        value={calibration.triggerZoneY}
                        onChange={(e) => {
                          const y = Number(e.target.value);
                          setCalibration({ ...calibration, triggerZoneY: y });
                          setBaseKeys(createDefaultPianoLayout(60, 14, y));
                        }}
                      />
                    </div>
                  </div>

                  <div className="control-group">
                    <h3>Two-Hand Expansion Gesture</h3>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={calibration.expansionEnabled}
                        onChange={(e) =>
                          setCalibration({ ...calibration, expansionEnabled: e.target.checked })
                        }
                      />
                      Enable Two-Hand Scale Expansion ({Math.round(expansionScale * 100)}%)
                    </label>
                    <div className="slider-row">
                      <div className="slider-label">
                        <span>Expansion Sensitivity</span>
                        <span>{calibration.expansionSensitivity.toFixed(1)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={2.0}
                        step={0.1}
                        value={calibration.expansionSensitivity}
                        onChange={(e) =>
                          setCalibration({
                            ...calibration,
                            expansionSensitivity: Number(e.target.value),
                          })
                        }
                      />
                    </div>
                  </div>
                </>
              )}

              {drawerTab === 'perf' && (
                <>
                  <div className="control-group">
                    <h3>Performance Tier</h3>
                    <select
                      className="studio-select"
                      value={perfTier}
                      onChange={(e) => setPerfTier(e.target.value as PerformanceTier)}
                    >
                      <option value="auto">Auto ({hwBase.recommendedTier.toUpperCase()})</option>
                      <option value="ultra">Ultra (Desktop GPU / 60 FPS)</option>
                      <option value="balanced">Balanced (45 FPS)</option>
                      <option value="mobile">Mobile Optimized (30 FPS)</option>
                    </select>
                  </div>

                  <div className="control-group">
                    <h3>Live Telemetry & Hardware</h3>
                    <div className="stat-grid">
                      <div className="stat-box">
                        <div className="label">CV Tracking</div>
                        <div className="val">{telemetry.trackingFps} FPS ({telemetry.inferenceMs}ms)</div>
                      </div>
                      <div className="stat-box">
                        <div className="label">AudioWorklet</div>
                        <div className="val">{telemetry.audioLatencyMs} ms</div>
                      </div>
                      <div className="stat-box">
                        <div className="label">CPU / RAM</div>
                        <div className="val">{hwBase.cpuCores} Cores / {hwBase.memoryGb ?? '?'} GB</div>
                      </div>
                      <div className="stat-box">
                        <div className="label">Delegate / Hz</div>
                        <div className="val">{activeProfile.delegate} / {hwBase.refreshRate}Hz</div>
                      </div>
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8', wordBreak: 'break-word' }}>
                      GPU: {hwBase.gpuRenderer}
                    </div>
                  </div>
                </>
              )}

              {drawerTab === 'rec' && (
                <div className="control-group">
                  <h3>Recorded Takes</h3>
                  {recordings.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#94a3b8' }}>
                      Press Record (or R on desktop) to capture your live performance.
                    </p>
                  ) : (
                    recordings.map((clip) => (
                      <div
                        key={clip.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '8px',
                          borderRadius: 8,
                          background: 'rgba(9, 13, 20, 0.7)',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 600 }}>{clip.name}</div>
                          <div style={{ fontSize: 11, color: '#94a3b8' }}>
                            {(clip.durationMs / 1000).toFixed(1)}s · {clip.events.length} events
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button className="studio-btn" onClick={() => handlePlayClip(clip)}>
                            {playingClipId === clip.id ? <Square size={12} /> : <Play size={12} />}
                          </button>
                          {clip.audioUrl && (
                            <a
                              className="studio-btn"
                              href={clip.audioUrl}
                              download={`${clip.name.replace(/\s+/g, '_')}.webm`}
                            >
                              <Download size={12} />
                            </a>
                          )}
                          <button
                            className="studio-btn"
                            onClick={() => setRecordings((r) => r.filter((x) => x.id !== clip.id))}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {drawerTab === 'install' && (
                <>
                  <div className="control-group">
                    <h3>Install AIRWAVE App</h3>
                    {isInstalledPwa ? (
                      <p style={{ margin: 0, fontSize: 12, color: '#34d399' }}>
                        AIRWAVE is running as an installed standalone app.
                      </p>
                    ) : installPrompt ? (
                      <button className="primary-cta" onClick={() => void handleInstallPwa()}>
                        Install AIRWAVE Now
                      </button>
                    ) : (
                      <p style={{ margin: 0, fontSize: 12, color: '#94a3b8' }}>
                        Use your browser menu to install AIRWAVE as a standalone desktop or mobile app.
                      </p>
                    )}
                  </div>
                  <div className="control-group">
                    <h3>Ubuntu Desktop Guide</h3>
                    <p style={{ margin: 0, fontSize: 12, color: '#cbd5e1', lineHeight: 1.5 }}>
                      Open AIRWAVE in Chrome, Chromium, or Edge on Ubuntu, then click the Install
                      icon in the address bar (or Menu &rarr; Save and Share &rarr; Install AIRWAVE).
                      It launches as a full-screen Ubuntu desktop app with offline support.
                    </p>
                  </div>
                  <div className="control-group">
                    <h3>Android Mobile Guide</h3>
                    <p style={{ margin: 0, fontSize: 12, color: '#cbd5e1', lineHeight: 1.5 }}>
                      Open AIRWAVE in Chrome on Android, tap the 3-dot menu, and select{' '}
                      <strong>Install app</strong> or <strong>Add to Home screen</strong>. Launch
                      from your home screen for full-screen portrait or landscape studio mode.
                    </p>
                  </div>
                </>
              )}
            </div>
          </aside>
        )}
      </main>
    </div>
  );
}

export default App;
