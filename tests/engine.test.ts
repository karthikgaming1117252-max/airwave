import assert from 'node:assert/strict';
import { InteractionEngine } from '../src/instruments/InteractionEngine.ts';
import { createDefaultPianoLayout, createStringLayout, scaleKeyLayout } from '../src/instruments/KeyLayout.ts';
import type { CalibrationConfig, TrackedHand } from '../src/types/studio.ts';

const calibration: CalibrationConfig = {
  pinchThreshold: 0.055,
  smoothingFactor: 0.2,
  minDetectionConfidence: 0.55,
  triggerZoneY: 0.62,
  expansionEnabled: true,
  expansionSensitivity: 1.0,
  mirrorCamera: true,
};

function makeHand(
  handedness: 'Left' | 'Right',
  tipX: number,
  tipY: number,
  pinchActive = false
): TrackedHand {
  const landmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.2, z: 0 }));
  landmarks[0] = { x: handedness === 'Left' ? 0.25 : 0.75, y: 0.8, z: 0 };
  // Set index fingertip (8) and thumb tip (4)
  landmarks[8] = { x: tipX, y: tipY, z: 0 };
  landmarks[4] = { x: tipX, y: tipY + (pinchActive ? 0.01 : 0.15), z: 0 };
  return {
    id: 0,
    handedness,
    score: 0.95,
    landmarks,
    pinchActive,
    pinchDistance: pinchActive ? 0.02 : 0.15,
    pinchPoint: { x: tipX, y: tipY, z: 0 },
    fingertipVelocities: [0.8, 0.8, 0.8, 0.8, 0.8],
  };
}

// 1. Direct Piano Key Collision & Multi-Finger Chord
{
  const engine = new InteractionEngine();
  const keys = createDefaultPianoLayout(60, 14, 0.62);
  const strings = createStringLayout('piano');
  const pressed: number[] = [];
  const released: number[] = [];

  const c4 = keys.find((k) => k.midi === 60)!;
  const e4 = keys.find((k) => k.midi === 64)!;
  const hand1 = makeHand('Left', c4.x + c4.width / 2, c4.y + c4.height / 2);
  const hand2 = makeHand('Right', e4.x + e4.width / 2, e4.y + e4.height / 2);

  const active = engine.processFrame([hand1, hand2], 'piano', 'direct', keys, strings, calibration, {
    onNoteOn: (midi) => pressed.push(midi),
    onNoteOff: (midi) => released.push(midi),
    onStringPluck: () => {},
  });

  assert.equal(active.size, 2, 'Two simultaneous keys should be active');
  assert.deepEqual(pressed.sort(), [60, 64], 'C4 and E4 should trigger simultaneously');

  // Release both hands
  engine.processFrame([], 'piano', 'direct', keys, strings, calibration, {
    onNoteOn: (midi) => pressed.push(midi),
    onNoteOff: (midi) => released.push(midi),
    onStringPluck: () => {},
  });
  assert.deepEqual(released.sort(), [60, 64], 'Both notes should release when hands leave');
}

// 2. Pinch Mode Recognition
{
  const engine = new InteractionEngine();
  const keys = createDefaultPianoLayout(60, 14, 0.62);
  const strings = createStringLayout('piano');
  const pressed: number[] = [];
  const g4 = keys.find((k) => k.midi === 67)!;

  // Hover without pinch -> no note
  engine.processFrame(
    [makeHand('Right', g4.x + g4.width / 2, g4.y + g4.height / 2, false)],
    'piano',
    'pinch',
    keys,
    strings,
    calibration,
    { onNoteOn: (m) => pressed.push(m), onNoteOff: () => {}, onStringPluck: () => {} }
  );
  assert.equal(pressed.length, 0, 'Hovering without pinch should not trigger in pinch mode');

  // Pinch -> triggers G4
  engine.processFrame(
    [makeHand('Right', g4.x + g4.width / 2, g4.y + g4.height / 2, true)],
    'piano',
    'pinch',
    keys,
    strings,
    calibration,
    { onNoteOn: (m) => pressed.push(m), onNoteOff: () => {}, onStringPluck: () => {} }
  );
  assert.deepEqual(pressed, [67], 'Pinching over G4 should trigger MIDI 67');
}

// 3. Virtual String Plucking
{
  const engine = new InteractionEngine();
  const keys = createDefaultPianoLayout(60, 14, 0.62);
  const strings = createStringLayout('guitar');
  const plucked: number[] = [];
  const firstStr = strings[0];

  // Frame 1: above string
  engine.processFrame(
    [makeHand('Right', 0.5, firstStr.y - 0.04)],
    'guitar',
    'direct',
    keys,
    strings,
    calibration,
    { onNoteOn: () => {}, onNoteOff: () => {}, onStringPluck: (_id, midi) => plucked.push(midi) }
  );
  // Frame 2: below string -> crosses string!
  engine.processFrame(
    [makeHand('Right', 0.5, firstStr.y + 0.04)],
    'guitar',
    'direct',
    keys,
    strings,
    calibration,
    { onNoteOn: () => {}, onNoteOff: () => {}, onStringPluck: (_id, midi) => plucked.push(midi) }
  );
  assert.deepEqual(plucked, [firstStr.midi], 'Crossing guitar string should pluck its MIDI note');
}

// 4. Two-Hand Expansion Scaling
{
  const engine = new InteractionEngine();
  const keys = createDefaultPianoLayout(60, 14, 0.62);
  const strings = createStringLayout('piano');
  let reportedScale = 1.0;

  const hLeft = makeHand('Left', 0.1, 0.3);
  const hRight = makeHand('Right', 0.9, 0.3);
  hLeft.landmarks[0] = { x: 0.1, y: 0.8, z: 0 };
  hRight.landmarks[0] = { x: 0.9, y: 0.8, z: 0 }; // distance 0.8 > nominal 0.42

  engine.processFrame([hLeft, hRight], 'piano', 'direct', keys, strings, calibration, {
    onNoteOn: () => {},
    onNoteOff: () => {},
    onStringPluck: () => {},
    onExpansionScale: (s) => {
      reportedScale = s;
    },
  });

  assert.ok(reportedScale > 1.0, `Expected expansion scale > 1.0, got ${reportedScale}`);
  const scaled = scaleKeyLayout(keys, reportedScale);
  assert.ok(scaled[0].width > keys[0].width, 'Scaled keys should widen');
}

console.log('ALL UNIT TESTS PASSED (Direct Chord, Pinch, String Pluck, Two-Hand Expansion)!');
