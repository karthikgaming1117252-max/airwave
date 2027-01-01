import { FINGERTIP_INDICES } from '../tracking/HandTracker';
import type {
  CalibrationConfig,
  CustomKeyConfig,
  InstrumentId,
  TrackedHand,
} from '../types/studio';
import type { VirtualStringConfig } from './KeyLayout';

export interface InteractionCallbacks {
  onNoteOn: (midi: number, velocity: number, keyId?: string) => void;
  onNoteOff: (midi: number, keyId?: string) => void;
  onStringPluck: (stringId: string, midi: number, velocity: number, xPos: number) => void;
  onExpansionScale?: (scale: number) => void;
}

export class InteractionEngine {
  // fingerKey -> active keyId & midi
  private activeFingerKeys = new Map<string, { keyId: string; midi: number }>();
  // handKey -> active pinch keyId & midi
  private activePinchKeys = new Map<string, { keyId: string; midi: number }>();
  // previous fingertip positions for string crossing detection
  private prevTipPos = new Map<string, { x: number; y: number }>();
  // string cooldown to prevent double-trigger within 55ms
  private stringCooldown = new Map<string, number>();
  // active midi count (so releasing 1 of 2 fingers on same key doesn't kill the note)
  private midiRefCounts = new Map<number, number>();
  private smoothedExpansion = 1.0;

  public reset(callbacks: InteractionCallbacks): void {
    for (const [, info] of this.activeFingerKeys) {
      this.releaseMidi(info.midi, info.keyId, callbacks);
    }
    for (const [, info] of this.activePinchKeys) {
      this.releaseMidi(info.midi, info.keyId, callbacks);
    }
    this.activeFingerKeys.clear();
    this.activePinchKeys.clear();
    this.prevTipPos.clear();
    this.midiRefCounts.clear();
  }

  private pressMidi(midi: number, velocity: number, keyId: string, callbacks: InteractionCallbacks): void {
    const count = this.midiRefCounts.get(midi) || 0;
    this.midiRefCounts.set(midi, count + 1);
    if (count === 0) {
      callbacks.onNoteOn(midi, velocity, keyId);
    }
  }

  private releaseMidi(midi: number, keyId: string, callbacks: InteractionCallbacks): void {
    const count = this.midiRefCounts.get(midi) || 0;
    if (count <= 1) {
      this.midiRefCounts.delete(midi);
      callbacks.onNoteOff(midi, keyId);
    } else {
      this.midiRefCounts.set(midi, count - 1);
    }
  }

