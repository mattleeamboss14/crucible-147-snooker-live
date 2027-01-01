import {
  BALL_DIAMETER,
  BALL_LABELS,
  BALL_VALUES,
  COLOR_ORDER,
  MISS_CAP,
  SPOTS,
} from './constants';
import { createInitialBalls, hasOverlap } from './physics';
import type {
  BallColorName,
  BallState,
  BotDifficulty,
  FoulInfo,
  FrameState,
  GameMode,
  ShotSummary,
} from './types';

export const BOT_DISPLAY_NAMES: Record<BotDifficulty, string> = {
  EASY: 'Easy Bot',
  MEDIUM: 'Medium Bot',
  HARD: 'Hard Bot',
  RONNIE: "Ronnie O'Sullivan",
  SELBY: 'Mark Selby',
};

export interface MatchOptions {
  bestOf?: number;
  framesToWin?: number;
  framesWon?: [number, number];
  frameNumber?: number;
  startingPlayer?: 0 | 1;
}

export function normalizeBestOf(rawBestOf: number): number {
  const clamped = Math.max(1, Math.min(35, Math.round(rawBestOf)));
  return clamped % 2 === 0 ? clamped + 1 : clamped;
}

export function createNewFrame(
  mode: GameMode,
  botDifficulty: BotDifficulty = 'EASY',
  playerNames?: [string, string],
  matchOptions?: MatchOptions
): FrameState {
  const names: [string, string] =
    playerNames ??
    (mode === 'BOT'
      ? ['Player 1', BOT_DISPLAY_NAMES[botDifficulty]]
      : mode === 'PRACTICE'
      ? ['Practice', 'Solo']
      : mode === 'LEARNING'
      ? ['Academy', 'Coach']
      : ['Player 1', 'Player 2']);

  const isSolo = mode === 'PRACTICE' || mode === 'LEARNING';
  const bestOf = isSolo ? 1 : Math.max(1, Math.min(35, Math.round(matchOptions?.bestOf ?? 1)));
  const defaultToWin = Math.floor(bestOf / 2) + 1;
  const framesToWin = isSolo
    ? 1
    : Math.max(1, Math.min(bestOf, Math.round(matchOptions?.framesToWin ?? defaultToWin)));
  const framesWon: [number, number] = matchOptions?.framesWon
    ? [matchOptions.framesWon[0], matchOptions.framesWon[1]]
    : [0, 0];
  const frameNumber = matchOptions?.frameNumber ?? 1;
  const startingPlayer: 0 | 1 = matchOptions?.startingPlayer ?? 0;
  const botBreaks = mode === 'BOT' && startingPlayer === 1;

  return {
    mode,
    botDifficulty,
    playerNames: names,
    scores: [0, 0],
    framesWon,
    bestOf,
    framesToWin,
    frameNumber,
    matchWinner: null,
    currentPlayer: startingPlayer,
    currentBreak: 0,
    highestBreak: [0, 0],
    targetPhase: 'RED',
    clearanceIndex: 0,
    freeBallActive: false,
    nominatedColor: null,
    snookered: false,
    consecutiveMisses: 0,
    lastFoul: null,
    bannerMessage:
      mode === 'PRACTICE'
        ? 'Solo Practice — Drag to aim, adjust spin & elevation'
        : mode === 'LEARNING'
        ? 'Snooker Academy — Learn real-life aiming & cue ball control'
        : bestOf > 1
        ? `Frame ${frameNumber} (Best of ${bestOf} · First to ${framesToWin}) — ${names[startingPlayer]} breaks off`
        : 'Break off from the D-zone',
    phase: botBreaks ? 'BOT_THINKING' : mode === 'LEARNING' ? 'AIMING' : 'BALL_IN_HAND',
    winner: null,
    balls: createInitialBalls(),
    shotCount: 0,
    respottedBlackMode: false,
  };
}

export function createNextFrameInMatch(prevFrame: FrameState): FrameState {
  const nextNumber = prevFrame.frameNumber + 1;
  // Official alternating break-off each frame
  const nextStarter: 0 | 1 = (nextNumber - 1) % 2 === 0 ? 0 : 1;
  return createNewFrame(prevFrame.mode, prevFrame.botDifficulty, prevFrame.playerNames, {
    bestOf: prevFrame.bestOf,
    framesToWin: prevFrame.framesToWin,
    framesWon: prevFrame.framesWon,
    frameNumber: nextNumber,
    startingPlayer: nextStarter,
  });
}

