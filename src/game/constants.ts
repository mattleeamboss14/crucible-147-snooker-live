import type { BallColorName } from './types';

// Regulation 12ft x 6ft British Snooker table playing area (meters)
export const TABLE_LENGTH = 3.569;
export const TABLE_WIDTH = 1.778;
export const TABLE_HALF_LEN = TABLE_LENGTH / 2; // 1.7845
export const TABLE_HALF_WID = TABLE_WIDTH / 2;  // 0.889

// Cushion & frame dimensions
export const CUSHION_HEIGHT = 0.038;
export const CUSHION_WIDTH = 0.056;
export const FRAME_WIDTH = 0.145;
export const FRAME_HEIGHT = 0.054;
export const TABLE_HEIGHT = 0.82; // floor to slate surface (table legs drop to -TABLE_HEIGHT)

// Ball dimensions (official 52.5mm diameter)
export const BALL_RADIUS = 0.02625;
export const BALL_DIAMETER = BALL_RADIUS * 2;
export const BALL_MASS = 0.142;

// Baulk line & D-zone
export const BAULK_X = -TABLE_HALF_LEN + 0.737; // -1.0475
export const D_RADIUS = 0.292;

// Pocket geometry (shared single source of truth for physics + 3D mesh!)
// Calibrated to fair club/championship proportions:
// - Corner clear knuckle mouth: (0.075 + 0.011) * sqrt(2) - 0.022 = ~99.6 mm (1.90 balls)
// - Middle clear knuckle mouth: 2 * (0.060 - 0.011) = 98.0 mm (1.87 balls straight-on; ~51 mm projected from black spot)
export const CORNER_GAP = 0.075; // distance from table corner along each rail to jaw nose
export const MIDDLE_GAP = 0.060; // half-opening of middle pocket along side rail
export const JAW_KNUCKLE_RADIUS = 0.011;
export const CORNER_POCKET_RADIUS = 0.061;
export const MIDDLE_POCKET_RADIUS = 0.057;

export interface PocketDef {
  id: string;
  x: number;
  z: number;
  captureRadius: number;
  isMiddle: boolean;
}

export const POCKETS: PocketDef[] = [
  { id: 'bl', x: -TABLE_HALF_LEN - 0.022, z: -TABLE_HALF_WID - 0.022, captureRadius: CORNER_POCKET_RADIUS, isMiddle: false },
  { id: 'br', x: -TABLE_HALF_LEN - 0.022, z: TABLE_HALF_WID + 0.022, captureRadius: CORNER_POCKET_RADIUS, isMiddle: false },
  { id: 'ml', x: 0, z: -TABLE_HALF_WID - 0.036, captureRadius: MIDDLE_POCKET_RADIUS, isMiddle: true },
  { id: 'mr', x: 0, z: TABLE_HALF_WID + 0.036, captureRadius: MIDDLE_POCKET_RADIUS, isMiddle: true },
  { id: 'tl', x: TABLE_HALF_LEN + 0.022, z: -TABLE_HALF_WID - 0.022, captureRadius: CORNER_POCKET_RADIUS, isMiddle: false },
  { id: 'tr', x: TABLE_HALF_LEN + 0.022, z: TABLE_HALF_WID + 0.022, captureRadius: CORNER_POCKET_RADIUS, isMiddle: false },
];

export interface CushionSegment {
  id: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  nx: number; // inward unit normal X (pointing onto playing bed)
  nz: number; // inward unit normal Z (pointing onto playing bed)
}

