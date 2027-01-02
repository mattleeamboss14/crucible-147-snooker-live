import {
  BALL_DIAMETER,
  BALL_RADIUS,
  BAULK_X,
  COLOR_ORDER,
  D_RADIUS,
  GRAVITY,
  MAX_SHOT_SPEED,
  MIN_SHOT_SPEED,
  MU_ROLL,
  PHYSICS_DT,
  POCKETS,
  POWER_CURVE_EXP,
  SLEEP_SPEED,
  TABLE_HALF_LEN,
  TABLE_HALF_WID,
  TABLE_LENGTH,
} from './constants';
import { applyCueStrike, clampToD, cloneBalls, hasOverlap, stepPhysics } from './physics';
import {
  getLegalTargetColors,
  getPointsRemaining,
  isCueSnookeredFromBalls,
  isPlayerSnookered,
} from './rules';
import type { BallColorName, BallState, BotDifficulty, FrameState, ShotInput, ShotSummary } from './types';

interface PotCandidate {
  target: BallState;
  pocket: (typeof POCKETS)[number];
  ghostX: number;
  ghostZ: number;
  aimAngle: number;
  alignment: number;
  cgDist: number;
  tpDist: number;
  basePower: number;
  score: number;
  isPlant?: boolean;
}

interface RolloutResult {
  balls: BallState[];
  summary: ShotSummary;
  cuePotted: boolean;
  targetPotted: boolean;
  legalFirstHit: boolean;
  cueCushionsBeforeHit: number;
  cueCushionsAfterHit: number;
  cueTravelAfterHit: number;
  targetCushions: number; // cushion bounces by the potted scoring ball (or max potted target ball)
  scoringCushions: number; // cueCushionsBeforeHit + targetCushions
  settled: boolean; // true only when every ball has completely come to rest
}

// Physical pocket entry alignment:
// - Middle pockets (88 mm clear jaw opening) require ~40°+ off the side rail (|tpnz| >= 0.65),
//   which naturally rejects nearly-impossible shots like black off the spot into the middle (~0.536).
// - Corner pockets (91 mm clear jaw opening) allow straight down the rail (0.707) while rejecting
//   extreme back-of-jaw acute cuts (< 0.62).
function getPocketEntryCos(pocket: (typeof POCKETS)[number], dirX: number, dirZ: number): number {
  if (pocket.isMiddle) {
    return Math.abs(dirZ);
  }
  return (dirX * Math.sign(pocket.x) + dirZ * Math.sign(pocket.z)) * Math.SQRT1_2;
}

function isPlayablePocketAngle(pocket: (typeof POCKETS)[number], dirX: number, dirZ: number): boolean {
  const minCos = pocket.isMiddle ? 0.65 : 0.62;
  return getPocketEntryCos(pocket, dirX, dirZ) >= minCos;
}

export function findBestDPlacementForBot(frame: FrameState): { x: number; z: number } {
  const cue = frame.balls.find((b) => b.color === 'cue');
  const ignoreId = cue?.id ?? 'cue';

  // Pro break-off placement: outer Yellow/Green corner of the D for clean return to baulk!
  if (frame.shotCount === 0) {
    const breakSide = Math.random() < 0.5 ? -1 : 1;
    const preferred = clampToD(BAULK_X - 0.06, breakSide * 0.22);
    if (!hasOverlap(frame.balls, preferred.x, preferred.z, ignoreId)) {
      return preferred;
    }
    const alt = clampToD(BAULK_X - 0.06, -breakSide * 0.22);
    if (!hasOverlap(frame.balls, alt.x, alt.z, ignoreId)) {
      return alt;
    }
  }

  const legalColors = getLegalTargetColors(frame);
  const targets = frame.balls.filter((b) => !b.potted && legalColors.includes(b.color));

  let bestPos: { x: number; z: number } = clampToD(BAULK_X - 0.14, -0.09);
  let bestScore = -Infinity;

  const candidates: Array<{ x: number; z: number }> = [];
  for (let gx = 0; gx <= 6; gx++) {
    const x = BAULK_X - (gx / 6) * (D_RADIUS - 0.025);
    for (let gz = -6; gz <= 6; gz++) {
      const z = (gz / 6) * (D_RADIUS - 0.025);
      candidates.push(clampToD(x, z));
    }
  }

  const preferColorVal = frame.targetPhase === 'COLOR';
  for (const c of candidates) {
    if (hasOverlap(frame.balls, c.x, c.z, ignoreId)) continue;
    let score = -Math.abs(c.z) * 0.08;
    let foundPot = false;
    for (const t of targets) {
      for (const p of POCKETS) {
        const tpx = p.x - t.x;
        const tpz = p.z - t.z;
        const tpd = Math.hypot(tpx, tpz);
        if (tpd < 0.05) continue;
        const tpnx = tpx / tpd;
        const tpnz = tpz / tpd;
        if (!isPlayablePocketAngle(p, tpnx, tpnz)) continue;
        const gx = t.x - tpnx * BALL_DIAMETER;
        const gz = t.z - tpnz * BALL_DIAMETER;
        const cgx = gx - c.x;
        const cgz = gz - c.z;
        const cgd = Math.hypot(cgx, cgz);
        if (cgd < 0.04) continue;
        const align = (cgx / cgd) * tpnx + (cgz / cgd) * tpnz;
        if (align < 0.32) continue;
        const clearCue = isPathClear(frame.balls, c.x, c.z, gx, gz, new Set([ignoreId, t.id]), 0.004);
        const clearObj = isPathClear(frame.balls, t.x, t.z, p.x, p.z, new Set([ignoreId, t.id]), 0.004);
        if (clearCue && clearObj) {
          foundPot = true;
          const valBonus = preferColorVal ? t.value * 0.24 : 0;
          // Strongly reward comfortable natural angles (10°-35°), short distance & clear lines
          const angleBonus = align >= 0.80 && align <= 0.99 ? 0.65 : 0;
          const potScore = 4.0 + align * 3.2 + angleBonus - (cgd + tpd) * 0.65 + valBonus;
          if (potScore > score) score = potScore;
        }
      }
    }
    // If no direct pot is available from this D spot, prefer clear line-of-sight to a legal target for safety
    if (!foundPot) {
      let clearSight = 0;
      for (const t of targets) {
        if (isPathClear(frame.balls, c.x, c.z, t.x, t.z, new Set([ignoreId, t.id]), 0.004)) {
          clearSight = Math.max(clearSight, 1.5 - Math.hypot(t.x - c.x, t.z - c.z) * 0.25);
        }
      }
      score += clearSight;
    }
    if (score > bestScore) {
      bestScore = score;
      bestPos = c;
    }
  }
  return bestPos;
}

function isPathClear(
  balls: BallState[],
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  ignoreIds: Set<string>,
  pad = 0.004
): boolean {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) return true;
  const clearanceSq = (BALL_DIAMETER + pad) * (BALL_DIAMETER + pad);

  for (const b of balls) {
    if (b.potted || ignoreIds.has(b.id)) continue;
    const t = Math.max(0, Math.min(1, ((b.x - x1) * dx + (b.z - z1) * dz) / lenSq));
    if (t <= 0.01 || t >= 0.99) continue;
    const px = x1 + t * dx;
    const pz = z1 + t * dz;
    const ex = b.x - px;
    const ez = b.z - pz;
    if (ex * ex + ez * ez < clearanceSq) return false;
  }
  return true;
}

function runQuickRollout(
  baseBalls: BallState[],
  shot: ShotInput,
  legalColors: BallColorName[],
  targetId: string | null,
  dt: number,
  maxSimSec: number,
  earlyAbortOnBadFirstHit = false
): RolloutResult {
  const simBalls = cloneBalls(baseBalls);
  const cue = simBalls.find((b) => b.color === 'cue');
  const summary: ShotSummary = {
    firstHitColor: null,
    potted: [],
    cuePotted: false,
    anyRailAfterContact: false,
    shotHadSpin: Math.abs(shot.spinX) > 0.05 || Math.abs(shot.spinY) > 0.05,
    shotWasElevated: shot.elevationDeg > 2,
  };
  if (!cue || cue.potted) {
    return {
      balls: simBalls,
      summary,
      cuePotted: true,
      targetPotted: false,
      legalFirstHit: false,
      cueCushionsBeforeHit: 0,
      cueCushionsAfterHit: 0,
      cueTravelAfterHit: 0,
      targetCushions: 0,
      scoringCushions: 0,
      settled: false,
    };
  }

  applyCueStrike(cue, shot);
  const maxSteps = Math.round(maxSimSec / dt);
  const targetRef = targetId ? simBalls.find((b) => b.id === targetId) ?? null : null;
  let stepsSinceTargetPot = 0;

  let stepIdx = 0;
  let cueCushionsBeforeHit = 0;
  let cueCushionsAfterHit = 0;
  let cueTravelAfterHit = 0;
  let prevCueX = cue.x;
  let prevCueZ = cue.z;
  const ballCushions = new Map<string, number>();
  const lastCushionStep = new Map<string, number>();
  const debounceSteps = Math.max(1, Math.round(0.08 / dt));

  const callbacks = {
    onCushionCollision: (_speed: number, b: BallState) => {
      const prevStep = lastCushionStep.get(b.id);
      if (prevStep !== undefined && stepIdx - prevStep < debounceSteps) return;
      // Ignore tiny leather jaw-knuckle brushes right inside the pocket opening when counting rail bounces
      const nearPocketMouth = POCKETS.some(
        (p) => Math.hypot(b.x - p.x, b.z - p.z) < p.captureRadius * 1.45
      );
      if (nearPocketMouth && b.color !== 'cue') return;

      lastCushionStep.set(b.id, stepIdx);
      if (b.color === 'cue') {
        if (summary.firstHitColor === null) cueCushionsBeforeHit++;
        else cueCushionsAfterHit++;
      } else {
        ballCushions.set(b.id, (ballCushions.get(b.id) ?? 0) + 1);
      }
    },
  };

  const buildResult = (
    cuePotted: boolean,
    targetPotted: boolean,
    legalFirstHit: boolean,
    settled = false
  ): RolloutResult => {
    let targetCushions = 0;
    if (targetRef && targetRef.potted) {
      targetCushions = ballCushions.get(targetRef.id) ?? 0;
    } else {
      for (const b of simBalls) {
        if (b.potted && legalColors.includes(b.color)) {
          targetCushions = Math.max(targetCushions, ballCushions.get(b.id) ?? 0);
        }
      }
    }
    return {
      balls: simBalls,
      summary,
      cuePotted,
      targetPotted,
      legalFirstHit,
      cueCushionsBeforeHit,
      cueCushionsAfterHit,
      cueTravelAfterHit,
      targetCushions,
      scoringCushions: cueCushionsBeforeHit + targetCushions,
      settled,
    };
  };

  let settled = false;
  for (let s = 0; s < maxSteps; s++) {
    stepIdx = s;
    const moving = stepPhysics(simBalls, dt, summary, callbacks);
    if (!cue.potted) {
      if (summary.firstHitColor !== null) {
        cueTravelAfterHit += Math.hypot(cue.x - prevCueX, cue.z - prevCueZ);
      }
      prevCueX = cue.x;
      prevCueZ = cue.z;
    }
    if (earlyAbortOnBadFirstHit && summary.firstHitColor !== null && !legalColors.includes(summary.firstHitColor)) {
      return buildResult(summary.cuePotted, false, false, false);
    }
    if (summary.cuePotted) {
      return buildResult(true, false, false, false);
    }
    // Wait until cue ball settles into its true positional zone (or 1.4s standard / 2.6s for Ronnie!)
    if (targetRef && targetRef.potted) {
      stepsSinceTargetPot++;
      const cueRef = simBalls.find((b) => b.color === 'cue');
      const cueSpd = cueRef && !cueRef.potted ? Math.hypot(cueRef.vx, cueRef.vz) : 0;
      if (stepsSinceTargetPot > Math.round(1.1 / dt) && cueSpd < 0.08) {
        settled = !moving;
        break;
      }
      if (stepsSinceTargetPot > Math.round(2.6 / dt)) {
        settled = !moving;
        break;
      }
    }
    if (!moving) {
      settled = true;
      break;
    }
    // Check translational rest every ~100ms so balls with pure in-place side spin (wy) don't stall rollouts
    if (earlyAbortOnBadFirstHit && s > 0 && s % Math.max(1, Math.round(0.1 / dt)) === 0) {
      let allAtRest = true;
      for (let i = 0; i < simBalls.length; i++) {
        const b = simBalls[i];
        if (b.potted) continue;
        const pastEdge =
          Math.abs(b.x) > TABLE_HALF_LEN + 0.012 || Math.abs(b.z) > TABLE_HALF_WID + 0.012;
        if (
          pastEdge ||
          b.y > 0.001 ||
          Math.abs(b.vy) >= 0.01 ||
          Math.hypot(b.vx, b.vz) >= SLEEP_SPEED ||
          Math.hypot(b.wx, b.wz) * BALL_RADIUS >= SLEEP_SPEED
        ) {
          allAtRest = false;
          break;
        }
      }
      if (allAtRest) {
        settled = true;
        break;
      }
    }
  }

  const targetPotted = Boolean(
    targetRef
      ? targetRef.potted && legalColors.includes(targetRef.color)
      : summary.potted.some((c) => legalColors.includes(c))
  );
  const legalFirstHit = summary.firstHitColor !== null && legalColors.includes(summary.firstHitColor);

  return buildResult(summary.cuePotted, targetPotted, legalFirstHit, settled);
}