export function finalizeFrameWin(frame: FrameState, winner: 0 | 1, summaryLine: string): FrameState {
  frame.framesWon = [frame.framesWon[0], frame.framesWon[1]];
  frame.framesWon[winner] += 1;
  frame.winner = winner;
  frame.phase = 'FRAME_OVER';
  if (frame.framesWon[winner] >= frame.framesToWin) {
    frame.matchWinner = winner;
    frame.bannerMessage =
      frame.bestOf > 1
        ? `${frame.playerNames[winner]} wins the MATCH ${frame.framesWon[0]}–${frame.framesWon[1]}!`
        : summaryLine;
  } else {
    frame.matchWinner = null;
    frame.bannerMessage = `${summaryLine} · Match ${frame.framesWon[0]}–${frame.framesWon[1]} (first to ${frame.framesToWin})`;
  }
  return frame;
}

export function concedeFrame(prevFrame: FrameState, concedingPlayer: 0 | 1): FrameState {
  const opp: 0 | 1 = concedingPlayer === 0 ? 1 : 0;
  const frame: FrameState = {
    ...prevFrame,
    scores: [...prevFrame.scores] as [number, number],
    framesWon: [...prevFrame.framesWon] as [number, number],
    highestBreak: [...prevFrame.highestBreak] as [number, number],
    balls: prevFrame.balls.map((b) => ({ ...b })),
    lastFoul: null,
  };
  return finalizeFrameWin(
    frame,
    opp,
    `${frame.playerNames[concedingPlayer]} conceded Frame ${frame.frameNumber} — ${frame.playerNames[opp]} wins!`
  );
}

export function getRedsRemaining(balls: BallState[]): number {
  return balls.filter((b) => !b.potted && b.color === 'red').length;
}

export function getExpectedClearanceColor(frame: FrameState): Exclude<BallColorName, 'cue' | 'red'> {
  if (frame.respottedBlackMode) return 'black';
  return COLOR_ORDER[Math.min(frame.clearanceIndex, COLOR_ORDER.length - 1)];
}

export function getLegalTargetColors(frame: FrameState): BallColorName[] {
  if (frame.respottedBlackMode) return ['black'];
  const redsLeft = getRedsRemaining(frame.balls);

  if (frame.targetPhase === 'RED' && redsLeft > 0) {
    if (frame.freeBallActive) {
      return ['red', ...COLOR_ORDER];
    }
    return ['red'];
  }
  if (frame.targetPhase === 'COLOR') {
    if (frame.nominatedColor) return [frame.nominatedColor];
    return [...COLOR_ORDER];
  }
  const clearanceColor = getExpectedClearanceColor(frame);
  if (frame.freeBallActive) {
    return [clearanceColor, ...COLOR_ORDER];
  }
  return [clearanceColor];
}

export function isColorLegal(frame: FrameState, color: BallColorName): boolean {
  if (color === 'cue') return false;
  return getLegalTargetColors(frame).includes(color);
}

export function getBallOnLabel(frame: FrameState): string {
  if (frame.respottedBlackMode) return 'Re-spotted Black (7)';
  if (frame.freeBallActive) return 'Free Ball!';
  const redsLeft = getRedsRemaining(frame.balls);
  if (frame.targetPhase === 'RED' && redsLeft > 0) return `Red (1) · ${redsLeft} left`;
  if (frame.targetPhase === 'COLOR') {
    return frame.nominatedColor ? `${BALL_LABELS[frame.nominatedColor]} (${BALL_VALUES[frame.nominatedColor]})` : 'Any Colour';
  }
  const c = getExpectedClearanceColor(frame);
  return `${BALL_LABELS[c]} (${BALL_VALUES[c]})`;
}

export function getPointsRemaining(frame: FrameState): number {
  if (frame.respottedBlackMode) return 7;
  const reds = getRedsRemaining(frame.balls);
  let colorsSum = 0;
  for (const b of frame.balls) {
    if (!b.potted && b.color !== 'cue' && b.color !== 'red') {
      colorsSum += b.value;
    }
  }
  // Each remaining red can be followed by a black (7)
  let total = reds * 8 + colorsSum;
  // If currently on a colour after potting a red, add 7 extra points potential
  if (frame.targetPhase === 'COLOR') {
    total += 7;
  } else if (frame.freeBallActive) {
    total += reds > 0 ? 8 : BALL_VALUES[getExpectedClearanceColor(frame)];
  }
  return total;
}

/**
 * Official color respotting: own spot if free, else highest-value free spot,
 * else closest open position along X line toward top cushion.
 */
