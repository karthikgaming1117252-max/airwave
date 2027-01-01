# AIRWAVE — Universal Cross-Platform AR Musical Instrument Studio

AIRWAVE is an installable, offline-capable Progressive Web App (PWA) that turns any Ubuntu Linux desktop/laptop or Android smartphone into a low-latency, local-first AR musical instrument studio.

## Key Capabilities

- **Zero-Cloud Local Processing**: All computer vision (`@mediapipe/tasks-vision` HandLandmarker) and audio synthesis (`AudioWorklet` + Web Audio DSP) run 100% locally on your device.
- **21-Landmark Two-Hand Tracking**: Real-time independent tracking for both hands with synchronized joint dots, bone connections, fingertip highlights, and pinch detection.
- **5 Built-In Instruments**:
  - **Piano**: Multi-partial harmonic synthesis + hammer transient.
  - **Synth**: Dual-detuned saw/sub oscillators with envelope-modulated resonant lowpass filter.
  - **Guitar**: Karplus-Strong plucked waveguide string synthesis.
  - **Harp**: Bright harmonic plucked strings with long decay.
  - **Custom String**: User-tunable brightness, damping, attack, and harmonic shimmer.
- **Real-Time Musical Interaction**:
  - Direct fingertip-to-key collision (all 10 fingers, chords, fast melodies, repeated notes).
  - Pinch-to-play mode.
  - Virtual string plucking with damped 3D string vibration.
  - Two-hand expansion gesture to dynamically scale the keyboard span.
  - Custom key placement & pitch editor (mouse on Ubuntu, touch on Android).
- **Studio Effects & Recording**:
  - Sustain pedal, procedural Convolution Reverb, Stereo Chorus, Feedback Delay, 3-Band EQ, Master Volume, and live waveform meter.
  - Record & playback live takes (WebM/Opus audio + structured note events) with one-click download.
- **Adaptive Performance Engine**:
  - Automatically detects CPU cores, device memory, WebGL2/WebGPU, and display refresh rate to select `Ultra`, `Balanced`, or `Mobile` processing tiers without removing any features.

## Project Structure

```
airwave/
├── public/
│   ├── audio/airwave-worklet.js        # Real-time polyphonic AudioWorklet DSP
│   ├── icons/                          # PWA icons (180, 192, 512)
│   └── mediapipe/
│       ├── models/hand_landmarker.task # Local HandLandmarker model
│       └── wasm/                       # Local MediaPipe Vision WASM runtime
├── src/
│   ├── ar/ARScene.ts                   # Three.js 3D AR keys/strings + skeleton overlay
│   ├── audio/AudioEngine.ts            # Web Audio effects chain & Recorder
│   ├── engine/PerformanceEngine.ts     # Adaptive hardware tiering
│   ├── instruments/
│   │   ├── InteractionEngine.ts        # Finger-key collision, pinch, string pluck, expansion
│   │   └── KeyLayout.ts                # Piano/String layouts & MIDI helpers
│   ├── tracking/HandTracker.ts         # MediaPipe HandLandmarker wrapper
│   ├── types/studio.ts                 # Shared TypeScript interfaces
│   ├── App.tsx                         # Cross-platform responsive Studio UI
│   └── index.css                       # Adaptive Ubuntu/Android styling
├── docs/
│   ├── UBUNTU_INSTALL.md               # Ubuntu Desktop installation guide
│   └── ANDROID_USAGE.md                # Android Smartphone installation & usage guide
└── vite.config.ts                      # Vite + VitePWA offline precache config
```

## Development & Build

```bash
npm install
npm run dev      # Start local dev server
npm run build    # Type-check and build production PWA in dist/
npm run preview  # Serve production build locally
```