/**
 * Finds the best direct pot score available for a given ball layout and target colors.
 * Used BOTH for break-building position evaluation AND Mark Selby's anti-pot safety scoring!
 */
function findDirectPotCandidates(
  balls: BallState[],
  cue: BallState,
  legalColors: BallColorName[],
  minAlignment: number,
  clearancePad: number,
  preferColorValue: boolean
): PotCandidate[] {
  const targets = balls.filter((b) => !b.potted && legalColors.includes(b.color));
  const out: PotCandidate[] = [];

  for (const target of targets) {
    for (const pocket of POCKETS) {
      const tpx = pocket.x - target.x;
      const tpz = pocket.z - target.z;
      const tpDist = Math.hypot(tpx, tpz);
      if (tpDist < 0.05) continue;

      const tpnx = tpx / tpDist;
      const tpnz = tpz / tpDist;
      if (!isPlayablePocketAngle(pocket, tpnx, tpnz)) continue;

      const ghostX = target.x - tpnx * BALL_DIAMETER;
      const ghostZ = target.z - tpnz * BALL_DIAMETER;

      const cgx = ghostX - cue.x;
      const cgz = ghostZ - cue.z;
      const cgDist = Math.hypot(cgx, cgz);
      if (cgDist < 0.04) continue;

      const cgnx = cgx / cgDist;
      const cgnz = cgz / cgDist;
      const alignment = cgnx * tpnx + cgnz * tpnz;
      if (alignment < minAlignment) continue;

      const ignore = new Set([cue.id, target.id]);
      if (!isPathClear(balls, cue.x, cue.z, ghostX, ghostZ, ignore, clearancePad)) continue;
      if (!isPathClear(balls, target.x, target.z, pocket.x, pocket.z, ignore, clearancePad)) continue;

      const totalDist = cgDist + tpDist;
      const longDistPenalty = totalDist > 1.75 ? (totalDist - 1.75) * (totalDist - 1.75) * 0.95 : 0;
      const valueBonus = preferColorValue ? target.value * 0.28 : 0;
      const score = alignment * 3.1 - totalDist * 0.72 - longDistPenalty + valueBonus;
      const basePower = Math.min(
        0.78,
        Math.max(0.24, 0.22 + totalDist * 0.105 + (1 - alignment) * 0.15)
      );

      out.push({
        target,
        pocket,
        ghostX,
        ghostZ,
        aimAngle: Math.atan2(cgz, cgx),
        alignment,
        cgDist,
        tpDist,
        basePower,
        score,
      });
    }
  }

  out.sort((a, b) => b.score - a.score);
  return out;
}

/**
 * Finds legal 2-ball plant/combination pots (cue -> red1 -> red2 -> pocket) for Ronnie O'Sullivan.
 */