// 6 straight inner cushion rubber faces (exact shared geometry for physics & 3D rendering)
export const CUSHION_SEGMENTS: CushionSegment[] = [
  // North (-Z) side rail, west & east halves
  {
    id: 'north-west',
    x1: -TABLE_HALF_LEN + CORNER_GAP,
    z1: -TABLE_HALF_WID,
    x2: -MIDDLE_GAP,
    z2: -TABLE_HALF_WID,
    nx: 0,
    nz: 1,
  },
  {
    id: 'north-east',
    x1: MIDDLE_GAP,
    z1: -TABLE_HALF_WID,
    x2: TABLE_HALF_LEN - CORNER_GAP,
    z2: -TABLE_HALF_WID,
    nx: 0,
    nz: 1,
  },
  // South (+Z) side rail, west & east halves
  {
    id: 'south-west',
    x1: -TABLE_HALF_LEN + CORNER_GAP,
    z1: TABLE_HALF_WID,
    x2: -MIDDLE_GAP,
    z2: TABLE_HALF_WID,
    nx: 0,
    nz: -1,
  },
  {
    id: 'south-east',
    x1: MIDDLE_GAP,
    z1: TABLE_HALF_WID,
    x2: TABLE_HALF_LEN - CORNER_GAP,
    z2: TABLE_HALF_WID,
    nx: 0,
    nz: -1,
  },
  // West (-X, Baulk) end cushion
  {
    id: 'west-baulk',
    x1: -TABLE_HALF_LEN,
    z1: -TABLE_HALF_WID + CORNER_GAP,
    x2: -TABLE_HALF_LEN,
    z2: TABLE_HALF_WID - CORNER_GAP,
    nx: 1,
    nz: 0,
  },
  // East (+X, Black) end cushion
  {
    id: 'east-black',
    x1: TABLE_HALF_LEN,
    z1: -TABLE_HALF_WID + CORNER_GAP,
    x2: TABLE_HALF_LEN,
    z2: TABLE_HALF_WID - CORNER_GAP,
    nx: -1,
    nz: 0,
  },
];

// Official color spots
export const SPOTS: Record<Exclude<BallColorName, 'cue' | 'red'>, { x: number; z: number }> = {
  yellow: { x: BAULK_X, z: D_RADIUS },
  green:  { x: BAULK_X, z: -D_RADIUS },
  brown:  { x: BAULK_X, z: 0 },
  blue:   { x: 0, z: 0 },
  pink:   { x: TABLE_HALF_LEN * 0.5, z: 0 },
  black:  { x: TABLE_HALF_LEN - 0.324, z: 0 },
};

export const COLOR_ORDER: Array<Exclude<BallColorName, 'cue' | 'red'>> = [
  'yellow',
  'green',
  'brown',
  'blue',
  'pink',
  'black',
];

export const BALL_VALUES: Record<BallColorName, number> = {
  cue: 0,
  red: 1,
  yellow: 2,
  green: 3,
  brown: 4,
  blue: 5,
  pink: 6,
  black: 7,
};

// Rich Aramith Pro-Cup tournament phenolic colors
export const BALL_HEX: Record<BallColorName, string> = {
  cue: '#f7f2e7',
  red: '#b8111b',
  yellow: '#f2bd11',
  green: '#0b7038',
  brown: '#733819',
  blue: '#1049c7',
  pink: '#ea5f9a',
  black: '#111214',
};

export const BALL_LABELS: Record<BallColorName, string> = {
  cue: 'Cue',
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  brown: 'Brown',
  blue: 'Blue',
  pink: 'Pink',
  black: 'Black',
};

// Physics tuning (sub-stepped at 480Hz for zero tunneling even on firm break-offs!)
export const PHYSICS_DT = 1 / 480;
export const GRAVITY = 9.81;
export const MAX_SHOT_SPEED = 6.9; // m/s (authentic ~15.4 mph pro break-off & full deep-screw power)
export const MIN_SHOT_SPEED = 0.26;
export const POWER_CURVE_EXP = 1.45; // silky fine control at low/medium pull + crisp top end
export const MU_SLIDE = 0.20;      // authentic Strachan No.10 cloth bite for crisp follow & screw
export const MU_ROLL = 0.0152;     // true Crucible wool baize rolling resistance
export const MU_SPIN_DECAY = 1.25; // natural slow decay so side English stays alive onto cushions
export const BALL_RESTITUTION = 0.935; // crisp Aramith Pro-Cup phenolic energy transfer
export const CUSHION_RESTITUTION = 0.72; // authentic Northern rubber rebound
export const BALL_FRICTION_THROW = 0.016; // realistic phenolic cut-induced throw
export const SIDE_SPIN_CUSHION_FACTOR = 0.26; // unmistakable, authentic running/check side off rails
export const MAX_SPIN_RAD_S = 195; // realistic pro peak spin (~31 rev/s on a 9.5mm tip)
export const MASSE_CURVE_GAIN = 0.34;
export const SLEEP_SPEED = 0.015;
export const SLEEP_SPIN = 0.24;
export const MISS_CAP = 3;
