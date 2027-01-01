import type { CustomKeyConfig, InstrumentId } from '../types/studio';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

export function isBlackMidi(midi: number): boolean {
  const n = ((midi % 12) + 12) % 12;
  return n === 1 || n === 3 || n === 6 || n === 8 || n === 10;
}

export function createDefaultPianoLayout(startMidi = 60, whiteKeyCount = 14, baseY = 0.62): CustomKeyConfig[] {
  const keys: CustomKeyConfig[] = [];
  const totalWidth = 0.88;
  const startX = (1 - totalWidth) / 2;
  const whiteW = totalWidth / whiteKeyCount;
  const whiteH = 0.28;
  const blackW = whiteW * 0.62;
  const blackH = whiteH * 0.62;

  let midi = startMidi;
  let whiteIdx = 0;

  while (whiteIdx < whiteKeyCount) {
    if (!isBlackMidi(midi)) {
      const x = startX + whiteIdx * whiteW;
      keys.push({
        id: `key-${midi}`,
        midi,
        label: midiToNoteName(midi),
        isBlack: false,
        x,
        y: baseY,
        width: whiteW * 0.94,
        height: whiteH,
      });

      // Check if next semitone is a black key and fits before last white key
      if (whiteIdx < whiteKeyCount - 1 && isBlackMidi(midi + 1)) {
        keys.push({
          id: `key-${midi + 1}`,
          midi: midi + 1,
          label: midiToNoteName(midi + 1),
          isBlack: true,
          x: x + whiteW - blackW * 0.52,
          y: baseY,
          width: blackW,
          height: blackH,
        });
      }
      whiteIdx++;
    }
    midi++;
  }

  return keys;
}

export interface VirtualStringConfig {
  id: string;
  midi: number;
  label: string;
  y: number; // normalized 0..1
  xStart: number;
  xEnd: number;
}

export function createStringLayout(instrument: InstrumentId): VirtualStringConfig[] {
  if (instrument === 'guitar') {
    // Standard E2 A2 D3 G3 B3 E4
    const midis = [40, 45, 50, 55, 59, 64];
    return midis.map((midi, idx) => ({
      id: `str-${midi}`,
      midi,
      label: midiToNoteName(midi),
      y: 0.30 + idx * 0.088,
      xStart: 0.08,
      xEnd: 0.92,
    }));
  }
  if (instrument === 'harp') {
    // C4 major diatonic harp (10 strings)
    const midis = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76];
    return midis.map((midi, idx) => ({
      id: `str-${midi}`,
      midi,
      label: midiToNoteName(midi),
      y: 0.24 + idx * 0.062,
      xStart: 0.1,
      xEnd: 0.9,
    }));
  }
  // Custom string (pentatonic / wide range)
  const midis = [48, 52, 55, 57, 60, 64, 67, 72];
  return midis.map((midi, idx) => ({
    id: `str-${midi}`,
    midi,
    label: midiToNoteName(midi),
    y: 0.26 + idx * 0.072,
    xStart: 0.09,
    xEnd: 0.91,
  }));
}

export function scaleKeyLayout(keys: CustomKeyConfig[], scale: number, baseY?: number): CustomKeyConfig[] {
  if (Math.abs(scale - 1) < 0.01 && baseY === undefined) return keys;
  const center = 0.5;
  return keys.map((k) => {
    const newX = center + (k.x - center) * scale;
    const newW = k.width * scale;
    return {
      ...k,
      x: newX,
      width: newW,
      y: baseY !== undefined ? baseY : k.y,
    };
  });
}