function findPlantCandidates(
  balls: BallState[],
  cue: BallState,
  legalColors: BallColorName[],
  clearancePad = 0.001
): PotCandidate[] {
  const targets = balls.filter((b) => !b.potted && legalColors.includes(b.color));
  if (targets.length < 2) return [];
  const out: PotCandidate[] = [];

  for (const second of targets) {
    for (const pocket of POCKETS) {
      const spx = pocket.x - second.x;
      const spz = pocket.z - second.z;
      const spDist = Math.hypot(spx, spz);
      if (spDist < 0.05 || spDist > 2.2) continue;
      const spnx = spx / spDist;
      const spnz = spz / spDist;
      if (!isPlayablePocketAngle(pocket, spnx, spnz)) continue;
      const g2x = second.x - spnx * BALL_DIAMETER;
      const g2z = second.z - spnz * BALL_DIAMETER;

      if (!isPathClear(balls, second.x, second.z, pocket.x, pocket.z, new Set([cue.id, second.id]), clearancePad)) {
        continue;
      }

      for (const first of targets) {
        if (first.id === second.id || first.color !== second.color) continue;
        const fdx = g2x - first.x;
        const fdz = g2z - first.z;
        const fDist = Math.hypot(fdx, fdz);
        if (fDist < 0.045 || fDist > 0.85) continue;
        const fnnx = fdx / fDist;
        const fnnz = fdz / fDist;
        const align2 = fnnx * spnx + fnnz * spnz;
        if (align2 < 0.52) continue;

        const g1x = first.x - fnnx * BALL_DIAMETER;
        const g1z = first.z - fnnz * BALL_DIAMETER;
        const cgx = g1x - cue.x;
        const cgz = g1z - cue.z;
        const cgDist = Math.hypot(cgx, cgz);
        if (cgDist < 0.04) continue;
        const align1 = (cgx / cgDist) * fnnx + (cgz / cgDist) * fnnz;
        if (align1 < 0.42) continue;

        const ignore = new Set([cue.id, first.id, second.id]);
        if (!isPathClear(balls, cue.x, cue.z, g1x, g1z, ignore, clearancePad)) continue;
        if (!isPathClear(balls, first.x, first.z, g2x, g2z, ignore, clearancePad)) continue;

        out.push({
          target: second,
          pocket,
          ghostX: g1x,
          ghostZ: g1z,
          aimAngle: Math.atan2(cgz, cgx),
          alignment: align1 * align2,
          cgDist,
          tpDist: fDist + spDist,
          basePower: Math.min(0.76, Math.max(0.32, 0.28 + (cgDist + fDist + spDist) * 0.09)),
          score: align1 * align2 * 2.2 - (cgDist + spDist) * 0.45,
          isPlant: true,
        });
      }
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

/**
 * Evaluates cue-ball position quality for the NEXT shot after potting a ball!
 * In `masterControl` (Ronnie O'Sullivan) mode, rewards:
 * - Natural gentle cut angles (16°–44°) instead of dead-straight leaves
 * - Multiple open backup pots so a break never hits a dead end
 * - Prime Black/Pink scoring zone when on Reds
 * - Zero cushion-trapped leaves!
 */
function evaluateNextShotPosition(
  frame: FrameState,
  postBalls: BallState[],
  pottedColor: BallColorName,
  preferColors: boolean,
  masterControl = false
): number {
  const cue = postBalls.find((b) => b.color === 'cue');
  if (!cue || cue.potted) return -999;

  const redsLeft = postBalls.filter((b) => !b.potted && b.color === 'red').length;
  let nextLegal: BallColorName[];
  let nextPreferValue = false;

  if (frame.respottedBlackMode) {
    return 10;
  } else if (frame.targetPhase === 'RED' || (frame.freeBallActive && redsLeft > 0)) {
    nextLegal = ['yellow', 'green', 'brown', 'blue', 'pink', 'black'];
    nextPreferValue = preferColors;
  } else if (frame.targetPhase === 'COLOR') {
    nextLegal = redsLeft > 0 ? ['red'] : ['yellow'];
  } else {
    const order: BallColorName[] = ['yellow', 'green', 'brown', 'blue', 'pink', 'black'];
    const nextC = order.find((c) => postBalls.some((b) => !b.potted && b.color === c));
    if (!nextC) return 25;
    nextLegal = [nextC];
  }

  const cushionDist = Math.min(
    TABLE_HALF_LEN - Math.abs(cue.x),
    TABLE_HALF_WID - Math.abs(cue.z)
  );
  const railPenalty = masterControl
    ? cushionDist < 0.11
      ? -2.8
      : cushionDist < 0.20
      ? -0.95
      : 0
    : cushionDist < 0.09
    ? -1.4
    : cushionDist < 0.16
    ? -0.45
    : 0;

  const nextCands = findDirectPotCandidates(postBalls, cue, nextLegal, 0.26, 0.0025, nextPreferValue);
  if (nextCands.length === 0) {
    return (masterControl ? -7.5 : -3.2) + railPenalty;
  }

  const best = nextCands[0];
  let bonus = best.score * (masterControl ? 1.85 : 1.45) + railPenalty;

  if (masterControl) {
    // 1. Reward landing with an ideal controlled natural angle (15°-32°) instead of dead-straight or thin cuts
    if (best.alignment >= 0.84 && best.alignment <= 0.97) {
      bonus += 1.65;
    } else if (best.alignment >= 0.72 && best.alignment <= 0.98) {
      bonus += 1.05;
    } else if (best.alignment > 0.992 && redsLeft > 1) {
      bonus -= 0.55; // dead straight limits next-ball angle choices
    } else if (best.alignment < 0.62) {
      bonus -= 1.25; // avoid awkward steep cuts during a break
    }

    // 2. Reward short-to-medium crisp cue-ball distance to the next ball (pinpoint Ronnie/Ding pace control!)
    if (best.cgDist <= 0.62) {
      bonus += 1.55;
    } else if (best.cgDist <= 0.98) {
      bonus += 0.95;
    } else if (best.cgDist <= 1.35) {
      bonus += 0.35;
    } else if (best.cgDist > 1.95) {
      bonus -= 1.15;
    }

    // 3. Reward multiple open backup pots so Ronnie ALWAYS has a smooth continuation!
    const backupCount = Math.min(4, Math.max(0, nextCands.length - 1));
    bonus += backupCount * 0.65;

    // 4. Right-side-of-the-colour check: reward approaching Black/Pink from the side that faces the open reds!
    if (nextPreferValue && redsLeft > 1 && (best.target.color === 'black' || best.target.color === 'pink')) {
      const openReds = postBalls.filter((b) => !b.potted && b.color === 'red' && b.x > 0.35);
      if (openReds.length > 0) {
        const avgRedZ = openReds.reduce((s, r) => s + r.z, 0) / openReds.length;
        const avgRedX = openReds.reduce((s, r) => s + r.x, 0) / openReds.length;
        const sameHalfZ = Math.abs(avgRedZ) > 0.08 && Math.sign(cue.z - best.target.z) === Math.sign(avgRedZ - best.target.z);
        if (sameHalfZ) bonus += 0.85;
        if (avgRedX > 0.95 && cue.x > 0.72) bonus += 0.65;
      }
    }

    // 5. Strong preference for Black (7) & Pink (6) high-scoring century loops when reds remain!
    if (nextPreferValue) {
      if (best.target.color === 'black') bonus += 2.9;
      else if (best.target.color === 'pink') bonus += 2.25;
      else if (best.target.color === 'blue') bonus += 1.25;
      if (cue.x > 0.68) bonus += 1.05; // stay tight in the scoring end!
    } else if (redsLeft > 0 && frame.targetPhase === 'COLOR') {
      // Returning from colour onto a red: stay close to the heart of the reds & Black/Pink spots!
      if (cue.x > 0.55) bonus += 0.95;
      const nearbyReds = postBalls.filter(
        (b) => !b.potted && b.color === 'red' && Math.hypot(b.x - best.target.x, b.z - best.target.z) < 0.75
      ).length;
      bonus += Math.min(3, nearbyReds) * 0.30;
    }

    // 6. Reward keeping the break flowing on Black/Pink
    if (pottedColor === 'black' && frame.targetPhase === 'COLOR') {
      bonus += 1.55;
    } else if (pottedColor === 'pink' && frame.targetPhase === 'COLOR') {
      bonus += 0.95;
    }
  } else {
    if (best.alignment >= 0.78 && best.alignment <= 0.98) {
      bonus += 0.65;
    }
    if (best.cgDist <= 0.85) {
      bonus += 0.55;
    }
    if (nextPreferValue && (best.target.color === 'black' || best.target.color === 'pink')) {
      bonus += 2.0;
    }
    if (pottedColor === 'black' && frame.targetPhase === 'COLOR') {
      bonus += 1.0;
    }
  }
  return bonus;
}

/**
 * Fast two-stage throw-compensated verifier:
 * 1) Coarse screen at AI_DT = 1/120s (exact swept TOI keeps angle identical, ~4× faster!)
 * 2) Final confirmation at exact live PHYSICS_DT = 1/480s so verified shots truly drop!
 */
function verifyAndRefinePot(
  balls: BallState[],
  cand: PotCandidate,
  legalColors: BallColorName[],
  power: number,
  spinY: number,
  wideSearch: boolean,
  spinX = 0
): { shot: ShotInput; rollout: RolloutResult } | null {
  const offsets = wideSearch
    ? [0, -0.0035, 0.0035, -0.0075, 0.0075, -0.012, 0.012, -0.018, 0.018]
    : [0, -0.004, 0.004, -0.009, 0.009];

  const screenDt = PHYSICS_DT * 4;
  const maxSec = Math.min(3.8, 1.8 + (cand.cgDist + cand.tpDist) * 0.65);

  for (const off of offsets) {
    const shot: ShotInput = {
      aimAngle: cand.aimAngle + off,
      power,
      spinX,
      spinY,
      elevationDeg: 0,
    };
    const fast = runQuickRollout(
      balls,
      shot,
      legalColors,
      cand.isPlant ? null : cand.target.id,
      screenDt,
      maxSec,
      true
    );
    if (
      fast.legalFirstHit &&
      fast.targetPotted &&
      !fast.cuePotted &&
      fast.cueCushionsBeforeHit === 0 &&
      fast.scoringCushions <= 1
    ) {
      // Confirm on exact live 480Hz engine before trusting!
      const exact = runQuickRollout(
        balls,
        shot,
        legalColors,
        cand.isPlant ? null : cand.target.id,
        PHYSICS_DT,
        maxSec + 0.5,
        true
      );
      if (
        exact.legalFirstHit &&
        exact.targetPotted &&
        !exact.cuePotted &&
        exact.cueCushionsBeforeHit === 0 &&
        exact.scoringCushions <= 1
      ) {
        return { shot, rollout: exact };
      }
    }
  }
  return null;
}

interface EasyShotInfo {
  hasEasyMidTable: boolean;
  easyPotCount: number;
  severity: number;
  potCount: number;
  minPotDist: number;
  maxPotAlign: number;
}

const EASY_STRAIGHT_LONG_COS = Math.cos((25 * Math.PI) / 180);
const EASY_SMALL_ANGLE_COS = Math.cos((40 * Math.PI) / 180);
const EASY_MID_TABLE_COS = Math.cos((55 * Math.PI) / 180);
const EASY_HANGER_COS = Math.cos((62 * Math.PI) / 180);

function getOpponentLegalColors(frame: FrameState, balls: BallState[]): BallColorName[] {
  if (frame.respottedBlackMode) return ['black'];
  if (balls.some((b) => !b.potted && b.color === 'red')) return ['red'];
  for (const c of COLOR_ORDER) {
    if (balls.some((b) => !b.potted && b.color === c)) return [c];
  }
  return [];
}

/**
 * Strict analytical full-snooker verification across ALL remaining legal object balls
 * (e.g., every red on the table). Returns true ONLY if NO straight line from the cue ball
 * can strike any edge or center of any legal ball without hitting another ball first.
 */
function isStrictFullSnooker(
  balls: BallState[],
  cue: BallState,
  oppLegal: BallColorName[]
): boolean {
  return isCueSnookeredFromBalls(balls, cue, oppLegal, 0.003, 0.0, 0.0002);
}

/**
 * Evaluates whether a safety leave gives the opponent ANY playable or easy shot across
 * ALL remaining legal object balls (direct pots down to thin ~81° cuts + 2-ball plants).
 */
function evaluateOpponentEasyShot(
  balls: BallState[],
  postCue: BallState,
  oppLegal: BallColorName[],
  checkPlants = true
): EasyShotInfo {
  const directPots = findDirectPotCandidates(balls, postCue, oppLegal, 0.15, 0.0, false);
  const inMidTable = postCue.x > -0.75 && postCue.x < 0.85;
  let hasEasyMidTable = false;
  let easyPotCount = 0;
  let severity = 0;
  let minPotDist = 4.0;
  let maxPotAlign = 0;

  const inspectPot = (p: PotCandidate) => {
    const dist = p.cgDist + p.tpDist;
    const align = p.alignment;
    if (dist < minPotDist) minPotDist = dist;
    if (align > maxPotAlign) maxPotAlign = align;

    const isPlant = Boolean(p.isPlant);
    const smallAngleEasy = !isPlant && align >= EASY_SMALL_ANGLE_COS && dist <= 2.85;
    const straightLongEasy = !isPlant && align >= EASY_STRAIGHT_LONG_COS && dist <= 3.80;
    const midTableEasy = !isPlant && inMidTable && align >= EASY_MID_TABLE_COS && dist <= 2.90;
    const closeTapIn = !isPlant && dist <= 1.85;
    const hangerEasy = !isPlant && p.tpDist <= 0.35 && align >= EASY_HANGER_COS;
    const plantEasy = isPlant && align >= 0.45 && dist <= 2.80;

    if (smallAngleEasy || straightLongEasy || midTableEasy || closeTapIn || hangerEasy || plantEasy) {
      hasEasyMidTable = true;
      easyPotCount++;
    }

    const ease =
      Math.max(0, 3.4 - dist) * 45 +
      Math.max(0, align - 0.50) * 260 +
      (inMidTable ? 85 : 0) +
      (smallAngleEasy ? 240 : 0) +
      (straightLongEasy ? 210 : 0) +
      (midTableEasy ? 200 : 0) +
      (closeTapIn ? 320 : 0) +
      (hangerEasy ? 260 : 0) +
      (plantEasy ? 180 : 0);
    if (ease > severity) severity = ease;
  };

  for (const p of directPots) inspectPot(p);
  let potCount = directPots.length;

  // Always check 2-ball plants when no easy direct pot disqualified the leave (or when explicitly requested)
  if (checkPlants || !hasEasyMidTable) {
    const plantPots = findPlantCandidates(balls, postCue, oppLegal, 0.0);
    for (const p of plantPots) inspectPot(p);
    potCount += plantPots.length;
  }

  if (potCount === 0) {
    return {
      hasEasyMidTable: false,
      easyPotCount: 0,
      severity: 0,
      potCount: 0,
      minPotDist: 4.0,
      maxPotAlign: 0,
    };
  }

  severity += Math.min(8, potCount - 1) * 35 + easyPotCount * 110;
  return {
    hasEasyMidTable,
    easyPotCount,
    severity,
    potCount,
    minPotDist,
    maxPotAlign,
  };
}

function rollDistToPower(totalDistMeters: number): number {
  const speed = Math.sqrt(2 * MU_ROLL * GRAVITY * Math.max(0.05, totalDistMeters));
  const norm = (speed - MIN_SHOT_SPEED) / (MAX_SHOT_SPEED - MIN_SHOT_SPEED);
  if (norm <= 0) return 0.05;
  return Math.max(0.05, Math.min(0.76, Math.pow(norm, 1 / POWER_CURVE_EXP)));
}

function getSafetyPowers(distToTarget: number, edgeFrac: number, isAggressive: boolean): number[] {
  const absFrac = Math.abs(edgeFrac);
  // Thin edges preserve ~75-90% of cue speed; thicker hits transfer energy into the object ball
  const extraDists = isAggressive
    ? absFrac >= 0.72
      ? [0.22, 0.90, 2.2, 4.8, 8.2, 13.0]
      : absFrac <= 0.35
      ? [0.80, 2.2, 4.8, 9.2, 14.0]
      : [0.45, 1.4, 3.2, 6.5, 11.5]
    : absFrac >= 0.72
    ? [0.45, 1.4, 3.2, 6.2]
    : [0.95, 2.6, 5.6];

  const out: number[] = [];
  for (const extra of extraDists) {
    const p = rollDistToPower(distToTarget + extra);
    if (!out.some((prev) => Math.abs(prev - p) < 0.014)) {
      out.push(Number(p.toFixed(3)));
    }
  }
  return out;
}

function isEdgeReachable(balls: BallState[], cue: BallState, target: BallState): boolean {
  const dx = target.x - cue.x;
  const dz = target.z - cue.z;
  const dist = Math.hypot(dx, dz) || 1;
  const px = -dz / dist;
  const pz = dx / dist;
  const ignore = new Set([cue.id, target.id]);
  for (const frac of [0, -0.55, 0.55, -0.88, 0.88]) {
    if (isPathClear(balls, cue.x, cue.z, target.x + px * BALL_DIAMETER * frac, target.z + pz * BALL_DIAMETER * frac, ignore, 0.0005)) {
      return true;
    }
  }
  return false;
}

function applySelbyExecutionAccuracy(shot: ShotInput, _isAggressiveSnooker: boolean): ShotInput {
  // Mark Selby is the ultimate defense bot: execute 480Hz-verified snookers and tight safeties cleanly with zero random slip.
  return shot;
}

/**
 * Mark Selby-style ultimate defensive shot & snooker trap!
 * When hunting a snooker, verifies on exact 480Hz physics that NO straight line hits any legal ball-on.
 * If a full snooker is too difficult, falls back to a tight safety that denies easy mid-table / small-angle shots.
 */
function chooseSelbySafetyShot(
  frame: FrameState,
  cue: BallState,
  legalColors: BallColorName[],
  isAggressiveSnooker: boolean,
  snookerHunt = false
): ShotInput {
  const targets = frame.balls.filter((b) => !b.potted && legalColors.includes(b.color));
  if (targets.length === 0) {
    return { aimAngle: 0, power: 0.35, spinX: 0, spinY: 0, elevationDeg: 0 };
  }

  const dt = PHYSICS_DT * 6;
  interface SafetyEntry {
    shot: ShotInput;
    score: number;
    isSnooker: boolean;
    easyInfo: EasyShotInfo;
    blockedCount: number;
    isPot: boolean;
  }

  const scored: SafetyEntry[] = [];
  const seenShots = new Set<string>();
  const verifiedChecked = new Set<string>();
  const shotKey = (s: ShotInput) =>
    `${s.aimAngle.toFixed(4)}:${s.power.toFixed(3)}:${s.spinY.toFixed(2)}:${s.spinX.toFixed(2)}`;

  const scoreLeave = (
    balls: BallState[],
    postCue: BallState,
    oppLegal: BallColorName[],
    labelBonus = 0,
    checkPlants = true
  ): { score: number; isSnooker: boolean; easyInfo: EasyShotInfo; blockedCount: number } => {
    const postClearanceIdx =
      oppLegal.length === 1 && oppLegal[0] !== 'red'
        ? Math.max(0, COLOR_ORDER.indexOf(oppLegal[0] as Exclude<BallColorName, 'cue' | 'red'>))
        : frame.clearanceIndex;
    const postFrame: FrameState = {
      ...frame,
      balls,
      targetPhase: balls.some((b) => !b.potted && b.color === 'red') ? 'RED' : 'COLOR_CLEARANCE',
      clearanceIndex: postClearanceIdx,
      freeBallActive: false,
    };

    const isSnooker =
      isStrictFullSnooker(balls, postCue, oppLegal) && isPlayerSnookered(postFrame);
    const easyInfo: EasyShotInfo = isSnooker
      ? {
          hasEasyMidTable: false,
          easyPotCount: 0,
          severity: 0,
          potCount: 0,
          minPotDist: 4.0,
          maxPotAlign: 0,
        }
      : evaluateOpponentEasyShot(balls, postCue, oppLegal, checkPlants);
    let score = labelBonus;

    // 1. MASSIVE reward for leaving the opponent genuinely SNOOKERED!
    if (isSnooker) {
      score += 1200;
    }

    // 2. Strongly forbid ANY pottable shot — especially easy mid-table / small-angle shots — across ALL legal object balls
    if (easyInfo.potCount === 0) {
      score += 600;
    } else {
      score -= 240 + easyInfo.potCount * 90 + easyInfo.severity * 1.15;
      if (easyInfo.hasEasyMidTable) {
        score -= 750;
      }
    }

    // 3. Push opponent far from nearest legal ball
    const oppTargets = balls.filter((b) => !b.potted && oppLegal.includes(b.color));
    let minTargetDist = 4.0;
    for (const t of oppTargets) {
      const d = Math.hypot(t.x - postCue.x, t.z - postCue.z);
      if (d < minTargetDist) minTargetDist = d;
    }
    score += minTargetDist * 65;

    // 4. Classic Selby baulk-cushion tuck & freeze reward!
    if (postCue.x < BAULK_X) {
      score += 110;
      const distBaulkWall = postCue.x + TABLE_HALF_LEN;
      if (distBaulkWall <= 0.30) score += 90;
      if (distBaulkWall <= 0.14) score += 120;
    } else if (postCue.x > -0.75 && postCue.x < 0.85 && !isSnooker && easyInfo.potCount > 0) {
      score -= 110;
    }

    // 5. Partial snooker / hiding behind colours (Yellow/Green/Brown/Blue/Pink/Black)
    for (const col of balls) {
      if (col.potted || col.color === 'cue' || oppLegal.includes(col.color)) continue;
      const dCol = Math.hypot(col.x - postCue.x, col.z - postCue.z);
      if (dCol < 0.34 && col.x > postCue.x - 0.02) {
        score += 55;
      }
    }
    let blockedCount = 0;
    if (!isSnooker && oppTargets.length > 0) {
      for (const ot of oppTargets) {
        if (!isPathClear(balls, postCue.x, postCue.z, ot.x, ot.z, new Set([postCue.id, ot.id]), 0.004)) {
          blockedCount++;
        }
      }
      const blockedRatio = blockedCount / oppTargets.length;
      score += blockedRatio * 180 + Math.min(8, blockedCount) * 20;
      if (blockedCount === oppTargets.length) score += 160;
    }

    // 6. Avoid finishing right next to an open corner pocket jaw (invites unlucky cue-ball in-offs)
    const nearPocket = POCKETS.some((p) => Math.hypot(postCue.x - p.x, postCue.z - p.z) < 0.22);
    if (nearPocket) score -= 95;

    return { score, isSnooker, easyInfo, blockedCount };
  };

  const evalCandidate = (shot: ShotInput, labelBonus = 0) => {
    const k = shotKey(shot);
    if (seenShots.has(k)) return;
    seenShots.add(k);

    const r = runQuickRollout(frame.balls, shot, legalColors, null, dt, 13.5, true);
    if (!r.legalFirstHit || r.cuePotted) return;
    if (r.summary.potted.some((c) => !legalColors.includes(c))) return;
    if (r.targetPotted) {
      if (!snookerHunt && !isAggressiveSnooker && r.scoringCushions <= 1) {
        scored.push({
          shot,
          score: 180 + labelBonus,
          isSnooker: false,
          easyInfo: {
            hasEasyMidTable: false,
            easyPotCount: 0,
            severity: 0,
            potCount: 0,
            minPotDist: 4,
            maxPotAlign: 0,
          },
          blockedCount: 0,
          isPot: true,
        });
      }
      return;
    }

    const postCue = r.balls.find((b) => b.color === 'cue');
    if (!postCue || postCue.potted) return;
    const oppLegal = getOpponentLegalColors(frame, r.balls);
    const info = scoreLeave(r.balls, postCue, oppLegal, labelBonus, false);
    scored.push({ shot, ...info, isSnooker: r.settled && info.isSnooker, isPot: false });
  };

  const verifyExactSnooker = (maxChecks: number): ShotInput | null => {
    const snookerCands = scored
      .filter((e) => !e.isPot && e.isSnooker)
      .sort((a, b) => b.score - a.score);
    let checks = 0;
    for (const item of snookerCands) {
      const k = shotKey(item.shot);
      if (verifiedChecked.has(k)) continue;
      verifiedChecked.add(k);
      checks++;
      const exact = runQuickRollout(frame.balls, item.shot, legalColors, null, PHYSICS_DT, 15.0, true);
      if (
        !exact.settled ||
        !exact.legalFirstHit ||
        exact.cuePotted ||
        exact.summary.potted.some((c) => !legalColors.includes(c)) ||
        ((snookerHunt || isAggressiveSnooker) && exact.targetPotted)
      ) {
        continue;
      }
      const exactCue = exact.balls.find((b) => b.color === 'cue');
      if (!exactCue || exactCue.potted) continue;
      const exactOppLegal = getOpponentLegalColors(frame, exact.balls);
      if (isStrictFullSnooker(exact.balls, exactCue, exactOppLegal)) {
        return item.shot;
      }
      if (checks >= maxChecks) break;
    }
    return null;
  };

  const evalCushionKicks = (targetList: BallState[], includeSoft = true) => {
    const railSamples: Array<{ x: number; z: number; nx: number; nz: number }> = [
      { x: 0, z: -TABLE_HALF_WID + BALL_RADIUS, nx: 0, nz: 1 },
      { x: 0, z: TABLE_HALF_WID - BALL_RADIUS, nx: 0, nz: -1 },
      { x: -TABLE_HALF_LEN + BALL_RADIUS, z: 0, nx: 1, nz: 0 },
      { x: TABLE_HALF_LEN - BALL_RADIUS, z: 0, nx: -1, nz: 0 },
    ];
    for (const t of targetList) {
      for (const rail of railSamples) {
        const mx = rail.nx !== 0 ? 2 * rail.x - t.x : t.x;
        const mz = rail.nz !== 0 ? 2 * rail.z - t.z : t.z;
        const aim = Math.atan2(mz - cue.z, mx - cue.x);
        const kickDist = Math.hypot(mx - cue.x, mz - cue.z);
        const pList = includeSoft
          ? [rollDistToPower(kickDist + 0.9), rollDistToPower(kickDist + 2.8)]
          : [Math.min(0.68, rollDistToPower(kickDist + 2.2))];
        for (const pwr of pList) {
          for (const delta of [-0.025, 0, 0.025]) {
            evalCandidate({ aimAngle: aim + delta, power: pwr, spinX: 0, spinY: 0, elevationDeg: 0 });
          }
        }
      }
    }
  };

  const sortedTargets = targets
    .map((t) => ({
      t,
      dist: Math.hypot(t.x - cue.x, t.z - cue.z),
      clear: isEdgeReachable(frame.balls, cue, t),
    }))
    .sort((a, b) => (a.clear === b.clear ? a.dist - b.dist : a.clear ? -1 : 1));
  const clearTargets = sortedTargets.filter((x) => x.clear);
  const maxReachable = isAggressiveSnooker ? 8 : 5;
  const reachableIds = new Set<string>();
  const reachable: typeof clearTargets = [];
  const pushTarget = (item: (typeof clearTargets)[number], cap = maxReachable) => {
    if (reachable.length >= cap || reachableIds.has(item.t.id)) return;
    reachableIds.add(item.t.id);
    reachable.push(item);
  };
  // Diverse mix of closest, baulk-end, and widest/furthest reds so safety works across ALL reds
  for (const item of clearTargets.slice(0, isAggressiveSnooker ? 4 : 3)) pushTarget(item);
  for (const item of [...clearTargets].sort((a, b) => a.t.x - b.t.x).slice(0, 2)) pushTarget(item);
  for (const item of [...clearTargets].sort((a, b) => Math.abs(b.t.z) - Math.abs(a.t.z)).slice(0, 2)) {
    pushTarget(item);
  }
  for (const item of clearTargets) pushTarget(item);

  // A. Opening break: textbook thin-pack return to baulk!
  if (frame.shotCount === 0) {
    const outerReds = targets
      .filter((t) => t.color === 'red')
      .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
      .slice(0, 3);
    for (const r of outerReds) {
      const dist = Math.hypot(r.x - cue.x, r.z - cue.z);
      const baseAng = Math.atan2(r.z - cue.z, r.x - cue.x);
      const edgeSign = r.z >= 0 ? 1 : -1;
      for (const edgeFrac of [0.55, 0.72, 0.85]) {
        const aim = baseAng + edgeSign * Math.asin(Math.min(0.95, (BALL_DIAMETER * edgeFrac) / dist));
        for (const pwr of [0.54, 0.62, 0.70]) {
          evalCandidate({ aimAngle: aim, power: pwr, spinX: edgeSign * 0.25, spinY: -0.08, elevationDeg: 0 }, 10);
        }
      }
    }
  } else {
    // B. Pass 1: Direct thin-to-full safety & snooker sweep with physics-derived touch-to-firm speeds
    for (const { t, dist } of reachable) {
      const baseAng = Math.atan2(t.z - cue.z, t.x - cue.x);
      const maxEdgeAngle = Math.asin(Math.min(0.97, (BALL_DIAMETER * 0.94) / Math.max(BALL_DIAMETER, dist)));
      const edgeFracs = isAggressiveSnooker
        ? [-0.93, -0.76, -0.52, 0, 0.52, 0.76, 0.93]
        : [-0.84, -0.58, 0, 0.58, 0.84];

      for (const frac of edgeFracs) {
        const powers = getSafetyPowers(dist, frac, isAggressiveSnooker);
        for (const pwr of powers) {
          evalCandidate({
            aimAngle: baseAng + frac * maxEdgeAngle,
            power: pwr,
            spinX: 0,
            spinY: frac === 0 ? -0.35 : Math.abs(frac) <= 0.55 ? -0.18 : 0.10,
            elevationDeg: 0,
          });
        }
      }
    }

    // C. Cushion-first escape & snooker-safe kick solver when snookered or no legal hit found
    if (scored.length === 0 || reachable.length === 0) {
      evalCushionKicks(sortedTargets.slice(0, 4).map((x) => x.t), isAggressiveSnooker);

      if (scored.length === 0 && sortedTargets.length > 0) {
        const t = sortedTargets[0].t;
        const baseAng = Math.atan2(t.z - cue.z, t.x - cue.x);
        for (const side of [-1, 1]) {
          for (const offset of [0.14, 0.24, 0.34]) {
            evalCandidate({
              aimAngle: baseAng + side * offset,
              power: 0.44,
              spinX: -side * 0.78,
              spinY: 0.1,
              elevationDeg: 42,
            });
          }
        }
      }
    }
  }

  // Pass 1 exact 480Hz verification for a TRUE full snooker (Mark Selby)
  if (isAggressiveSnooker && frame.shotCount > 0) {
    const pass1Snooker = verifyExactSnooker(12);
    if (pass1Snooker) {
      lastBotIntent = 'Snooker laid!';
      return applySelbyExecutionAccuracy(pass1Snooker, true);
    }

    // Pass 2: Always search harder if no full snooker was verified yet (unless a non-hunt already found zero-pot)
    const hasNoPotSafety = scored.some((e) => !e.isPot && e.easyInfo.potCount === 0);
    if (snookerHunt || !hasNoPotSafety) {
      // 2a. Fine local angle/power tuning around top 4 lowest-pot / near-snooker seeds
      const seeds = [...scored]
        .filter((e) => !e.isPot)
        .sort((a, b) => {
          if (a.isSnooker !== b.isSnooker) return a.isSnooker ? -1 : 1;
          if (a.easyInfo.potCount !== b.easyInfo.potCount) return a.easyInfo.potCount - b.easyInfo.potCount;
          if (a.easyInfo.easyPotCount !== b.easyInfo.easyPotCount) {
            return a.easyInfo.easyPotCount - b.easyInfo.easyPotCount;
          }
          return b.score - a.score;
        })
        .slice(0, 4);

      for (const seed of seeds) {
        for (const dAng of [-0.024, -0.012, 0, 0.012, 0.024]) {
          for (const dPwr of [-0.04, -0.02, 0, 0.02, 0.04]) {
            if (dAng === 0 && dPwr === 0) continue;
            evalCandidate({
              ...seed.shot,
              aimAngle: seed.shot.aimAngle + dAng,
              power: Math.max(0.05, Math.min(0.76, seed.shot.power + dPwr)),
            });
          }
        }
      }

      // 2b. Running/check side English + deep stun/follow variations to tuck behind colours or clusters
      for (const seed of seeds) {
        const variants: Array<{ spinX: number; spinY: number }> = [
          { spinX: -0.62, spinY: 0.12 },
          { spinX: 0.62, spinY: 0.12 },
          { spinX: 0, spinY: -0.68 },
          { spinX: 0, spinY: 0.58 },
        ];
        for (const v of variants) {
          for (const dPwr of [-0.025, 0, 0.025]) {
            evalCandidate({
              ...seed.shot,
              spinX: v.spinX,
              spinY: v.spinY,
              power: Math.max(0.05, Math.min(0.76, seed.shot.power + dPwr)),
            });
          }
        }
      }

      // 2c. If still no snooker AND no zero-pot safety, sweep remaining reachable legal balls (up to all 15 reds)
      if (!scored.some((e) => !e.isPot && (e.isSnooker || e.easyInfo.potCount === 0))) {
        const extraTargets = clearTargets.filter((item) => !reachableIds.has(item.t.id));
        for (const { t, dist } of extraTargets) {
          const baseAng = Math.atan2(t.z - cue.z, t.x - cue.x);
          const maxEdgeAngle = Math.asin(Math.min(0.97, (BALL_DIAMETER * 0.94) / Math.max(BALL_DIAMETER, dist)));
          for (const frac of [-0.92, -0.68, 0, 0.68, 0.92]) {
            const powers = getSafetyPowers(dist, frac, false);
            for (const pwr of powers) {
              evalCandidate({
                aimAngle: baseAng + frac * maxEdgeAngle,
                power: pwr,
                spinX: 0,
                spinY: frac === 0 ? -0.35 : 0.10,
                elevationDeg: 0,
              });
            }
          }
        }
      }

      // 2d. One-cushion safety/snooker kicks when direct hits still haven't produced a full snooker or zero-pot leave
      if (!scored.some((e) => !e.isPot && (e.isSnooker || e.easyInfo.potCount === 0))) {
        evalCushionKicks(sortedTargets.slice(0, 4).map((x) => x.t), true);
      }

      const pass2Snooker = verifyExactSnooker(16);
      if (pass2Snooker) {
        lastBotIntent = 'Snooker laid!';
        return applySelbyExecutionAccuracy(pass2Snooker, true);
      }
    }
  } else if (!isAggressiveSnooker && frame.shotCount > 0) {
    // Quick refinement for regular bots if Pass 1 left an easy shot on any legal ball
    const hasTightSafety = scored.some((e) => !e.isPot && !e.easyInfo.hasEasyMidTable);
    if (!hasTightSafety) {
      const seeds = [...scored]
        .filter((e) => !e.isPot)
        .sort((a, b) => a.easyInfo.severity - b.easyInfo.severity)
        .slice(0, 2);
      for (const seed of seeds) {
        for (const dAng of [-0.018, 0, 0.018]) {
          for (const dPwr of [-0.03, 0, 0.03]) {
            if (dAng === 0 && dPwr === 0) continue;
            evalCandidate({
              ...seed.shot,
              aimAngle: seed.shot.aimAngle + dAng,
              power: Math.max(0.05, Math.min(0.72, seed.shot.power + dPwr)),
            });
          }
        }
      }
    }
  }

  // Fallback: Tough safety verified on exact 480Hz settled positions of ALL balls (zero-pot first, then zero-easy!)
  if (isAggressiveSnooker) {
    lastBotIntent = 'Playing tight safety';
  }

  scored.sort((a, b) => {
    if (a.isSnooker !== b.isSnooker) return a.isSnooker ? -1 : 1;
    const aNoPots = a.easyInfo.potCount === 0;
    const bNoPots = b.easyInfo.potCount === 0;
    if (aNoPots !== bNoPots) return aNoPots ? -1 : 1;
    if (a.easyInfo.hasEasyMidTable !== b.easyInfo.hasEasyMidTable) {
      return a.easyInfo.hasEasyMidTable ? 1 : -1;
    }
    if (a.easyInfo.easyPotCount !== b.easyInfo.easyPotCount) {
      return a.easyInfo.easyPotCount - b.easyInfo.easyPotCount;
    }
    if (a.easyInfo.potCount !== b.easyInfo.potCount) {
      return a.easyInfo.potCount - b.easyInfo.potCount;
    }
    if (Math.abs(a.easyInfo.maxPotAlign - b.easyInfo.maxPotAlign) > 0.05) {
      return a.easyInfo.maxPotAlign - b.easyInfo.maxPotAlign;
    }
    if (Math.abs(a.easyInfo.minPotDist - b.easyInfo.minPotDist) > 0.20) {
      return b.easyInfo.minPotDist - a.easyInfo.minPotDist;
    }
    return b.score - a.score;
  });

  let bestExactNoPots: { shot: ShotInput; score: number } | null = null;
  let bestExactTight: { shot: ShotInput; potCount: number; maxAlign: number; minDist: number; score: number } | null = null;
  let bestExactAny: {
    shot: ShotInput;
    easyPotCount: number;
    potCount: number;
    severity: number;
    score: number;
  } | null = null;
  let bestUnsettledFallback: { shot: ShotInput; score: number } | null = null;

  const verifyLimit = isAggressiveSnooker ? 22 : 6;
  const bucketSeen = new Set<string>();
  const diverseQueue: typeof scored = [];
  const overflowQueue: typeof scored = [];
  for (const item of scored) {
    const k = shotKey(item.shot);
    if (verifiedChecked.has(k) && !item.isPot) continue;
    const bucket = `${Math.round(item.shot.aimAngle / 0.045)}:${Math.round(item.shot.power / 0.06)}`;
    if (!bucketSeen.has(bucket)) {
      bucketSeen.add(bucket);
      diverseQueue.push(item);
    } else {
      overflowQueue.push(item);
    }
  }
  const verifyQueue = diverseQueue.concat(overflowQueue);

  let exactChecks = 0;
  let exactNoPotHits = 0;
  for (const item of verifyQueue) {
    const k = shotKey(item.shot);
    if (verifiedChecked.has(k) && !item.isPot) continue;
    exactChecks++;

    const exact = runQuickRollout(frame.balls, item.shot, legalColors, null, PHYSICS_DT, 15.0, true);
    if (
      !exact.legalFirstHit ||
      exact.cuePotted ||
      exact.summary.potted.some((c) => !legalColors.includes(c)) ||
      ((snookerHunt || isAggressiveSnooker) && exact.targetPotted)
    ) {
      if (exactChecks >= verifyLimit) break;
      continue;
    }

    if (item.isPot && !snookerHunt && !isAggressiveSnooker) {
      if (!bestExactNoPots || item.score > bestExactNoPots.score) {
        bestExactNoPots = { shot: item.shot, score: item.score };
      }
      if (exactChecks >= verifyLimit) break;
      continue;
    }

    const exactCue = exact.balls.find((b) => b.color === 'cue');
    if (!exactCue || exactCue.potted) {
      if (exactChecks >= verifyLimit) break;
      continue;
    }

    const exactOppLegal = getOpponentLegalColors(frame, exact.balls);
    const exactLeave = scoreLeave(exact.balls, exactCue, exactOppLegal);

    if (!exact.settled) {
      if (!bestUnsettledFallback || exactLeave.score > bestUnsettledFallback.score) {
        bestUnsettledFallback = { shot: item.shot, score: exactLeave.score };
      }
      if (exactChecks >= verifyLimit) break;
      continue;
    }

    // If a true full snooker across ALL legal object balls turns up on exact settled physics, take it!
    if (exactLeave.isSnooker) {
      if (isAggressiveSnooker) {
        lastBotIntent = 'Snooker laid!';
        return applySelbyExecutionAccuracy(item.shot, true);
      }
      return item.shot;
    }

    if (exactLeave.easyInfo.potCount === 0) {
      exactNoPotHits++;
      if (!bestExactNoPots || exactLeave.score > bestExactNoPots.score) {
        bestExactNoPots = { shot: item.shot, score: exactLeave.score };
      }
      if (exactNoPotHits >= 4) break;
    } else if (!exactLeave.easyInfo.hasEasyMidTable) {
      if (
        !bestExactTight ||
        exactLeave.easyInfo.potCount < bestExactTight.potCount ||
        (exactLeave.easyInfo.potCount === bestExactTight.potCount &&
          (exactLeave.easyInfo.maxPotAlign < bestExactTight.maxAlign - 0.04 ||
            (Math.abs(exactLeave.easyInfo.maxPotAlign - bestExactTight.maxAlign) <= 0.04 &&
              exactLeave.score > bestExactTight.score)))
      ) {
        bestExactTight = {
          shot: item.shot,
          potCount: exactLeave.easyInfo.potCount,
          maxAlign: exactLeave.easyInfo.maxPotAlign,
          minDist: exactLeave.easyInfo.minPotDist,
          score: exactLeave.score,
        };
      }
    }
    if (
      !bestExactAny ||
      exactLeave.easyInfo.easyPotCount < bestExactAny.easyPotCount ||
      (exactLeave.easyInfo.easyPotCount === bestExactAny.easyPotCount &&
        (exactLeave.easyInfo.potCount < bestExactAny.potCount ||
          (exactLeave.easyInfo.potCount === bestExactAny.potCount &&
            (exactLeave.easyInfo.severity < bestExactAny.severity - 10 ||
              (Math.abs(exactLeave.easyInfo.severity - bestExactAny.severity) <= 10 &&
                exactLeave.score > bestExactAny.score)))))
    ) {
      bestExactAny = {
        shot: item.shot,
        easyPotCount: exactLeave.easyInfo.easyPotCount,
        potCount: exactLeave.easyInfo.potCount,
        severity: exactLeave.easyInfo.severity,
        score: exactLeave.score,
      };
    }

    if (exactChecks >= verifyLimit) break;
  }

  if (bestExactNoPots) {
    if (isAggressiveSnooker) lastBotIntent = 'Lockdown safety (no pot)';
    return applySelbyExecutionAccuracy(bestExactNoPots.shot, isAggressiveSnooker);
  }
  if (bestExactTight) {
    return applySelbyExecutionAccuracy(bestExactTight.shot, isAggressiveSnooker);
  }
  if (bestExactAny) {
    return applySelbyExecutionAccuracy(bestExactAny.shot, isAggressiveSnooker);
  }
  if (bestUnsettledFallback) {
    return applySelbyExecutionAccuracy(bestUnsettledFallback.shot, isAggressiveSnooker);
  }

  // Last-resort legal contact attempt
  const fallback = targets
    .map((t) => ({ t, d: Math.hypot(t.x - cue.x, t.z - cue.z) }))
    .sort((a, b) => a.d - b.d)[0];
  return {
    aimAngle: Math.atan2(fallback.t.z - cue.z, fallback.t.x - cue.x),
    power: rollDistToPower(fallback.d + 0.8),
    spinX: 0,
    spinY: 0,
    elevationDeg: 0,
  };
}

/**
 * Main Bot AI dispatcher:
 * - EASY:   Former PRO bot (simple potting, small spread, averages ~5–15 break)
 * - MEDIUM: Break-builder targeting ~30–50 average break
 * - HARD:   Deep physics-verified tournament pro targeting ~60+ average break
 * - RONNIE: "The Rocket" — pots virtually EVERY pottable ball (including thin cuts & plants!)
 * - SELBY:  "The Jester" — lethal break-builder + ultimate safety & snooker trapper
 */
// Triangular zero-centered noise (clusters realistically around true aim with occasional wider misses)
function triRandom(): number {
  return (Math.random() + Math.random()) * 0.5 - 0.5;
}

let lastBotIntent = '';

export function getLastBotShotIntent(): string {
  return lastBotIntent;
}

const HALF_TABLE_DIST = TABLE_LENGTH * 0.5;
const THREE_QUARTER_TABLE_DIST = TABLE_LENGTH * 0.75;
const SELBY_LONG_STRAIGHT_COS = Math.cos((30 * Math.PI) / 180);

function getProPotSuccessRate(difficulty: BotDifficulty, shotDist: number): number | null {
  if (difficulty === 'RONNIE') {
    if (shotDist < HALF_TABLE_DIST) return 1.0;
    if (shotDist <= THREE_QUARTER_TABLE_DIST) return 0.95;
    return 0.90;
  }
  if (difficulty === 'SELBY') {
    if (shotDist < HALF_TABLE_DIST) return 1.0;
    if (shotDist <= THREE_QUARTER_TABLE_DIST) return 0.90;
    return 0.85;
  }
  return null;
}

/**
 * Produces a realistic jaw-grazing legal miss (hits the intended legal ball, pots nothing,
 * does not scratch) when Ronnie or Mark Selby rolls outside their exact pot success rate.
 */
function buildGuaranteedMissShot(
  balls: BallState[],
  verifiedShot: ShotInput,
  legalColors: BallColorName[],
  targetId: string | null,
  shotDist: number
): ShotInput {
  const firstSign = Math.random() < 0.5 ? 1 : -1;
  const maxSimSec = Math.min(4.2, Math.max(1.8, 1.3 + shotDist * 0.75));
  const magnitudes = [0.012, 0.018, 0.025, 0.034, 0.045];

  for (const mag of magnitudes) {
    for (const dir of [firstSign, -firstSign]) {
      const cand: ShotInput = {
        ...verifiedShot,
        aimAngle: verifiedShot.aimAngle + dir * mag,
      };
      const exact = runQuickRollout(balls, cand, legalColors, targetId, PHYSICS_DT, maxSimSec, true);
      if (
        exact.legalFirstHit &&
        !exact.targetPotted &&
        !exact.cuePotted &&
        exact.summary.potted.length === 0
      ) {
        return cand;
      }
    }
  }

  return {
    ...verifiedShot,
    aimAngle: verifiedShot.aimAngle + firstSign * 0.024,
  };
}

function getShotAimNoiseRad(difficulty: BotDifficulty, shotDist: number, alignment: number): number {
  const longNorm = Math.max(0, (shotDist - 0.72) / 2.2); // 0 on short tap-ins, ~0.48 mid, ~1.05+ full table
  const longCurve = longNorm * longNorm * 0.95 + longNorm * 0.45;
  const cutMult = 1 + Math.max(0, 1 - alignment) * 0.78;

  switch (difficulty) {
    case 'RONNIE':
      // "The Rocket": lethal short/mid (~99% short, ~95% mid), strong long potting (~80-86%)
      return (0.00010 + longCurve * 0.0024) * cutMult;
    case 'SELBY':
      // "The Jester": ruthless match-play accuracy & granite composure
      return (0.00018 + longCurve * 0.0031) * cutMult;
    case 'HARD':
      // Seasoned Crucible tour pro
      return (0.00038 + longCurve * 0.0042) * cutMult;
    case 'MEDIUM':
      return (0.0022 + longCurve * 0.0095) * cutMult;
    case 'EASY':
    default:
      return (0.0048 + longCurve * 0.0145) * cutMult;
  }
}

/**
 * Textbook pro snooker break-off shot (Ronnie / Hendry / Selby / Ding):
 * Strikes the matching outer corner red of the triangle at controlled pace with slight
 * side spin so the pack stays mostly compact while the cue ball sweeps back tight to baulk.
 */
function chooseProBreakOffShot(
  frame: FrameState,
  cue: BallState,
  legalColors: BallColorName[],
  difficulty: BotDifficulty
): ShotInput {
  const outerReds = frame.balls
    .filter((b) => !b.potted && b.color === 'red')
    .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
    .slice(0, 2);

  if (outerReds.length === 0) {
    return chooseSelbySafetyShot(frame, cue, legalColors, true);
  }

  // Prefer the outer pack red on the same side of the table as the cue ball (authentic break-off line!)
  const sideSign = cue.z < 0 ? -1 : 1;
  const preferredRed =
    outerReds.find((r) => (r.z < 0 ? -1 : 1) === sideSign) ?? outerReds[0];

  const dt = PHYSICS_DT * 4;
  const baseDist = Math.hypot(preferredRed.x - cue.x, preferredRed.z - cue.z);
  const baseAng = Math.atan2(preferredRed.z - cue.z, preferredRed.x - cue.x);
  const edgeSign = preferredRed.z < 0 ? -1 : 1;

  const fracs = [0.54, 0.60, 0.66, 0.72, 0.78];
  const powers = [0.60, 0.66, 0.72];
  const scored: Array<{ shot: ShotInput; score: number }> = [];

  for (const frac of fracs) {
    const aim = baseAng + edgeSign * Math.asin(Math.min(0.95, (BALL_DIAMETER * frac) / Math.max(BALL_DIAMETER, baseDist)));
    for (const pwr of powers) {
      const shot: ShotInput = {
        aimAngle: aim,
        power: pwr,
        spinX: edgeSign * 0.25,
        spinY: -0.10,
        elevationDeg: 0,
      };
      const r = runQuickRollout(frame.balls, shot, legalColors, null, dt, 4.4, true);
      if (!r.legalFirstHit || r.cuePotted || r.summary.potted.length > 0) continue;

      const postCue = r.balls.find((b) => b.color === 'cue');
      if (!postCue || postCue.potted) continue;

      const oppPots = findDirectPotCandidates(r.balls, postCue, ['red'], 0.24, 0.002, false);
      let movedReds = 0;
      for (let i = 0; i < frame.balls.length; i++) {
        const orig = frame.balls[i];
        const after = r.balls[i];
        if (orig.color === 'red' && Math.hypot(after.x - orig.x, after.z - orig.z) > 0.08) {
          movedReds++;
        }
      }

      let score = 0;
      const distBaulkCorner = Math.hypot(postCue.x + TABLE_HALF_LEN, Math.abs(postCue.z) - TABLE_HALF_WID);
      if (postCue.x < BAULK_X) {
        score += 240 + (BAULK_X - postCue.x) * 200;
        if (postCue.x < -TABLE_HALF_LEN + 0.24 && distBaulkCorner > 0.28) score += 140;
      } else {
        score -= (postCue.x - BAULK_X) * 140;
      }
      if (distBaulkCorner < 0.26) {
        score -= 420;
      }

      if (oppPots.length === 0) {
        score += 260;
      } else {
        score -= 180 + oppPots[0].score * 90;
      }

      if (movedReds <= 5) score += 70;
      else score -= (movedReds - 5) * 28;

      scored.push({ shot, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  let bestShot: ShotInput | null = null;
  let bestExactScore = -Infinity;
  for (const cand of scored.slice(0, 6)) {
    const exact = runQuickRollout(frame.balls, cand.shot, legalColors, null, PHYSICS_DT, 4.6, true);
    if (!exact.legalFirstHit || exact.cuePotted || exact.summary.potted.length > 0) continue;
    const pc = exact.balls.find((b) => b.color === 'cue');
    if (!pc || pc.potted) continue;
    const distCorner = Math.hypot(pc.x + TABLE_HALF_LEN, Math.abs(pc.z) - TABLE_HALF_WID);
    const cornerPenalty = distCorner < 0.28 ? -600 : 0;
    const exactBaulkScore =
      (pc.x < BAULK_X ? 500 + (BAULK_X - pc.x) * 220 : -(pc.x - BAULK_X) * 160) + cornerPenalty;
    if (exactBaulkScore > bestExactScore) {
      bestExactScore = exactBaulkScore;
      bestShot = cand.shot;
    }
  }

  if (bestShot) {
    const aimVar = difficulty === 'EASY' ? 0.005 : difficulty === 'MEDIUM' ? 0.0025 : 0.0008;
    const pwrVar = difficulty === 'EASY' ? 0.022 : difficulty === 'MEDIUM' ? 0.014 : 0.006;
    return {
      ...bestShot,
      aimAngle: bestShot.aimAngle + triRandom() * aimVar,
      power: Math.max(0.54, Math.min(0.76, bestShot.power + triRandom() * pwrVar)),
    };
  }

  return chooseSelbySafetyShot(frame, cue, legalColors, true);
}

export function chooseBotShot(frame: FrameState, difficulty: BotDifficulty): ShotInput {
  const cue = frame.balls.find((b) => b.color === 'cue');
  if (!cue || cue.potted) {
    return { aimAngle: 0, power: 0.4, spinX: 0, spinY: 0, elevationDeg: 0 };
  }

  const legalColors = getLegalTargetColors(frame);
  const targets = frame.balls.filter((b) => !b.potted && legalColors.includes(b.color));
  if (targets.length === 0) {
    return { aimAngle: 0, power: 0.35, spinX: 0, spinY: 0, elevationDeg: 0 };
  }

  // --- Opening Break-Off Shot: ALL bots play an authentic pro break-off returning to baulk! ---
  if (frame.shotCount === 0) {
    lastBotIntent = 'Opening break-off from the D';
    return chooseProBreakOffShot(frame, cue, legalColors, difficulty);
  }

  // --- EASY BOT (simple potting, distance-scaled accuracy + sensible safety fallback) ---
  if (difficulty === 'EASY') {
    const cands = findDirectPotCandidates(
      frame.balls,
      cue,
      legalColors,
      0.24,
      0.004,
      frame.targetPhase === 'COLOR'
    );
    if (cands.length > 0) {
      const best = cands[0];
      const shotDist = best.cgDist + best.tpDist;
      const noise = getShotAimNoiseRad('EASY', shotDist, best.alignment);
      const colorWord = best.target.color.charAt(0).toUpperCase() + best.target.color.slice(1);
      lastBotIntent = `Potting ${colorWord}`;
      return {
        aimAngle: best.aimAngle + triRandom() * 2 * noise,
        power: Math.max(0.18, Math.min(0.75, best.basePower + triRandom() * 0.04)),
        spinX: 0,
        spinY: best.alignment > 0.92 ? -0.25 : 0,
        elevationDeg: 0,
      };
    }
    lastBotIntent = 'Playing safety';
    const safety = chooseSelbySafetyShot(frame, cue, legalColors, false);
    return {
      ...safety,
      aimAngle: safety.aimAngle + triRandom() * 0.010,
      power: Math.max(0.18, Math.min(0.68, safety.power + triRandom() * 0.03)),
    };
  }

  // --- Mark Selby: deliberate snooker-hunting when trailing ---
  if (difficulty === 'SELBY') {
    const ptsLeft = getPointsRemaining(frame);
    const myScore = frame.scores[frame.currentPlayer];
    const oppScore = frame.scores[frame.currentPlayer === 0 ? 1 : 0];
    const selbySnookersNeeded =
      oppScore - myScore > ptsLeft && ptsLeft > 0
        ? Math.ceil((oppScore - myScore - ptsLeft) / 4)
        : 0;
    if (selbySnookersNeeded >= 1) {
      return chooseSelbySafetyShot(frame, cue, legalColors, true, true);
    }
  }

  // --- Gather Potting Candidates ---
  const minAlign =
    difficulty === 'RONNIE'
      ? 0.14
      : difficulty === 'SELBY'
      ? 0.34
      : difficulty === 'HARD'
      ? 0.20
      : 0.26;
  const clearancePad = difficulty === 'RONNIE' ? 0.0010 : difficulty === 'HARD' ? 0.0018 : 0.0025;

  let candidates = findDirectPotCandidates(
    frame.balls,
    cue,
    legalColors,
    minAlign,
    clearancePad,
    frame.targetPhase === 'COLOR'
  );

  // Ronnie also checks 2-ball plants/combinations if no direct pot looks clean
  if (difficulty === 'RONNIE' && candidates.length === 0) {
    candidates = findPlantCandidates(frame.balls, cue, legalColors);
  }

  // Refuse reckless ultra-long thin cuts on safety-conscious bots (play smart safety instead!)
  // Mark Selby evaluates full-table shots so his exact >3/4-table 90% safety/snooker rule governs.
  const maxAllowedLongDist =
    difficulty === 'RONNIE' || difficulty === 'SELBY' ? 3.85 : difficulty === 'HARD' ? 2.95 : 2.65;
  candidates = candidates.filter((c) => {
    const d = c.cgDist + c.tpDist;
    if (d > maxAllowedLongDist) return false;
    if (difficulty !== 'SELBY' && d > 2.25 && c.alignment < (difficulty === 'RONNIE' ? 0.42 : 0.62)) {
      return false;
    }
    return true;
  });

  const maxCands =
    difficulty === 'RONNIE' ? 12 : difficulty === 'SELBY' ? 10 : difficulty === 'HARD' ? 8 : 6;

  // Ronnie / Ding Junhui economy plans: prioritize dead-weight roll, gentle stun, and short screw/follow
  // over smashing the cue ball around the whole table!
  const spinPowerPlans: Array<{ pMul: number; spinY: number; spinX?: number }> =
    difficulty === 'RONNIE'
      ? [
          { pMul: 0.64, spinY: 0.10, spinX: 0 },     // feather-light dead-weight roll
          { pMul: 0.74, spinY: 0.14, spinX: 0 },     // silky natural roll (minimal white travel!)
          { pMul: 0.80, spinY: -0.34, spinX: 0 },    // soft stun hold
          { pMul: 0.88, spinY: -0.68, spinX: 0 },    // controlled screw back
          { pMul: 0.94, spinY: -0.05, spinX: 0 },    // natural gentle stun-roll
          { pMul: 1.00, spinY: 0.28, spinX: 0 },     // smooth controlled follow
          { pMul: 1.08, spinY: 0.52, spinX: 0 },     // medium follow when needed
          { pMul: 0.90, spinY: 0.06, spinX: -0.42 }, // gentle left check/running side
          { pMul: 0.90, spinY: 0.06, spinX: 0.42 },  // gentle right check/running side
        ]
      : difficulty === 'MEDIUM'
      ? [
          { pMul: 0.82, spinY: -0.15 },
          { pMul: 0.92, spinY: 0.20 },
          { pMul: 1.02, spinY: 0.42 },
        ]
      : [
          { pMul: 0.74, spinY: -0.32 },
          { pMul: 0.86, spinY: -0.08 },
          { pMul: 0.96, spinY: 0.26 },
          { pMul: 1.06, spinY: 0.50 },
        ];

  const isRonnie = difficulty === 'RONNIE';
  const redsLeft = frame.balls.filter((b) => !b.potted && b.color === 'red').length;
  let bestChoice: {
    shot: ShotInput;
    posScore: number;
    potQuality: number;
    shotDist: number;
    targetColor: BallColorName;
    targetId: string | null;
  } | null = null;

  for (let idx = 0; idx < Math.min(candidates.length, maxCands); idx++) {
    const cand = candidates[idx];
    const shotDist = cand.cgDist + cand.tpDist;
    for (const plan of spinPowerPlans) {
      const power = Math.max(0.18, Math.min(0.76, cand.basePower * plan.pMul));
      const verified = verifyAndRefinePot(
        frame.balls,
        cand,
        legalColors,
        power,
        plan.spinY,
        true,
        plan.spinX ?? 0
      );
      if (!verified) continue;

      const r = verified.rollout;
      const cushionPenalty = r.scoringCushions === 0 ? 0 : 3.4;

      // Ronnie O'Sullivan / Ding Junhui economy-of-movement penalty:
      // Reward keeping cue-ball travel compact (~0.15–0.85m) and strongly penalize racing across the whole table!
      const travel = r.cueTravelAfterHit;
      let travelPenalty = 0;
      if (redsLeft > 0) {
        if (travel <= 0.75) {
          travelPenalty = -0.95; // bonus for tight, effortless control!
        } else if (travel <= 1.15) {
          travelPenalty = (travel - 0.75) * 2.1;
        } else if (travel <= 1.75) {
          travelPenalty = 0.84 + (travel - 1.15) * 4.4;
        } else {
          travelPenalty = 3.48 + (travel - 1.75) * 6.0;
        }
        // Penalize unnecessary 2+ cue-ball cushion races after contact
        if (r.cueCushionsAfterHit >= 2) {
          travelPenalty += 2.6 + (r.cueCushionsAfterHit - 2) * 1.8;
        } else if (r.cueCushionsAfterHit === 1 && travel > 1.25) {
          travelPenalty += 0.9;
        }
      } else if (travel > 1.65) {
        travelPenalty = (travel - 1.65) * 2.6;
      }

      const travelWeight = isRonnie ? 1.20 : difficulty === 'MEDIUM' ? 0.75 : 1.05;
      const posScore =
        evaluateNextShotPosition(
          frame,
          r.balls,
          cand.target.color,
          true,
          isRonnie
        ) +
        cand.score * (isRonnie ? 0.42 : 0.50) -
        cushionPenalty -
        travelPenalty * travelWeight;

      if (!bestChoice || posScore > bestChoice.posScore) {
        bestChoice = {
          shot: verified.shot,
          posScore,
          potQuality: cand.alignment,
          shotDist,
          targetColor: cand.target.color,
          targetId: cand.isPlant ? null : cand.target.id,
        };
      }
    }
    // Early exit once a crisp, low-travel Black/Pink loop is found
    if (bestChoice) {
      if (isRonnie && bestChoice.posScore >= 12.2 && idx >= 4) break;
      if (!isRonnie && bestChoice.posScore >= 5.4 && idx >= 2) break;
    }
  }

  // Ronnie fallback: check remaining pottable balls & plants across calm speeds (never wild smashes)
  if (!bestChoice && difficulty === 'RONNIE') {
    const allCands = candidates.concat(findPlantCandidates(frame.balls, cue, legalColors));
    for (const cand of allCands.slice(0, 18)) {
      const shotDist = cand.cgDist + cand.tpDist;
      for (const pwr of [0.30, 0.44, 0.58, 0.72]) {
        const verified = verifyAndRefinePot(frame.balls, cand, legalColors, pwr, 0, true);
        if (verified) {
          bestChoice = {
            shot: verified.shot,
            posScore: cand.score,
            potQuality: cand.alignment,
            shotDist,
            targetColor: cand.target.color,
            targetId: cand.isPlant ? null : cand.target.id,
          };
          break;
        }
      }
      if (bestChoice) break;
    }
  }

  // Mark Selby: beyond 3/4 table, play safety/snooker 90% of the time unless cut angle is below 30°
  if (
    bestChoice &&
    difficulty === 'SELBY' &&
    bestChoice.shotDist > THREE_QUARTER_TABLE_DIST &&
    bestChoice.potQuality <= SELBY_LONG_STRAIGHT_COS &&
    Math.random() < 0.90
  ) {
    lastBotIntent = 'Playing safety (long angled)';
    return chooseSelbySafetyShot(frame, cue, legalColors, true, true);
  }

  // Tactical safety refusal: Hard refuses low-percentage long pots with dead leaves!
  if (
    bestChoice &&
    difficulty === 'HARD' &&
    redsLeft > 2 &&
    bestChoice.shotDist > 1.85 &&
    bestChoice.posScore < -2.2
  ) {
    lastBotIntent = 'Choosing safety over risky pot';
    return chooseSelbySafetyShot(frame, cue, legalColors, false);
  }

  if (bestChoice) {
    const colorWord = bestChoice.targetColor.charAt(0).toUpperCase() + bestChoice.targetColor.slice(1);
    lastBotIntent =
      frame.currentBreak >= 15
        ? `Break ${frame.currentBreak} · ${colorWord}`
        : `Potting ${colorWord}`;

    const exactRate = getProPotSuccessRate(difficulty, bestChoice.shotDist);
    if (exactRate !== null) {
      if (Math.random() < exactRate) {
        return bestChoice.shot;
      }
      return buildGuaranteedMissShot(
        frame.balls,
        bestChoice.shot,
        legalColors,
        bestChoice.targetId,
        bestChoice.shotDist
      );
    }

    const aimNoise = getShotAimNoiseRad(difficulty, bestChoice.shotDist, bestChoice.potQuality);
    const powerNoise = difficulty === 'HARD' ? 0.008 : 0.024;

    return {
      ...bestChoice.shot,
      aimAngle: bestChoice.shot.aimAngle + triRandom() * 2 * aimNoise,
      power: Math.max(0.18, Math.min(0.80, bestChoice.shot.power + triRandom() * 2 * powerNoise)),
    };
  }

  // --- No clean pot available: Defensive / Snooker Shot ---
  lastBotIntent = difficulty === 'SELBY' ? 'Hunting a snooker' : 'Playing tactical safety';
  if (difficulty === 'SELBY') {
    return chooseSelbySafetyShot(frame, cue, legalColors, true, true);
  }
  return chooseSelbySafetyShot(frame, cue, legalColors, false);
}

/**
 * Computes the highest-probability legal shot angle deterministically (zero randomness)
 * so the player's camera aligns cleanly with a sensible shot at the start of every turn.
 */
export function getSuggestedAimAngle(frame: FrameState): number {
  const cue = frame.balls.find((b) => b.color === 'cue');
  if (!cue || cue.potted) return 0;

  if (frame.shotCount === 0) {
    const outerReds = frame.balls.filter((b) => b.color === 'red' && !b.potted);
    let chosenRed = outerReds.find((b) => b.id === 'red-15') || outerReds[0];
    let bestBreakScore = -Infinity;
    for (const r of outerReds) {
      const clear = isPathClear(frame.balls, cue.x, cue.z, r.x, r.z, new Set([cue.id, r.id]));
      const score = (clear ? 10 : 0) + Math.abs(r.z) * 2 - r.x * 0.1;
      if (score > bestBreakScore) {
        bestBreakScore = score;
        chosenRed = r;
      }
    }
    if (chosenRed) {
      return Math.atan2(chosenRed.z - cue.z, chosenRed.x - cue.x);
    }
    return 0;
  }

  const legalColors = getLegalTargetColors(frame);
  const cands = findDirectPotCandidates(
    frame.balls,
    cue,
    legalColors,
    0.22,
    0.004,
    frame.targetPhase === 'COLOR'
  );
  if (cands.length > 0) return cands[0].aimAngle;

  const targets = frame.balls.filter((b) => !b.potted && legalColors.includes(b.color));
  if (targets.length === 0) return 0;
  const chosen = targets
    .map((t) => ({
      t,
      d:
        Math.hypot(t.x - cue.x, t.z - cue.z) +
        (isPathClear(frame.balls, cue.x, cue.z, t.x, t.z, new Set([cue.id, t.id])) ? 0 : 10),
    }))
    .sort((a, b) => a.d - b.d)[0].t;
  return Math.atan2(chosen.z - cue.z, chosen.x - cue.x);
}
