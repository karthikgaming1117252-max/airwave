import type {
  AudioEffectsConfig,
  CustomStringParams,
  InstrumentId,
  NoteEvent,
  RecordingClip,
} from '../types/studio';

export const DEFAULT_EFFECTS: AudioEffectsConfig = {
  masterVolume: 0.85,
  sustain: false,
  reverbMix: 0.24,
  chorusMix: 0.12,
  delayMix: 0.14,
  delayTime: 0.28,
  eqLow: 1.5,
  eqMid: 0,
  eqHigh: 2.0,
};

export const DEFAULT_CUSTOM_STRING: CustomStringParams = {
  brightness: 0.68,
  damping: 0.42,
  attack: 0.015,
  harmonics: 0.45,
  detune: 0.15,
};

function createReverbImpulse(ctx: AudioContext, duration = 2.1, decay = 2.6): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * duration);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return impulse;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletReady = false;
  private initPromise: Promise<void> | null = null;

  // Effects nodes
  private eqLow!: BiquadFilterNode;
  private eqMid!: BiquadFilterNode;
  private eqHigh!: BiquadFilterNode;

  private dryGain!: GainNode;
  private reverbConvolver!: ConvolverNode;
  private reverbWet!: GainNode;

  private delayNode!: DelayNode;
  private delayFeedback!: GainNode;
  private delayWet!: GainNode;

  private chorusDelay!: DelayNode;
  private chorusLfo!: OscillatorNode;
  private chorusDepth!: GainNode;
  private chorusWet!: GainNode;

  private compressor!: DynamicsCompressorNode;
  private masterGain!: GainNode;
  private analyser!: AnalyserNode;
  private recordDest!: MediaStreamAudioDestinationNode;

  // Active note tracking & recording
  private activeNotes = new Set<number>();
  private currentInstrument: InstrumentId = 'piano';
  private customString: CustomStringParams = { ...DEFAULT_CUSTOM_STRING };
  private effects: AudioEffectsConfig = { ...DEFAULT_EFFECTS };

  // Recording state
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private isRecording = false;
  private recordStartTime = 0;
  private recordedEvents: NoteEvent[] = [];
  private playbackTimers: number[] = [];

  public async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._initInternal();
    return this.initPromise;
  }

  private async _initInternal(): Promise<void> {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: 'interactive' });

    // Create EQ
    this.eqLow = this.ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';
    this.eqLow.frequency.value = 220;

    this.eqMid = this.ctx.createBiquadFilter();
    this.eqMid.type = 'peaking';
    this.eqMid.frequency.value = 1200;
    this.eqMid.Q.value = 1.0;

    this.eqHigh = this.ctx.createBiquadFilter();
    this.eqHigh.type = 'highshelf';
    this.eqHigh.frequency.value = 4800;

    // Dry bus
    this.dryGain = this.ctx.createGain();
    this.dryGain.gain.value = 1.0;

    // Reverb
    this.reverbConvolver = this.ctx.createConvolver();
    this.reverbConvolver.buffer = createReverbImpulse(this.ctx);
    this.reverbWet = this.ctx.createGain();

    // Delay
    this.delayNode = this.ctx.createDelay(1.5);
    this.delayFeedback = this.ctx.createGain();
    this.delayFeedback.gain.value = 0.36;
    this.delayWet = this.ctx.createGain();
    this.delayNode.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayNode.connect(this.delayWet);

    // Chorus
    this.chorusDelay = this.ctx.createDelay(0.1);
    this.chorusDelay.delayTime.value = 0.018;
    this.chorusLfo = this.ctx.createOscillator();
    this.chorusLfo.type = 'sine';
    this.chorusLfo.frequency.value = 1.4;
    this.chorusDepth = this.ctx.createGain();
    this.chorusDepth.gain.value = 0.004;
    this.chorusWet = this.ctx.createGain();
    this.chorusLfo.connect(this.chorusDepth);
    this.chorusDepth.connect(this.chorusDelay.delayTime);
    this.chorusDelay.connect(this.chorusWet);
    this.chorusLfo.start();

    // Mastering
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -10;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.15;

    this.masterGain = this.ctx.createGain();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.recordDest = this.ctx.createMediaStreamDestination();

    // Wire EQ -> FX buses -> Compressor -> Master -> Destination + RecordDest
    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);

    this.eqHigh.connect(this.dryGain);
    this.eqHigh.connect(this.reverbConvolver);
    this.reverbConvolver.connect(this.reverbWet);
    this.eqHigh.connect(this.delayNode);
    this.eqHigh.connect(this.chorusDelay);

    this.dryGain.connect(this.compressor);
    this.reverbWet.connect(this.compressor);
    this.delayWet.connect(this.compressor);
    this.chorusWet.connect(this.compressor);

    this.compressor.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.masterGain.connect(this.ctx.destination);
    this.masterGain.connect(this.recordDest);

    this.applyEffects(this.effects);

    // Load AudioWorklet
    try {
      await this.ctx.audioWorklet.addModule('/audio/airwave-worklet.js');
      this.workletNode = new AudioWorkletNode(this.ctx, 'airwave-synth-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      this.workletNode.connect(this.eqLow);
      this.workletReady = true;
    } catch (err) {
      console.warn('AudioWorklet failed to load, using Web Audio fallback:', err);
      this.workletReady = false;
    }
  }

  public async resume(): Promise<void> {
    if (!this.ctx) {
      await this.init();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  public setInstrument(instrument: InstrumentId): void {
    this.currentInstrument = instrument;
  }

  public setCustomStringParams(params: CustomStringParams): void {
    this.customString = { ...params };
  }

  public applyEffects(cfg: AudioEffectsConfig): void {
    this.effects = { ...cfg };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(cfg.masterVolume, now, 0.015);
    this.reverbWet.gain.setTargetAtTime(cfg.reverbMix * 0.85, now, 0.02);
    this.delayWet.gain.setTargetAtTime(cfg.delayMix * 0.75, now, 0.02);
    this.delayNode.delayTime.setTargetAtTime(cfg.delayTime, now, 0.02);
    this.chorusWet.gain.setTargetAtTime(cfg.chorusMix * 0.7, now, 0.02);
    this.eqLow.gain.setTargetAtTime(cfg.eqLow, now, 0.02);
    this.eqMid.gain.setTargetAtTime(cfg.eqMid, now, 0.02);
    this.eqHigh.gain.setTargetAtTime(cfg.eqHigh, now, 0.02);

    if (this.workletReady && this.workletNode) {
      this.workletNode.port.postMessage({ type: 'sustain', enabled: cfg.sustain });
    }
  }

  public noteOn(midi: number, velocity = 0.85, instrumentOverride?: InstrumentId): void {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const inst = instrumentOverride || this.currentInstrument;
    this.activeNotes.add(midi);

    if (this.isRecording) {
      this.recordedEvents.push({
        timestampMs: performance.now() - this.recordStartTime,
        type: 'on',
        midi,
        velocity,
        instrument: inst,
      });
    }

    if (this.workletReady && this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'noteOn',
        midi,
        velocity,
        instrument: inst,
        custom: inst === 'custom-string' ? this.customString : undefined,
      });
    } else {
      this.fallbackNoteOn(midi, velocity);
    }
  }

  public noteOff(midi: number): void {
    if (!this.ctx) return;
    this.activeNotes.delete(midi);

    if (this.isRecording) {
      this.recordedEvents.push({
        timestampMs: performance.now() - this.recordStartTime,
        type: 'off',
        midi,
        velocity: 0,
        instrument: this.currentInstrument,
      });
    }

    if (this.workletReady && this.workletNode) {
      this.workletNode.port.postMessage({ type: 'noteOff', midi });
    }
  }

  public allNotesOff(): void {
    this.activeNotes.clear();
    if (this.workletReady && this.workletNode) {
      this.workletNode.port.postMessage({ type: 'allNotesOff' });
    }
  }

  private fallbackNoteOn(midi: number, velocity: number): void {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = this.currentInstrument === 'synth' ? 'sawtooth' : 'triangle';
    osc.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    const now = this.ctx.currentTime;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.35 * velocity, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.1);
    osc.connect(gain);
    gain.connect(this.eqLow);
    osc.start(now);
    osc.stop(now + 1.15);
  }

  public startRecording(): void {
    if (!this.ctx || this.isRecording) return;
    this.recordedChunks = [];
    this.recordedEvents = [];
    this.recordStartTime = performance.now();
    this.isRecording = true;

    const mimeCandidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4',
    ];
    const mimeType = mimeCandidates.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) || '';
    try {
      this.mediaRecorder = mimeType
        ? new MediaRecorder(this.recordDest.stream, { mimeType })
        : new MediaRecorder(this.recordDest.stream);
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.recordedChunks.push(e.data);
        }
      };
      this.mediaRecorder.start(250);
    } catch (err) {
      console.warn('MediaRecorder unavailable, recording note events only:', err);
      this.mediaRecorder = null;
    }
  }

  public stopRecording(): Promise<RecordingClip> {
    return new Promise((resolve) => {
      if (!this.isRecording) {
        resolve({
          id: crypto.randomUUID(),
          name: 'Empty Take',
          createdAt: Date.now(),
          durationMs: 0,
          audioUrl: '',
          mimeType: 'audio/webm',
          events: [],
        });
        return;
      }
      this.isRecording = false;
      const durationMs = Math.max(200, performance.now() - this.recordStartTime);
      const events = [...this.recordedEvents];

      const finalize = (blob?: Blob, mime = 'audio/webm') => {
        const audioUrl = blob && blob.size > 0 ? URL.createObjectURL(blob) : '';
        resolve({
          id: `rec-${Date.now()}`,
          name: `Take ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
          createdAt: Date.now(),
          durationMs,
          audioUrl,
          mimeType: mime,
          events,
        });
      };

      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        const mime = this.mediaRecorder.mimeType || 'audio/webm';
        this.mediaRecorder.onstop = () => {
          const blob = new Blob(this.recordedChunks, { type: mime });
          finalize(blob, mime);
        };
        this.mediaRecorder.stop();
      } else {
        finalize();
      }
    });
  }

  public playEvents(events: NoteEvent[], onFinished?: () => void): void {
    this.stopEventPlayback();
    if (events.length === 0) {
      onFinished?.();
      return;
    }
    let maxDelay = 0;
    for (const ev of events) {
      if (ev.timestampMs > maxDelay) maxDelay = ev.timestampMs;
      const id = window.setTimeout(() => {
        if (ev.type === 'on') {
          this.noteOn(ev.midi, ev.velocity, ev.instrument);
        } else {
          this.noteOff(ev.midi);
        }
      }, ev.timestampMs);
      this.playbackTimers.push(id);
    }
    const endTimer = window.setTimeout(() => {
      this.allNotesOff();
      onFinished?.();
    }, maxDelay + 400);
    this.playbackTimers.push(endTimer);
  }

  public stopEventPlayback(): void {
    for (const id of this.playbackTimers) {
      clearTimeout(id);
    }
    this.playbackTimers = [];
    this.allNotesOff();
  }

  public getLatencyMs(): number {
    if (!this.ctx) return 0;
    const base = (this.ctx.baseLatency ?? 0.01) * 1000;
    const out = (this.ctx.outputLatency ?? 0.01) * 1000;
    return Math.round((base + out) * 10) / 10;
  }

  public getActiveVoiceCount(): number {
    return this.activeNotes.size;
  }

  public getWaveformData(target: Uint8Array<ArrayBuffer>): void {
    if (!this.analyser) return;
    this.analyser.getByteTimeDomainData(target);
  }

  public isWorkletActive(): boolean {
    return this.workletReady;
  }
}

export const audioEngine = new AudioEngine();