export function respotColor(balls: BallState[], color: Exclude<BallColorName, 'cue' | 'red'>): void {
  const ball = balls.find((b) => b.color === color && b.potted);
  if (!ball) return;

  const trySpot = (x: number, z: number) => {
    if (!hasOverlap(balls, x, z, ball.id)) {
      ball.x = x;
      ball.y = 0;
      ball.z = z;
      ball.vx = 0;
      ball.vy = 0;
      ball.vz = 0;
      ball.wx = 0;
      ball.wy = 0;
      ball.wz = 0;
      ball.potted = false;
      ball.pocketId = null;
      return true;
    }
    return false;
  };

  // 1. Own spot
  if (trySpot(SPOTS[color].x, SPOTS[color].z)) return;

  // 2. Highest-value unoccupied color spot (black -> yellow)
  for (let i = COLOR_ORDER.length - 1; i >= 0; i--) {
    const c = COLOR_ORDER[i];
    if (trySpot(SPOTS[c].x, SPOTS[c].z)) return;
  }

  // 3. Slide toward top cushion along centre line
  for (let step = 1; step <= 25; step++) {
    const x = Math.min(SPOTS.black.x + step * (BALL_DIAMETER * 0.6), 1.73);
    if (trySpot(x, 0)) return;
  }
  // 4. Fallback toward baulk along centre line
  for (let step = 1; step <= 25; step++) {
    const x = Math.max(SPOTS.black.x - step * (BALL_DIAMETER * 0.6), -1.73);
    if (trySpot(x, 0)) return;
  }
}

/**
 * Finds a legal non-overlapping position inside the D-zone when restoring the cue ball after an in-off.
 */
export function placeCueBallSafelyInD(balls: BallState[], cue: BallState): void {
  const candidates: Array<{ x: number; z: number }> = [
    { x: SPOTS.brown.x - 0.14, z: 0 },
    { x: SPOTS.brown.x - 0.14, z: -0.09 },
    { x: SPOTS.brown.x - 0.14, z: 0.09 },
    { x: SPOTS.brown.x - 0.22, z: 0 },
    { x: SPOTS.brown.x - 0.08, z: -0.14 },
    { x: SPOTS.brown.x - 0.08, z: 0.14 },
    { x: SPOTS.brown.x - 0.20, z: -0.14 },
    { x: SPOTS.brown.x - 0.20, z: 0.14 },
  ];
  for (let gx = 0; gx <= 4; gx++) {
    const x = SPOTS.brown.x - gx * 0.055;
    for (let gz = -4; gz <= 4; gz++) {
      const z = gz * 0.055;
      if ((x - SPOTS.brown.x) * (x - SPOTS.brown.x) + z * z <= 0.26 * 0.26) {
        candidates.push({ x, z });
      }
    }
  }

  for (const c of candidates) {
    if (!hasOverlap(balls, c.x, c.z, cue.id)) {
      cue.x = c.x;
      cue.y = 0;
      cue.z = c.z;
      cue.vx = 0;
      cue.vy = 0;
      cue.vz = 0;
      cue.wx = 0;
      cue.wy = 0;
      cue.wz = 0;
      cue.potted = false;
      cue.pocketId = null;
      return;
    }
  }
  cue.x = SPOTS.brown.x - 0.14;
  cue.y = 0;
  cue.z = 0;
  cue.potted = false;
  cue.pocketId = null;
}

function rayCircleHitDist(
  vx: number,
  vz: number,
  dSq: number,
  rSq: number,
  ux: number,
  uz: number
): number {
  if (dSq <= rSq) return 0;
  const proj = vx * ux + vz * uz;
  if (proj <= 0) return Infinity;
  const disc = proj * proj - (dSq - rSq);
  if (disc <= 0) return Infinity;
  return proj - Math.sqrt(disc);
}

function subtractAngleInterval(
  intervals: Array<[number, number]>,
  cutLo: number,
  cutHi: number,
  minGap: number
): Array<[number, number]> {
  if (cutLo >= cutHi) return intervals;
  const next: Array<[number, number]> = [];
  for (const [lo, hi] of intervals) {
    if (cutHi <= lo || cutLo >= hi) {
      next.push([lo, hi]);
      continue;
    }
    if (cutLo - lo > minGap) next.push([lo, cutLo]);
    if (hi - cutHi > minGap) next.push([cutHi, hi]);
  }
  return next;
}

/**
 * Exact 2D swept-circle angular-interval snooker check across ALL remaining legal object balls.
 * Returns true ONLY if NO straight line from `cue` can reach ANY edge or center of ANY legal ball
 * without striking another ball first (no ray-sampling gaps or relative-distance cutoffs).
 */
