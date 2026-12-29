import {
  BALL_DIAMETER,
  BALL_RADIUS,
  BALL_VALUES,
  BAULK_X,
  POCKETS,
  SPOTS,
  TABLE_HALF_LEN,
  TABLE_HALF_WID,
} from './constants';
import { clampToD, hasOverlap } from './physics';
import type { BallColorName, BallState, TargetZone } from './types';

export type DrillId =
  | 'CUT_LADDER'
  | 'STRAIGHT_LINE'
  | 'GHOST_MASTER'
  | 'STUN_SCREW_FOLLOW'
  | 'RED_TO_COLOR'
  | 'SPIN_BREAK_BUILDER'
  | 'CLASSIC_LINEUP'
  | 'BLACK_PINK_ZONE'
  | 'SAFETY_BAULK';

export interface DrillDef {
  id: DrillId;
  title: string;
  shortTitle: string;
  category: 'Aiming' | 'Cue Control' | 'Break Building' | 'Safety';
  goal: string;
  coachTip: string;
  reference: string;
  totalSteps: number; // 0 for open-ended drills
  respotCueOnNext?: boolean;
  /** Optional hint to evaluate cue-ball final position on success */
  evaluateStop?: 'ZONE' | 'TRAVEL' | 'BAULK';
}

export interface DrillSetup {
  balls: BallState[];
  aimAngle: number;
  suggestedPower: number;
  suggestedSpinX?: number;
  suggestedSpinY?: number;
  targetZones: TargetZone[];
  prompt: string;
  targetBallId: string | null;
  targetPocketId: string | null;
  idealCutDeg?: number;
}

export interface AimAnalysis {
  targetColor: BallColorName;
  cutDeg: number;
  side: 'straight' | 'left' | 'right';
  fractionLabel: string;
  /** 0 = thin edge kiss, 0.5 = half-ball, 1 = full-ball straight */
  overlapFraction: number;
  /** Signed offset for SVG diagram: -1 (far left) .. 0 (full) .. +1 (far right) */
  svgOffset: number;
  idealAimAngle: number;
  pocketName: string;
  tip: string;
  isTooNarrow: boolean;
}

export const DRILLS: DrillDef[] = [
  {
    id: 'CUT_LADDER',
    title: 'Cut Angle Ladder (Line of Balls)',
    shortTitle: 'Angle Ladder',
    category: 'Aiming',
    goal: 'Pot 5 cuts in order: 0° → 15° → 30° → 45° → 58°.',
    coachTip:
      'Memorize the 30° Half-Ball hit first (cue center aimed at the object ball’s edge). Judge every other cut as fuller or thinner than half-ball.',
    reference: 'Fractional Aiming & Line-of-Balls drill',
    totalSteps: 5,
    respotCueOnNext: true,
    evaluateStop: 'TRAVEL',
  },
  {
    id: 'STRAIGHT_LINE',
    title: 'Straight Line Calibration',
    shortTitle: 'Straight Sighting',
    category: 'Aiming',
    goal: 'Pot 4 straight shots from short to full-length blue.',
    coachTip:
      'Sight straight down the center of the cue ball with zero side spin. Smooth medium pace makes tight pockets play much bigger.',
    reference: 'Barry Stark / Ronnie sighting routine',
    totalSteps: 4,
    respotCueOnNext: true,
  },
  {
    id: 'GHOST_MASTER',
    title: 'Ghost Ball & Angle Quiz',
    shortTitle: 'Angle Quiz',
    category: 'Aiming',
    goal: 'Read random left & right cuts (10°–50°) with Blind Mode!',
    coachTip:
      'Switch Guide to "Blind", picture where the ghost ball must sit touching the red opposite the pocket, call the fraction out loud, then shoot.',
    reference: 'Ghost Ball visualization drill',
    totalSteps: 0,
    respotCueOnNext: true,
  },
  {
    id: 'STUN_SCREW_FOLLOW',
    title: 'Stun, Follow & Screw Zones',
    shortTitle: 'Spin Control',
    category: 'Cue Control',
    goal: 'Pot the ball and stop the white inside the glowing target zone.',
    coachTip:
      'Center/low-center stun leaves on the 90° tangent line. Natural roll/topspin bends forward (~30° rule). Backspin pulls straight back below the tangent line.',
    reference: '30° / 90° Rule vertical-axis drill',
    totalSteps: 3,
    respotCueOnNext: true,
    evaluateStop: 'ZONE',
  },
  {
    id: 'RED_TO_COLOR',
    title: 'Position: Red → Colour',
    shortTitle: 'Red → Colour',
    category: 'Break Building',
    goal: 'Pot the red and land the white in the glowing zone for an easy colour.',
    coachTip:
      'Pick where the white needs to finish BEFORE you aim. Use calm speed and small tip adjustments so you leave a natural 15°–30° angle on Black, Pink, Blue or Brown.',
    reference: 'Pro positional play & colour access drill',
    totalSteps: 4,
    respotCueOnNext: true,
    evaluateStop: 'ZONE',
  },
  {
    id: 'SPIN_BREAK_BUILDER',
    title: 'Spin & Power Break Builder',
    shortTitle: 'Break Spin',
    category: 'Break Building',
    goal: 'Master dead-weight, stun, screw & running side to build big breaks.',
    coachTip:
      'Tap "Tip & Power" to load the coach’s exact spin & speed and see where to hit the white ball. Watch how small side/height changes open up the next ball!',
    reference: 'Century break spin & pace mastery',
    totalSteps: 4,
    respotCueOnNext: true,
    evaluateStop: 'ZONE',
  },
  {
    id: 'CLASSIC_LINEUP',
    title: 'Classic Line-Up (Hendry’s #1)',
    shortTitle: 'Classic Line-Up',
    category: 'Break Building',
    goal: 'Alternate Red → Color keeping average white travel under 0.85m.',
    coachTip:
      'Watch Ronnie O’Sullivan & Ding Junhui: they rarely chase the white across the table. Use gentle stun & roll to stay right on the next ball.',
    reference: 'Stephen Hendry’s Cue Tips Line-Up',
    totalSteps: 0,
    evaluateStop: 'TRAVEL',
  },
  {
    id: 'BLACK_PINK_ZONE',
    title: 'Black & Pink Scoring Zone',
    shortTitle: 'Scoring Zone',
    category: 'Break Building',
    goal: 'Clear 6 open reds alternating with Black or Pink inside the scoring end.',
    coachTip:
      'Stay below the blue line in the Black/Pink triangle. Aim for a gentle 20°–35° angle so the white glides naturally from Black to red and back.',
    reference: 'Ronnie / Ding century break loop',
    totalSteps: 0,
    evaluateStop: 'TRAVEL',
  },
  {
    id: 'SAFETY_BAULK',
    title: 'Safety & Baulk Tuck',
    shortTitle: 'Baulk Safety',
    category: 'Safety',
    goal: 'Contact the red cleanly and roll the white back into the glowing Baulk zone.',
    coachTip:
      'Play a thin edge on the red so the cue ball retains pace back to the baulk cushion. Never leave a straight easy pot.',
    reference: 'Mark Selby defensive control drill',
    totalSteps: 0,
    respotCueOnNext: true,
    evaluateStop: 'BAULK',
  },
];

