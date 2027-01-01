// AIRWAVE Real-Time Polyphonic AudioWorklet DSP Processor
// Runs on the dedicated Web Audio rendering thread for minimal latency.

const MAX_VOICES = 24;
const KS_MAX_DELAY = 2048;

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

class AirwaveSynthProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = [];
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices.push({
        active: false,
        midi: -1,
        freq: 440,
        velocity: 0,
        instrument: 'piano',
        phase: 0,
        phase2: 0,
        phase3: 0,
        env: 0,
        stage: 'off', // 'attack' | 'decay' | 'sustain' | 'release' | 'off'
        age: 0,
        sustained: false,
        filterState: 0,
        filterState2: 0,
        ksBuffer: new Float32Array(KS_MAX_DELAY),
        ksLen: 100,
        ksIdx: 0,
        ksPrev: 0,
        custom: {
          brightness: 0.65,
          damping: 0.5,
          attack: 0.01,
          harmonics: 0.5,
          detune: 0.15,
        },
      });
    }
    this.sustainPedal = false;
    this.activeVoiceCount = 0;
    this.counter = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      switch (msg.type) {
        case 'noteOn':
          this.handleNoteOn(msg.midi, msg.velocity ?? 0.85, msg.instrument || 'piano', msg.custom);
          break;
        case 'noteOff':
          this.handleNoteOff(msg.midi);
          break;
        case 'sustain':
          this.handleSustain(!!msg.enabled);
          break;
        case 'allNotesOff':
          this.handleAllNotesOff();
          break;
      }
    };
  }

  allocateVoice(midi) {
    // Reuse voice if same MIDI is already playing (retrigger)
    for (let i = 0; i < MAX_VOICES; i++) {
      if (this.voices[i].active && this.voices[i].midi === midi) {
        return this.voices[i];
      }
    }
    // Find free voice
    for (let i = 0; i < MAX_VOICES; i++) {
      if (!this.voices[i].active) {
        return this.voices[i];
      }
    }
    // Voice stealing: pick oldest releasing or lowest-env voice
    let oldest = this.voices[0];
    let bestScore = Infinity;
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      const score = (v.stage === 'release' ? 0 : 100000) + v.age;
      if (score < bestScore) {
        bestScore = score;
        oldest = v;
      }
    }
    return oldest;
  }

  handleNoteOn(midi, velocity, instrument, custom) {
    const v = this.allocateVoice(midi);
    const freq = midiToFreq(midi);
    v.active = true;
    v.midi = midi;
    v.freq = freq;
    v.velocity = Math.max(0.05, Math.min(1.0, velocity));
    v.instrument = instrument;
    v.phase = 0;
    v.phase2 = 0;
    v.phase3 = 0;
    v.env = 0.0001;
    v.stage = 'attack';
    v.age = ++this.counter;
    v.sustained = false;
    v.filterState = 0;
    v.filterState2 = 0;

    if (custom) {
      v.custom.brightness = custom.brightness ?? 0.65;
      v.custom.damping = custom.damping ?? 0.5;
      v.custom.attack = custom.attack ?? 0.01;
      v.custom.harmonics = custom.harmonics ?? 0.5;
      v.custom.detune = custom.detune ?? 0.15;
    }

    // Initialize Karplus-Strong delay line for guitar / harp / custom-string
    if (instrument === 'guitar' || instrument === 'harp' || instrument === 'custom-string') {
      const period = Math.max(2, Math.min(KS_MAX_DELAY - 1, Math.round(sampleRate / freq)));
      v.ksLen = period;
      v.ksIdx = 0;
      v.ksPrev = 0;
      const bright = instrument === 'harp' ? 0.85 : instrument === 'guitar' ? 0.6 : v.custom.brightness;
      let prevNoise = 0;
      for (let i = 0; i < period; i++) {
        const white = (Math.random() * 2 - 1) * v.velocity;
        // Shape pluck excitation spectrum
        prevNoise = prevNoise * (1 - bright * 0.7) + white * (bright * 0.7 + 0.3);
        v.ksBuffer[i] = prevNoise;
      }
    }
  }

  handleNoteOff(midi) {
    for (let i = 0; i < MAX_VOICES; i++) {
      const v = this.voices[i];
      if (v.active && v.midi === midi && v.stage !== 'release') {
        if (this.sustainPedal) {
          v.sustained = true;
        } else {
          v.stage = 'release';
        }
      }
    }
  }

  handleSustain(enabled) {
    this.sustainPedal = enabled;
    if (!enabled) {
      for (let i = 0; i < MAX_VOICES; i++) {
        const v = this.voices[i];
        if (v.active && v.sustained) {
          v.sustained = false;
          v.stage = 'release';
        }
      }
    }
  }

  handleAllNotesOff() {
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices[i].active = false;
      this.voices[i].stage = 'off';
      this.voices[i].env = 0;
    }
    this.sustainPedal = false;
  }

  renderVoiceSample(v, sr) {
    const dt = 1 / sr;
    const freq = v.freq;

    // Envelope parameters per instrument
    let attackRate = 0.008;
    let decayRate = 0.9997;
    let sustainLevel = 0.45;
    let releaseRate = 0.9985;

    switch (v.instrument) {
      case 'piano':
        attackRate = 0.04;
        decayRate = 0.99985 - (freq / 8000) * 0.00015;
        sustainLevel = 0.18;
        releaseRate = 0.9982;
        break;
      case 'synth':
        attackRate = 0.025;
        decayRate = 0.9996;
        sustainLevel = 0.72;
        releaseRate = 0.9991;
        break;
      case 'guitar':
        attackRate = 0.12;
        decayRate = 0.99982;
        sustainLevel = 0.12;
        releaseRate = 0.9988;
        break;
      case 'harp':
        attackRate = 0.06;
        decayRate = 0.99991;
        sustainLevel = 0.15;
        releaseRate = 0.9994;
        break;
      case 'custom-string':
        attackRate = Math.max(0.002, Math.min(0.25, 0.002 / Math.max(0.005, v.custom.attack)));
        decayRate = 0.9996 + (1 - v.custom.damping) * 0.00035;
        sustainLevel = 0.2;
        releaseRate = 0.9985 + (1 - v.custom.damping) * 0.0011;
        break;
    }

    if (v.stage === 'attack') {
      v.env += attackRate;
      if (v.env >= 1.0) {
        v.env = 1.0;
        v.stage = 'decay';
      }
    } else if (v.stage === 'decay') {
      v.env = sustainLevel + (v.env - sustainLevel) * decayRate;
      if (v.env <= sustainLevel + 0.001) {
        v.stage = 'sustain';
      }
    } else if (v.stage === 'sustain') {
      v.env *= 0.99996;
    } else if (v.stage === 'release') {
      v.env *= releaseRate;
      if (v.env < 0.0004) {
        v.active = false;
        v.stage = 'off';
        v.env = 0;
        return 0;
      }
    }

    const TWO_PI = 6.283185307179586;
    let sample = 0;

    if (v.instrument === 'piano') {
      v.phase = (v.phase + freq * dt) % 1;
      v.phase2 = (v.phase2 + freq * 2.0012 * dt) % 1;
      v.phase3 = (v.phase3 + freq * 3.003 * dt) % 1;
      const bright = Math.min(1, v.velocity * 0.8 + 0.2) * Math.max(0.15, v.env);
      const fund = Math.sin(TWO_PI * v.phase);
      const h2 = Math.sin(TWO_PI * v.phase2) * 0.42 * bright;
      const h3 = Math.sin(TWO_PI * v.phase3) * 0.18 * bright;
      const h4 = Math.sin(TWO_PI * ((v.phase * 4) % 1)) * 0.08 * bright * bright;
      sample = (fund + h2 + h3 + h4) * 0.52;
      // Gentle hammer click at start
      if (v.stage === 'attack') {
        sample += (Math.random() * 2 - 1) * 0.08 * v.velocity * (1 - v.env);
      }
    } else if (v.instrument === 'synth') {
      v.phase = (v.phase + freq * dt) % 1;
      v.phase2 = (v.phase2 + freq * 1.006 * dt) % 1;
      v.phase3 = (v.phase3 + freq * 0.5 * dt) % 1;
      const saw1 = v.phase * 2 - 1;
      const saw2 = v.phase2 * 2 - 1;
      const sub = Math.sin(TWO_PI * v.phase3) * 0.45;
      const raw = (saw1 + saw2) * 0.35 + sub;
      // 2-pole lowpass filter modulated by envelope
      const cutoff = Math.min(0.65, 0.05 + v.env * 0.48 * v.velocity);
      v.filterState += cutoff * (raw - v.filterState);
      v.filterState2 += cutoff * (v.filterState - v.filterState2);
      sample = v.filterState2 * 0.85;
    } else {
      // Karplus-Strong plucked string for guitar / harp / custom-string
      const idx = v.ksIdx;
      const curr = v.ksBuffer[idx];
      const nextIdx = (idx + 1) % v.ksLen;
      const next = v.ksBuffer[nextIdx];
      let damp = 0.9965;
      let blend = 0.5;
      if (v.instrument === 'guitar') {
        damp = 0.9955;
        blend = 0.5;
      } else if (v.instrument === 'harp') {
        damp = 0.9985;
        blend = 0.62;
      } else {
        damp = 0.992 + (1 - v.custom.damping) * 0.0072;
        blend = 0.3 + v.custom.brightness * 0.55;
      }
      const filtered = (curr * blend + next * (1 - blend)) * damp;
      v.ksBuffer[idx] = filtered;
      v.ksIdx = nextIdx;

      // Optional harmonic shimmer for harp & custom-string
      if (v.instrument === 'harp' || (v.instrument === 'custom-string' && v.custom.harmonics > 0.1)) {
        v.phase = (v.phase + freq * 2 * dt) % 1;
        const harmAmt = v.instrument === 'harp' ? 0.16 : v.custom.harmonics * 0.25;
        sample = filtered * 0.9 + Math.sin(TWO_PI * v.phase) * harmAmt * v.env;
      } else {
        sample = filtered;
      }
    }

    return sample * v.env * v.velocity;
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const left = output[0];
    const right = output[1] || left;
    const sr = sampleRate;

    let activeCount = 0;
    for (let vIdx = 0; vIdx < MAX_VOICES; vIdx++) {
      if (this.voices[vIdx].active) activeCount++;
    }
    this.activeVoiceCount = activeCount;

    if (activeCount === 0) {
      left.fill(0);
      if (right !== left) right.fill(0);
      return true;
    }

    for (let i = 0; i < left.length; i++) {
      let sumL = 0;
      let sumR = 0;
      for (let vIdx = 0; vIdx < MAX_VOICES; vIdx++) {
        const v = this.voices[vIdx];
        if (!v.active) continue;
        const s = this.renderVoiceSample(v, sr);
        // Subtle stereo spread by MIDI pitch
        const pan = Math.max(-0.45, Math.min(0.45, (v.midi - 60) / 48));
        sumL += s * (0.707 - pan * 0.3);
        sumR += s * (0.707 + pan * 0.3);
      }
      // Soft clip protection
      left[i] = Math.tanh(sumL * 0.45);
      if (right !== left) {
        right[i] = Math.tanh(sumR * 0.45);
      }
    }

    return true;
  }
}

registerProcessor('airwave-synth-processor', AirwaveSynthProcessor);