  private findKeyAtPoint(x: number, y: number, keys: CustomKeyConfig[]): CustomKeyConfig | null {
    // Check black keys first (they sit on top of white keys)
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!k.isBlack) continue;
      if (x >= k.x && x <= k.x + k.width && y >= k.y && y <= k.y + k.height) {
        return k;
      }
    }
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.isBlack) continue;
      if (x >= k.x && x <= k.x + k.width && y >= k.y && y <= k.y + k.height) {
        return k;
      }
    }
    return null;
  }

  public processFrame(
    hands: TrackedHand[],
    instrument: InstrumentId,
    mode: 'direct' | 'pinch',
    keys: CustomKeyConfig[],
    strings: VirtualStringConfig[],
    calibration: CalibrationConfig,
    callbacks: InteractionCallbacks
  ): Set<string> {
    const activeKeyIds = new Set<string>();
    const now = performance.now();

    // 1. Two-hand expansion gesture
    if (calibration.expansionEnabled && hands.length === 2) {
      const w0 = hands[0].landmarks[0];
      const w1 = hands[1].landmarks[0];
      const dist = Math.hypot(w0.x - w1.x, w0.y - w1.y);
      // Nominal two-hand wrist separation ~0.42
      const targetScale = Math.max(
        0.72,
        Math.min(1.38, 1 + (dist - 0.42) * 1.3 * calibration.expansionSensitivity)
      );
      this.smoothedExpansion += 0.14 * (targetScale - this.smoothedExpansion);
      callbacks.onExpansionScale?.(this.smoothedExpansion);
    }

    const isStringInstrument =
      instrument === 'guitar' || instrument === 'harp' || instrument === 'custom-string';

    if (isStringInstrument) {
      // Clear any piano finger holds if switched
      if (this.activeFingerKeys.size > 0 || this.activePinchKeys.size > 0) {
        this.reset(callbacks);
      }

      const seenTips = new Set<string>();
      for (const hand of hands) {
        const tipIndices = mode === 'pinch' ? [8] : FINGERTIP_INDICES;
        for (let t = 0; t < tipIndices.length; t++) {
          const lmIdx = tipIndices[t];
          const tipKey = `${hand.handedness}-${hand.id}-${lmIdx}`;
          seenTips.add(tipKey);

          const pt = mode === 'pinch' ? hand.pinchPoint : hand.landmarks[lmIdx];
          const prev = this.prevTipPos.get(tipKey);
          this.prevTipPos.set(tipKey, { x: pt.x, y: pt.y });

          if (mode === 'pinch' && !hand.pinchActive) continue;
          if (!prev) continue;

          // Check string crossing
          for (const str of strings) {
            const crossedDown = prev.y < str.y && pt.y >= str.y;
            const crossedUp = prev.y > str.y && pt.y <= str.y;
            if ((crossedDown || crossedUp) && pt.x >= str.xStart && pt.x <= str.xEnd) {
              const lastPluck = this.stringCooldown.get(str.id) || 0;
              if (now - lastPluck > 55) {
                this.stringCooldown.set(str.id, now);
                const speed = hand.fingertipVelocities[t] ?? 0.6;
                const velocity = Math.max(0.4, Math.min(1.0, 0.42 + speed * 0.45));
                callbacks.onStringPluck(str.id, str.midi, velocity, pt.x);
              }
            }
          }
        }
      }

      for (const k of this.prevTipPos.keys()) {
        if (!seenTips.has(k)) this.prevTipPos.delete(k);
      }
      return activeKeyIds;
    }

    // Piano / Synth key collision
    if (mode === 'direct') {
      if (this.activePinchKeys.size > 0) {
        for (const [, info] of this.activePinchKeys) {
          this.releaseMidi(info.midi, info.keyId, callbacks);
        }
        this.activePinchKeys.clear();
      }

      const seenFingers = new Set<string>();
      for (const hand of hands) {
        for (let t = 0; t < FINGERTIP_INDICES.length; t++) {
          const lmIdx = FINGERTIP_INDICES[t];
          const fingerId = `${hand.handedness}-${hand.id}-${lmIdx}`;
          seenFingers.add(fingerId);

          const tip = hand.landmarks[lmIdx];
          const hitKey = this.findKeyAtPoint(tip.x, tip.y, keys);
          const prevHit = this.activeFingerKeys.get(fingerId);

          if (hitKey) {
            activeKeyIds.add(hitKey.id);
            if (!prevHit) {
              const speed = hand.fingertipVelocities[t] ?? 0.6;
              const velocity = Math.max(0.45, Math.min(1.0, 0.5 + speed * 0.35));
              this.activeFingerKeys.set(fingerId, { keyId: hitKey.id, midi: hitKey.midi });
              this.pressMidi(hitKey.midi, velocity, hitKey.id, callbacks);
            } else if (prevHit.keyId !== hitKey.id) {
              this.releaseMidi(prevHit.midi, prevHit.keyId, callbacks);
              const speed = hand.fingertipVelocities[t] ?? 0.6;
              const velocity = Math.max(0.45, Math.min(1.0, 0.5 + speed * 0.35));
              this.activeFingerKeys.set(fingerId, { keyId: hitKey.id, midi: hitKey.midi });
              this.pressMidi(hitKey.midi, velocity, hitKey.id, callbacks);
            }
          } else if (prevHit) {
            this.releaseMidi(prevHit.midi, prevHit.keyId, callbacks);
            this.activeFingerKeys.delete(fingerId);
          }
        }
      }

      // Release fingers that disappeared
      for (const [fingerId, info] of this.activeFingerKeys.entries()) {
        if (!seenFingers.has(fingerId)) {
          this.releaseMidi(info.midi, info.keyId, callbacks);
          this.activeFingerKeys.delete(fingerId);
        }
      }
    } else {
      // Pinch Mode
      if (this.activeFingerKeys.size > 0) {
        for (const [, info] of this.activeFingerKeys) {
          this.releaseMidi(info.midi, info.keyId, callbacks);
        }
        this.activeFingerKeys.clear();
      }

      const seenHands = new Set<string>();
      for (const hand of hands) {
        const handKey = `${hand.handedness}-${hand.id}`;
        seenHands.add(handKey);
        const prevHit = this.activePinchKeys.get(handKey);

        if (hand.pinchActive) {
          const hitKey = this.findKeyAtPoint(hand.pinchPoint.x, hand.pinchPoint.y, keys);
          if (hitKey) {
            activeKeyIds.add(hitKey.id);
            if (!prevHit) {
              this.activePinchKeys.set(handKey, { keyId: hitKey.id, midi: hitKey.midi });
              this.pressMidi(hitKey.midi, 0.85, hitKey.id, callbacks);
            } else if (prevHit.keyId !== hitKey.id) {
              this.releaseMidi(prevHit.midi, prevHit.keyId, callbacks);
              this.activePinchKeys.set(handKey, { keyId: hitKey.id, midi: hitKey.midi });
              this.pressMidi(hitKey.midi, 0.85, hitKey.id, callbacks);
            }
          } else if (prevHit) {
            this.releaseMidi(prevHit.midi, prevHit.keyId, callbacks);
            this.activePinchKeys.delete(handKey);
          }
        } else if (prevHit) {
          this.releaseMidi(prevHit.midi, prevHit.keyId, callbacks);
          this.activePinchKeys.delete(handKey);
        }
      }

      for (const [handKey, info] of this.activePinchKeys.entries()) {
        if (!seenHands.has(handKey)) {
          this.releaseMidi(info.midi, info.keyId, callbacks);
          this.activePinchKeys.delete(handKey);
        }
      }
    }

    return activeKeyIds;
  }
}