function makeBall(id: string, color: BallColorName, x: number, z: number): BallState {
  return {
    id,
    color,
    value: BALL_VALUES[color],
    x,
    y: 0,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    potted: false,
    pocketId: null,
  };
}

function getCornerPocket(id: 'tl' | 'tr' | 'bl' | 'br' | 'ml' | 'mr') {
  return POCKETS.find((p) => p.id === id) ?? POCKETS[5];
}

function clampTable(x: number, z: number): { x: number; z: number } {
  return {
    x: Math.max(-TABLE_HALF_LEN + BALL_RADIUS * 2.2, Math.min(TABLE_HALF_LEN - BALL_RADIUS * 2.2, x)),
    z: Math.max(-TABLE_HALF_WID + BALL_RADIUS * 2.2, Math.min(TABLE_HALF_WID - BALL_RADIUS * 2.2, z)),
  };
}

function ghostAim(cueX: number, cueZ: number, objX: number, objZ: number, px: number, pz: number): number {
  const dx = px - objX;
  const dz = pz - objZ;
  const d = Math.hypot(dx, dz) || 1;
  const gx = objX - (dx / d) * BALL_DIAMETER;
  const gz = objZ - (dz / d) * BALL_DIAMETER;
  return Math.atan2(gz - cueZ, gx - cueX);
}

function pocketLabel(id: string): string {
  switch (id) {
    case 'tl':
      return 'Top-Left Corner';
    case 'tr':
      return 'Top-Right Corner';
    case 'bl':
      return 'Baulk-Left Corner';
    case 'br':
      return 'Baulk-Right Corner';
    case 'ml':
      return 'Left Middle';
    case 'mr':
      return 'Right Middle';
    default:
      return 'Pocket';
  }
}

function buildCueAtCutAngle(
  objX: number,
  objZ: number,
  pocketX: number,
  pocketZ: number,
  cutDeg: number,
  cueDist: number
): { x: number; z: number; aimAngle: number } {
  const pdx = pocketX - objX;
  const pdz = pocketZ - objZ;
  const pd = Math.hypot(pdx, pdz) || 1;
  const pnx = pdx / pd;
  const pnz = pdz / pd;

  const ghostX = objX - pnx * BALL_DIAMETER;
  const ghostZ = objZ - pnz * BALL_DIAMETER;

  const baseAngle = Math.atan2(pnz, pnx);
  const rad = (cutDeg * Math.PI) / 180;
  // Incoming cue direction from cue ball to ghost ball rotated by cutDeg around the ghost
  const inDirAngle = baseAngle + rad;
  const cx = ghostX - Math.cos(inDirAngle) * cueDist;
  const cz = ghostZ - Math.sin(inDirAngle) * cueDist;
  const safe = clampTable(cx, cz);
  return {
    x: safe.x,
    z: safe.z,
    aimAngle: Math.atan2(ghostZ - safe.z, ghostX - safe.x),
  };
}