export function isCueSnookeredFromBalls(
  balls: BallState[],
  cue: BallState,
  legalColors: BallColorName[],
  blockerMargin = 0.0015,
  targetMargin = 0.0005,
  minGapRad = 0.0004
): boolean {
  const targets = balls.filter((b) => !b.potted && legalColors.includes(b.color));
  if (targets.length === 0) return false;

  const rT = Math.max(0.001, BALL_DIAMETER - targetMargin);
  const rTSq = rT * rT;
  const rB = Math.max(0.001, BALL_DIAMETER - blockerMargin);
  const rBSq = rB * rB;

  for (const t of targets) {
    const tx = t.x - cue.x;
    const tz = t.z - cue.z;
    const dTSq = tx * tx + tz * tz;
    const dT = Math.sqrt(dTSq);
    if (dT <= rT + 0.0005) return false; // touching / immediately reachable

    const ux0 = tx / dT;
    const uz0 = tz / dT;
    const px0 = -uz0;
    const pz0 = ux0;

    const alphaT = Math.asin(Math.min(1, rT / dT));
    let uncovered: Array<[number, number]> = [[-alphaT, alphaT]];

    for (const b of balls) {
      if (b.potted || b.id === cue.id || b.id === t.id) continue;
      if (uncovered.length === 0) break;

      const bx = b.x - cue.x;
      const bz = b.z - cue.z;
      const lx = bx * ux0 + bz * uz0;
      const lz = bx * px0 + bz * pz0;
      const dBSq = lx * lx + lz * lz;
      const dB = Math.sqrt(dBSq);
      // Blocker's nearest point is strictly beyond target center -> cannot hit blocker before target
      if (dB - rB >= dT) continue;

      const blocks = (phi: number): boolean => {
        const ux = Math.cos(phi);
        const uz = Math.sin(phi);
        const sB = rayCircleHitDist(lx, lz, dBSq, rBSq, ux, uz);
        if (!Number.isFinite(sB)) return false;
        const sT = rayCircleHitDist(dT, 0, dTSq, rTSq, ux, uz);
        return sB < sT;
      };

      const alphaB = dB <= rB ? Math.PI : Math.asin(Math.min(1, rB / dB));
      const baseTheta = dB <= rB ? 0 : Math.atan2(lz, lx);
      const cuts: Array<[number, number]> = [];

      for (const shift of [0, -Math.PI * 2, Math.PI * 2]) {
        const bLo = baseTheta + shift - alphaB;
        const bHi = baseTheta + shift + alphaB;
        if (bHi <= -alphaT || bLo >= alphaT) continue;

        for (const [lo, hi] of uncovered) {
          const ovLo = Math.max(lo, bLo);
          const ovHi = Math.min(hi, bHi);
          const span = ovHi - ovLo;
          if (span <= minGapRad * 0.25) continue;

          const eps = Math.min(1e-5, span * 0.1);
          const segBounds = [ovLo + eps, ovLo + span * 0.25, ovLo + span * 0.5, ovLo + span * 0.75, ovHi - eps];
          const segBlocked = segBounds.map(blocks);

          for (let s = 0; s < 4; s++) {
            const a = s === 0 ? ovLo : segBounds[s];
            const c = s === 3 ? ovHi : segBounds[s + 1];
            const ba = segBlocked[s];
            const bc = segBlocked[s + 1];
            if (ba && bc) {
              cuts.push([a, c]);
            } else if (ba !== bc) {
              let mLo = segBounds[s];
              let mHi = segBounds[s + 1];
              for (let iter = 0; iter < 12; iter++) {
                const mid = (mLo + mHi) * 0.5;
                if (blocks(mid) === ba) mLo = mid;
                else mHi = mid;
              }
              const cross = (mLo + mHi) * 0.5;
              if (ba) cuts.push([a, cross]);
              else cuts.push([cross, c]);
            }
          }
        }
      }

      for (const [cLo, cHi] of cuts) {
        uncovered = subtractAngleInterval(uncovered, cLo, cHi, minGapRad);
        if (uncovered.length === 0) break;
      }
    }

    if (uncovered.length > 0) return false;
  }

  return true;
}

/**
 * Official WPBSA snooker check: player is snookered only if NO straight line reaches
 * either edge or the center of ANY legal ball-on.
 */
export function isPlayerSnookered(frame: FrameState): boolean {
  const cue = frame.balls.find((b) => b.color === 'cue');
  if (!cue || cue.potted) return false;
  const legal = getLegalTargetColors(frame);
  return isCueSnookeredFromBalls(frame.balls, cue, legal, 0.0015, 0.0005, 0.0004);
}

