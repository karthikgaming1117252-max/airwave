import * as THREE from 'three';
import { FINGERTIP_INDICES, HAND_CONNECTIONS } from '../tracking/HandTracker';
import type { CustomKeyConfig, InstrumentId, TrackedHand } from '../types/studio';
import type { VirtualStringConfig } from '../instruments/KeyLayout';

interface KeyMeshEntry {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  baseZ: number;
  pressAnim: number;
  config: CustomKeyConfig;
}

interface StringMeshEntry {
  line: THREE.Line;
  geom: THREE.BufferGeometry;
  mat: THREE.LineBasicMaterial;
  config: VirtualStringConfig;
  vibrationAmp: number;
  vibrationPhase: number;
}

export class ARScene {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;
  private keyGroup = new THREE.Group();
  private stringGroup = new THREE.Group();
  private keyMeshes = new Map<string, KeyMeshEntry>();
  private stringMeshes = new Map<string, StringMeshEntry>();
  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;

  constructor(threeCanvas: HTMLCanvasElement, overlayCanvas: HTMLCanvasElement, pixelRatio = 1.5) {
    this.renderer = new THREE.WebGLRenderer({
      canvas: threeCanvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();
    // Normalized [0..1] X left->right, [0..1] Y top->bottom mapped to Three.js world [0..1, 1..0]
    this.camera = new THREE.OrthographicCamera(0, 1, 1, 0, 0.1, 20);
    this.camera.position.set(0, 0, 10);

    const ambient = new THREE.AmbientLight(0xffffff, 0.9);
    this.scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xe0f7ff, 1.1);
    dirLight.position.set(0.4, 1.2, 4);
    this.scene.add(dirLight);

    this.scene.add(this.keyGroup);
    this.scene.add(this.stringGroup);

    this.overlayCanvas = overlayCanvas;
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) throw new Error('2D overlay context unavailable');
    this.overlayCtx = ctx;
  }

  public setPixelRatio(ratio: number): void {
    this.renderer.setPixelRatio(ratio);
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    this.overlayCanvas.width = this.width;
    this.overlayCanvas.height = this.height;
  }

  public syncKeys(keys: CustomKeyConfig[]): void {
    const nextIds = new Set(keys.map((k) => k.id));
    for (const [id, entry] of this.keyMeshes.entries()) {
      if (!nextIds.has(id)) {
        this.keyGroup.remove(entry.mesh);
        entry.mesh.geometry.dispose();
        entry.mat.dispose();
        this.keyMeshes.delete(id);
      }
    }

    for (const k of keys) {
      let entry = this.keyMeshes.get(k.id);
      if (!entry) {
        const geom = new THREE.BoxGeometry(1, 1, k.isBlack ? 0.08 : 0.05);
        const mat = new THREE.MeshStandardMaterial({
          color: k.isBlack ? 0x111827 : 0xf1f5f9,
          transparent: true,
          opacity: k.isBlack ? 0.92 : 0.72,
          roughness: 0.28,
          metalness: 0.15,
        });
        const mesh = new THREE.Mesh(geom, mat);
        const baseZ = k.isBlack ? 0.12 : 0.04;
        mesh.position.z = baseZ;
        this.keyGroup.add(mesh);
        entry = { mesh, mat, baseZ, pressAnim: 0, config: k };
        this.keyMeshes.set(k.id, entry);
      }
      entry.config = k;
      entry.mesh.scale.set(k.width, k.height, 1);
      // Y is inverted in Three.js OrthographicCamera (1 is top, 0 is bottom)
      entry.mesh.position.x = k.x + k.width * 0.5;
      entry.mesh.position.y = 1 - (k.y + k.height * 0.5);
    }
  }

