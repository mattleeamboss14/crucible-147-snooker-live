import {
  BALL_DIAMETER,
  BALL_RADIUS,
  BAULK_X,
  D_RADIUS,
  PHYSICS_DT,
  POCKETS,
  TABLE_HALF_LEN,
  TABLE_HALF_WID,
} from './constants';
import { applyCueStrike, clampToD, cloneBalls, hasOverlap, stepPhysics } from './physics';
import { getLegalTargetColors, getPointsRemaining, isPlayerSnookered } from './rules';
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
  const legalColors = getLegalTargetColors(frame);
  const targets = frame.balls.filter((b) => !b.potted && legalColors.includes(b.color));

  let bestPos: { x: number; z: number } = clampToD(BAULK_X - 0.14, -0.09);
  let bestScore = -Infinity;

  const candidates: Array<{ x: number; z: number }> = [];
  for (let gx = 0; gx <= 4; gx++) {
    const x = BAULK_X - (gx / 4) * (D_RADIUS - 0.03);
    for (let gz = -4; gz <= 4; gz++) {
      const z = (gz / 4) * (D_RADIUS - 0.03);
      candidates.push(clampToD(x, z));
    }
  }

  for (const c of candidates) {
    if (hasOverlap(frame.balls, c.x, c.z, ignoreId)) continue;
    let score = -Math.abs(c.z) * 0.2;
    for (const t of targets) {
      for (const p of POCKETS) {
        const tpx = p.x - t.x;
        const tpz = p.z - t.z;
        const tpd = Math.hypot(tpx, tpz);
        if (tpd < 0.05) continue;
        const gx = t.x - (tpx / tpd) * BALL_DIAMETER;
        const gz = t.z - (tpz / tpd) * BALL_DIAMETER;
        const cgx = gx - c.x;
        const cgz = gz - c.z;
        const cgd = Math.hypot(cgx, cgz);
        if (cgd < 0.04) continue;
        const align = (cgx / cgd) * (tpx / tpd) + (cgz / cgd) * (tpz / tpd);
        if (align < 0.25) continue;
        const clearCue = isPathClear(frame.balls, c.x, c.z, gx, gz, new Set([ignoreId, t.id]));
        const clearObj = isPathClear(frame.balls, t.x, t.z, p.x, p.z, new Set([ignoreId, t.id]));
        if (clearCue && clearObj) {
          score = Math.max(score, align * 3 - (cgd + tpd) * 0.5);
        }
      }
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

  const buildResult = (cuePotted: boolean, targetPotted: boolean, legalFirstHit: boolean): RolloutResult => {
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
    };
  };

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
      return buildResult(summary.cuePotted, false, false);
    }
    if (summary.cuePotted) {
      return buildResult(true, false, false);
    }
    // Wait until cue ball settles into its true positional zone (or 1.4s standard / 2.6s for Ronnie!)
    if (targetRef && targetRef.potted) {
      stepsSinceTargetPot++;
      const cueRef = simBalls.find((b) => b.color === 'cue');
      const cueSpd = cueRef && !cueRef.potted ? Math.hypot(cueRef.vx, cueRef.vz) : 0;
      if (stepsSinceTargetPot > Math.round(1.1 / dt) && cueSpd < 0.08) break;
      if (stepsSinceTargetPot > Math.round(2.6 / dt)) break;
    }
    if (!moving) break;
  }

  const targetPotted = Boolean(
    targetRef
      ? targetRef.potted && legalColors.includes(targetRef.color)
      : summary.potted.some((c) => legalColors.includes(c))
  );
  const legalFirstHit = summary.firstHitColor !== null && legalColors.includes(summary.firstHitColor);

  return buildResult(summary.cuePotted, targetPotted, legalFirstHit);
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
  legalColors: BallColorName[]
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

      if (!isPathClear(balls, second.x, second.z, pocket.x, pocket.z, new Set([cue.id, second.id]), 0.001)) {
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
        if (!isPathClear(balls, cue.x, cue.z, g1x, g1z, ignore, 0.001)) continue;
        if (!isPathClear(balls, first.x, first.z, g2x, g2z, ignore, 0.001)) continue;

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
    // 1. Reward landing with an ideal controlled natural angle (avoid trapped dead-straight shots)
    if (best.alignment >= 0.72 && best.alignment <= 0.96) {
      bonus += 1.35;
    } else if (best.alignment > 0.992 && redsLeft > 1) {
      bonus -= 0.45; // dead straight limits next-ball angle choices
    }

    // 2. Reward short-to-medium crisp cue-ball distance to the next ball (pinpoint pace control!)
    if (best.cgDist <= 0.75) {
      bonus += 1.25;
    } else if (best.cgDist <= 1.25) {
      bonus += 0.55;
    } else if (best.cgDist > 2.0) {
      bonus -= 0.85;
    }

    // 3. Reward multiple open backup pots so Ronnie ALWAYS has a continuation!
    const backupCount = Math.min(3, Math.max(0, nextCands.length - 1));
    bonus += backupCount * 0.60;

    // 4. Strong preference for Black (7) & Pink (6) high-scoring century loops when reds remain!
    if (nextPreferValue) {
      if (best.target.color === 'black') bonus += 2.6;
      else if (best.target.color === 'pink') bonus += 2.0;
      else if (best.target.color === 'blue') bonus += 1.1;
      if (cue.x > 0.62) bonus += 0.9; // stay in the scoring end!
    } else if (redsLeft > 0 && frame.targetPhase === 'COLOR') {
      // Returning from colour onto a red: stay close to the heart of the reds!
      if (cue.x > 0.45) bonus += 0.75;
    }

    // 5. Reward gently keeping the break flowing on Black/Pink
    if (pottedColor === 'black' && frame.targetPhase === 'COLOR') {
      bonus += 1.4;
    } else if (pottedColor === 'pink' && frame.targetPhase === 'COLOR') {
      bonus += 0.85;
    }
  } else {
    if (nextPreferValue && (best.target.color === 'black' || best.target.color === 'pink')) {
      bonus += 1.8;
    }
    if (pottedColor === 'black' && frame.targetPhase === 'COLOR') {
      bonus += 0.9;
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

/**
 * Mark Selby-style ultimate defensive shot & snooker trap!
 * Simulates thin edges on legal balls, baulk returns, and cushion escapes when snookered.
 * Confirms winning safety on exact 480Hz physics so Selby never commits a sloppy safety foul!
 */
function chooseSelbySafetyShot(
  frame: FrameState,
  cue: BallState,
  legalColors: BallColorName[],
  isAggressiveSnooker: boolean
): ShotInput {
  const targets = frame.balls.filter((b) => !b.potted && legalColors.includes(b.color));
  if (targets.length === 0) {
    return { aimAngle: 0, power: 0.35, spinX: 0, spinY: 0, elevationDeg: 0 };
  }

  const dt = PHYSICS_DT * 4;
  const oppLegal: BallColorName[] = frame.respottedBlackMode
    ? ['black']
    : frame.balls.some((b) => !b.potted && b.color === 'red')
    ? ['red']
    : legalColors;

  const scored: Array<{ shot: ShotInput; score: number }> = [];

  const evalCandidate = (shot: ShotInput, labelBonus = 0) => {
    const r = runQuickRollout(frame.balls, shot, legalColors, null, dt, 3.6, true);
    if (!r.legalFirstHit || r.cuePotted) return;
    if (r.summary.potted.some((c) => !legalColors.includes(c))) return;
    if (r.targetPotted) {
      if (r.scoringCushions <= 1) {
        scored.push({ shot, score: 180 + labelBonus });
      }
      return;
    }

    const postCue = r.balls.find((b) => b.color === 'cue');
    if (!postCue || postCue.potted) return;

    const postFrame: FrameState = {
      ...frame,
      balls: r.balls,
      targetPhase: frame.balls.some((b) => !b.potted && b.color === 'red') ? 'RED' : frame.targetPhase,
      freeBallActive: false,
    };

    const snookeredOpp = isPlayerSnookered(postFrame);
    let score = labelBonus;

    // 1. MASSIVE reward for leaving the opponent genuinely SNOOKERED!
    if (snookeredOpp) {
      score += 650;
    }

    // 2. Heavily penalize leaving ANY pottable ball for the opponent
    const oppPots = findDirectPotCandidates(r.balls, postCue, oppLegal, 0.20, 0.002, false);
    if (oppPots.length === 0) {
      score += 180;
    } else {
      score -= 140 + oppPots[0].score * 95;
    }

    // 3. Push opponent far from nearest legal ball
    const oppTargets = r.balls.filter((b) => !b.potted && oppLegal.includes(b.color));
    let minTargetDist = 4.0;
    for (const t of oppTargets) {
      const d = Math.hypot(t.x - postCue.x, t.z - postCue.z);
      if (d < minTargetDist) minTargetDist = d;
    }
    score += minTargetDist * 58;

    // 4. Classic Selby baulk-cushion tuck!
    if (postCue.x < BAULK_X) {
      score += 85;
      if (postCue.x < -TABLE_HALF_LEN + 0.30) score += 75;
    }

    // 5. Partial snooker / tough bridge bonus behind a colour
    for (const col of r.balls) {
      if (col.potted || col.color === 'cue' || oppLegal.includes(col.color)) continue;
      const dCol = Math.hypot(col.x - postCue.x, col.z - postCue.z);
      if (dCol < 0.32 && col.x > postCue.x - 0.02) {
        score += 48;
      }
    }

    scored.push({ shot, score });
  };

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
        for (const pwr of [0.52, 0.60, 0.68]) {
          evalCandidate({ aimAngle: aim, power: pwr, spinX: edgeSign * 0.25, spinY: 0, elevationDeg: 0 }, 10);
        }
      }
    }
  } else {
    // B. Direct thin-edge safety & deliberate snooker traps
    const sortedTargets = targets
      .map((t) => ({
        t,
        dist: Math.hypot(t.x - cue.x, t.z - cue.z),
        clear: isPathClear(frame.balls, cue.x, cue.z, t.x, t.z, new Set([cue.id, t.id]), 0.001),
      }))
      .sort((a, b) => (a.clear === b.clear ? a.dist - b.dist : a.clear ? -1 : 1));

    const reachable = sortedTargets.filter((x) => x.clear).slice(0, isAggressiveSnooker ? 5 : 3);
    for (const { t, dist } of reachable) {
      const baseAng = Math.atan2(t.z - cue.z, t.x - cue.x);
      const maxEdgeAngle = Math.asin(Math.min(0.96, (BALL_DIAMETER * 0.90) / Math.max(BALL_DIAMETER, dist)));
      const edgeFracs = isAggressiveSnooker
        ? [-0.90, -0.70, -0.45, 0, 0.45, 0.70, 0.90]
        : [-0.82, -0.52, 0.52, 0.82];
      const powers = isAggressiveSnooker ? [0.24, 0.36, 0.50, 0.62] : [0.28, 0.44, 0.58];

      for (const frac of edgeFracs) {
        for (const pwr of powers) {
          evalCandidate({
            aimAngle: baseAng + frac * maxEdgeAngle,
            power: pwr,
            spinX: 0,
            spinY: frac === 0 ? -0.35 : 0.15,
            elevationDeg: 0,
          });
        }
      }
    }

    // C. Cushion-first escape & snooker-safe kick solver when snookered
    if (scored.length === 0 || reachable.length === 0) {
      const railSamples: Array<{ x: number; z: number; nx: number; nz: number }> = [
        { x: 0, z: -TABLE_HALF_WID + BALL_RADIUS, nx: 0, nz: 1 },
        { x: 0, z: TABLE_HALF_WID - BALL_RADIUS, nx: 0, nz: -1 },
        { x: -TABLE_HALF_LEN + BALL_RADIUS, z: 0, nx: 1, nz: 0 },
        { x: TABLE_HALF_LEN - BALL_RADIUS, z: 0, nx: -1, nz: 0 },
      ];
      for (const t of sortedTargets.slice(0, 4).map((x) => x.t)) {
        for (const rail of railSamples) {
          const mx = rail.nx !== 0 ? 2 * rail.x - t.x : t.x;
          const mz = rail.nz !== 0 ? 2 * rail.z - t.z : t.z;
          const aim = Math.atan2(mz - cue.z, mx - cue.x);
          const kickDist = Math.hypot(mx - cue.x, mz - cue.z);
          const basePwr = Math.min(0.68, Math.max(0.28, 0.24 + kickDist * 0.11));
          for (const delta of [-0.03, 0, 0.03]) {
            evalCandidate({ aimAngle: aim + delta, power: basePwr, spinX: 0, spinY: 0, elevationDeg: 0 });
          }
        }
      }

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

  // Confirm top safety candidate on exact 480Hz physics (no sloppy accidental fouls!)
  scored.sort((a, b) => b.score - a.score);
  for (const item of scored.slice(0, 5)) {
    const exact = runQuickRollout(frame.balls, item.shot, legalColors, null, PHYSICS_DT, 3.8, true);
    if (
      exact.legalFirstHit &&
      !exact.cuePotted &&
      !exact.summary.potted.some((c) => !legalColors.includes(c))
    ) {
      return item.shot;
    }
  }

  // Last-resort legal contact attempt
  const fallback = targets
    .map((t) => ({ t, d: Math.hypot(t.x - cue.x, t.z - cue.z) }))
    .sort((a, b) => a.d - b.d)[0];
  return {
    aimAngle: Math.atan2(fallback.t.z - cue.z, fallback.t.x - cue.x),
    power: Math.min(0.46, Math.max(0.24, 0.22 + fallback.d * 0.09)),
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

function getShotAimNoiseRad(difficulty: BotDifficulty, shotDist: number, alignment: number): number {
  const longNorm = Math.max(0, (shotDist - 0.65) / 2.2); // 0 on short tap-ins, ~0.5 mid, ~1.1+ full table
  const longCurve = longNorm * longNorm * 1.15 + longNorm * 0.55;
  const cutMult = 1 + Math.max(0, 1 - alignment) * 0.95;

  switch (difficulty) {
    case 'RONNIE':
      // Deadly short & mid (~98% short, ~88% mid), realistically missable on 3m long cuts (~60-70%)
      return (0.00025 + longCurve * 0.0054) * cutMult;
    case 'SELBY':
      return (0.00045 + longCurve * 0.0066) * cutMult;
    case 'HARD':
      return (0.0009 + longCurve * 0.0085) * cutMult;
    case 'MEDIUM':
      return (0.0025 + longCurve * 0.0115) * cutMult;
    case 'EASY':
    default:
      return (0.0052 + longCurve * 0.0165) * cutMult;
  }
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

  // --- EASY BOT (simple potting, distance-scaled accuracy) ---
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
      return {
        aimAngle: best.aimAngle + triRandom() * 2 * noise,
        power: Math.max(0.18, Math.min(0.75, best.basePower + triRandom() * 0.04)),
        spinX: 0,
        spinY: best.alignment > 0.92 ? -0.25 : 0,
        elevationDeg: 0,
      };
    }
    const chosen = targets
      .map((t) => ({
        t,
        d:
          Math.hypot(t.x - cue.x, t.z - cue.z) +
          (isPathClear(frame.balls, cue.x, cue.z, t.x, t.z, new Set([cue.id, t.id])) ? 0 : 10),
      }))
      .sort((a, b) => a.d - b.d)[0].t;
    const dReal = Math.hypot(chosen.x - cue.x, chosen.z - cue.z);
    return {
      aimAngle: Math.atan2(chosen.z - cue.z, chosen.x - cue.x) + triRandom() * 0.012,
      power: Math.max(0.18, Math.min(0.44, 0.19 + dReal * 0.085 + triRandom() * 0.03)),
      spinX: 0,
      spinY: 0,
      elevationDeg: 0,
    };
  }

  // --- Mark Selby: textbook safety opening break & deliberate snooker-hunting when trailing ---
  if (difficulty === 'SELBY') {
    if (frame.shotCount === 0) {
      return chooseSelbySafetyShot(frame, cue, legalColors, true);
    }
    const ptsLeft = getPointsRemaining(frame);
    const myScore = frame.scores[frame.currentPlayer];
    const oppScore = frame.scores[frame.currentPlayer === 0 ? 1 : 0];
    const selbySnookersNeeded =
      oppScore - myScore > ptsLeft && ptsLeft > 0
        ? Math.ceil((oppScore - myScore - ptsLeft) / 4)
        : 0;
    if (selbySnookersNeeded >= 1) {
      return chooseSelbySafetyShot(frame, cue, legalColors, true);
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
  const maxAllowedLongDist =
    difficulty === 'RONNIE' ? 3.85 : difficulty === 'SELBY' ? 2.55 : difficulty === 'HARD' ? 2.95 : 2.65;
  candidates = candidates.filter((c) => {
    const d = c.cgDist + c.tpDist;
    if (d > maxAllowedLongDist) return false;
    if (d > 2.25 && c.alignment < (difficulty === 'RONNIE' ? 0.42 : 0.62)) return false;
    return true;
  });

  const maxCands =
    difficulty === 'RONNIE' ? 12 : difficulty === 'HARD' ? 8 : difficulty === 'SELBY' ? 7 : 6;

  // Ronnie / Ding Junhui economy plans: prioritize dead-weight roll, gentle stun, and soft follow/screw
  // over smashing the cue ball around the whole table!
  const spinPowerPlans: Array<{ pMul: number; spinY: number; spinX?: number }> =
    difficulty === 'RONNIE'
      ? [
          { pMul: 0.72, spinY: 0.14, spinX: 0 },     // silky dead-weight roll (minimal white travel!)
          { pMul: 0.82, spinY: -0.32, spinX: 0 },    // soft stun hold
          { pMul: 0.88, spinY: -0.68, spinX: 0 },    // controlled screw back
          { pMul: 0.94, spinY: -0.05, spinX: 0 },    // natural gentle stun-roll
          { pMul: 0.98, spinY: 0.30, spinX: 0 },     // smooth controlled follow
          { pMul: 1.06, spinY: 0.54, spinX: 0 },     // medium follow when needed
          { pMul: 0.92, spinY: 0.08, spinX: -0.45 }, // gentle left check/running side
          { pMul: 0.92, spinY: 0.08, spinX: 0.45 },  // gentle right check/running side
        ]
      : difficulty === 'MEDIUM'
      ? [
          { pMul: 0.82, spinY: -0.15 },
          { pMul: 0.92, spinY: 0.20 },
          { pMul: 1.02, spinY: 0.42 },
        ]
      : [
          { pMul: 0.78, spinY: -0.35 },
          { pMul: 0.90, spinY: -0.08 },
          { pMul: 0.98, spinY: 0.28 },
          { pMul: 1.06, spinY: 0.50 },
        ];

  const isRonnie = difficulty === 'RONNIE';
  const redsLeft = frame.balls.filter((b) => !b.potted && b.color === 'red').length;
  let bestChoice: {
    shot: ShotInput;
    posScore: number;
    potQuality: number;
    shotDist: number;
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
          travelPenalty = -0.9; // bonus for tight, effortless control!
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
        // Even on colors clearance, keep the white controlled
        travelPenalty = (travel - 1.65) * 2.6;
      }

      const travelWeight = isRonnie ? 1.15 : difficulty === 'MEDIUM' ? 0.75 : 1.0;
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
        };
      }
    }
    // Early exit once a crisp, low-travel Black/Pink loop is found
    if (bestChoice) {
      if (isRonnie && bestChoice.posScore >= 11.2 && idx >= 4) break;
      if (!isRonnie && bestChoice.posScore >= 4.8 && idx >= 2) break;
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
          };
          break;
        }
      }
      if (bestChoice) break;
    }
  }

  if (bestChoice) {
    const aimNoise = getShotAimNoiseRad(difficulty, bestChoice.shotDist, bestChoice.potQuality);
    const powerNoise =
      difficulty === 'RONNIE'
        ? 0.008
        : difficulty === 'SELBY'
        ? 0.010
        : difficulty === 'HARD'
        ? 0.014
        : 0.028;

    return {
      ...bestChoice.shot,
      aimAngle: bestChoice.shot.aimAngle + triRandom() * 2 * aimNoise,
      power: Math.max(0.18, Math.min(0.82, bestChoice.shot.power + triRandom() * 2 * powerNoise)),
    };
  }

  // --- No clean pot available: Defensive / Snooker Shot ---
  if (difficulty === 'SELBY') {
    return chooseSelbySafetyShot(frame, cue, legalColors, true);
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
