import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  BALL_HEX,
  BALL_RADIUS,
  BAULK_X,
  CORNER_GAP,
  CORNER_POCKET_RADIUS,
  CUSHION_HEIGHT,
  CUSHION_SEGMENTS,
  CUSHION_WIDTH,
  D_RADIUS,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  JAW_KNUCKLE_RADIUS,
  MIDDLE_GAP,
  MIDDLE_POCKET_RADIUS,
  PHYSICS_DT,
  POCKETS,
  SPOTS,
  TABLE_HALF_LEN,
  TABLE_HALF_WID,
  TABLE_HEIGHT,
  TABLE_LENGTH,
  TABLE_WIDTH,
} from './constants';
import { applyCueStrike, cloneBalls, stepPhysics } from './physics';
import type {
  BallColorName,
  BallState,
  CameraMode,
  GuideLevel,
  ShotInput,
  ShotPrediction,
  ShotSummary,
  TargetZone,
} from './types';

interface SnookerSceneProps {
  ballsRef: React.MutableRefObject<BallState[]>;
  shotInput: ShotInput;
  prediction: ShotPrediction;
  cameraMode: CameraMode;
  showCueAndGuides: boolean;
  cuePullPower: number; // live 0..1 pullback drawn on the 2D cue stick
  cueStrikeAnimRef: React.MutableRefObject<{ active: boolean; startTime: number; power: number }>;
  ballInHand: boolean;
  freePlacement: boolean;
  isSimulating?: boolean;
  isBotTurn?: boolean;
  guideLevel?: GuideLevel;
  targetZones?: TargetZone[];
  camResetToken?: number;
  onCameraViewChange?: (label: string | null) => void;
  onAimDrag: (deltaRad: number) => void;
  onPlaceCueBall: (x: number, z: number) => void;
}

function createBaizeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Rich, velvety Strachan No.10 British Snooker green (deep enough that white aiming beams pop!)
  const grad = ctx.createRadialGradient(512, 256, 40, 512, 256, 620);
  grad.addColorStop(0, '#14703f');
  grad.addColorStop(0.6, '#0d542e');
  grad.addColorStop(1, '#083a1f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Rich directional woven wool nap (authentic Strachan No.10 slightly textured baize)
  for (let i = 0; i < 38000; i++) {
    const x = Math.random() * canvas.width;
    const y = Math.random() * canvas.height;
    const alpha = Math.random() * 0.075;
    ctx.fillStyle = Math.random() > 0.46 ? `rgba(255,255,255,${alpha})` : `rgba(0,0,0,${alpha})`;
    ctx.fillRect(x, y, 2 + Math.random() * 3, 1);
  }
  // Subtle micro-weave cross grain
  for (let i = 0; i < 9000; i++) {
    const x = Math.random() * canvas.width;
    const y = Math.random() * canvas.height;
    const alpha = Math.random() * 0.04;
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.fillRect(x, y, 1, 2);
  }

  const toU = (x: number) => ((x + TABLE_HALF_LEN) / TABLE_LENGTH) * canvas.width;
  const toV = (z: number) => ((z + TABLE_HALF_WID) / TABLE_WIDTH) * canvas.height;

  // Baulk line
  ctx.strokeStyle = 'rgba(248, 244, 236, 0.85)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(toU(BAULK_X), 0);
  ctx.lineTo(toU(BAULK_X), canvas.height);
  ctx.stroke();

  // D-zone arc (toward baulk end -X)
  const rPx = (D_RADIUS / TABLE_LENGTH) * canvas.width;
  const rPz = (D_RADIUS / TABLE_WIDTH) * canvas.height;
  ctx.beginPath();
  ctx.ellipse(toU(BAULK_X), toV(0), rPx, rPz, 0, Math.PI * 0.5, Math.PI * 1.5);
  ctx.stroke();

  // Official spot marks
  ctx.fillStyle = 'rgba(248, 244, 236, 0.92)';
  Object.values(SPOTS).forEach((s) => {
    ctx.beginPath();
    ctx.arc(toU(s.x), toV(s.z), 3.8, 0, Math.PI * 2);
    ctx.fill();
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createWoodTexture(baseR = 76, baseG = 40, baseB = 22): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = `rgb(${baseR},${baseG},${baseB})`;
  ctx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 2) {
    const wave = Math.sin(y * 0.065) * 14 + Math.sin(y * 0.019) * 20 + (Math.random() - 0.5) * 5;
    const r = Math.max(18, Math.min(130, Math.round(baseR + wave)));
    const g = Math.max(10, Math.min(85, Math.round(baseG + wave * 0.55)));
    const b = Math.max(6, Math.min(55, Math.round(baseB + wave * 0.3)));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(0, y, 512, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCarpetTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#381519'; // classic rich burgundy snooker hall carpet
  ctx.fillRect(0, 0, 512, 512);

  // Subtle gold/crimson diamond weave
  ctx.strokeStyle = 'rgba(180, 130, 55, 0.14)';
  ctx.lineWidth = 2;
  const step = 64;
  for (let y = 0; y <= 512; y += step) {
    for (let x = 0; x <= 512; x += step) {
      ctx.beginPath();
      ctx.moveTo(x + step / 2, y);
      ctx.lineTo(x + step, y + step / 2);
      ctx.lineTo(x + step / 2, y + step);
      ctx.lineTo(x, y + step / 2);
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = 'rgba(212, 175, 55, 0.08)';
      ctx.beginPath();
      ctx.arc(x + step / 2, y + step / 2, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWainscotWallTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Upper warm dark sage-emerald plaster wall
  ctx.fillStyle = '#203128';
  ctx.fillRect(0, 0, 512, 310);
  // Subtle warm wallpaper grain
  for (let i = 0; i < 4000; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,245,220,0.025)' : 'rgba(0,0,0,0.04)';
    ctx.fillRect(Math.random() * 512, Math.random() * 310, 3, 2);
  }
  // Vertical subtle club stripes
  ctx.fillStyle = 'rgba(212, 175, 55, 0.045)';
  for (let x = 0; x < 512; x += 32) {
    ctx.fillRect(x, 0, 6, 310);
  }

  // Brass picture/dado rail divider
  ctx.fillStyle = '#9b7b2d';
  ctx.fillRect(0, 306, 512, 8);

  // Lower warm walnut wood wainscoting panels
  ctx.fillStyle = '#3b2013';
  ctx.fillRect(0, 314, 512, 198);
  for (let x = 16; x < 512; x += 128) {
    ctx.fillStyle = '#4a2918';
    ctx.fillRect(x, 336, 96, 152);
    ctx.strokeStyle = '#2a150b';
    ctx.lineWidth = 4;
    ctx.strokeRect(x, 336, 96, 152);
    ctx.strokeStyle = 'rgba(212, 175, 55, 0.18)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 6, 342, 84, 140);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(3, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(0,0,0,0.58)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.28)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

/**
 * Generates high-craft phenolic Aramith Pro-Cup ball textures.
 * Cue ball features the iconic 6 ruby TV pro-cup dots so players can visually
 * watch side English, topspin, screw, and massé swerve rotate in real time!
 */
function createBallTexture(color: BallColorName): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const baseHex = BALL_HEX[color];

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 512, 256);

  // Subtle phenolic resin depth gradient (top slightly brighter ivory tint)
  const shade = ctx.createLinearGradient(0, 0, 0, 256);
  shade.addColorStop(0, 'rgba(255,255,255,0.09)');
  shade.addColorStop(0.5, 'rgba(255,255,255,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.14)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 512, 256);

  if (color === 'cue') {
    // Classic Aramith Pro-Cup 6-dot pattern (4 around equator + 2 at poles)
    ctx.fillStyle = '#c81d25';
    const dotR = 16;
    [64, 192, 320, 448].forEach((x) => {
      ctx.beginPath();
      ctx.arc(x, 128, dotR, 0, Math.PI * 2);
      ctx.fill();
    });
    // Poles stretched properly in equirectangular projection
    ctx.fillRect(0, 0, 512, 16);
    ctx.fillRect(0, 240, 512, 16);
  } else {
    // Tiny subtle sheen micro-specks so rolling spin is subtly readable on coloured balls
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = color === 'black' ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.03)';
      ctx.beginPath();
      ctx.arc(Math.random() * 512, Math.random() * 256, 3 + Math.random() * 6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates a realistic studio/snooker-hall environment map using PMREMGenerator
 * so every glossy phenolic ball reflects the bright overhead canopy lamps and warm wood room!
 */
function createRoomEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#2a221c');

  // Bright warm overhead snooker canopy softboxes (appear as crisp highlights on every ball!)
  const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.5, 4.2, 3.6) });
  [-1.8, 0, 1.8].forEach((x) => {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.7), stripMat);
    strip.position.set(x, 4.0, 0);
    strip.rotation.x = Math.PI / 2;
    envScene.add(strip);
  });

  // Warm glowing side wall sconce bounces
  const wallGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.95, 0.55) });
  [-5, 5].forEach((z) => {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.6), wallGlowMat);
    panel.position.set(0, 1.4, z);
    panel.lookAt(0, 0, 0);
    envScene.add(panel);
  });

  // Subtle green baize bounce from underneath
  const greenBounce = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 8),
    new THREE.MeshBasicMaterial({ color: '#14693a' })
  );
  greenBounce.position.set(0, -1.5, 0);
  greenBounce.rotation.x = -Math.PI / 2;
  envScene.add(greenBounce);

  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  return rt.texture;
}

function createWallScoreboardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#18241d';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#c8a23b';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 492, 236);

  ctx.fillStyle = '#d4af37';
  ctx.font = 'bold 28px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('CRUCIBLE CLUB · 147', 256, 58);

  ctx.strokeStyle = 'rgba(212,175,55,0.4)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(40, 78);
  ctx.lineTo(472, 78);
  ctx.stroke();

  ctx.fillStyle = '#efe9dc';
  ctx.font = '20px sans-serif';
  ctx.fillText('HIGHEST BREAKS', 256, 118);

  ctx.fillStyle = '#a7f3d0';
  ctx.font = 'bold 42px Georgia, serif';
  ctx.fillText('147  ·  142  ·  138', 256, 178);

  ctx.fillStyle = '#c8c0ad';
  ctx.font = '14px sans-serif';
  ctx.fillText('ESTABLISHED · BRITISH SNOOKER HALL', 256, 218);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const SnookerScene: React.FC<SnookerSceneProps> = ({
  ballsRef,
  shotInput,
  prediction,
  cameraMode,
  showCueAndGuides,
  cuePullPower,
  cueStrikeAnimRef,
  ballInHand,
  freePlacement,
  isSimulating = false,
  isBotTurn = false,
  guideLevel = 'FULL',
  targetZones,
  camResetToken = 0,
  onCameraViewChange,
  onAimDrag,
  onPlaceCueBall,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const propsRef = useRef({
    shotInput,
    prediction,
    cameraMode,
    showCueAndGuides,
    cuePullPower,
    ballInHand,
    freePlacement,
    isSimulating,
    isBotTurn,
    guideLevel,
    targetZones,
    camResetToken,
    onCameraViewChange,
    onAimDrag,
    onPlaceCueBall,
  });
  propsRef.current = {
    shotInput,
    prediction,
    cameraMode,
    showCueAndGuides,
    cuePullPower,
    ballInHand,
    freePlacement,
    isSimulating,
    isBotTurn,
    guideLevel,
    targetZones,
    camResetToken,
    onCameraViewChange,
    onAimDrag,
    onPlaceCueBall,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Scene & Renderer with warm British snooker hall atmosphere (never pitch black!)
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#231914');
    scene.fog = new THREE.Fog('#231914', 6.5, 16);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.94;
    container.appendChild(renderer.domElement);

    // Real studio environment reflections for glossy Aramith balls & brass!
    scene.environment = createRoomEnvironment(renderer);

    const camera = new THREE.PerspectiveCamera(
      46,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.04,
      40
    );

    // --- CALIBRATED WARM BRITISH SNOOKER HALL LIGHTING (no glare washout!) ---
    const ambient = new THREE.AmbientLight('#f0e2ce', 0.25);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight('#f5ecde', '#3d2216', 0.34);
    scene.add(hemi);

    // Overhead canopy pool of balanced soft light across the baize
    const canopySpot = new THREE.SpotLight('#fff6e5', 6.8, 16, Math.PI * 0.58, 0.85, 1.35);
    canopySpot.position.set(0, 2.55, 0);
    canopySpot.target.position.set(0, 0, 0);
    canopySpot.castShadow = true;
    canopySpot.shadow.mapSize.set(1024, 1024);
    canopySpot.shadow.bias = -0.0005;
    scene.add(canopySpot);
    scene.add(canopySpot.target);

    // Warm wall sconce fixtures (visual glowing bulbs + brass backplates)
    const sconcePositions: Array<[number, number, number]> = [
      [-2.2, 1.65, -3.55],
      [2.2, 1.65, -3.55],
      [-2.2, 1.65, 3.55],
      [2.2, 1.65, 3.55],
      [-4.65, 1.65, 0],
      [4.65, 1.65, 0],
    ];
    const sconceGlowMat = new THREE.MeshBasicMaterial({ color: '#ffd996' });
    const brassMat = new THREE.MeshStandardMaterial({
      color: '#dfb84b',
      metalness: 0.9,
      roughness: 0.22,
    });
    sconcePositions.forEach(([sx, sy, sz]) => {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 10), sconceGlowMat);
      lamp.position.set(sx, sy, sz);
      scene.add(lamp);
      const backplate = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.03, 14), brassMat);
      backplate.position.set(sx, sy - 0.08, sz);
      scene.add(backplate);
    });
    // Gentle warm ambient room fill lighting walls & carpet without washing out green baize
    const warmFillNorth = new THREE.PointLight('#ffd28a', 2.9, 14, 1.5);
    warmFillNorth.position.set(0, 1.9, -2.75);
    scene.add(warmFillNorth);
    const warmFillSouth = new THREE.PointLight('#ffd28a', 2.9, 14, 1.5);
    warmFillSouth.position.set(0, 1.9, 2.75);
    scene.add(warmFillSouth);

    // --- ROOM ARCHITECTURE ---
    const roomW = 9.8;
    const roomD = 7.4;
    const roomH = 3.6;

    // Burgundy club carpet floor
    const carpet = new THREE.Mesh(
      new THREE.PlaneGeometry(roomW, roomD),
      new THREE.MeshStandardMaterial({
        map: createCarpetTexture(),
        roughness: 0.95,
        metalness: 0.0,
      })
    );
    carpet.rotation.x = -Math.PI / 2;
    carpet.position.y = -TABLE_HEIGHT;
    carpet.receiveShadow = true;
    scene.add(carpet);

    // Warm dark-wood wainscoted walls
    const wallTex = createWainscotWallTexture();
    const wallMat = new THREE.MeshStandardMaterial({
      map: wallTex,
      roughness: 0.78,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    const addWall = (w: number, h: number, x: number, y: number, z: number, ry: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), wallMat);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      scene.add(m);
    };
    const wallMidY = -TABLE_HEIGHT + roomH / 2;
    addWall(roomW, roomH, 0, wallMidY, -roomD / 2, 0);
    addWall(roomW, roomH, 0, wallMidY, roomD / 2, Math.PI);
    addWall(roomD, roomH, -roomW / 2, wallMidY, 0, Math.PI / 2);
    addWall(roomD, roomH, roomW / 2, wallMidY, 0, -Math.PI / 2);

    // Warm wood ceiling
    const ceiling = new THREE.Mesh(
      new THREE.PlaneGeometry(roomW, roomD),
      new THREE.MeshStandardMaterial({ color: '#2b1f18', roughness: 0.88 })
    );
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.y = -TABLE_HEIGHT + roomH;
    scene.add(ceiling);

    // Vintage framed scoreboard on East (black-end) wall
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(1.9, 0.95),
      new THREE.MeshStandardMaterial({ map: createWallScoreboardTexture(), roughness: 0.5 })
    );
    board.position.set(roomW / 2 - 0.04, 1.32, 0);
    board.rotation.y = -Math.PI / 2;
    scene.add(board);

    // Wall-mounted wooden cue rack on North wall holding 6 spare cues
    const rackWood = new THREE.MeshStandardMaterial({ color: '#452414', roughness: 0.4 });
    const rackTop = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.08, 0.12), rackWood);
    rackTop.position.set(0, 1.48, -roomD / 2 + 0.08);
    scene.add(rackTop);
    const rackBot = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.08, 0.14), rackWood);
    rackBot.position.set(0, 0.18, -roomD / 2 + 0.09);
    scene.add(rackBot);
    for (let i = 0; i < 6; i++) {
      const cx = -0.5 + i * 0.2;
      const spareCue = new THREE.Mesh(
        new THREE.CylinderGeometry(0.008, 0.015, 1.46, 10),
        new THREE.MeshStandardMaterial({ color: i % 2 === 0 ? '#e3c898' : '#3a1f12', roughness: 0.35 })
      );
      spareCue.position.set(cx, 0.85, -roomD / 2 + 0.1);
      scene.add(spareCue);
    }

    // Classic Multi-Shade Brass & Emerald Glass Overhead Snooker Canopy (grouped so wide broadcast cameras can hide it cleanly)
    const canopyGroup = new THREE.Group();
    const shadeMat = new THREE.MeshStandardMaterial({
      color: '#0e6939',
      roughness: 0.24,
      metalness: 0.25,
      side: THREE.DoubleSide,
    });
    const canopyBar = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 2.75, 12), brassMat);
    canopyBar.rotation.z = Math.PI / 2;
    canopyBar.position.set(0, 2.15, 0);
    canopyGroup.add(canopyBar);

    [-1.12, 0, 1.12].forEach((lx) => {
      const shade = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.22, 24, 1, true), shadeMat);
      shade.position.set(lx, 2.04, 0);
      canopyGroup.add(shade);
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 12, 10),
        new THREE.MeshBasicMaterial({ color: '#fff8e2' })
      );
      bulb.position.set(lx, 1.98, 0);
      canopyGroup.add(bulb);
      const trim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.01, 8, 24), brassMat);
      trim.rotation.x = Math.PI / 2;
      trim.position.set(lx, 1.93, 0);
      canopyGroup.add(trim);
    });
    [-0.9, 0.9].forEach((rx) => {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.72, 8), brassMat);
      rod.position.set(rx, 2.48, 0);
      canopyGroup.add(rod);
    });
    scene.add(canopyGroup);

    // --- TABLE STRUCTURE (MATCHES EXACT PHYSICS GEOMETRY!) ---
    const woodMat = new THREE.MeshStandardMaterial({
      map: createWoodTexture(82, 42, 24),
      roughness: 0.26,
      metalness: 0.08,
    });
    const cushionMat = new THREE.MeshStandardMaterial({
      color: '#0d562f',
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.2,
    });

    // Baize playing surface with 6 REAL OPEN POCKET HOLES cut cleanly via THREE.Shape!
    // Outer margin stays tucked inside the mahogany frame so all 6 holes are strictly interior (zero earcut issues).
    const baizeTex = createBaizeTexture();
    baizeTex.wrapS = THREE.ClampToEdgeWrapping;
    baizeTex.wrapT = THREE.ClampToEdgeWrapping;

    const margin = 0.14;
    const baizeShape = new THREE.Shape();
    baizeShape.moveTo(-TABLE_HALF_LEN - margin, -TABLE_HALF_WID - margin);
    baizeShape.lineTo(TABLE_HALF_LEN + margin, -TABLE_HALF_WID - margin);
    baizeShape.lineTo(TABLE_HALF_LEN + margin, TABLE_HALF_WID + margin);
    baizeShape.lineTo(-TABLE_HALF_LEN - margin, TABLE_HALF_WID + margin);
    baizeShape.closePath();

    POCKETS.forEach((p) => {
      const r = (p.isMiddle ? MIDDLE_POCKET_RADIUS : CORNER_POCKET_RADIUS) * 1.06;
      const hole = new THREE.Path();
      // Shape XY maps to world (x, -z) when rotated -PI/2 around X
      hole.absarc(p.x, -p.z, r, 0, Math.PI * 2, true);
      baizeShape.holes.push(hole);
    });

    const baizeGeo = new THREE.ShapeGeometry(baizeShape, 24);
    const bPos = baizeGeo.attributes.position;
    const bUvs = new Float32Array(bPos.count * 2);
    for (let i = 0; i < bPos.count; i++) {
      const sx = bPos.getX(i);
      const sy = bPos.getY(i);
      bUvs[i * 2] = (sx + TABLE_HALF_LEN) / TABLE_LENGTH;
      bUvs[i * 2 + 1] = (sy + TABLE_HALF_WID) / TABLE_WIDTH;
    }
    baizeGeo.setAttribute('uv', new THREE.BufferAttribute(bUvs, 2));

    const tablePlane = new THREE.Mesh(
      baizeGeo,
      new THREE.MeshStandardMaterial({
        map: baizeTex,
        roughness: 0.99,
        metalness: 0.0,
        envMapIntensity: 0.10,
      })
    );
    tablePlane.rotation.x = -Math.PI / 2;
    tablePlane.receiveShadow = true;
    scene.add(tablePlane);

    // Glowing D-zone highlight when ball-in-hand
    const dHighlightMat = new THREE.MeshBasicMaterial({
      color: '#facc15',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
    });
    const dHighlight = new THREE.Mesh(
      new THREE.RingGeometry(D_RADIUS - 0.015, D_RADIUS + 0.008, 48, 1, Math.PI * 0.5, Math.PI),
      dHighlightMat
    );
    dHighlight.rotation.x = -Math.PI / 2;
    dHighlight.position.set(BAULK_X, 0.003, 0);
    scene.add(dHighlight);

    // Pulsing cue-ball drag ring when player can slide cue ball
    const cueDragRingMat = new THREE.MeshBasicMaterial({
      color: '#fde047',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
    });
    const cueDragRing = new THREE.Mesh(
      new THREE.RingGeometry(BALL_RADIUS * 1.45, BALL_RADIUS * 1.85, 32),
      cueDragRingMat
    );
    cueDragRing.rotation.x = -Math.PI / 2;
    cueDragRing.position.y = 0.0035;
    scene.add(cueDragRing);

    const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      scene.add(m);
      return m;
    };

    // Split outer mahogany top rails cleanly around EVERY corner & middle pocket hole!
    const longRailZ = TABLE_HALF_WID + CUSHION_WIDTH + FRAME_WIDTH * 0.5;
    const shortRailX = TABLE_HALF_LEN + CUSHION_WIDTH + FRAME_WIDTH * 0.5;
    const railStart = MIDDLE_GAP + 0.022;
    const railEnd = TABLE_HALF_LEN - CORNER_GAP + 0.015;
    const halfRailLen = railEnd - railStart;
    const halfRailMidX = (railStart + railEnd) * 0.5;
    [-1, 1].forEach((side) => {
      addBox(halfRailLen, FRAME_HEIGHT, FRAME_WIDTH, -halfRailMidX, FRAME_HEIGHT * 0.5 - 0.01, side * longRailZ, woodMat);
      addBox(halfRailLen, FRAME_HEIGHT, FRAME_WIDTH, halfRailMidX, FRAME_HEIGHT * 0.5 - 0.01, side * longRailZ, woodMat);
    });
    const endRailLen = TABLE_WIDTH - CORNER_GAP * 2 + 0.028;
    [-1, 1].forEach((side) => {
      addBox(FRAME_WIDTH, FRAME_HEIGHT, endRailLen, side * shortRailX, FRAME_HEIGHT * 0.5 - 0.01, 0, woodMat);
    });

    // Lower table slate apron skirt beneath pocket holes so every pocket reads deep & truly open!
    addBox(TABLE_LENGTH + FRAME_WIDTH * 1.4, 0.16, TABLE_WIDTH + FRAME_WIDTH * 1.4, 0, -0.22, 0, woodMat);
    // Solid dark slate underside backing plate inside the pocket perimeter (just below pocket depth)
    addBox(TABLE_LENGTH + 0.02, 0.04, TABLE_WIDTH + 0.02, 0, -0.17, 0, new THREE.MeshStandardMaterial({ color: '#14110f', roughness: 0.9 }));

    // 8 Turned Mahogany Table Legs grounded cleanly on carpet
    const legH = TABLE_HEIGHT - 0.22;
    const legXs = [-1.52, -0.5, 0.5, 1.52];
    const legZs = [-0.82, 0.82];
    legXs.forEach((lx) => {
      legZs.forEach((lz) => {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.068, legH, 16), woodMat);
        leg.position.set(lx, -0.22 - legH / 2, lz);
        leg.castShadow = true;
        scene.add(leg);
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.08, 0.04, 16), brassMat);
        foot.position.set(lx, -TABLE_HEIGHT + 0.02, lz);
        scene.add(foot);
      });
    });

    // Build ALL 6 green cushion rubber rails DIRECTLY from CUSHION_SEGMENTS (100% exact physics match!)
    CUSHION_SEGMENTS.forEach((seg) => {
      const len = Math.hypot(seg.x2 - seg.x1, seg.z2 - seg.z1);
      const midX = (seg.x1 + seg.x2) / 2;
      const midZ = (seg.z1 + seg.z2) / 2;
      // Offset center outward behind the rubber nose face
      const cx = midX - seg.nx * (CUSHION_WIDTH * 0.5);
      const cz = midZ - seg.nz * (CUSHION_WIDTH * 0.5);
      if (Math.abs(seg.nx) > 0.5) {
        addBox(CUSHION_WIDTH, CUSHION_HEIGHT, len, cx, CUSHION_HEIGHT * 0.5, cz, cushionMat);
      } else {
        addBox(len, CUSHION_HEIGHT, CUSHION_WIDTH, cx, CUSHION_HEIGHT * 0.5, cz, cushionMat);
      }

      // Rounded rubber jaw knuckles at both ends of every rail segment
      [
        [seg.x1, seg.z1],
        [seg.x2, seg.z2],
      ].forEach(([ex, ez]) => {
        const knuckle = new THREE.Mesh(
          new THREE.CylinderGeometry(JAW_KNUCKLE_RADIUS, JAW_KNUCKLE_RADIUS, CUSHION_HEIGHT, 14),
          cushionMat
        );
        knuckle.position.set(ex - seg.nx * JAW_KNUCKLE_RADIUS, CUSHION_HEIGHT * 0.5, ez - seg.nz * JAW_KNUCKLE_RADIUS);
        scene.add(knuckle);
      });
    });

    // Authentic open tournament snooker pocket holes (deep drop shafts + subtle rim bevel + flush leather lips)
    const shaftWallMat = new THREE.MeshStandardMaterial({
      color: '#100c0b',
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.BackSide,
    });
    const holeFloorMat = new THREE.MeshBasicMaterial({ color: '#030303' });
    const slateLipMat = new THREE.MeshStandardMaterial({
      color: '#0e1310',
      roughness: 0.85,
      metalness: 0.05,
    });
    const leatherRimMat = new THREE.MeshStandardMaterial({
      color: '#1e1410',
      roughness: 0.72,
      metalness: 0.06,
      side: THREE.DoubleSide,
    });
    const leatherNetMat = new THREE.MeshStandardMaterial({
      color: '#2c1c14',
      roughness: 0.85,
      metalness: 0.0,
    });
    const antiqueBronzeMat = new THREE.MeshStandardMaterial({
      color: '#6b532b',
      metalness: 0.65,
      roughness: 0.45,
    });

    POCKETS.forEach((p) => {
      const r = (p.isMiddle ? MIDDLE_POCKET_RADIUS : CORNER_POCKET_RADIUS) * 1.06;

      // Open cylindrical inner wall so you actually see deep down INTO the pocket hole!
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(r, r * 0.88, 0.16, 26, 1, true),
        shaftWallMat
      );
      shaft.position.set(p.x, -0.078, p.z);
      scene.add(shaft);

      // Pitch-dark bottom floor deep inside the hole
      const floor = new THREE.Mesh(new THREE.CircleGeometry(r * 0.92, 24), holeFloorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(p.x, -0.155, p.z);
      scene.add(floor);

      // Crisp subtle beveled dark cutout rim right where the baize drops into the hole
      const lipRing = new THREE.Mesh(new THREE.RingGeometry(r * 0.96, r * 1.12, 28), slateLipMat);
      lipRing.rotation.x = -Math.PI / 2;
      lipRing.position.set(p.x, 0.0022, p.z);
      scene.add(lipRing);

      // Flush dark leather half-arc backing wall around the OUTSIDE of the pocket opening
      const outwardAngle = p.isMiddle
        ? p.z < 0 ? -Math.PI / 2 : Math.PI / 2
        : Math.atan2(p.z, p.x);

      const leatherArc = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 1.15, r * 1.08, FRAME_HEIGHT - 0.008, 22, 1, true, -Math.PI * 0.56, Math.PI * 1.12),
        leatherRimMat
      );
      leatherArc.rotation.y = -outwardAngle + Math.PI / 2;
      leatherArc.position.set(p.x, (FRAME_HEIGHT - 0.008) * 0.5 - 0.012, p.z);
      scene.add(leatherArc);

      // Subtle flat flush antique-bronze cap plate seated right into the wooden frame top around back
      const capPlate = new THREE.Mesh(
        new THREE.RingGeometry(r * 0.98, r * 1.38, 24, 1, -Math.PI * 0.54, Math.PI * 1.08),
        antiqueBronzeMat
      );
      capPlate.rotation.x = -Math.PI / 2;
      capPlate.rotation.z = -outwardAngle;
      capPlate.position.set(p.x, FRAME_HEIGHT - 0.009, p.z);
      scene.add(capPlate);

      // Soft dark leather/cord pocket net tucked cleanly underneath the apron
      const net = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.84, r * 0.52, 0.18, 16), leatherNetMat);
      net.position.set(p.x, -0.22, p.z);
      scene.add(net);
    });

    // Inlaid brass rail sights & resting blue Triangle chalk cube
    for (let i = -3; i <= 3; i++) {
      if (i === 0) continue;
      const sx = i * (TABLE_LENGTH / 8);
      [-1, 1].forEach((side) => {
        const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.004, 12), brassMat);
        dot.position.set(sx, FRAME_HEIGHT - 0.007, side * (TABLE_HALF_WID + CUSHION_WIDTH + FRAME_WIDTH * 0.5));
        scene.add(dot);
      });
    }
    const chalk = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.025, 0.025),
      new THREE.MeshStandardMaterial({ color: '#1d4ed8', roughness: 0.92 })
    );
    chalk.position.set(-1.35, FRAME_HEIGHT + 0.003, TABLE_HALF_WID + CUSHION_WIDTH + FRAME_WIDTH * 0.55);
    chalk.rotation.y = 0.4;
    scene.add(chalk);

    // --- PHOTOREALISTIC BALLS + REAL SPIN ROTATION + SOFT CONTACT SHADOWS ---
    const ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 28, 20);
    const shadowTex = createSoftShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(BALL_RADIUS * 2.55, BALL_RADIUS * 2.55);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });

    const ballTexCache = new Map<BallColorName, THREE.CanvasTexture>();
    const getBallTex = (color: BallColorName) => {
      if (!ballTexCache.has(color)) ballTexCache.set(color, createBallTexture(color));
      return ballTexCache.get(color)!;
    };

    const ballMeshes = new Map<string, THREE.Mesh>();
    const shadowMeshes = new Map<string, THREE.Mesh>();
    const pottedAnimStart = new Map<string, number>();
    const tmpAxis = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    let prevBallTime = performance.now();

    const syncBallMeshes = (balls: BallState[], dtSec: number, nowMs: number) => {
      balls.forEach((b) => {
        let mesh = ballMeshes.get(b.id);
        let shadow = shadowMeshes.get(b.id);
        if (!mesh) {
          const mat = new THREE.MeshPhysicalMaterial({
            map: getBallTex(b.color),
            roughness: 0.06,
            metalness: 0.02,
            clearcoat: 1.0,
            clearcoatRoughness: 0.035,
            envMapIntensity: b.color === 'black' ? 1.85 : 1.35,
          });
          mesh = new THREE.Mesh(ballGeo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = false;
          scene.add(mesh);
          ballMeshes.set(b.id, mesh);
        }
        if (!shadow) {
          shadow = new THREE.Mesh(shadowGeo, shadowMat);
          shadow.rotation.x = -Math.PI / 2;
          shadow.position.y = 0.0014;
          scene.add(shadow);
          shadowMeshes.set(b.id, shadow);
        }

        if (b.potted) {
          shadow.visible = false;
          if (!pottedAnimStart.has(b.id)) pottedAnimStart.set(b.id, nowMs);
          const elapsed = nowMs - pottedAnimStart.get(b.id)!;
          if (elapsed < 260 && b.pocketId) {
            const p = POCKETS.find((pk) => pk.id === b.pocketId);
            if (p) {
              const t = Math.min(1, elapsed / 260);
              const easeIn = t * t;
              mesh.visible = true;
              mesh.position.set(
                b.x + (p.x - b.x) * t,
                BALL_RADIUS - easeIn * 0.16,
                b.z + (p.z - b.z) * t
              );
              return;
            }
          }
          mesh.visible = false;
          return;
        }

        pottedAnimStart.delete(b.id);
        mesh.visible = true;
        shadow.visible = true;
        mesh.position.set(b.x, b.y + BALL_RADIUS, b.z);

        // Rotate the 3D ball quaternion by its real angular velocity (wx, wy, wz)!
        const wMag = Math.hypot(b.wx, b.wy, b.wz);
        if (wMag > 0.05 && dtSec > 0) {
          tmpAxis.set(b.wx / wMag, b.wy / wMag, b.wz / wMag);
          tmpQuat.setFromAxisAngle(tmpAxis, Math.min(0.8, wMag * dtSec));
          mesh.quaternion.premultiply(tmpQuat);
        }

        shadow.position.set(b.x, 0.0015, b.z);
        const scale = Math.max(0.5, 1 - b.y * 1.9);
        shadow.scale.setScalar(scale);
      });
    };

    // --- AUTHENTIC SLENDER 3D BRITISH SNOOKER CUE STICK ---
    // Note: rotating a vertical CylinderGeometry by -PI/2 around Z maps local +Y (radiusTop)
    // to +X (tip end) and local -Y (radiusBottom) to -X (butt end).
    // Real snooker cue proportions (~1.48 m long, ~9 mm tip tapering smoothly to ~29 mm butt).
    const cueGroup = new THREE.Group();
    const cueLen = 1.48;
    const tipLen = 0.008;
    const ferruleLen = 0.019;
    const shaftLen = cueLen * 0.61;
    const collarLen = 0.024;
    const buttLen = cueLen - tipLen - ferruleLen - shaftLen - collarLen;

    const tip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0042, 0.0047, tipLen, 16),
      new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.88 })
    );
    tip.rotation.z = -Math.PI / 2;
    tip.position.x = -tipLen * 0.5;
    cueGroup.add(tip);

    const ferrule = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0047, 0.0049, ferruleLen, 16),
      brassMat
    );
    ferrule.rotation.z = -Math.PI / 2;
    ferrule.position.x = -(tipLen + ferruleLen * 0.5);
    cueGroup.add(ferrule);

    const shaftGeo = new THREE.CylinderGeometry(0.0049, 0.0078, shaftLen, 18);
    const shaftMat = new THREE.MeshStandardMaterial({
      color: '#efd8aa',
      roughness: 0.28,
      metalness: 0.04,
      emissive: '#3d2e16',
      emissiveIntensity: 0.14,
    });
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    shaft.rotation.z = -Math.PI / 2;
    shaft.position.x = -(tipLen + ferruleLen + shaftLen * 0.5);
    shaft.castShadow = true;
    cueGroup.add(shaft);

    const jointCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0079, 0.0081, collarLen, 16),
      brassMat
    );
    jointCollar.rotation.z = -Math.PI / 2;
    jointCollar.position.x = -(tipLen + ferruleLen + shaftLen + collarLen * 0.5);
    cueGroup.add(jointCollar);

    const buttGeo = new THREE.CylinderGeometry(0.0081, 0.0145, buttLen, 18);
    const buttMat = new THREE.MeshStandardMaterial({
      color: '#2d140c',
      roughness: 0.22,
      metalness: 0.12,
    });
    const butt = new THREE.Mesh(buttGeo, buttMat);
    butt.rotation.z = -Math.PI / 2;
    butt.position.x = -(tipLen + ferruleLen + shaftLen + collarLen + buttLen * 0.5);
    butt.castShadow = true;
    cueGroup.add(butt);

    const cuePivot = new THREE.Group();
    const cueElevPivot = new THREE.Group();
    cueElevPivot.add(cueGroup);
    cuePivot.add(cueElevPivot);
    scene.add(cuePivot);

    // --- SNOOKER STARS-STYLE CRISP 3D TAPERED AIMING RIBBONS ---
    const createRibbonMesh = (color: string, opacity: number) => {
      const geo = new THREE.BufferGeometry();
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 3;
      return mesh;
    };

    const updateRibbon = (
      mesh: THREE.Mesh,
      pts: { x: number; y: number; z: number }[],
      startHalfW: number,
      endHalfW: number,
      yLift: number
    ) => {
      if (pts.length < 2) {
        mesh.visible = false;
        return;
      }
      const n = pts.length;
      const positions = new Float32Array(n * 2 * 3);
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const hw = startHalfW + (endHalfW - startHalfW) * t;
        const pPrev = pts[Math.max(0, i - 1)];
        const pNext = pts[Math.min(n - 1, i + 1)];
        let tx = pNext.x - pPrev.x;
        let tz = pNext.z - pPrev.z;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen;
        tz /= tLen;
        // Perpendicular unit vector on XZ plane
        const nx = -tz;
        const nz = tx;
        const base = i * 6;
        positions[base + 0] = pts[i].x + nx * hw;
        positions[base + 1] = yLift;
        positions[base + 2] = pts[i].z + nz * hw;
        positions[base + 3] = pts[i].x - nx * hw;
        positions[base + 4] = yLift;
        positions[base + 5] = pts[i].z - nz * hw;
      }
      const indices: number[] = [];
      for (let i = 0; i < n - 1; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, c, b, b, c, d);
      }
      mesh.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      mesh.geometry.setIndex(indices);
      mesh.geometry.computeBoundingSphere();
      mesh.visible = true;
    };

    // Main translucent tapered lane (ball-width at cue ball -> refined width at ghost ball)
    const cueBeam = createRibbonMesh('#f8fafc', 0.34);
    // Crisp bright center spine line inside the beam (super readable on mobile & desktop)
    const cueSpine = createRibbonMesh('#ffffff', 0.72);
    // Short crisp object-ball departure stub (never stretches all the way into the pocket!)
    const objectStub = createRibbonMesh('#ffffff', 0.85);
    // Short subtle post-impact cue-ball departure stub
    const postCueStub = createRibbonMesh('#7dd3fc', 0.65);
    scene.add(cueBeam, cueSpine, objectStub, postCueStub);

    const ghostRing = new THREE.Mesh(
      new THREE.RingGeometry(BALL_RADIUS * 0.82, BALL_RADIUS * 1.12, 32),
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      })
    );
    ghostRing.rotation.x = -Math.PI / 2;
    ghostRing.renderOrder = 4;
    ghostRing.visible = false;
    scene.add(ghostRing);

    const ghostDot = new THREE.Mesh(
      new THREE.CircleGeometry(BALL_RADIUS * 0.22, 16),
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      })
    );
    ghostDot.rotation.x = -Math.PI / 2;
    ghostDot.renderOrder = 4;
    ghostDot.visible = false;
    scene.add(ghostDot);

    // Amber stop ring shown when pulling cue too gently to reach the object ball
    const cueStopRing = new THREE.Mesh(
      new THREE.RingGeometry(BALL_RADIUS * 0.7, BALL_RADIUS * 1.15, 28),
      new THREE.MeshBasicMaterial({
        color: '#fbbf24',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      })
    );
    cueStopRing.rotation.x = -Math.PI / 2;
    cueStopRing.renderOrder = 5;
    cueStopRing.visible = false;
    scene.add(cueStopRing);

    // Reusable glowing baize target zone rings for Snooker Academy drills
    const targetZoneMeshes = Array.from({ length: 4 }, () => {
      const group = new THREE.Group();
      const fillMat = new THREE.MeshBasicMaterial({
        color: '#22c55e',
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ringMat = new THREE.MeshBasicMaterial({
        color: '#4ade80',
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const fill = new THREE.Mesh(new THREE.CircleGeometry(1, 40), fillMat);
      fill.rotation.x = -Math.PI / 2;
      fill.position.y = 0.0026;
      fill.renderOrder = 2;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 48), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.0029;
      ring.renderOrder = 2;
      group.add(fill, ring);
      group.visible = false;
      scene.add(group);
      return { group, fillMat, ringMat };
    });

    // Camera smoothing state
    const camPos = new THREE.Vector3(-2.95, 1.05, 0.15);
    const camLook = new THREE.Vector3(0.0, 0.02, 0);
    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    // Pointer interaction:
    // - Drag cue ball (when in D / free placement) to place ball
    // - Horizontal drag -> smooth velocity-adaptive fine aiming
    // - Vertical drag DOWN -> slightly higher & lateral aiming view (easier cut angle!)
    // - Vertical drag UP   -> wide elevated view of the whole table!
    // - Double-tap / double-click -> reset back to low default aiming view
    const raycaster = new THREE.Raycaster();
    const tablePlaneMath = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    let interactionMode: 'NONE' | 'PENDING' | 'AIM' | 'CAM_TILT' | 'ORBIT' | 'PLACE_CUE' = 'NONE';
    let startX = 0;
    let startY = 0;
    let lastPointerX = 0;
    let lastPointerY = 0;
    let smoothAimDx = 0;
    let viewTilt = 0; // -1 = Wide Table (photo-3), 0 = Low Aim (photo-1), +1 = Pocket Peek (springs back on release!)
    let orbitYaw = Math.PI; // free look-around azimuth (radians around focus)
    let orbitPitch = 0.56;  // free look-around elevation (radians above horizon)
    let orbitDist = 3.25;   // free look-around distance (meters)
    let prevCamMode: CameraMode = propsRef.current.cameraMode;
    const activeTouches = new Map<number, { x: number; y: number }>();
    let lastPinchDist: number | null = null;
    let lastSeenResetToken = propsRef.current.camResetToken;
    let wasSimulating = false;
    let shotStartPottedCount = 0;
    let shotPottedAt: number | null = null;
    const shotLockedPos = new THREE.Vector3(0, 2.32, 2.85);
    const shotLockedLook = new THREE.Vector3(0, 0.02, 0);
    let shotUsesFixedCamera = false;
    const botLockedPos = new THREE.Vector3(0, 2.32, 2.85);
    const botLockedLook = new THREE.Vector3(0, 0.02, 0);
    let wasBotTurn = false;
    let lastTapTime = 0;
    let labelClearTimer: number | null = null;

    const showToast = (label: string, holdMs = 1100) => {
      const cb = propsRef.current.onCameraViewChange;
      if (!cb) return;
      cb(label);
      if (labelClearTimer !== null) window.clearTimeout(labelClearTimer);
      labelClearTimer = window.setTimeout(() => {
        propsRef.current.onCameraViewChange?.(null);
      }, holdMs);
    };

    const showViewLabel = (tilt: number, holdMs = 1100) => {
      const label =
        tilt > 0.25
          ? 'Pocket View · Release to return'
          : tilt < -0.28
          ? 'Wide Table · Double-tap to reset'
          : 'Low Aim View';
      showToast(label, holdMs);
    };

    const getTablePoint = (clientX: number, clientY: number): THREE.Vector3 | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      return raycaster.ray.intersectPlane(tablePlaneMath, hit);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouches.size === 2) {
          const pts = Array.from(activeTouches.values());
          lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        }
      }

      const { ballInHand: bih, freePlacement: fp, onPlaceCueBall: placeCb, cameraMode: cMode } = propsRef.current;

      // In Look Around mode, drag anywhere to orbit 360° around the table without changing aim!
      if (cMode === 'FREE') {
        const nowMs = performance.now();
        if (nowMs - lastTapTime < 280) {
          orbitYaw = propsRef.current.shotInput.aimAngle + Math.PI;
          orbitPitch = 0.56;
          orbitDist = 3.25;
          showToast('Look Around reset', 900);
        }
        lastTapTime = nowMs;
        interactionMode = 'ORBIT';
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        renderer.domElement.setPointerCapture(e.pointerId);
        return;
      }

      if (bih || fp) {
        const pt = getTablePoint(e.clientX, e.clientY);
        const cue = ballsRef.current.find((b) => b.color === 'cue');
        if (pt && cue && !cue.potted) {
          const distToCue = Math.hypot(pt.x - cue.x, pt.z - cue.z);
          const insideDClick = pt.x <= BAULK_X + 0.05 && Math.hypot(pt.x - BAULK_X, pt.z) <= D_RADIUS + 0.08;
          if (fp || distToCue < 0.14 || (bih && insideDClick)) {
            interactionMode = 'PLACE_CUE';
            placeCb(pt.x, pt.z);
            renderer.domElement.setPointerCapture(e.pointerId);
            return;
          }
        }
      }

      // Quick double-tap resets vertical camera angle back to crisp Low Aim view
      const nowMs = performance.now();
      if (nowMs - lastTapTime < 280 && Math.abs(viewTilt) > 0.12) {
        viewTilt = 0;
        showViewLabel(0, 900);
      }
      lastTapTime = nowMs;

      interactionMode = 'PENDING';
      startX = e.clientX;
      startY = e.clientY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      smoothAimDx = 0;
      renderer.domElement.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && activeTouches.has(e.pointerId)) {
        activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouches.size === 2 && propsRef.current.cameraMode === 'FREE') {
          const pts = Array.from(activeTouches.values());
          const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          if (lastPinchDist !== null) {
            orbitDist = Math.max(1.45, Math.min(5.6, orbitDist - (d - lastPinchDist) * 0.01));
          }
          lastPinchDist = d;
          return;
        }
      }

      if (interactionMode === 'PLACE_CUE') {
        const pt = getTablePoint(e.clientX, e.clientY);
        if (pt) propsRef.current.onPlaceCueBall(pt.x, pt.z);
        return;
      }

      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;

      if (interactionMode === 'ORBIT') {
        orbitYaw += dx * 0.0065;
        orbitPitch = Math.max(0.14, Math.min(1.26, orbitPitch + dy * 0.0055));
        return;
      }

      if (interactionMode === 'PENDING') {
        const totalDx = e.clientX - startX;
        const totalDy = e.clientY - startY;
        if (Math.hypot(totalDx, totalDy) < 6) return;
        // Lock cleanly into vertical camera tilt OR horizontal aim so they never fight!
        if (
          propsRef.current.cameraMode === 'PLAYER' &&
          Math.abs(totalDy) > Math.abs(totalDx) * 1.15
        ) {
          interactionMode = 'CAM_TILT';
        } else {
          interactionMode = 'AIM';
          smoothAimDx = 0;
        }
      }

      if (interactionMode === 'CAM_TILT') {
        // Pull DOWN (dy > 0) -> +1 (Pocket View — automatically rebounds on release!)
        // Push UP   (dy < 0) -> -1 (Wide Table overview)
        viewTilt = Math.max(-1, Math.min(1, viewTilt + dy * 0.0068));
        showViewLabel(viewTilt, 1000);
        return;
      }

      if (interactionMode === 'AIM') {
        // Smooth finger/mouse jitter via low-pass filter + ultra-fine sensitivity curve
        smoothAimDx = smoothAimDx * 0.50 + dx * 0.50;
        const absDx = Math.abs(smoothAimDx);
        const t = Math.min(1, Math.max(0, (absDx - 2.0) / 22));
        const smoothCurve = t * t * (3 - 2 * t); // smoothstep easing
        const baseMin = propsRef.current.cameraMode === 'OVERHEAD' ? 0.00026 : 0.00016;
        const baseMax = propsRef.current.cameraMode === 'OVERHEAD' ? 0.0023 : 0.0018;
        const sens = baseMin + (baseMax - baseMin) * smoothCurve;
        propsRef.current.onAimDrag(smoothAimDx * sens);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        activeTouches.delete(e.pointerId);
        if (activeTouches.size < 2) lastPinchDist = null;
      }
      if (interactionMode === 'CAM_TILT' && viewTilt > 0) {
        if (labelClearTimer !== null) window.clearTimeout(labelClearTimer);
        labelClearTimer = window.setTimeout(() => {
          propsRef.current.onCameraViewChange?.(null);
        }, 250);
      }
      interactionMode = 'NONE';
      smoothAimDx = 0;
    };

    const onWheel = (e: WheelEvent) => {
      if (propsRef.current.cameraMode !== 'FREE') return;
      e.preventDefault();
      orbitDist = Math.max(1.45, Math.min(5.6, orbitDist + e.deltaY * 0.0026));
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    const onResize = () => {
      if (!container) return;
      camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    window.addEventListener('resize', onResize);

    // Render loop
    let rafId = 0;
    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dtSec = Math.min(0.05, Math.max(0.001, (now - prevBallTime) / 1000));
      prevBallTime = now;

      const balls = ballsRef.current;
      syncBallMeshes(balls, dtSec, now);

      const {
        shotInput: sIn,
        prediction: pred,
        cameraMode: cMode,
        showCueAndGuides: showG,
        cuePullPower: livePull,
        ballInHand: bih,
        freePlacement: fp,
      } = propsRef.current;
      const cue = balls.find((b) => b.color === 'cue');

      // Pulse D-zone & cue-ball grab ring when player can move the cue ball
      dHighlightMat.opacity = bih ? 0.55 + Math.sin(now * 0.005) * 0.25 : 0;
      if (cue && !cue.potted && (bih || fp)) {
        cueDragRing.visible = true;
        cueDragRing.position.x = cue.x;
        cueDragRing.position.z = cue.z;
        cueDragRingMat.opacity = 0.55 + Math.sin(now * 0.007) * 0.3;
      } else {
        cueDragRing.visible = false;
      }

      // 3D Cue Stick visibility, spin tip offset, elevation angle, and LIVE pullback!
      const strikeAnim = cueStrikeAnimRef.current;
      const cueVisible = Boolean(cue && !cue.potted && (showG || strikeAnim.active));
      cuePivot.visible = cueVisible;

      if (cue && cueVisible) {
        const dirX = Math.cos(sIn.aimAngle);
        const dirZ = Math.sin(sIn.aimAngle);
        const rightX = -dirZ;
        const rightZ = dirX;

        const tipOffRight = sIn.spinX * BALL_RADIUS * 0.56;
        const tipOffUp = sIn.spinY * BALL_RADIUS * 0.56;
        cuePivot.position.set(
          cue.x + rightX * tipOffRight,
          cue.y + BALL_RADIUS + tipOffUp,
          cue.z + rightZ * tipOffRight
        );
        cuePivot.rotation.y = -sIn.aimAngle;

        // Vertical elevation angle (tilts butt UP around tip)
        cueElevPivot.rotation.z = (sIn.elevationDeg * Math.PI) / 180;

        // Pull back smoothly in real time with the player's cue drag!
        let pullback = BALL_RADIUS + 0.012 + livePull * 0.44;
        if (strikeAnim.active) {
          const t = (now - strikeAnim.startTime) / 150;
          if (t < 1) {
            // Fast realistic follow-through forward strike!
            pullback = BALL_RADIUS + 0.012 + (1 - t) * (0.10 + strikeAnim.power * 0.34) - t * 0.06;
          } else {
            strikeAnim.active = false;
          }
        }
        cueGroup.position.x = -pullback;
      }

      // Sync glowing target zones on baize (for Snooker Academy drills)
      const activeZones = propsRef.current.targetZones ?? [];
      for (let zi = 0; zi < targetZoneMeshes.length; zi++) {
        const zm = targetZoneMeshes[zi];
        const zDef = activeZones[zi];
        if (!zDef) {
          zm.group.visible = false;
        } else {
          zm.group.visible = true;
          zm.group.position.set(zDef.x, 0, zDef.z);
          zm.group.scale.setScalar(zDef.radius);
          zm.fillMat.color.set(zDef.color);
          zm.ringMat.color.set(zDef.color);
          zm.ringMat.opacity = 0.62 + Math.sin(now * 0.004 + zi) * 0.14;
        }
      }

      // Update Compact Snooker Stars-Style Curved Aiming Ribbons (respects Academy Guide Level)
      const gLevel = propsRef.current.guideLevel ?? 'FULL';
      const showGuidesNow =
        showG && !strikeAnim.active && pred.cuePath.length > 1 && gLevel !== 'NONE';
      if (!showGuidesNow) {
        cueBeam.visible = false;
        cueSpine.visible = false;
        objectStub.visible = false;
        postCueStub.visible = false;
        ghostRing.visible = false;
        ghostDot.visible = false;
        cueStopRing.visible = false;
      } else {
        const isElevated = sIn.elevationDeg > 4;
        const isShort = livePull > 0.05 && !pred.canReachTarget;
        const showFullLines = gLevel === 'FULL';

        if (showFullLines) {
          const beamColor = !pred.isLegalFirstHit
            ? '#ef4444'
            : isShort
            ? '#fbbf24'
            : isElevated
            ? '#7dd3fc'
            : '#f8fafc';
          (cueBeam.material as THREE.MeshBasicMaterial).color.set(beamColor);
          (cueBeam.material as THREE.MeshBasicMaterial).opacity = isShort ? 0.24 : 0.34;
          (cueSpine.material as THREE.MeshBasicMaterial).color.set(
            !pred.isLegalFirstHit ? '#fca5a5' : isShort ? '#fde68a' : isElevated ? '#e0f2fe' : '#ffffff'
          );
          (cueSpine.material as THREE.MeshBasicMaterial).opacity = isShort ? 0.48 : 0.74;

          updateRibbon(cueBeam, pred.cuePath, BALL_RADIUS * 0.92, BALL_RADIUS * 0.56, 0.0042);
          updateRibbon(cueSpine, pred.cuePath, 0.0036, 0.0028, 0.0048);

          if (isShort && pred.cueStopPoint) {
            cueStopRing.visible = true;
            cueStopRing.position.set(pred.cueStopPoint.x, 0.0056, pred.cueStopPoint.z);
          } else {
            cueStopRing.visible = false;
          }
          // Short crisp object-ball departure stub (does not touch pocket or bounce off rail!)
          updateRibbon(objectStub, pred.objectPath, 0.0058, 0.0024, 0.0048);
          (objectStub.material as THREE.MeshBasicMaterial).opacity = isShort ? 0.25 : 0.85;
          // Short subtle white-ball departure stub (does not bounce off rail!)
          updateRibbon(postCueStub, pred.postCuePath, 0.0044, 0.0018, 0.0046);
          (postCueStub.material as THREE.MeshBasicMaterial).opacity = isShort ? 0.2 : 0.65;
        } else {
          // GHOST-only training mode: hide laser beams so player trains real sighting!
          cueBeam.visible = false;
          cueSpine.visible = false;
          objectStub.visible = false;
          postCueStub.visible = false;
          cueStopRing.visible = false;
        }

        if (pred.impactPoint) {
          ghostRing.visible = true;
          ghostDot.visible = true;
          ghostRing.position.set(pred.impactPoint.x, 0.0052, pred.impactPoint.z);
          ghostDot.position.set(pred.impactPoint.x, 0.0054, pred.impactPoint.z);
          (ghostRing.material as THREE.MeshBasicMaterial).color.set(
            !pred.isLegalFirstHit ? '#f87171' : isShort ? '#fbbf24' : '#ffffff'
          );
          (ghostRing.material as THREE.MeshBasicMaterial).opacity = isShort ? 0.48 : 0.92;
          (ghostDot.material as THREE.MeshBasicMaterial).color.set(
            !pred.isLegalFirstHit ? '#ef4444' : isShort ? '#fbbf24' : '#ffffff'
          );
        } else {
          ghostRing.visible = false;
          ghostDot.visible = false;
        }
      }

      // Helper: resolve current object ball + target pocket along aim line (shared by BEST view & peek)
      const resolveAimTargetPocket = (
        cueBall: BallState,
        dirX: number,
        dirZ: number
      ): { objPt: { x: number; z: number } | null; targetPocket: { x: number; z: number } | null } => {
        let objPt: { x: number; z: number } | null = null;
        let objDirX = dirX;
        let objDirZ = dirZ;

        if (pred.objectPath.length >= 2) {
          const p0 = pred.objectPath[0];
          const pN = pred.objectPath[pred.objectPath.length - 1];
          const dLen = Math.hypot(pN.x - p0.x, pN.z - p0.z);
          if (dLen > 1e-4) {
            objPt = { x: p0.x, z: p0.z };
            objDirX = (pN.x - p0.x) / dLen;
            objDirZ = (pN.z - p0.z) / dLen;
          }
        } else {
          let nearestT = Infinity;
          const diam = BALL_RADIUS * 2;
          for (const b of balls) {
            if (b.color === 'cue' || b.potted) continue;
            const cx = b.x - cueBall.x;
            const cz = b.z - cueBall.z;
            const proj = cx * dirX + cz * dirZ;
            if (proj <= 0.05) continue;
            const perpSq = cx * cx + cz * cz - proj * proj;
            if (perpSq < (diam * 1.05) * (diam * 1.05)) {
              const thc = Math.sqrt(Math.max(0, diam * diam - Math.min(perpSq, diam * diam)));
              const tHit = proj - thc;
              if (tHit > 0.01 && tHit < nearestT) {
                nearestT = tHit;
                const hx = cueBall.x + dirX * tHit;
                const hz = cueBall.z + dirZ * tHit;
                const ndLen = Math.hypot(b.x - hx, b.z - hz) || 1;
                objPt = { x: b.x, z: b.z };
                objDirX = (b.x - hx) / ndLen;
                objDirZ = (b.z - hz) / ndLen;
              }
            }
          }
        }

        if (!objPt) return { objPt: null, targetPocket: null };

        // Pick best aligned pocket along object-ball path, rejecting impossible narrow entry angles
        let bestPkt: { x: number; z: number } | null = null;
        let bestScore = Infinity;
        for (const p of POCKETS) {
          const dx = p.x - objPt.x;
          const dz = p.z - objPt.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.05) continue;
          const dot = dx * objDirX + dz * objDirZ;
          if (dot <= 0.04) continue;
          const ux = dx / dist;
          const uz = dz / dist;
          const cosRay = dot / dist;
          if (cosRay < 0.35) continue;
          const entryCos = p.isMiddle
            ? Math.abs(uz)
            : (ux * Math.sign(p.x) + uz * Math.sign(p.z)) * Math.SQRT1_2;
          if (entryCos < (p.isMiddle ? 0.56 : 0.52)) continue;
          const perp = Math.abs(dx * -objDirZ + dz * objDirX);
          const score = perp + dist * 0.06;
          if (score < bestScore) {
            bestScore = score;
            bestPkt = { x: p.x, z: p.z };
          }
        }
        return { objPt, targetPocket: bestPkt };
      };

      // Detect shot start / bot visit start for calm, zero-whip camera transitions
      const simNow = Boolean(propsRef.current.isSimulating);
      const botTurnNow = Boolean(propsRef.current.isBotTurn);

      const computeFullTableView = (fromX: number, fromZ: number) => {
        const tableCorners = [
          { x: -TABLE_HALF_LEN - 0.10, z: -TABLE_HALF_WID - 0.10 },
          { x: TABLE_HALF_LEN + 0.10, z: TABLE_HALF_WID + 0.10 },
          { x: -TABLE_HALF_LEN - 0.10, z: TABLE_HALF_WID + 0.10 },
          { x: TABLE_HALF_LEN + 0.10, z: -TABLE_HALF_WID - 0.10 },
        ];
        const vTan = Math.tan((camera.fov * Math.PI) / 360);
        const hTan = vTan * camera.aspect;
        const fl = Math.hypot(fromX, fromZ) || 1;
        const vx = fromX / fl;
        const vz = fromZ / fl;
        let best = { px: vx * 3.1, py: 2.52, pz: vz * 3.1, score: 99 };
        for (let elev = 42; elev <= 80; elev += 4) {
          const eRad = (elev * Math.PI) / 180;
          const cosE = Math.cos(eRad);
          const sinE = Math.sin(eRad);
          for (let dist = 2.6; dist <= 5.6; dist += 0.2) {
            const px = Math.max(-4.52, Math.min(4.52, vx * dist * cosE));
            const pz = Math.max(-3.32, Math.min(3.32, vz * dist * cosE));
            const py = Math.max(1.45, Math.min(2.58, 0.02 + dist * sinE));
            let fx = -px;
            let fy = 0.02 - py;
            let fz = -pz;
            const fLen = Math.hypot(fx, fy, fz) || 1;
            fx /= fLen; fy /= fLen; fz /= fLen;
            let rx = -fz; let rz = fx;
            const rLen = Math.hypot(rx, rz) || 1;
            rx /= rLen; rz /= rLen;
            const ux = -rz * fy; const uy = rz * fx - rx * fz; const uz = rx * fy;
            let mx = 0; let my = 0;
            for (let k = 0; k < tableCorners.length; k++) {
              const dx = tableCorners[k].x - px;
              const dy = -py;
              const dz = tableCorners[k].z - pz;
              const depth = dx * fx + dy * fy + dz * fz;
              if (depth <= 0.1) { mx = 9; my = 9; break; }
              mx = Math.max(mx, Math.abs((dx * rx + dz * rz) / (depth * hTan)));
              my = Math.max(my, Math.abs((dx * ux + dy * uy + dz * uz) / (depth * vTan)));
            }
            if (mx <= 0.88 && my <= 0.82) return { px, py, pz };
            const worst = Math.max(mx / 0.88, my / 0.82);
            if (worst < best.score) best = { px, py, pz, score: worst };
          }
        }
        return { px: best.px, py: best.py, pz: best.pz };
      };

      // Lock ONE calm high overview for the entire bot visit (no diving down & whipping up every bot shot!)
      if (botTurnNow && !wasBotTurn) {
        if (camera.aspect >= 0.95) {
          const sideZ = Math.abs(camPos.z) > 0.12 ? (camPos.z >= 0 ? 1 : -1) : 1;
          const endBias = Math.max(-0.35, Math.min(0.35, camPos.x * 0.16));
          const fit = computeFullTableView(endBias, sideZ);
          botLockedPos.set(fit.px, fit.py, fit.pz);
        } else {
          const endX = camPos.x <= 0 ? -1 : 1;
          const fit = computeFullTableView(endX, 0);
          botLockedPos.set(fit.px, fit.py, fit.pz);
        }
        botLockedLook.set(0, 0.02, 0);
      }
      wasBotTurn = botTurnNow;

      // Track shot start: pre-simulate exact cue ball + object ball moving paths ONCE and lock camera completely still!
      if (simNow && !wasSimulating) {
        if (cMode === 'OVERHEAD' || cMode === 'FREE') {
          // Stay completely frozen in the player's chosen Top / Look view
          shotUsesFixedCamera = false;
        } else {
          shotUsesFixedCamera = true;
          const simBalls = cloneBalls(balls);
          const simCue = simBalls.find((b) => b.color === 'cue');
          const pathPts: Array<{ x: number; z: number }> = [];

          if (simCue && !simCue.potted) {
            // Only call applyCueStrike if live shot velocity wasn't already injected onto ballsRef
            if (Math.hypot(simCue.vx, simCue.vz) < 0.02 && Math.hypot(simCue.wx, simCue.wz) < 0.5) {
              applyCueStrike(simCue, sIn);
            }
            const summary: ShotSummary = {
              firstHitColor: null,
              potted: [],
              cuePotted: false,
              anyRailAfterContact: false,
              shotHadSpin: Math.abs(sIn.spinX) > 0.05 || Math.abs(sIn.spinY) > 0.05,
              shotWasElevated: sIn.elevationDeg > 2,
            };
            let firstObjId: string | null = null;
            const prevFirstHit = { color: null as BallColorName | null };
            const dt = PHYSICS_DT * 4;
            const maxSteps = Math.round(4.2 / dt);
            pathPts.push({ x: simCue.x, z: simCue.z });

            for (let s = 0; s < maxSteps; s++) {
              const moving = stepPhysics(simBalls, dt, summary, {
                onBallCollision: (_spd, a, b) => {
                  if (firstObjId === null) {
                    if (a.color === 'cue' && b.color !== 'cue') firstObjId = b.id;
                    else if (b.color === 'cue' && a.color !== 'cue') firstObjId = a.id;
                  }
                },
                onPocket: (ball, pocketId) => {
                  if (ball.color === 'cue' || ball.id === firstObjId) {
                    const pk = POCKETS.find((p) => p.id === pocketId);
                    if (pk) pathPts.push({ x: pk.x, z: pk.z });
                  }
                },
              });
              prevFirstHit.color = summary.firstHitColor;

              if (s % 4 === 0 || !moving) {
                if (!simCue.potted) pathPts.push({ x: simCue.x, z: simCue.z });
                if (firstObjId !== null) {
                  const obj = simBalls.find((b) => b.id === firstObjId);
                  if (obj && !obj.potted) pathPts.push({ x: obj.x, z: obj.z });
                }
              }
              if (!moving) break;
            }
          }

          if (pathPts.length < 2) {
            if (cue && !cue.potted) pathPts.push({ x: cue.x, z: cue.z });
            pathPts.push({
              x: (cue?.x ?? 0) + Math.cos(sIn.aimAngle) * 1.2,
              z: (cue?.z ?? 0) + Math.sin(sIn.aimAngle) * 1.2,
            });
          }

          // Tight bounding box covering ONLY the cue ball + object ball moving paths (+ small ball/pocket margin)
          let minX = pathPts[0].x;
          let maxX = pathPts[0].x;
          let minZ = pathPts[0].z;
          let maxZ = pathPts[0].z;
          for (let i = 1; i < pathPts.length; i++) {
            if (pathPts[i].x < minX) minX = pathPts[i].x;
            if (pathPts[i].x > maxX) maxX = pathPts[i].x;
            if (pathPts[i].z < minZ) minZ = pathPts[i].z;
            if (pathPts[i].z > maxZ) maxZ = pathPts[i].z;
          }
          const pad = 0.16;
          minX = Math.max(-TABLE_HALF_LEN - 0.10, minX - pad);
          maxX = Math.min(TABLE_HALF_LEN + 0.10, maxX + pad);
          minZ = Math.max(-TABLE_HALF_WID - 0.10, minZ - pad);
          maxZ = Math.min(TABLE_HALF_WID + 0.10, maxZ + pad);

          const cx = (minX + maxX) * 0.5;
          const cz = (minZ + maxZ) * 0.5;
          const boxPts = [
            { x: minX, z: minZ },
            { x: maxX, z: minZ },
            { x: minX, z: maxZ },
            { x: maxX, z: maxZ },
          ];
          const spanX = maxX - minX;
          const spanZ = maxZ - minZ;

          // Orient camera broadside to the path's longer axis on landscape (vertical on portrait)
          // while staying on the same side the player is already viewing from!
          let fromX = 0;
          let fromZ = 1;
          if (camera.aspect >= 0.95) {
            if (spanX >= spanZ) {
              fromX = 0;
              fromZ = camPos.z >= 0 ? 1 : -1;
            } else {
              fromX = camPos.x >= 0 ? 1 : -1;
              fromZ = 0;
            }
          } else {
            if (spanX >= spanZ) {
              fromX = camPos.x <= 0 ? -1 : 1;
              fromZ = 0;
            } else {
              fromX = 0;
              fromZ = camPos.z >= 0 ? 1 : -1;
            }
          }

          const vTan = Math.tan((camera.fov * Math.PI) / 360);
          const hTan = vTan * camera.aspect;
          const fl = Math.hypot(fromX, fromZ) || 1;
          const vx = fromX / fl;
          const vz = fromZ / fl;

          // Find closest, cleanest elevated vantage that fits ONLY the path bounding box (no extra empty table!)
          let best = { px: cx + vx * 2.2, py: 2.35, pz: cz + vz * 2.2, score: 99 };
          let foundFit = false;
          for (let elev = 46; elev <= 84 && !foundFit; elev += 4) {
            const eRad = (elev * Math.PI) / 180;
            const cosE = Math.cos(eRad);
            const sinE = Math.sin(eRad);
            for (let dist = 1.35; dist <= 5.4; dist += 0.14) {
              const px = Math.max(-4.52, Math.min(4.52, cx + vx * dist * cosE));
              const pz = Math.max(-3.32, Math.min(3.32, cz + vz * dist * cosE));
              const py = Math.max(1.05, Math.min(2.58, 0.02 + dist * sinE));
              let fx = cx - px;
              let fy = 0.02 - py;
              let fz = cz - pz;
              const fLen = Math.hypot(fx, fy, fz) || 1;
              fx /= fLen; fy /= fLen; fz /= fLen;
              let rx = -fz; let rz = fx;
              const rLen = Math.hypot(rx, rz) || 1;
              rx /= rLen; rz /= rLen;
              const ux = -rz * fy; const uy = rz * fx - rx * fz; const uz = rx * fy;
              let mx = 0; let my = 0;
              for (let k = 0; k < boxPts.length; k++) {
                const dx = boxPts[k].x - px;
                const dy = 0.02 - py;
                const dz = boxPts[k].z - pz;
                const depth = dx * fx + dy * fy + dz * fz;
                if (depth <= 0.1) { mx = 9; my = 9; break; }
                mx = Math.max(mx, Math.abs((dx * rx + dz * rz) / (depth * hTan)));
                my = Math.max(my, Math.abs((dx * ux + dy * uy + dz * uz) / (depth * vTan)));
              }
              if (mx <= 0.84 && my <= 0.78) {
                best = { px, py, pz, score: Math.max(mx / 0.84, my / 0.78) };
                foundFit = true;
                break;
              }
              const worst = Math.max(mx / 0.84, my / 0.78);
              if (worst < best.score) best = { px, py, pz, score: worst };
            }
          }

          shotLockedPos.set(best.px, best.py, best.pz);
          shotLockedLook.set(cx, 0.02, cz);

          // SNAP immediately so there is ZERO camera movement while watching the shot!
          camPos.copy(shotLockedPos);
          camLook.copy(shotLockedLook);
        }
      }
      wasSimulating = simNow;
      void shotStartPottedCount;
      void shotPottedAt;

      // Reset camera tilt back to crisp Low Aim view whenever a new turn starts
      if (propsRef.current.camResetToken !== lastSeenResetToken) {
        lastSeenResetToken = propsRef.current.camResetToken;
        viewTilt = 0;
      }

      // Smooth spring-back rebound: if user dragged DOWN (viewTilt > 0) and released, glide right back to 0!
      if (interactionMode !== 'CAM_TILT' && viewTilt > 0) {
        viewTilt *= Math.pow(0.015, dtSec); // crisp ~0.35s smooth rebound
        if (viewTilt < 0.005) viewTilt = 0;
      }

      // Helper: exact perspective visibility check (guarantees points stay inside screen margins)
      const vHalfTan = Math.tan((camera.fov * Math.PI) / 360);
      const hHalfTan = vHalfTan * camera.aspect;
      const maxRoomNdc = (
        px: number,
        py: number,
        pz: number,
        lx: number,
        ly: number,
        lz: number,
        pts: Array<{ x: number; z: number }>
      ): { mx: number; my: number } => {
        let fx = lx - px;
        let fy = ly - py;
        let fz = lz - pz;
        const fLen = Math.hypot(fx, fy, fz) || 1;
        fx /= fLen;
        fy /= fLen;
        fz /= fLen;
        // right = normalize(forward x (0, 1, 0)) = (-fz, 0, fx)
        let rx = -fz;
        let rz = fx;
        const rLen = Math.hypot(rx, rz) || 1;
        rx /= rLen;
        rz /= rLen;
        // up = right x forward
        const ux = -rz * fy;
        const uy = rz * fx - rx * fz;
        const uz = rx * fy;
        let mx = 0;
        let my = 0;
        for (let k = 0; k < pts.length; k++) {
          const dx = pts[k].x - px;
          const dy = 0.02 - py;
          const dz = pts[k].z - pz;
          const depth = dx * fx + dy * fy + dz * fz;
          if (depth <= 0.1) return { mx: 9, my: 9 };
          const nx = Math.abs((dx * rx + dz * rz) / (depth * hHalfTan));
          const ny = Math.abs((dx * ux + dy * uy + dz * uz) / (depth * vHalfTan));
          if (nx > mx) mx = nx;
          if (ny > my) my = ny;
        }
        return { mx, my };
      };

      const fitPointsInsideRoom = (
        pts: Array<{ x: number; z: number }>,
        fromX: number,
        fromZ: number,
        marginX: number,
        marginY: number,
        minDist: number,
        minElevDeg: number,
        maxElevDeg: number,
        maxY = 2.58
      ): { px: number; py: number; pz: number; lx: number; lz: number } => {
        let minX = pts[0].x;
        let maxX = pts[0].x;
        let minZ = pts[0].z;
        let maxZ = pts[0].z;
        for (let k = 1; k < pts.length; k++) {
          if (pts[k].x < minX) minX = pts[k].x;
          if (pts[k].x > maxX) maxX = pts[k].x;
          if (pts[k].z < minZ) minZ = pts[k].z;
          if (pts[k].z > maxZ) maxZ = pts[k].z;
        }
        const cx = (minX + maxX) * 0.5;
        const cz = (minZ + maxZ) * 0.5;
        const fl = Math.hypot(fromX, fromZ) || 1;
        const vx = fromX / fl;
        const vz = fromZ / fl;

        let best = { px: 0, py: maxY, pz: 0, lx: cx, lz: cz, score: 99 };
        for (let elev = minElevDeg; elev <= maxElevDeg; elev += 5) {
          const eRad = (elev * Math.PI) / 180;
          const cosE = Math.cos(eRad);
          const sinE = Math.sin(eRad);
          for (let dist = minDist; dist <= 6.2; dist += 0.25) {
            const px = Math.max(-4.52, Math.min(4.52, cx + vx * dist * cosE));
            const pz = Math.max(-3.32, Math.min(3.32, cz + vz * dist * cosE));
            const py = Math.max(0.55, Math.min(maxY, 0.02 + dist * sinE));
            const { mx, my } = maxRoomNdc(px, py, pz, cx, 0.02, cz, pts);
            if (mx <= marginX && my <= marginY) {
              return { px, py, pz, lx: cx, lz: cz };
            }
            const worst = Math.max(mx / marginX, my / marginY);
            if (worst < best.score) {
              best = { px, py, pz, lx: cx, lz: cz, score: worst };
            }
          }
        }
        return { px: best.px, py: best.py, pz: best.pz, lx: best.lx, lz: best.lz };
      };

      const findPocketAlongRay = (
        ox: number,
        oz: number,
        rx: number,
        rz: number,
        minCos = 0.30
      ): { x: number; z: number } | null => {
        let bestPkt: { x: number; z: number } | null = null;
        let bestScore = Infinity;
        for (const p of POCKETS) {
          const dx = p.x - ox;
          const dz = p.z - oz;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.05) continue;
          const dot = dx * rx + dz * rz;
          if (dot <= 0.04) continue;
          const cosA = dot / dist;
          if (cosA < minCos) continue;
          const perp = Math.abs(dx * -rz + dz * rx);
          const score = perp + dist * 0.06;
          if (score < bestScore) {
            bestScore = score;
            bestPkt = { x: p.x, z: p.z };
          }
        }
        return bestPkt;
      };

      // Detect transition into FREE Look-Around mode so camera starts smoothly from current vantage
      if (cMode === 'FREE' && prevCamMode !== 'FREE') {
        const focusX = cue && !cue.potted ? cue.x * 0.35 : 0;
        const focusZ = cue && !cue.potted ? cue.z * 0.35 : 0;
        const dx = camPos.x - focusX;
        const dy = Math.max(0.35, camPos.y - 0.02);
        const dz = camPos.z - focusZ;
        const dHoriz = Math.hypot(dx, dz) || 1;
        orbitDist = Math.max(1.8, Math.min(5.2, Math.hypot(dHoriz, dy)));
        orbitYaw = Math.atan2(dz, dx);
        orbitPitch = Math.max(0.22, Math.min(1.18, Math.atan2(dy, dHoriz)));
        showToast('Look Around · Drag to orbit · Scroll/pinch to zoom', 2200);
      }
      prevCamMode = cMode;

      // --- CAMERA FRAMING (Stationary anti-dizzy shot view + Original + Top + Best + Free Look) ---
      let posRate = 7.2;
      let lookRate = 9.5;
      let allowAboveCeiling = false;

      if (cMode === 'FREE') {
        const focusX = cue && !cue.potted ? cue.x * 0.32 : 0;
        const focusZ = cue && !cue.potted ? cue.z * 0.32 : 0;
        const cosP = Math.cos(orbitPitch);
        desiredPos.set(
          focusX + Math.cos(orbitYaw) * orbitDist * cosP,
          Math.max(0.28, 0.02 + Math.sin(orbitPitch) * orbitDist),
          focusZ + Math.sin(orbitYaw) * orbitDist * cosP
        );
        desiredLook.set(focusX, 0.02, focusZ);
        posRate = interactionMode === 'ORBIT' ? 18.0 : 8.5;
        lookRate = 11.0;
      } else if (cMode === 'OVERHEAD') {
        allowAboveCeiling = true;
        if (camera.aspect >= 0.95) {
          // Landscape desktop / iPad: full horizontal table straight overhead
          const needX = (TABLE_HALF_LEN + 0.16) / Math.max(0.1, hHalfTan);
          const needZ = (TABLE_HALF_WID + 0.16) / Math.max(0.1, vHalfTan);
          desiredPos.set(0, Math.max(2.58, needX, needZ), 0.02);
        } else {
          // Portrait phone: rotate table vertically by placing camera slightly along -X
          const needX = (TABLE_HALF_LEN + 0.16) / Math.max(0.1, vHalfTan);
          const needZ = (TABLE_HALF_WID + 0.16) / Math.max(0.1, hHalfTan);
          desiredPos.set(-0.02, Math.max(2.58, needX, needZ), 0);
        }
        desiredLook.set(0, 0, 0);
        posRate = 6.5;
        lookRate = 8.5;
      } else if (simNow && shotUsesFixedCamera) {
        // 100% motionless shot camera covering only the cue ball & object ball moving paths!
        desiredPos.copy(shotLockedPos);
        desiredLook.copy(shotLockedLook);
        camPos.copy(shotLockedPos);
        camLook.copy(shotLockedLook);
        posRate = 999;
        lookRate = 999;
      } else if (botTurnNow) {
        // Calm overview while bot thinks (zero dive-down/whip-up between shots!)
        desiredPos.copy(botLockedPos);
        desiredLook.copy(botLockedLook);
        posRate = 4.5;
        lookRate = 5.8;
      } else if (cMode === 'BEST' && cue && !cue.potted) {
        const dirX = Math.cos(sIn.aimAngle);
        const dirZ = Math.sin(sIn.aimAngle);
        const elevLift = (sIn.elevationDeg / 82) * 0.56;
        const { objPt, targetPocket } = resolveAimTargetPocket(cue, dirX, dirZ);

        if (objPt && targetPocket) {
          const tpx = targetPocket.x - objPt.x;
          const tpz = targetPocket.z - objPt.z;
          const tpLen = Math.hypot(tpx, tpz) || 1;
          const tpNx = tpx / tpLen;
          const tpNz = tpz / tpLen;

          const cox = objPt.x - cue.x;
          const coz = objPt.z - cue.z;
          const coLen = Math.hypot(cox, coz) || 1;
          const coNx = cox / coLen;
          const coNz = coz / coLen;

          // Blend viewing axis between cue->object and object->pocket so the shot line AND pocket mouth both read clearly
          const viewFromX = -(coNx * 0.52 + tpNx * 0.48);
          const viewFromZ = -(coNz * 0.52 + tpNz * 0.48);

          const framePts: Array<{ x: number; z: number }> = [
            { x: cue.x, z: cue.z },
            { x: objPt.x, z: objPt.z },
            { x: targetPocket.x, z: targetPocket.z },
            {
              x: Math.max(-TABLE_HALF_LEN - 0.10, Math.min(TABLE_HALF_LEN + 0.10, targetPocket.x)),
              z: Math.max(-TABLE_HALF_WID - 0.10, Math.min(TABLE_HALF_WID + 0.10, targetPocket.z)),
            },
          ];
          const activeZones = propsRef.current.targetZones ?? [];
          for (const z of activeZones) {
            framePts.push({ x: z.x, z: z.z });
          }

          const fit = fitPointsInsideRoom(
            framePts,
            viewFromX,
            viewFromZ,
            0.74,
            0.72,
            1.88,
            28,
            60,
            2.46
          );
          desiredPos.set(fit.px, fit.py + elevLift * 0.5, fit.pz);
          desiredLook.set(fit.lx, 0.02, fit.lz);
        } else if (objPt) {
          // Aiming at an object ball with no clear straight pocket (e.g., safety): frame cue + object cleanly
          const framePts = [
            { x: cue.x, z: cue.z },
            { x: objPt.x, z: objPt.z },
          ];
          const fit = fitPointsInsideRoom(
            framePts,
            -dirX,
            -dirZ,
            0.80,
            0.74,
            1.75,
            24,
            52,
            2.35
          );
          desiredPos.set(fit.px, fit.py + elevLift * 0.5, fit.pz);
          desiredLook.set(fit.lx, 0.02, fit.lz);
        } else {
          // Aiming into open space: comfortable elevated angle behind cue ball
          const distBack = 1.65 + livePull * 0.22;
          desiredPos.set(
            cue.x - dirX * distBack,
            0.82 + elevLift,
            cue.z - dirZ * distBack
          );
          desiredLook.set(cue.x + dirX * 0.95, 0.02, cue.z + dirZ * 0.95);
        }
        posRate = 5.2;
        lookRate = 6.8;
      } else if (cue && !cue.potted) {
        const dirX = Math.cos(sIn.aimAngle);
        const dirZ = Math.sin(sIn.aimAngle);

        const basePull = livePull * 0.24 + (sIn.elevationDeg > 30 ? 0.22 : 0);
        const elevLift = (sIn.elevationDeg / 82) * 0.56;

        if (viewTilt >= 0) {
          const t = viewTilt;
          const pos0x = cue.x - dirX * (1.38 + basePull);
          const pos0y = 0.49 + elevLift;
          const pos0z = cue.z - dirZ * (1.38 + basePull);
          const look0x = cue.x + dirX * 0.92;
          const look0z = cue.z + dirZ * 0.92;

          if (t < 0.005) {
            desiredPos.set(pos0x, pos0y, pos0z);
            desiredLook.set(look0x, 0.02, look0z);
          } else {
            const resolved = resolveAimTargetPocket(cue, dirX, dirZ);
            const objPt = resolved.objPt;
            const targetPocket =
              resolved.targetPocket ||
              findPocketAlongRay(cue.x, cue.z, dirX, dirZ, 0.15) ||
              { x: cue.x + dirX * 1.2, z: cue.z + dirZ * 1.2 };

            const pocketPts: Array<{ x: number; z: number }> = [
              { x: cue.x, z: cue.z },
              ...(objPt ? [objPt] : []),
              { x: targetPocket.x, z: targetPocket.z },
              {
                x: Math.max(-TABLE_HALF_LEN - 0.12, Math.min(TABLE_HALF_LEN + 0.12, targetPocket.x)),
                z: Math.max(-TABLE_HALF_WID - 0.12, Math.min(TABLE_HALF_WID + 0.12, targetPocket.z)),
              },
            ];

            const toPktX = targetPocket.x - cue.x;
            const toPktZ = targetPocket.z - cue.z;
            const toPktLen = Math.hypot(toPktX, toPktZ) || 1;
            const peekFromX = -(dirX * 0.72 + (toPktX / toPktLen) * 0.28);
            const peekFromZ = -(dirZ * 0.72 + (toPktZ / toPktLen) * 0.28);
            const fit = fitPointsInsideRoom(
              pocketPts,
              peekFromX,
              peekFromZ,
              0.82,
              0.76,
              2.05,
              26,
              64,
              2.42
            );
            const smoothT = t * t * (3 - 2 * t);
            desiredPos.set(
              pos0x + (fit.px - pos0x) * smoothT,
              pos0y + (fit.py - pos0y) * smoothT,
              pos0z + (fit.pz - pos0z) * smoothT
            );
            desiredLook.set(
              look0x + (fit.lx - look0x) * smoothT,
              0.02,
              look0z + (fit.lz - look0z) * smoothT
            );
            if (interactionMode === 'CAM_TILT') {
              posRate = 12.0;
              lookRate = 15.0;
            }
          }
        } else {
          const t = -viewTilt;
          const distBack = 1.38 + t * 1.62 + basePull;
          const height = 0.49 + t * 1.46 + elevLift;
          desiredPos.set(
            cue.x - dirX * distBack,
            height,
            cue.z - dirZ * distBack
          );
          const aimLookX = cue.x + dirX * 0.92;
          const aimLookZ = cue.z + dirZ * 0.92;
          desiredLook.set(
            aimLookX * (1 - t * 0.72),
            0.02,
            aimLookZ * (1 - t * 0.72)
          );
        }
      } else {
        desiredPos.set(-3.1, 1.45, 0);
        desiredLook.set(0.25, 0, 0);
      }

      // Clamp safely inside the snooker hall walls & ceiling (except elevated Top view on portrait phones)
      desiredPos.x = Math.max(-4.52, Math.min(4.52, desiredPos.x));
      desiredPos.z = Math.max(-3.32, Math.min(3.32, desiredPos.z));
      if (!allowAboveCeiling) {
        desiredPos.y = Math.min(2.58, desiredPos.y);
      }

      const alphaPos = 1 - Math.exp(-posRate * dtSec);
      const alphaLook = 1 - Math.exp(-lookRate * dtSec);
      camPos.lerp(desiredPos, alphaPos);
      camLook.lerp(desiredLook, alphaLook);
      camera.position.copy(camPos);
      camera.lookAt(camLook);

      // Keep hanging emerald canopy shades & ceiling from obscuring wide elevated or overhead views
      canopyGroup.visible = cMode !== 'OVERHEAD' && camPos.y < 1.92;
      ceiling.visible = camPos.y < 2.66;

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      if (labelClearTimer !== null) window.clearTimeout(labelClearTimer);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [ballsRef, cueStrikeAnimRef]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full touch-none"
      style={{ cursor: ballInHand || freePlacement ? 'grab' : 'grab' }}
    />
  );
};