function advanceClearanceIndex(frame: FrameState): void {
  while (
    frame.clearanceIndex < COLOR_ORDER.length &&
    frame.balls.find((b) => b.color === COLOR_ORDER[frame.clearanceIndex])?.potted
  ) {
    frame.clearanceIndex++;
  }
}

function checkFrameEnd(frame: FrameState, nextStarter: 0 | 1): boolean {
  const redsLeft = getRedsRemaining(frame.balls);
  const colorsLeft = frame.balls.filter((b) => !b.potted && b.color !== 'cue' && b.color !== 'red');
  if (redsLeft === 0 && colorsLeft.length === 0) {
    if (frame.scores[0] > frame.scores[1]) {
      finalizeFrameWin(frame, 0, `${frame.playerNames[0]} wins Frame ${frame.frameNumber} (${frame.scores[0]}–${frame.scores[1]})!`);
      return true;
    } else if (frame.scores[1] > frame.scores[0]) {
      finalizeFrameWin(frame, 1, `${frame.playerNames[1]} wins Frame ${frame.frameNumber} (${frame.scores[1]}–${frame.scores[0]})!`);
      return true;
    } else {
      // Official Re-spotted Black on a tie!
      frame.respottedBlackMode = true;
      frame.currentPlayer = nextStarter;
      respotColor(frame.balls, 'black');
      const cue = frame.balls.find((b) => b.color === 'cue');
      if (cue) placeCueBallSafelyInD(frame.balls, cue);
      frame.phase = frame.mode === 'BOT' && nextStarter === 1 ? 'BOT_THINKING' : 'BALL_IN_HAND';
      frame.bannerMessage = 'Scores tied! Re-spotted Black — cue ball in the D';
      return false;
    }
  }
  return false;
}

/**
 * Evaluates a completed shot under full official British Snooker rules.
 */