  public syncStrings(strings: VirtualStringConfig[]): void {
    const nextIds = new Set(strings.map((s) => s.id));
    for (const [id, entry] of this.stringMeshes.entries()) {
      if (!nextIds.has(id)) {
        this.stringGroup.remove(entry.line);
        entry.geom.dispose();
        entry.mat.dispose();
        this.stringMeshes.delete(id);
      }
    }

    const segments = 32;
    for (const s of strings) {
      let entry = this.stringMeshes.get(s.id);
      if (!entry) {
        const positions = new Float32Array((segments + 1) * 3);
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const mat = new THREE.LineBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.88,
        });
        const line = new THREE.Line(geom, mat);
        this.stringGroup.add(line);
        entry = { line, geom, mat, config: s, vibrationAmp: 0, vibrationPhase: 0 };
        this.stringMeshes.set(s.id, entry);
      }
      entry.config = s;
    }
  }

  public triggerStringVibration(stringId: string, velocity: number): void {
    const entry = this.stringMeshes.get(stringId);
    if (entry) {
      entry.vibrationAmp = Math.min(0.028, 0.012 + velocity * 0.016);
      entry.vibrationPhase = 0;
    }
  }

  public render(
    instrument: InstrumentId,
    activeKeyIds: Set<string>,
    hands: TrackedHand[],
    showSkeleton: boolean,
    editMode: boolean,
    selectedKeyId: string | null,
    dtSec: number
  ): void {
    const isStrings =
      instrument === 'guitar' || instrument === 'harp' || instrument === 'custom-string';

    this.keyGroup.visible = !isStrings;
    this.stringGroup.visible = isStrings;

    // Update 3D piano keys
    if (!isStrings) {
      for (const [id, entry] of this.keyMeshes.entries()) {
        const isActive = activeKeyIds.has(id);
        const isSelected = editMode && selectedKeyId === id;
        const targetPress = isActive ? 1 : 0;
        entry.pressAnim += (targetPress - entry.pressAnim) * Math.min(1, dtSec * 24);
        entry.mesh.position.z = entry.baseZ - entry.pressAnim * 0.035;
        entry.mesh.rotation.x = entry.pressAnim * 0.14;

        if (isSelected) {
          entry.mat.color.setHex(0xfbbf24);
          entry.mat.emissive.setHex(0x92400e);
          entry.mat.opacity = 0.92;
        } else if (isActive) {
          entry.mat.color.setHex(0x22d3ee);
          entry.mat.emissive.setHex(0x0891b2);
          entry.mat.opacity = 0.95;
        } else {
          entry.mat.color.setHex(entry.config.isBlack ? 0x0f172a : 0xf1f5f9);
          entry.mat.emissive.setHex(0x000000);
          entry.mat.opacity = entry.config.isBlack ? 0.9 : 0.68;
        }
      }
    } else {
      // Update 3D vibrating strings
      const segments = 32;
      for (const [, entry] of this.stringMeshes.entries()) {
        const s = entry.config;
        const pos = entry.geom.getAttribute('position') as THREE.BufferAttribute;
        entry.vibrationPhase += dtSec * 52;
        entry.vibrationAmp *= Math.pow(0.08, dtSec);
        if (entry.vibrationAmp < 0.0002) entry.vibrationAmp = 0;

        const baseY = 1 - s.y;
        for (let i = 0; i <= segments; i++) {
          const t = i / segments;
          const x = s.xStart + t * (s.xEnd - s.xStart);
          const env = Math.sin(Math.PI * t);
          const dy = Math.sin(entry.vibrationPhase) * entry.vibrationAmp * env;
          pos.setXYZ(i, x, baseY + dy, 0.1);
        }
        pos.needsUpdate = true;

        if (entry.vibrationAmp > 0.001) {
          entry.mat.color.setHex(0x34d399);
        } else {
          entry.mat.color.setHex(instrument === 'harp' ? 0xfcd34d : 0x38bdf8);
        }
      }
    }

    this.renderer.render(this.scene, this.camera);

    // Draw crisp 2D labels + synchronized hand skeleton on overlayCanvas
    const ctx = this.overlayCtx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    if (!isStrings) {
      ctx.font = `600 ${Math.max(10, Math.round(w * 0.011))}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      for (const [, entry] of this.keyMeshes.entries()) {
        const k = entry.config;
        const isActive = activeKeyIds.has(k.id);
        const cx = (k.x + k.width * 0.5) * w;
        const cy = (k.y + k.height) * h - 6;
        ctx.fillStyle = isActive ? '#042f2e' : k.isBlack ? '#e2e8f0' : '#0f172a';
        ctx.fillText(k.label, cx, cy);

        if (editMode) {
          ctx.strokeStyle = selectedKeyId === k.id ? '#fbbf24' : 'rgba(56, 189, 248, 0.65)';
          ctx.lineWidth = selectedKeyId === k.id ? 2.5 : 1;
          ctx.strokeRect(k.x * w, k.y * h, k.width * w, k.height * h);
        }
      }
    } else {
      ctx.font = `600 ${Math.max(11, Math.round(w * 0.012))}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const [, entry] of this.stringMeshes.entries()) {
        const s = entry.config;
        ctx.fillStyle = entry.vibrationAmp > 0.001 ? '#34d399' : '#e2e8f0';
        ctx.fillText(s.label, s.xStart * w - 8, s.y * h);
      }
    }

    // Draw reference-style synchronized hand skeleton (small joint points + connected lines + fingertip highlights)
    if (showSkeleton && hands.length > 0) {
      for (const hand of hands) {
        const isLeft = hand.handedness === 'Left';
        const boneColor = isLeft ? 'rgba(34, 211, 238, 0.85)' : 'rgba(52, 211, 153, 0.85)';
        const jointColor = isLeft ? '#cffafe' : '#d1fae5';

        // Connected lines between landmarks
        ctx.strokeStyle = boneColor;
        ctx.lineWidth = Math.max(1.75, w * 0.002);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
          const pA = hand.landmarks[a];
          const pB = hand.landmarks[b];
          ctx.moveTo(pA.x * w, pA.y * h);
          ctx.lineTo(pB.x * w, pB.y * h);
        }
        ctx.stroke();

        // Small tracking points on finger joints
        const dotR = Math.max(2.5, w * 0.003);
        for (let i = 0; i < hand.landmarks.length; i++) {
          const pt = hand.landmarks[i];
          const isTip = (FINGERTIP_INDICES as readonly number[]).includes(i);
          ctx.beginPath();
          ctx.arc(pt.x * w, pt.y * h, isTip ? dotR * 1.65 : dotR, 0, Math.PI * 2);
          ctx.fillStyle = isTip ? (isLeft ? '#22d3ee' : '#34d399') : jointColor;
          ctx.fill();
          if (isTip) {
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        }

        // Pinch indicator ring
        if (hand.pinchActive) {
          ctx.beginPath();
          ctx.arc(hand.pinchPoint.x * w, hand.pinchPoint.y * h, dotR * 3.2, 0, Math.PI * 2);
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
      }
    }
  }

  public dispose(): void {
    for (const [, entry] of this.keyMeshes) {
      entry.mesh.geometry.dispose();
      entry.mat.dispose();
    }
    for (const [, entry] of this.stringMeshes) {
      entry.geom.dispose();
      entry.mat.dispose();
    }
    this.renderer.dispose();
  }
}