export function buildDrillSetup(drillId: DrillId, stepIndex: number): DrillSetup {
  if (drillId === 'CUT_LADDER') {
    const idx = ((stepIndex % 5) + 5) % 5;
    // Line of 5 reds leading into the top-right corner pocket, plus step-specific cue ball cut angle
    const pocket = getCornerPocket('tr');
    const ladderAngles = [0, 15, 30, 45, 58];
    const labels = [
      'Step 1/5 · 0° FULL BALL (Straight in) — Sight dead center through the red.',
      'Step 2/5 · 15° 3/4 BALL — Overlap 3/4 of the red. Gentle smooth stroke.',
      'Step 3/5 · 30° HALF-BALL — Golden reference! Aim cue center at the red’s edge.',
      'Step 4/5 · 45° 1/4 BALL — Thin overlap! Picture the ghost ball clearly.',
      'Step 5/5 · 58° THIN EDGE — Very fine contact. Soft-medium speed holds the jaws.',
    ];

    const objX = 1.24;
    const objZ = 0.42;
    const cut = ladderAngles[idx];
    // Alternate slight left/right feel? Keep consistent clean cuts so the angle progression reads unmistakably!
    const cuePos = buildCueAtCutAngle(objX, objZ, pocket.x, pocket.z, -cut, 0.72);
    const balls: BallState[] = [
      makeBall('cue', 'cue', cuePos.x, cuePos.z),
      makeBall('red-drill', 'red', objX, objZ),
    ];

    // Place decorative "line of balls" visual reference behind the table on the far side (out of path)
    const ghostX = objX - ((pocket.x - objX) / Math.hypot(pocket.x - objX, pocket.z - objZ)) * BALL_DIAMETER;
    const ghostZ = objZ - ((pocket.z - objZ) / Math.hypot(pocket.x - objX, pocket.z - objZ)) * BALL_DIAMETER;

    return {
      balls,
      aimAngle: cuePos.aimAngle,
      suggestedPower: cut >= 45 ? 0.36 : 0.30,
      targetZones: [{ x: ghostX, z: ghostZ, radius: BALL_RADIUS * 1.4, color: '#38bdf8', label: 'Ghost Ball' }],
      prompt: labels[idx],
      targetBallId: 'red-drill',
      targetPocketId: 'tr',
      idealCutDeg: cut,
    };
  }

  if (drillId === 'STRAIGHT_LINE') {
    const idx = ((stepIndex % 4) + 4) % 4;
    if (idx === 0) {
      const p = getCornerPocket('ml');
      const ox = 0;
      const oz = -0.34;
      const aim = ghostAim(0, 0.14, ox, oz, p.x, p.z);
      return {
        balls: [makeBall('cue', 'cue', 0, 0.14), makeBall('red-drill', 'red', ox, oz)],
        aimAngle: aim,
        suggestedPower: 0.28,
        targetZones: [],
        prompt: 'Step 1/4 · Short straight red into Left Middle — focus on zero side spin.',
        targetBallId: 'red-drill',
        targetPocketId: 'ml',
        idealCutDeg: 0,
      };
    }
    if (idx === 1) {
      const p = getCornerPocket('mr');
      const ox = 0;
      const oz = 0.24;
      const aim = ghostAim(0, -0.44, ox, oz, p.x, p.z);
      return {
        balls: [makeBall('cue', 'cue', 0, -0.44), makeBall('pink', 'pink', ox, oz)],
        aimAngle: aim,
        suggestedPower: 0.33,
        targetZones: [],
        prompt: 'Step 2/4 · Mid-range straight pink into Right Middle — smooth delivery.',
        targetBallId: 'pink',
        targetPocketId: 'mr',
        idealCutDeg: 0,
      };
    }
    if (idx === 2) {
      const p = getCornerPocket('tr');
      const ox = 0.72;
      const oz = 0.36;
      const dx = p.x - ox;
      const dz = p.z - oz;
      const d = Math.hypot(dx, dz);
      const cx = ox - (dx / d) * 0.95;
      const cz = oz - (dz / d) * 0.95;
      return {
        balls: [makeBall('cue', 'cue', cx, cz), makeBall('blue', 'blue', ox, oz)],
        aimAngle: ghostAim(cx, cz, ox, oz, p.x, p.z),
        suggestedPower: 0.40,
        targetZones: [],
        prompt: 'Step 3/4 · Straight corner blue — hit right through the middle of the white.',
        targetBallId: 'blue',
        targetPocketId: 'tr',
        idealCutDeg: 0,
      };
    }
    const p = getCornerPocket('tl');
    const ox = 0.0;
    const oz = 0.0;
    const dx = p.x - ox;
    const dz = p.z - oz;
    const d = Math.hypot(dx, dz);
    const cx = ox - (dx / d) * 1.15;
    const cz = oz - (dz / d) * 1.15;
    const safe = clampTable(cx, cz);
    return {
      balls: [makeBall('cue', 'cue', safe.x, safe.z), makeBall('blue', 'blue', ox, oz)],
      aimAngle: ghostAim(safe.x, safe.z, ox, oz, p.x, p.z),
      suggestedPower: 0.47,
      targetZones: [],
      prompt: 'Step 4/4 · Long straight blue! Picture the center spot & follow straight through.',
      targetBallId: 'blue',
      targetPocketId: 'tl',
      idealCutDeg: 0,
    };
  }

  if (drillId === 'GHOST_MASTER') {
    // Rotating deterministic+varied cuts across both corners & middles
    const pocketIds: Array<'tl' | 'tr' | 'ml' | 'mr'> = ['tr', 'tl', 'mr', 'ml'];
    const pktId = pocketIds[stepIndex % pocketIds.length];
    const pocket = getCornerPocket(pktId);
    const angleChoices = [12, 22, 30, 38, 46, 20, 34, 50];
    const cut = angleChoices[(stepIndex * 3 + Math.floor(Math.random() * 3)) % angleChoices.length];
    const sign = stepIndex % 2 === 0 ? 1 : -1;

    const ox = pktId === 'ml' || pktId === 'mr' ? (sign * 0.16) : (pktId === 'tr' ? 1.10 : 1.08);
    const oz = pktId === 'ml' ? -0.35 : pktId === 'mr' ? 0.35 : (pktId === 'tr' ? 0.32 : -0.32);
    const dist = 0.58 + (stepIndex % 3) * 0.24;
    const cuePos = buildCueAtCutAngle(ox, oz, pocket.x, pocket.z, sign * cut, dist);

    return {
      balls: [
        makeBall('cue', 'cue', cuePos.x, cuePos.z),
        makeBall('red-drill', 'red', ox, oz),
      ],
      aimAngle: cuePos.aimAngle,
      suggestedPower: 0.32 + (dist - 0.58) * 0.14,
      targetZones: [],
      prompt: `Call the fraction before shooting! (${pocketLabel(pktId)} — try Blind Mode!)`,
      targetBallId: 'red-drill',
      targetPocketId: pktId,
      idealCutDeg: cut,
    };
  }

  if (drillId === 'STUN_SCREW_FOLLOW') {
    const idx = ((stepIndex % 3) + 3) % 3;
    const p = getCornerPocket('tr');
    const ox = 1.02;
    const oz = 0.40;
    const dx = p.x - ox;
    const dz = p.z - oz;
    const d = Math.hypot(dx, dz) || 1;
    const pnx = dx / d;
    const pnz = dz / d;
    // Slight straight-in line to corner pocket
    const cx = ox - pnx * 0.78;
    const cz = oz - pnz * 0.78;
    const aim = ghostAim(cx, cz, ox, oz, p.x, p.z);

    if (idx === 0) {
      return {
        balls: [makeBall('cue', 'cue', cx, cz), makeBall('blue', 'blue', ox, oz)],
        aimAngle: aim,
        suggestedPower: 0.36,
        suggestedSpinY: -0.35,
        targetZones: [{ x: ox - pnx * 0.06, z: oz - pnz * 0.06, radius: 0.16, color: '#facc15', label: 'Stun Zone' }],
        prompt: 'Step 1/3 · STUN HOLD — Slight low tip (-35%) stops the white dead on contact!',
        targetBallId: 'blue',
        targetPocketId: 'tr',
        idealCutDeg: 0,
      };
    }
    if (idx === 1) {
      return {
        balls: [makeBall('cue', 'cue', cx, cz), makeBall('blue', 'blue', ox, oz)],
        aimAngle: aim,
        suggestedPower: 0.34,
        suggestedSpinY: 0.65,
        targetZones: [{ x: ox + pnx * 0.34, z: oz + pnz * 0.34, radius: 0.18, color: '#22c55e', label: 'Follow Zone' }],
        prompt: 'Step 2/3 · SMOOTH FOLLOW — High tip (+65%) rolls forward into the green zone.',
        targetBallId: 'blue',
        targetPocketId: 'tr',
        idealCutDeg: 0,
      };
    }
    return {
      balls: [makeBall('cue', 'cue', cx, cz), makeBall('blue', 'blue', ox, oz)],
      aimAngle: aim,
      suggestedPower: 0.44,
      suggestedSpinY: -0.82,
      targetZones: [{ x: ox - pnx * 0.56, z: oz - pnz * 0.56, radius: 0.18, color: '#38bdf8', label: 'Screw Zone' }],
      prompt: 'Step 3/3 · SCREW BACK — Low tip (-82%) draws the white smoothly back into the blue zone.',
      targetBallId: 'blue',
      targetPocketId: 'tr',
      idealCutDeg: 0,
    };
  }

  if (drillId === 'RED_TO_COLOR') {
    const idx = ((stepIndex % 4) + 4) % 4;
    if (idx === 0) {
      // Red -> Black (gentle stun-roll behind Black)
      const ox = 1.22;
      const oz = 0.40;
      const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('tr').x, getCornerPocket('tr').z, -20, 0.50);
      return {
        balls: [
          makeBall('cue', 'cue', cuePos.x, cuePos.z),
          makeBall('red-drill', 'red', ox, oz),
          makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
        ],
        aimAngle: cuePos.aimAngle,
        suggestedPower: 0.32,
        suggestedSpinX: 0,
        suggestedSpinY: -0.45,
        targetZones: [{ x: 1.62, z: 0.19, radius: 0.24, color: '#d4af37', label: 'Black Zone' }],
        prompt: 'Step 1/4 · Red → Black: Low-center stun (-45%, 32% power) holds the white behind Black.',
        targetBallId: 'red-drill',
        targetPocketId: 'tr',
        idealCutDeg: 20,
      };
    }
    if (idx === 1) {
      // Red -> Pink (calm soft stun into middle)
      const ox = 0.22;
      const oz = 0.42;
      const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('mr').x, getCornerPocket('mr').z, -20, 0.48);
      return {
        balls: [
          makeBall('cue', 'cue', cuePos.x, cuePos.z),
          makeBall('red-drill', 'red', ox, oz),
          makeBall('pink', 'pink', SPOTS.pink.x, SPOTS.pink.z),
        ],
        aimAngle: cuePos.aimAngle,
        suggestedPower: 0.22,
        suggestedSpinX: 0,
        suggestedSpinY: -0.30,
        targetZones: [{ x: 0.38, z: 0.60, radius: 0.24, color: '#f472b6', label: 'Pink Zone' }],
        prompt: 'Step 2/4 · Red → Pink: Soft stun (-30%, 22% power) glides neatly onto Pink.',
        targetBallId: 'red-drill',
        targetPocketId: 'mr',
        idealCutDeg: 20,
      };
    }
    if (idx === 2) {
      // Red -> Blue (short screw back behind Blue)
      const ox = 0.68;
      const oz = -0.42;
      const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('tl').x, getCornerPocket('tl').z, 16, 0.52);
      return {
        balls: [
          makeBall('cue', 'cue', cuePos.x, cuePos.z),
          makeBall('red-drill', 'red', ox, oz),
          makeBall('blue', 'blue', SPOTS.blue.x, SPOTS.blue.z),
        ],
        aimAngle: cuePos.aimAngle,
        suggestedPower: 0.36,
        suggestedSpinX: 0,
        suggestedSpinY: -0.65,
        targetZones: [{ x: 0.68, z: -0.15, radius: 0.24, color: '#38bdf8', label: 'Blue Zone' }],
        prompt: 'Step 3/4 · Red → Blue: Backspin draw (-65%, 36% power) pulls back straight onto Blue.',
        targetBallId: 'red-drill',
        targetPocketId: 'tl',
        idealCutDeg: 16,
      };
    }
    // Step 4/4: Baulk Red -> Brown / Yellow
    const ox = -1.36;
    const oz = 0.42;
    const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('br').x, getCornerPocket('br').z, 16, 0.48);
    return {
      balls: [
        makeBall('cue', 'cue', cuePos.x, cuePos.z),
        makeBall('red-drill', 'red', ox, oz),
        makeBall('brown', 'brown', SPOTS.brown.x, SPOTS.brown.z),
        makeBall('yellow', 'yellow', SPOTS.yellow.x, SPOTS.yellow.z),
      ],
      aimAngle: cuePos.aimAngle,
      suggestedPower: 0.34,
      suggestedSpinX: 0,
      suggestedSpinY: -0.68,
      targetZones: [{ x: -1.46, z: 0.22, radius: 0.26, color: '#fbbf24', label: 'Brown/Yellow Zone' }],
      prompt: 'Step 4/4 · Baulk Red → Colour: Screw softly (-68%, 34% power) for an open shot on Brown or Yellow.',
      targetBallId: 'red-drill',
      targetPocketId: 'br',
      idealCutDeg: 16,
    };
  }

  if (drillId === 'SPIN_BREAK_BUILDER') {
    const idx = ((stepIndex % 4) + 4) % 4;
    if (idx === 0) {
      // Dead-weight soft roll (0% spin) onto Black
      const ox = 1.22;
      const oz = -0.42;
      const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('tl').x, getCornerPocket('tl').z, 16, 0.50);
      return {
        balls: [
          makeBall('cue', 'cue', cuePos.x, cuePos.z),
          makeBall('red-drill', 'red', ox, oz),
          makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
        ],
        aimAngle: cuePos.aimAngle,
        suggestedPower: 0.22,
        suggestedSpinX: 0,
        suggestedSpinY: 0,
        targetZones: [{ x: 1.48, z: -0.35, radius: 0.24, color: '#d4af37', label: 'Dead-Weight Zone' }],
        prompt: 'Step 1/4 · DEAD-WEIGHT (0% spin, 22% power): Pure calm pace holds a dream angle on Black.',
        targetBallId: 'red-drill',
        targetPocketId: 'tl',
        idealCutDeg: 16,
      };
    }
    if (idx === 1) {
      // Stun run-across onto Pink line
      const ox = 0.22;
      const oz = -0.44;
      const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('ml').x, getCornerPocket('ml').z, 20, 0.48);
      return {
        balls: [
          makeBall('cue', 'cue', cuePos.x, cuePos.z),
          makeBall('red-drill', 'red', ox, oz),
          makeBall('pink', 'pink', SPOTS.pink.x, SPOTS.pink.z),
        ],
        aimAngle: cuePos.aimAngle,
        suggestedPower: 0.24,
        suggestedSpinX: 0,
        suggestedSpinY: -0.38,
        targetZones: [{ x: 0.39, z: -0.67, radius: 0.24, color: '#facc15', label: 'Stun Zone' }],
        prompt: 'Step 2/4 · STUN ACROSS (-38% low, 24% power): Kills overspin to leave a clean angle on Pink.',
        targetBallId: 'red-drill',
        targetPocketId: 'ml',
        idealCutDeg: 20,
      };
    }
    if (idx === 2) {
      // Power screw back between Black & Pink
      const ox = 1.28;
      const oz = 0.44;
      const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('tr').x, getCornerPocket('tr').z, -8, 0.54);
      return {
        balls: [
          makeBall('cue', 'cue', cuePos.x, cuePos.z),
          makeBall('red-drill', 'red', ox, oz),
          makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
          makeBall('pink', 'pink', SPOTS.pink.x, SPOTS.pink.z),
        ],
        aimAngle: cuePos.aimAngle,
        suggestedPower: 0.40,
        suggestedSpinX: 0,
        suggestedSpinY: -0.78,
        targetZones: [{ x: 1.19, z: 0.13, radius: 0.26, color: '#38bdf8', label: 'Black/Pink Screw' }],
        prompt: 'Step 3/4 · SCREW BACK (-78% backspin, 40% power): Draws into the heart of the Black/Pink zone.',
        targetBallId: 'red-drill',
        targetPocketId: 'tr',
        idealCutDeg: 8,
      };
    }
    // Follow + Right Running Side to open up the center/opposite red
    const ox = 1.24;
    const oz = 0.48;
    const cuePos = buildCueAtCutAngle(ox, oz, getCornerPocket('tr').x, getCornerPocket('tr').z, -22, 0.52);
    return {
      balls: [
        makeBall('cue', 'cue', cuePos.x, cuePos.z),
        makeBall('red-drill', 'red', ox, oz),
        makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
      ],
      aimAngle: cuePos.aimAngle,
      suggestedPower: 0.42,
      suggestedSpinX: 0.55,
      suggestedSpinY: 0.65,
      targetZones: [{ x: 0.16, z: -0.30, radius: 0.26, color: '#22c55e', label: 'Running-Side Zone' }],
      prompt: 'Step 4/4 · FOLLOW + RUNNING SIDE (+65% top, +55% right, 42% power): Opens the white into center table!',
      targetBallId: 'red-drill',
      targetPocketId: 'tr',
      idealCutDeg: 22,
    };
  }

  if (drillId === 'CLASSIC_LINEUP') {
    const balls: BallState[] = [
      makeBall('cue', 'cue', 0.90, 0.34),
      makeBall('yellow', 'yellow', SPOTS.yellow.x, SPOTS.yellow.z),
      makeBall('green', 'green', SPOTS.green.x, SPOTS.green.z),
      makeBall('brown', 'brown', SPOTS.brown.x, SPOTS.brown.z),
      makeBall('blue', 'blue', SPOTS.blue.x, SPOTS.blue.z),
      makeBall('pink', 'pink', SPOTS.pink.x, SPOTS.pink.z),
      makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
    ];
    // Classic 15-red straight line down the middle from near baulk toward pink & black
    const xs = [
      -0.86, -0.74, -0.62, -0.50, -0.38, -0.26, -0.14,
      0.14, 0.26, 0.38, 0.50, 0.62, 0.74,
      1.08, 1.24,
    ];
    xs.forEach((x, i) => {
      balls.push(makeBall(`red-lu-${i}`, 'red', x, i % 2 === 0 ? 0.08 : -0.08));
    });
    // Ensure cue never overlaps
    const cue = balls[0];
    if (hasOverlap(balls, cue.x, cue.z, cue.id)) {
      cue.z = 0.34;
    }
    return {
      balls,
      aimAngle: ghostAim(cue.x, cue.z, 1.08, -0.08, getCornerPocket('tl').x, getCornerPocket('tl').z),
      suggestedPower: 0.30,
      targetZones: [{ x: 0.96, z: -0.28, radius: 0.44, color: '#d4af37', label: 'Scoring Zone' }],
      prompt: 'Classic Line-Up: Pot Red → Color and keep average white travel under 0.85m!',
      targetBallId: 'red-lu-13',
      targetPocketId: 'tl',
    };
  }

  if (drillId === 'BLACK_PINK_ZONE') {
    const balls: BallState[] = [
      makeBall('cue', 'cue', 1.18, 0.26),
      makeBall('yellow', 'yellow', SPOTS.yellow.x, SPOTS.yellow.z),
      makeBall('green', 'green', SPOTS.green.x, SPOTS.green.z),
      makeBall('brown', 'brown', SPOTS.brown.x, SPOTS.brown.z),
      makeBall('blue', 'blue', SPOTS.blue.x, SPOTS.blue.z),
      makeBall('pink', 'pink', SPOTS.pink.x, SPOTS.pink.z),
      makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
      // 6 open reds arranged around the black/pink scoring triangle (just like pro practice!)
      makeBall('red-bp-0', 'red', 1.32, -0.26),
      makeBall('red-bp-1', 'red', 1.48, -0.34),
      makeBall('red-bp-2', 'red', 1.16, -0.44),
      makeBall('red-bp-3', 'red', 1.38, 0.36),
      makeBall('red-bp-4', 'red', 1.12, 0.42),
      makeBall('red-bp-5', 'red', 0.96, -0.20),
    ];
    return {
      balls,
      aimAngle: ghostAim(1.18, 0.26, 1.38, 0.36, getCornerPocket('tr').x, getCornerPocket('tr').z),
      suggestedPower: 0.26,
      targetZones: [{ x: 1.24, z: 0, radius: 0.46, color: '#d4af37', label: 'Black/Pink Zone' }],
      prompt: 'Stay in the gold Black/Pink triangle with tiny gentle stun & roll moves!',
      targetBallId: 'red-bp-3',
      targetPocketId: 'tr',
    };
  }

  // SAFETY_BAULK
  const cuePos = clampToD(BAULK_X - 0.14, 0.08);
  const redX = 0.85;
  const redZ = stepIndex % 2 === 0 ? 0.38 : -0.38;
  return {
    balls: [
      makeBall('cue', 'cue', cuePos.x, cuePos.z),
      makeBall('red-drill', 'red', redX, redZ),
      makeBall('black', 'black', SPOTS.black.x, SPOTS.black.z),
    ],
    aimAngle: Math.atan2(redZ - cuePos.z, redX - cuePos.x) + (redZ > 0 ? 0.015 : -0.015),
    suggestedPower: 0.56,
    targetZones: [{ x: -TABLE_HALF_LEN + 0.30, z: -redZ * 0.4, radius: 0.34, color: '#38bdf8', label: 'Baulk Safe' }],
    prompt: 'Selby Safety: Hit a thin edge on the red and roll the white back into the blue Baulk zone!',
    targetBallId: 'red-drill',
    targetPocketId: null,
  };
}