export function resolveShot(prevFrame: FrameState, summary: ShotSummary): FrameState {
  const frame: FrameState = {
    ...prevFrame,
    scores: [...prevFrame.scores] as [number, number],
    highestBreak: [...prevFrame.highestBreak] as [number, number],
    balls: prevFrame.balls.map((b) => ({ ...b })),
    shotCount: prevFrame.shotCount + 1,
    lastFoul: null,
  };

  const p = frame.currentPlayer;
  const opp: 0 | 1 = p === 0 ? 1 : 0;
  const pottedRedsThisShot = summary.potted.filter((c) => c === 'red').length;
  // IMPORTANT: prevFrame.balls already reflects post-shot potted flags when called from App.tsx!
  // Add back reds potted during THIS shot so potting the final red never turns into a false foul!
  const redsLeftBefore = getRedsRemaining(frame.balls) + pottedRedsThisShot;
  const clearanceColorBefore = getExpectedClearanceColor(prevFrame);
  const legalColors: BallColorName[] = prevFrame.respottedBlackMode
    ? ['black']
    : prevFrame.targetPhase === 'RED' && redsLeftBefore > 0
    ? prevFrame.freeBallActive
      ? ['red', ...COLOR_ORDER]
      : ['red']
    : prevFrame.targetPhase === 'COLOR'
    ? prevFrame.nominatedColor
      ? [prevFrame.nominatedColor]
      : [...COLOR_ORDER]
    : prevFrame.freeBallActive
    ? [clearanceColorBefore, ...COLOR_ORDER]
    : [clearanceColorBefore];
  const pointsBefore = getPointsRemaining({ ...prevFrame, balls: frame.balls }) + pottedRedsThisShot * 8;
  const snookersRequiredBefore = Math.abs(prevFrame.scores[0] - prevFrame.scores[1]) > pointsBefore;

  // Free Practice / Academy Learning Mode: never penalize, just score & respot cue/colors cleanly
  if (frame.mode === 'PRACTICE' || frame.mode === 'LEARNING') {
    const cue = frame.balls.find((b) => b.color === 'cue');
    if (summary.cuePotted && cue) {
      placeCueBallSafelyInD(frame.balls, cue);
      frame.bannerMessage = 'Cue ball returned to D-zone';
      frame.phase = 'BALL_IN_HAND';
    } else if (summary.potted.length > 0) {
      const gained = summary.potted.reduce((acc, c) => acc + BALL_VALUES[c], 0);
      frame.scores[0] += gained;
      frame.currentBreak += gained;
      frame.highestBreak[0] = Math.max(frame.highestBreak[0], frame.currentBreak);
      // Respot colours if reds remain
      if (getRedsRemaining(frame.balls) > 0) {
        summary.potted.forEach((c) => {
          if (c !== 'red' && c !== 'cue') respotColor(frame.balls, c);
        });
      }
      frame.bannerMessage = `Potted ${summary.potted.map((c) => BALL_LABELS[c]).join(', ')} (+${gained}) · Break ${frame.currentBreak}`;
      frame.phase = 'AIMING';
    } else {
      frame.currentBreak = 0;
      frame.bannerMessage = summary.firstHitColor ? `Contact: ${BALL_LABELS[summary.firstHitColor]}` : 'No contact';
      frame.phase = 'AIMING';
    }
    return frame;
  }

  // --- Official British Snooker Foul Evaluation ---
  let foulReason: string | null = null;
  let penaltyBase = 4;
  let failedToHitOn = false;

  const bumpPenalty = (color: BallColorName | null) => {
    if (!color || color === 'cue') return;
    penaltyBase = Math.max(penaltyBase, BALL_VALUES[color]);
  };

  if (summary.cuePotted) {
    foulReason = 'In-off (cue ball potted)';
    bumpPenalty(summary.firstHitColor);
  }

  if (summary.firstHitColor === null) {
    foulReason = foulReason ?? 'Foul and a miss — failed to hit a ball on';
    failedToHitOn = true;
    if (frame.targetPhase === 'COLOR_CLEARANCE' || frame.respottedBlackMode) {
      bumpPenalty(clearanceColorBefore);
    }
  } else if (!legalColors.includes(summary.firstHitColor)) {
    foulReason = foulReason ?? `Hit ${BALL_LABELS[summary.firstHitColor]} first (not ball on)`;
    failedToHitOn = true;
    bumpPenalty(summary.firstHitColor);
    if (frame.targetPhase === 'COLOR_CLEARANCE' || frame.respottedBlackMode) {
      bumpPenalty(clearanceColorBefore);
    }
  }

  // Check potted balls legality (including nominated colour & free ball rules!)
  const pottedNonCue = summary.potted.filter((c) => c !== 'cue');
  if (pottedNonCue.length > 0) {
    if (foulReason) {
      // Any illegal potted ball can raise the penalty up to its value (max 7)
      pottedNonCue.forEach(bumpPenalty);
    } else if (prevFrame.respottedBlackMode) {
      if (pottedNonCue.some((c) => c !== 'black')) {
        foulReason = `Potted illegal ball on re-spotted Black`;
        pottedNonCue.forEach(bumpPenalty);
      }
    } else if (prevFrame.freeBallActive) {
      const nominated = summary.firstHitColor!;
      const trueBallOn: BallColorName = redsLeftBefore > 0 ? 'red' : clearanceColorBefore;
      const illegalPots = pottedNonCue.filter((c) => c !== nominated && c !== trueBallOn);
      if (illegalPots.length > 0) {
        foulReason = `Potted ${BALL_LABELS[illegalPots[0]]} (not nominated free ball or ball on)`;
        bumpPenalty(nominated);
        illegalPots.forEach(bumpPenalty);
      }
    } else if (prevFrame.targetPhase === 'RED') {
      const illegalPots = pottedNonCue.filter((c) => c !== 'red');
      if (illegalPots.length > 0) {
        foulReason = `Potted ${BALL_LABELS[illegalPots[0]]} when on a Red`;
        illegalPots.forEach(bumpPenalty);
      }
    } else if (prevFrame.targetPhase === 'COLOR') {
      // First colour struck is the effective nominated colour for this shot
      const nominated = prevFrame.nominatedColor ?? summary.firstHitColor!;
      const illegalPots = pottedNonCue.filter((c) => c !== nominated);
      if (illegalPots.length > 0) {
        foulReason = `Potted ${BALL_LABELS[illegalPots[0]]} instead of nominated ${BALL_LABELS[nominated]}`;
        bumpPenalty(nominated);
        illegalPots.forEach(bumpPenalty);
      }
    } else if (prevFrame.targetPhase === 'COLOR_CLEARANCE') {
      const illegalPots = pottedNonCue.filter((c) => c !== clearanceColorBefore);
      if (illegalPots.length > 0) {
        foulReason = `Potted ${BALL_LABELS[illegalPots[0]]} when ${BALL_LABELS[clearanceColorBefore]} is on`;
        bumpPenalty(clearanceColorBefore);
        illegalPots.forEach(bumpPenalty);
      }
    }
  }

  // Handle Foul
  if (foulReason) {
    frame.scores[opp] += penaltyBase;
    frame.currentBreak = 0;
    frame.freeBallActive = false;
    frame.nominatedColor = null;

    // Respot any potted colours (reds always stay potted in British snooker!)
    for (const c of pottedNonCue) {
      if (c !== 'red') {
        respotColor(frame.balls, c);
      }
    }

    // If cue ball potted, restore it safely to an unoccupied spot inside the D-zone
    const cue = frame.balls.find((b) => b.color === 'cue');
    if (summary.cuePotted && cue) {
      placeCueBallSafelyInD(frame.balls, cue);
    }

    // Update target phase if last red was accidentally potted during foul
    if (getRedsRemaining(frame.balls) === 0 && frame.targetPhase === 'RED') {
      frame.targetPhase = 'COLOR_CLEARANCE';
      frame.clearanceIndex = 0;
      advanceClearanceIndex(frame);
    } else if (frame.targetPhase === 'COLOR') {
      // After a foul on a colour, opponent resumes on reds (or clearance if no reds left)
      if (getRedsRemaining(frame.balls) > 0) {
        frame.targetPhase = 'RED';
      } else {
        frame.targetPhase = 'COLOR_CLEARANCE';
        frame.clearanceIndex = 0;
        advanceClearanceIndex(frame);
      }
    }

    // Official WPBSA miss rule: no miss called on in-off (ball-in-hand) or when snookers are required
    const pointsAfter = getPointsRemaining(frame);
    const snookersRequiredAfter = Math.abs(frame.scores[0] - frame.scores[1]) > pointsAfter;
    const isMiss = failedToHitOn && !summary.cuePotted && !snookersRequiredBefore && !snookersRequiredAfter;

    if (isMiss && !prevFrame.snookered) {
      frame.consecutiveMisses += 1;
    } else if (!isMiss) {
      frame.consecutiveMisses = 0;
    }

    // Switch turn to opponent
    frame.currentPlayer = opp;
    const snookeredAfterFoul = !summary.cuePotted && isPlayerSnookered(frame);
    frame.snookered = snookeredAfterFoul;

    const foulInfo: FoulInfo = {
      points: penaltyBase,
      reason: foulReason,
      isMiss,
      missCount: frame.consecutiveMisses,
      canAskReplay: !summary.cuePotted && isMiss && frame.consecutiveMisses < MISS_CAP,
      freeBallAvailable: snookeredAfterFoul,
      byPlayer: p,
    };
    frame.lastFoul = foulInfo;

    if (frame.respottedBlackMode) {
      // Foul on re-spotted black immediately ends the frame!
      return finalizeFrameWin(frame, opp, `Foul on re-spotted Black! ${frame.playerNames[opp]} wins!`);
    }

    // Official 3-miss rule: 3rd consecutive miss from a non-snookered position awards the frame
    if (isMiss && !prevFrame.snookered && frame.consecutiveMisses >= MISS_CAP) {
      return finalizeFrameWin(
        frame,
        opp,
        `3 consecutive misses by ${frame.playerNames[p]} — ${frame.playerNames[opp]} wins the frame!`
      );
    }

    const missWarning =
      isMiss && !prevFrame.snookered && frame.consecutiveMisses === MISS_CAP - 1
        ? ' · Warning: 2nd miss (next awards frame!)'
        : '';
    frame.bannerMessage = `Foul (+${penaltyBase} to ${frame.playerNames[opp]}): ${foulReason}${missWarning}`;

    // Never deadlock when the bot receives ball-in-hand or foul choice!
    if (frame.mode === 'BOT' && opp === 1) {
      if (snookeredAfterFoul && !summary.cuePotted) {
        frame.freeBallActive = true;
      }
      frame.phase = 'BOT_THINKING';
    } else if (summary.cuePotted) {
      frame.phase = 'BALL_IN_HAND';
    } else {
      frame.phase = 'FOUL_CHOICE';
    }
    return frame;
  }

  // --- Legal Shot ---
  frame.consecutiveMisses = 0;
  frame.freeBallActive = false;
  frame.nominatedColor = null;

  if (pottedNonCue.length > 0) {
    let pointsGained = 0;
    if (prevFrame.freeBallActive) {
      const nominated = summary.firstHitColor!;
      const trueBallOn: BallColorName = redsLeftBefore > 0 ? 'red' : clearanceColorBefore;
      const onValue = BALL_VALUES[trueBallOn];
      let pottedNominatedColour = false;
      let pottedTrueClearanceBall = false;

      for (const c of pottedNonCue) {
        pointsGained += onValue;
        if (c === nominated && c !== 'red') {
          pottedNominatedColour = true;
          respotColor(frame.balls, c);
        }
        if (redsLeftBefore === 0 && c === clearanceColorBefore && c !== nominated) {
          pottedTrueClearanceBall = true;
        }
      }

      frame.scores[p] += pointsGained;
      frame.currentBreak += pointsGained;
      frame.highestBreak[p] = Math.max(frame.highestBreak[p], frame.currentBreak);

      if (redsLeftBefore > 0) {
        frame.targetPhase = 'COLOR';
        frame.bannerMessage = `${frame.playerNames[p]} potted Free Ball (+${pointsGained}) — On a Colour! Break: ${frame.currentBreak}`;
      } else if (pottedTrueClearanceBall || !pottedNominatedColour) {
        // Only advance clearance if the real ball-on was potted (not just the substitute free ball!)
        frame.clearanceIndex += 1;
        advanceClearanceIndex(frame);
        const nextColor = COLOR_ORDER[frame.clearanceIndex];
        frame.bannerMessage = nextColor
          ? `${frame.playerNames[p]} potted ${BALL_LABELS[clearanceColorBefore]} (+${pointsGained}) — Next: ${BALL_LABELS[nextColor]}`
          : 'Frame complete!';
      } else {
        // Substitute colour respots, original clearance ball stays on!
        frame.bannerMessage = `${frame.playerNames[p]} potted Free Ball (+${pointsGained}) — Still on ${BALL_LABELS[clearanceColorBefore]}!`;
      }
    } else {
      for (const c of pottedNonCue) {
        pointsGained += BALL_VALUES[c];
      }
      frame.scores[p] += pointsGained;
      frame.currentBreak += pointsGained;
      frame.highestBreak[p] = Math.max(frame.highestBreak[p], frame.currentBreak);

      // Advance target phase
      if (frame.targetPhase === 'RED') {
        frame.targetPhase = 'COLOR';
        frame.bannerMessage = `${frame.playerNames[p]} potted ${pottedNonCue.map((c) => BALL_LABELS[c]).join(', ')} (+${pointsGained}) — On a Colour! Break: ${frame.currentBreak}`;
      } else if (frame.targetPhase === 'COLOR') {
        for (const c of pottedNonCue) {
          if (c !== 'red') respotColor(frame.balls, c);
        }
        if (getRedsRemaining(frame.balls) > 0) {
          frame.targetPhase = 'RED';
          frame.bannerMessage = `${frame.playerNames[p]} potted ${pottedNonCue.map((c) => BALL_LABELS[c]).join(', ')} (+${pointsGained}) — Break: ${frame.currentBreak}`;
        } else {
          frame.targetPhase = 'COLOR_CLEARANCE';
          frame.clearanceIndex = 0;
          advanceClearanceIndex(frame);
          frame.bannerMessage = `Final colours! Next: Yellow (2) · Break: ${frame.currentBreak}`;
        }
      } else if (frame.targetPhase === 'COLOR_CLEARANCE') {
        frame.clearanceIndex += 1;
        advanceClearanceIndex(frame);
        const nextColor = COLOR_ORDER[frame.clearanceIndex];
        frame.bannerMessage = nextColor
          ? `${frame.playerNames[p]} potted ${BALL_LABELS[pottedNonCue[0]]} (+${pointsGained}) — Next: ${BALL_LABELS[nextColor]}`
          : 'Frame complete!';
      }
    }

    frame.snookered = false;
    if (checkFrameEnd(frame, opp)) return frame;
    if (frame.respottedBlackMode && frame.phase !== 'FRAME_OVER') return frame;

    frame.phase = frame.mode === 'BOT' && p === 1 ? 'BOT_THINKING' : 'AIMING';
    return frame;
  }

  // Legal safety / no pot -> switch turn
  frame.currentBreak = 0;
  frame.currentPlayer = opp;
  if (getRedsRemaining(frame.balls) > 0) {
    frame.targetPhase = 'RED';
  } else {
    frame.targetPhase = 'COLOR_CLEARANCE';
    advanceClearanceIndex(frame);
  }

  frame.snookered = isPlayerSnookered(frame);
  frame.bannerMessage = frame.snookered
    ? `${frame.playerNames[opp]} is SNOOKERED! Try a swerve, massé, or cushion escape.`
    : `${frame.playerNames[opp]}'s turn — ${getBallOnLabel(frame)}`;

  frame.phase = frame.mode === 'BOT' && opp === 1 ? 'BOT_THINKING' : 'AIMING';
  return frame;
}
