export type BallColorName =
  | 'cue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'brown'
  | 'blue'
  | 'pink'
  | 'black';

export interface BallState {
  id: string;
  color: BallColorName;
  value: number;
  x: number;
  y: number; // height above cloth (y = 0 on table; rises slightly on steep jump/massé)
  z: number;
  vx: number;
  vy: number;
  vz: number;
  wx: number; // angular velocity around X
  wy: number; // angular velocity around Y (side English)
  wz: number; // angular velocity around Z
  potted: boolean;
  pocketId: string | null;
}

export interface ShotInput {
  aimAngle: number;     // radians on XZ plane (0 = +X toward reds)
  power: number;        // 0..1
  spinX: number;        // -1 (left English) .. +1 (right English)
  spinY: number;        // -1 (backspin/screw) .. +1 (topspin/follow)
  elevationDeg: number; // 0 (level cue) .. 85 (steep massé)
}

export type GameMode = 'PRACTICE' | 'LEARNING' | 'BOT' | 'LOCAL_1V1' | 'ONLINE_1V1';
export type GuideLevel = 'FULL' | 'GHOST' | 'NONE';

export interface TargetZone {
  x: number;
  z: number;
  radius: number;
  color: string;
  label?: string;
}

export type BotDifficulty = 'EASY' | 'MEDIUM' | 'HARD' | 'RONNIE' | 'SELBY';
export type CameraMode = 'PLAYER' | 'OVERHEAD' | 'BEST' | 'FREE';
export type TargetPhase = 'RED' | 'COLOR' | 'COLOR_CLEARANCE' | 'RESPOTTED_BLACK';

export type MatchPhase =
  | 'MENU'
  | 'BALL_IN_HAND'
  | 'AIMING'
  | 'SIMULATING'
  | 'BOT_THINKING'
  | 'FOUL_CHOICE'
  | 'FRAME_OVER';

export interface ShotSummary {
  firstHitColor: BallColorName | null;
  potted: BallColorName[];
  cuePotted: boolean;
  anyRailAfterContact: boolean;
  shotHadSpin: boolean;
  shotWasElevated: boolean;
}

export interface FoulInfo {
  points: number;
  reason: string;
  isMiss: boolean;
  missCount: number;
  canAskReplay: boolean;
  freeBallAvailable: boolean;
  byPlayer: 0 | 1;
}

export interface FrameState {
  mode: GameMode;
  botDifficulty: BotDifficulty;
  playerNames: [string, string];
  scores: [number, number];
  framesWon: [number, number];
  bestOf: number;
  framesToWin: number;
  frameNumber: number;
  matchWinner: 0 | 1 | null;
  currentPlayer: 0 | 1;
  currentBreak: number;
  highestBreak: [number, number];
  targetPhase: TargetPhase;
  clearanceIndex: number; // index into COLOR_ORDER when in COLOR_CLEARANCE
  freeBallActive: boolean;
  nominatedColor: Exclude<BallColorName, 'cue' | 'red'> | null;
  snookered: boolean;
  consecutiveMisses: number;
  lastFoul: FoulInfo | null;
  bannerMessage: string | null;
  phase: MatchPhase;
  winner: 0 | 1 | 'TIE' | null;
  balls: BallState[];
  shotCount: number;
  respottedBlackMode: boolean;
}

export interface HistorySnapshot {
  frame: FrameState;
  shotInput: ShotInput;
}

export interface TrajectoryPoint {
  x: number;
  y: number;
  z: number;
}

export interface ShotPrediction {
  cuePath: TrajectoryPoint[];
  impactPoint: TrajectoryPoint | null;
  hitBallId: string | null;
  hitBallColor: BallColorName | null;
  objectPath: TrajectoryPoint[];
  postCuePath: TrajectoryPoint[];
  isLegalFirstHit: boolean;
  hitCushionBeforeBall: boolean;
  cueStopPoint: TrajectoryPoint | null;   // where cue ball stops if live power falls short
  canReachTarget: boolean;                // whether current power reaches hitBall (or guide end)
  minPowerToReach: number | null;         // 0..1 minimum pull just to touch the object ball
  recommendedPower: number | null;        // 0..1 ideal medium potting speed for this shot
}