/**
 * Analyzes the currently aimed object ball & pocket to produce live real-life fractional aiming feedback
 * (Full / 3/4 / 1/2 Half / 1/4 / Thin Edge) and the exact cut angle in degrees.
 */
export function analyzeAimFraction(
  balls: BallState[],
  cue: BallState | undefined,
  aimAngle: number,
  preferredBallId?: string | null,
  preferredPocketId?: string | null
): AimAnalysis | null {
  if (!cue || cue.potted) return null;

  const dirX = Math.cos(aimAngle);
  const dirZ = Math.sin(aimAngle);

  // Find target object ball: preferred drill ball first, else closest ball along aim ray
  let target: BallState | null = null;
  if (preferredBallId) {
    const found = balls.find((b) => b.id === preferredBallId && !b.potted);
    if (found) target = found;
  }
  if (!target) {
    let bestScore = Infinity;
    for (const b of balls) {
      if (b.color === 'cue' || b.potted) continue;
      const dx = b.x - cue.x;
      const dz = b.z - cue.z;
      const proj = dx * dirX + dz * dirZ;
      if (proj < 0.04) continue;
      const perp = Math.abs(dx * -dirZ + dz * dirX);
      if (perp > BALL_DIAMETER * 1.45) continue;
      const score = perp * 8 + proj;
      if (score < bestScore) {
        bestScore = score;
        target = b;
      }
    }
  }
  if (!target) return null;

  // Choose target pocket: preferred drill pocket first, else best realistic pocket along cue->target line
  let pocket: (typeof POCKETS)[number] | null = null;
  if (preferredPocketId) {
    pocket = POCKETS.find((p) => p.id === preferredPocketId) ?? null;
  }
  if (!pocket) {
    let bestAlign = -1;
    for (const p of POCKETS) {
      const tpx = p.x - target.x;
      const tpz = p.z - target.z;
      const tpd = Math.hypot(tpx, tpz);
      if (tpd < 0.05) continue;
      const tpnx = tpx / tpd;
      const tpnz = tpz / tpd;
      const entryCos = p.isMiddle
        ? Math.abs(tpnz)
        : (tpnx * Math.sign(p.x) + tpnz * Math.sign(p.z)) * Math.SQRT1_2;
      if (entryCos < (p.isMiddle ? 0.60 : 0.56)) continue;

      const gx = target.x - tpnx * BALL_DIAMETER;
      const gz = target.z - tpnz * BALL_DIAMETER;
      const cgx = gx - cue.x;
      const cgz = gz - cue.z;
      const cgd = Math.hypot(cgx, cgz);
      if (cgd < 0.04) continue;
      const align = (cgx / cgd) * tpnx + (cgz / cgd) * tpnz;
      if (align > bestAlign) {
        bestAlign = align;
        pocket = p;
      }
    }
  }
  if (!pocket) return null;

  const tpx = pocket.x - target.x;
  const tpz = pocket.z - target.z;
  const tpd = Math.hypot(tpx, tpz) || 1;
  const tpnx = tpx / tpd;
  const tpnz = tpz / tpd;

  const entryCos = pocket.isMiddle
    ? Math.abs(tpnz)
    : (tpnx * Math.sign(pocket.x) + tpnz * Math.sign(pocket.z)) * Math.SQRT1_2;
  const isTooNarrow = entryCos < (pocket.isMiddle ? 0.65 : 0.62);

  const gx = target.x - tpnx * BALL_DIAMETER;
  const gz = target.z - tpnz * BALL_DIAMETER;
  const cgx = gx - cue.x;
  const cgz = gz - cue.z;
  const cgd = Math.hypot(cgx, cgz) || 1;
  const cgnx = cgx / cgd;
  const cgnz = cgz / cgd;

  const dot = Math.max(-1, Math.min(1, cgnx * tpnx + cgnz * tpnz));
  const cutRad = Math.acos(dot);
  const cutDeg = Math.round((cutRad * 180) / Math.PI);

  // Cross product sign tells which side of object ball the cue ball strikes
  const cross = cgnx * tpnz - cgnz * tpnx;
  const side: 'straight' | 'left' | 'right' =
    cutDeg <= 4 ? 'straight' : cross > 0 ? 'left' : 'right';

  // Exact fractional ball overlap formula from cue-ball aiming geometry:
  // fraction = 1 - sin(cutAngle)
  const overlapFraction = Math.max(0, Math.min(1, 1 - Math.sin(cutRad)));
  const svgOffset = side === 'straight' ? 0 : (side === 'right' ? 1 : -1) * Math.sin(cutRad);

  let fractionLabel = 'FULL BALL';
  let tip = 'Aim straight through the center of the object ball — zero side spin.';
  if (cutDeg <= 4) {
    fractionLabel = 'FULL BALL';
    tip = 'Dead straight! Sight center-to-center and deliver smoothly straight through.';
  } else if (cutDeg <= 11) {
    fractionLabel = '7/8 BALL';
    tip = `Very slight ${side} cut — aim just off center toward the ${side} edge.`;
  } else if (cutDeg <= 21) {
    fractionLabel = '3/4 BALL';
    tip = `Gentle ${side} cut — cue ball covers about 3/4 of the object ball.`;
  } else if (cutDeg <= 26) {
    fractionLabel = '5/8 BALL';
    tip = `Between 3/4 and half-ball on the ${side} side — picture the ghost ball.`;
  } else if (cutDeg <= 34) {
    fractionLabel = '1/2 BALL';
    tip = `Golden 30° reference! Aim the white ball’s center straight at the ${side} edge.`;
  } else if (cutDeg <= 41) {
    fractionLabel = '3/8 BALL';
    tip = `Slightly thinner than half-ball (${side} side) — keep your head still.`;
  } else if (cutDeg <= 51) {
    fractionLabel = '1/4 BALL';
    tip = `45° ${side} cut — overlap only a quarter of the ball. Use calm medium pace.`;
  } else {
    fractionLabel = 'THIN EDGE';
    tip = `Fine ${side} cut! Picture the edge-to-edge gap and strike gently so the jaws accept it.`;
  }

  if (isTooNarrow) {
    tip = `⚠️ Narrow pocket angle into ${pocketLabel(pocket.id)} — even pros usually play safe here!`;
  }

  return {
    targetColor: target.color,
    cutDeg,
    side,
    fractionLabel,
    overlapFraction,
    svgOffset,
    idealAimAngle: Math.atan2(cgz, cgx),
    pocketName: pocketLabel(pocket.id),
    tip,
    isTooNarrow,
  };
}

export const FRACTION_CHART = [
  { label: 'Full Ball', angle: '0°', overlap: 1.0, offset: 0, note: 'Center-to-center' },
  { label: '3/4 Ball', angle: '15°', overlap: 0.75, offset: 0.25, note: '1-to-4 slope' },
  { label: '1/2 Ball', angle: '30°', overlap: 0.5, offset: 0.5, note: 'Aim center at edge!' },
  { label: '1/4 Ball', angle: '45°–49°', overlap: 0.25, offset: 0.75, note: '1-to-1 slope' },
  { label: 'Thin Edge', angle: '60°+', overlap: 0.12, offset: 0.88, note: 'Soft pace helps' },
];
