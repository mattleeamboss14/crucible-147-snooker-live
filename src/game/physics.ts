import {
  BALL_DIAMETER,
  BALL_FRICTION_THROW,
  BALL_RADIUS,
  BALL_RESTITUTION,
  BALL_VALUES,
  BAULK_X,
  CUSHION_RESTITUTION,
  CUSHION_SEGMENTS,
  D_RADIUS,
  GRAVITY,
  JAW_KNUCKLE_RADIUS,
  MAX_SHOT_SPEED,
  MAX_SPIN_RAD_S,
  MIN_SHOT_SPEED,
  MU_ROLL,
  MU_SLIDE,
  MU_SPIN_DECAY,
  PHYSICS_DT,
  POCKETS,
  POWER_CURVE_EXP,
  SIDE_SPIN_CUSHION_FACTOR,
  SLEEP_SPEED,
  SLEEP_SPIN,
  SPOTS,
  TABLE_HALF_LEN,
  TABLE_HALF_WID,
} from './constants';
import type { BallState, ShotInput, ShotPrediction, ShotSummary, TrajectoryPoint } from './types';

export function cloneBalls(balls: BallState[]): BallState[] {
  return balls.map((b) => ({ ...b }));
}

export function createInitialBalls(): BallState[] {
  const balls: BallState[] = [];

  // Cue ball starts inside the D
  balls.push({
    id: 'cue',
    color: 'cue',
    value: 0,
    x: BAULK_X - 0.14,
    y: 0,
    z: -0.09,
    vx: 0,
    vy: 0,
    vz: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    potted: false,
    pocketId: null,
  });

  // 6 Colours on official spots
  (['yellow', 'green', 'brown', 'blue', 'pink', 'black'] as const).forEach((color) => {
    balls.push({
      id: color,
      color,
      value: BALL_VALUES[color],
      x: SPOTS[color].x,
      y: 0,
      z: SPOTS[color].z,
      vx: 0,
      vy: 0,
      vz: 0,
      wx: 0,
      wy: 0,
      wz: 0,
      potted: false,
      pocketId: null,
    });
  });

  // 15 Reds triangle just behind Pink
  const gap = 0.0018;
  const rowDx = Math.sqrt(3) * (BALL_RADIUS + gap * 0.5);
  const startX = SPOTS.pink.x + BALL_DIAMETER + 0.005;
  let redIdx = 1;
  for (let row = 0; row < 5; row++) {
    const x = startX + row * rowDx;
    for (let col = 0; col <= row; col++) {
      const z = (col - row / 2) * (BALL_DIAMETER + gap);
      balls.push({
        id: `red-${redIdx++}`,
        color: 'red',
        value: 1,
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
      });
    }
  }

  return balls;
}

export function isInsideD(x: number, z: number): boolean {
  if (x > BAULK_X + 0.002) return false;
  const dx = x - BAULK_X;
  const dz = z;
  return dx * dx + dz * dz <= (D_RADIUS + 0.002) * (D_RADIUS + 0.002);
}

export function clampToD(x: number, z: number): { x: number; z: number } {
  const clampedX = Math.min(BAULK_X, Math.max(-TABLE_HALF_LEN + BALL_RADIUS + 0.015, x));
  const dx = clampedX - BAULK_X;
  const dz = z;
  const dist = Math.hypot(dx, dz);
  const maxR = D_RADIUS - 0.004;
  if (dist > maxR && dist > 1e-6) {
    return {
      x: BAULK_X + (dx / dist) * maxR,
      z: (dz / dist) * maxR,
    };
  }
  return { x: clampedX, z };
}

export function hasOverlap(balls: BallState[], x: number, z: number, ignoreId: string): boolean {
  const minDistSq = (BALL_DIAMETER + 0.002) * (BALL_DIAMETER + 0.002);
  for (const b of balls) {
    if (b.potted || b.id === ignoreId) continue;
    const dx = b.x - x;
    const dz = b.z - z;
    if (dx * dx + dz * dz < minDistSq) return true;
  }
  return false;
}

/**
 * Applies a cue strike to the cue ball with true spin (top/back/side English)
 * and cue elevation angle (0–82° for authentic swerve / massé curves).
 */
export function applyCueStrike(cue: BallState, shot: ShotInput): void {
  const power = Math.max(0.04, Math.min(1, shot.power));
  const elevRad = (Math.max(0, Math.min(82, shot.elevationDeg)) * Math.PI) / 180;
  const speed = MIN_SHOT_SPEED + Math.pow(power, POWER_CURVE_EXP) * (MAX_SHOT_SPEED - MIN_SHOT_SPEED);

  const dirX = Math.cos(shot.aimAngle);
  const dirZ = Math.sin(shot.aimAngle);

  // Smooth realistic human tip offset (prevents miscue-level 5,000 RPM explosions!)
  const cosE = Math.cos(elevRad);
  const sinE = Math.sin(elevRad);
  const horizFactor = 0.36 + 0.64 * cosE;
  const v0 = speed * horizFactor;

  cue.vx = dirX * v0;
  cue.vz = dirZ * v0;

  // Subtle hop only on very steep elevation with firm stroke
  if (shot.elevationDeg >= 48 && power >= 0.58 && shot.spinY > -0.25) {
    cue.vy = Math.min(0.38, sinE * power * 0.38);
  } else {
    cue.vy = 0;
  }

  // Base rolling angular speed tied to v0 (never unscaled speed!)
  const baseRoll = v0 / BALL_RADIUS;

  // Vertical tip offset (solid sphere w = 2.5 * (h/R) * (v0/R)):
  // +1 = strong authentic follow (~1.38x natural roll), 0 = center/stun, -1 = crisp pro screw (~-1.62x)
  const fwdSpinFactor = shot.spinY >= 0 ? 1.38 : 1.62;
  const fwdSpin = Math.max(-MAX_SPIN_RAD_S, Math.min(MAX_SPIN_RAD_S, shot.spinY * fwdSpinFactor * baseRoll * (0.58 + 0.42 * cosE)));

  // Horizontal side English for unmistakable running/check side off cushions
  const sideSpin = Math.max(-MAX_SPIN_RAD_S, Math.min(MAX_SPIN_RAD_S, shot.spinX * 1.45 * baseRoll));

  // Forward roll axis: moving along +X gives wz = -v/R, moving along +Z gives wx = +v/R
  cue.wx = dirZ * fwdSpin;
  cue.wz = -dirX * fwdSpin;

  // Side English (wy) for authentic running/check side off cushions
  cue.wy = sideSpin * (0.45 + 0.55 * cosE);

  // Swerve / Massé horizontal spin axis:
  // - Dead-zero on normal level/low shots (0–8°) so hard spin never causes unwanted banana curves!
  // - Smooth expressive curve when intentionally raising the cue (10°–82°).
  const sin8 = Math.sin((8 * Math.PI) / 180);
  const swerveBlend =
    shot.elevationDeg <= 8 ? 0 : Math.pow(Math.max(0, (sinE - sin8) / (1 - sin8)), 1.55);
  const swerveSpin = Math.max(-MAX_SPIN_RAD_S * 0.90, Math.min(MAX_SPIN_RAD_S * 0.90, sideSpin * swerveBlend * 0.82));
  cue.wx += dirX * swerveSpin;
  cue.wz += dirZ * swerveSpin;
}

export interface PhysicsCallbacks {
  onBallCollision?: (speed: number, a: BallState, b: BallState) => void;
  onCushionCollision?: (speed: number, b: BallState) => void;
  onPocket?: (b: BallState, pocketId: string) => void;
}

/**
 * Exact collision response between a moving ball and all 6 straight cushion rails
 * plus the 12 rounded pocket jaw knuckles. Prevents sticking and produces true snooker rebounds.
 */
function resolveCushionCollisions(
  b: BallState,
  summary?: ShotSummary,
  callbacks?: PhysicsCallbacks
): void {
  let collided = false;
  let maxImpact = 0;

  for (const seg of CUSHION_SEGMENTS) {
    const sx = seg.x2 - seg.x1;
    const sz = seg.z2 - seg.z1;
    const segLenSq = sx * sx + sz * sz;
    if (segLenSq < 1e-8) continue;

    // Projection along the straight rail segment
    const proj = ((b.x - seg.x1) * sx + (b.z - seg.z1) * sz) / segLenSq;

    if (proj >= 0 && proj <= 1) {
      // Interior straight cushion face collision
      const signedDist = (b.x - seg.x1) * seg.nx + (b.z - seg.z1) * seg.nz;
      if (signedDist < BALL_RADIUS && signedDist > -0.05) {
        // Push cleanly out onto playing surface
        const pen = BALL_RADIUS - signedDist;
        b.x += seg.nx * pen;
        b.z += seg.nz * pen;

        const vn = b.vx * seg.nx + b.vz * seg.nz;
        if (vn < 0) {
          const impact = -vn;
          const preSpeed = Math.hypot(b.vx, b.vz);
          maxImpact = Math.max(maxImpact, impact);
          // Tangent unit vector along rail face
          const tx = -seg.nz;
          const tz = seg.nx;
          const vt = b.vx * tx + b.vz * tz;

          // Reflect normal velocity with smooth snooker rubber restitution
          const newVn = impact * CUSHION_RESTITUTION;

          // Authentic side-spin running/check angle shift (never launches faster than arriving!)
          const maxSpinDelta = Math.max(0.12, preSpeed * 0.48);
          const rawSpinDelta =
            Math.min(1, impact / 0.65) * b.wy * BALL_RADIUS * SIDE_SPIN_CUSHION_FACTOR;
          const spinEffect = Math.max(-maxSpinDelta, Math.min(maxSpinDelta, rawSpinDelta));
          const newVt = vt * 0.90 - spinEffect;

          let outVx = seg.nx * newVn + tx * newVt;
          let outVz = seg.nz * newVn + tz * newVt;

          // Strict energy-dissipation guarantee: cushion bounces ALWAYS lose speed smoothly
          const postSpeed = Math.hypot(outVx, outVz);
          const maxPostSpeed = preSpeed * 0.90;
          if (postSpeed > maxPostSpeed && postSpeed > 1e-6) {
            const scale = maxPostSpeed / postSpeed;
            outVx *= scale;
            outVz *= scale;
          }

          b.vx = outVx;
          b.vz = outVz;
          b.wy *= 0.72;

          // Reflect normal rolling spin axis cleanly off the elevated cushion nose!
          // Without this, a rolling ball rebounds with backwards spin and MU_SLIDE kills ~60–70% of its speed!
          const prevNormalRoll = b.wx * seg.nz - b.wz * seg.nx;
          const outNormalSpeed = outVx * seg.nx + outVz * seg.nz;
          const outTangSpeed = outVx * tx + outVz * tz;
          // Natural roll flips smoothly with rebound; topspin keeps lively roll, heavy backspin checks gently
          const targetNormalRoll = outNormalSpeed / BALL_RADIUS;
          const outNormalRoll =
            targetNormalRoll * 0.72 + (-prevNormalRoll * 0.72) * 0.28;
          const outTangRoll =
            (outTangSpeed / BALL_RADIUS) * 0.78 + (b.wx * seg.nx + b.wz * seg.nz) * 0.22;
          b.wx = outNormalRoll * seg.nz + outTangRoll * seg.nx;
          b.wz = -outNormalRoll * seg.nx + outTangRoll * seg.nz;

          collided = true;
        }
      }
    } else {
      // Endpoint rounded pocket jaw knuckle collision (smooth authentic jaw rattle!)
      const ex = proj < 0 ? seg.x1 : seg.x2;
      const ez = proj < 0 ? seg.z1 : seg.z2;
      // Knuckle center sits slightly inside the rubber cushion behind the nose corner
      const kx = ex - seg.nx * JAW_KNUCKLE_RADIUS;
      const kz = ez - seg.nz * JAW_KNUCKLE_RADIUS;

      const dx = b.x - kx;
      const dz = b.z - kz;
      const distSq = dx * dx + dz * dz;
      const minDist = BALL_RADIUS + JAW_KNUCKLE_RADIUS;

      if (distSq < minDist * minDist && distSq > 1e-10) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;

        // Separate ball cleanly from jaw knuckle with tiny epsilon so it never wedges across substeps
        const pen = minDist - dist + 0.0004;
        b.x += nx * pen;
        b.z += nz * pen;

        const vn = b.vx * nx + b.vz * nz;
        if (vn < 0) {
          const impact = -vn;
          const preSpeed = Math.hypot(b.vx, b.vz);
          maxImpact = Math.max(maxImpact, impact);

          // Authentic leather-covered snooker jaw rattle: lively enough to bounce cleanly between jaws
          // or pop back onto the playing bed instead of dying dead on first contact.
          const jawRestitution = 0.58;
          const tx = -nz;
          const tz = nx;
          const vt = b.vx * tx + b.vz * tz;
          const newVn = impact * jawRestitution;
          const newVt = vt * 0.86;
          let outVx = nx * newVn + tx * newVt;
          let outVz = nz * newVn + tz * newVt;

          // Ensure a near-pocket jaw hit has enough rattle momentum to escape instead of sticking
          const postSpeed = Math.hypot(outVx, outVz);
          const maxPost = preSpeed * 0.78;
          if (postSpeed > maxPost && postSpeed > 1e-6) {
            const s = maxPost / postSpeed;
            outVx *= s;
            outVz *= s;
          }
          b.vx = outVx;
          b.vz = outVz;
          b.wy *= 0.60;

          // Reflect normal rolling spin axis (matching straight rail physics) so MU_SLIDE never
          // pulls a rattling ball backwards into the pocket jaw knuckle!
          const prevNormalRoll = b.wx * nz - b.wz * nx;
          const outNormalSpeed = outVx * nx + outVz * nz;
          const outTangSpeed = outVx * tx + outVz * tz;
          const targetNormalRoll = outNormalSpeed / BALL_RADIUS;
          const outNormalRoll =
            targetNormalRoll * 0.72 + (-prevNormalRoll * 0.72) * 0.28;
          const outTangRoll =
            (outTangSpeed / BALL_RADIUS) * 0.78 + (b.wx * nx + b.wz * nz) * 0.22;
          b.wx = outNormalRoll * nz + outTangRoll * nx;
          b.wz = -outNormalRoll * nx + outTangRoll * nz;

          collided = true;
        }
      }
    }
  }

  if (collided && maxImpact > 0.04) {
    if (summary && summary.firstHitColor !== null) {
      summary.anyRailAfterContact = true;
    }
    callbacks?.onCushionCollision?.(maxImpact, b);
  }
}

// Reusable zero-GC buffers for swept continuous ball-to-ball Time-Of-Impact (TOI)
let toiPrevX = new Float64Array(32);
let toiPrevZ = new Float64Array(32);
let toiCushionHit = new Uint8Array(32);
let toiMoved = new Uint8Array(32);

interface CollisionCandidate {
  i: number;
  j: number;
  tHit: number;
  hasToi: boolean;
}

export function stepPhysics(
  balls: BallState[],
  dt: number,
  summary?: ShotSummary,
  callbacks?: PhysicsCallbacks
): boolean {
  let anyMoving = false;
  const n = balls.length;
  if (n > toiPrevX.length) {
    toiPrevX = new Float64Array(n + 8);
    toiPrevZ = new Float64Array(n + 8);
    toiCushionHit = new Uint8Array(n + 8);
    toiMoved = new Uint8Array(n + 8);
  }
  const minDist = BALL_DIAMETER;
  const minDistSq = minDist * minDist;

  // 1. Integrate motion, spin, cloth friction & massé curve
  for (let i = 0; i < n; i++) {
    const b = balls[i];
    toiPrevX[i] = b.x;
    toiPrevZ[i] = b.z;
    toiCushionHit[i] = 0;
    toiMoved[i] = 0;
    if (b.potted) continue;

    // Vertical gravity (for slight jump/hop shots)
    if (b.y > 0 || b.vy > 0) {
      b.vy -= GRAVITY * dt;
      b.y += b.vy * dt;
      if (b.y <= 0) {
        b.y = 0;
        b.vy = Math.abs(b.vy) > 0.14 ? -b.vy * 0.34 : 0;
      }
    }

    const onCloth = b.y <= 0.002;
    const speed = Math.hypot(b.vx, b.vz);
    const spinMag = Math.hypot(b.wx, b.wy, b.wz);

    if (speed < SLEEP_SPEED && spinMag < SLEEP_SPIN && b.y <= 0.001 && Math.abs(b.vy) < 0.01) {
      b.vx = 0;
      b.vz = 0;
      b.wx = 0;
      b.wy = 0;
      b.wz = 0;
      continue;
    }

    anyMoving = true;

    if (onCloth) {
      // Bottom contact point relative slip velocity against baize:
      // v_contact = v_center + w x (0, -R, 0) = (vx + wz*R, 0, vz - wx*R)
      const relX = b.vx + b.wz * BALL_RADIUS;
      const relZ = b.vz - b.wx * BALL_RADIUS;
      const relSpeed = Math.hypot(relX, relZ);

      if (relSpeed > 0.015) {
        // Sliding phase: friction brings contact slip toward pure rolling
        const decel = MU_SLIDE * GRAVITY;
        const ux = relX / relSpeed;
        const uz = relZ / relSpeed;
        const impulse = Math.min(decel * dt, relSpeed / 3.5);

        b.vx -= ux * impulse;
        b.vz -= uz * impulse;

        // Exact solid-sphere torque update (5 / 2R)
        // Automatically produces stun, screw back, follow, AND true curved massé swerve!
        const angImpulse = (2.5 * impulse) / BALL_RADIUS;
        b.wx += uz * angImpulse;
        b.wz -= ux * angImpulse;
      } else {
        // Pure rolling phase
        if (speed > 0.0001) {
          const rollDecel = MU_ROLL * GRAVITY * dt;
          const nextSpeed = Math.max(0, speed - rollDecel);
          const ratio = nextSpeed / speed;
          b.vx *= ratio;
          b.vz *= ratio;
        }
        // Keep angular velocity cleanly matched to rolling
        b.wx = b.vz / BALL_RADIUS;
        b.wz = -b.vx / BALL_RADIUS;
      }

      // Decay vertical-axis side English (wy) slowly like real brushed Strachan No.10 cloth
      if (Math.abs(b.wy) > 0.001) {
        const wyDecel = MU_SPIN_DECAY * dt * 11;
        if (Math.abs(b.wy) <= wyDecel) b.wy = 0;
        else b.wy -= Math.sign(b.wy) * wyDecel;
      }
    }

    b.x += b.vx * dt;
    b.z += b.vz * dt;
  }

  // 2. Pocket capture checks (clean pocket mouth & rear funnel)
  for (let i = 0; i < n; i++) {
    const b = balls[i];
    if (b.potted) continue;
    let pocketed = false;
    for (const p of POCKETS) {
      const dx = b.x - p.x;
      const dz = b.z - p.z;
      const d = Math.hypot(dx, dz);
      // Capture inside pocket bowl OR if ball passed beyond the table rail edge near this pocket
      const pastEdge = Math.abs(b.x) > TABLE_HALF_LEN + 0.012 || Math.abs(b.z) > TABLE_HALF_WID + 0.012;
      if (d < p.captureRadius || (pastEdge && d < p.captureRadius * 1.28)) {
        b.potted = true;
        b.pocketId = p.id;
        b.vx = 0;
        b.vy = 0;
        b.vz = 0;
        b.wx = 0;
        b.wy = 0;
        b.wz = 0;
        if (summary) {
          if (b.color === 'cue') summary.cuePotted = true;
          else summary.potted.push(b.color);
        }
        callbacks?.onPocket?.(b, p.id);
        pocketed = true;
        break;
      }
      // Subtle slate fall-off slope right inside the pocket throat so a ball cannot stall wedged in the jaws
      if (pastEdge && d > 1e-4 && d < p.captureRadius * 1.55) {
        const pull = 1.65 * dt;
        b.vx -= (dx / d) * pull;
        b.vz -= (dz / d) * pull;
        anyMoving = true;
      }
    }
    if (pocketed) continue;

    // 3. Exact straight rail + pocket jaw knuckle collisions
    const preVx = b.vx;
    const preVz = b.vz;
    const preX = b.x;
    const preZ = b.z;
    resolveCushionCollisions(b, summary, callbacks);
    if (b.vx !== preVx || b.vz !== preVz || b.x !== preX || b.z !== preZ) {
      toiCushionHit[i] = 1;
    }
  }

  // 4. Ball-to-ball elastic collisions with exact swept Time-Of-Impact (TOI),
  //    friction throw & spin transfer. Eliminates substep-phase & power-dependent cut-angle error!
  const candidates: CollisionCandidate[] = [];
  for (let i = 0; i < n; i++) {
    const a = balls[i];
    if (a.potted) continue;
    for (let j = i + 1; j < n; j++) {
      const b = balls[j];
      if (b.potted) continue;
      if (Math.abs(a.y - b.y) > BALL_DIAMETER * 0.9) continue;

      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDistSq || distSq < 1e-12) continue;

      let tHit = 1;
      let hasToi = false;
      if (!toiCushionHit[i] && !toiCushionHit[j]) {
        const p0x = toiPrevX[i] - toiPrevX[j];
        const p0z = toiPrevZ[i] - toiPrevZ[j];
        const dpx = (a.x - toiPrevX[i]) - (b.x - toiPrevX[j]);
        const dpz = (a.z - toiPrevZ[i]) - (b.z - toiPrevZ[j]);
        const A = dpx * dpx + dpz * dpz;
        const B = 2 * (p0x * dpx + p0z * dpz);
        const C = p0x * p0x + p0z * p0z - minDistSq;
        if (A > 1e-12 && B < 0 && C >= 0) {
          const disc = B * B - 4 * A * C;
          if (disc >= 0) {
            const root = (-B - Math.sqrt(disc)) / (2 * A);
            if (root >= 0 && root <= 1) {
              tHit = root;
              hasToi = true;
            }
          }
        }
      }
      candidates.push({ i, j, tHit, hasToi });
    }
  }

  if (candidates.length > 1) {
    candidates.sort((c1, c2) => c1.tHit - c2.tHit);
  }

  for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
    const { i, j, tHit, hasToi } = candidates[cIdx];
    const a = balls[i];
    const b = balls[j];
    if (a.potted || b.potted) continue;

    const useToi = hasToi && !toiMoved[i] && !toiMoved[j];
    let nx: number;
    let nz: number;
    let remainingDt = 0;

    if (useToi) {
      const adx = a.x - toiPrevX[i];
      const adz = a.z - toiPrevZ[i];
      const bdx = b.x - toiPrevX[j];
      const bdz = b.z - toiPrevZ[j];
      a.x = toiPrevX[i] + adx * tHit;
      a.z = toiPrevZ[i] + adz * tHit;
      b.x = toiPrevX[j] + bdx * tHit;
      b.z = toiPrevZ[j] + bdz * tHit;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const dist = Math.hypot(dx, dz) || minDist;
      nx = dx / dist;
      nz = dz / dist;
      remainingDt = (1 - tHit) * dt;
    } else {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDistSq || distSq < 1e-12) continue;
      const dist = Math.sqrt(distSq);
      nx = dx / dist;
      nz = dz / dist;
      // Separate overlap symmetrically for dense multi-ball pack contacts
      const overlap = (minDist - dist) * 0.5;
      a.x -= nx * overlap;
      a.z -= nz * overlap;
      b.x += nx * overlap;
      b.z += nz * overlap;
    }

    const rvx = a.vx - b.vx;
    const rvz = a.vz - b.vz;
    const velAlongNormal = rvx * nx + rvz * nz;
    if (velAlongNormal <= 0) {
      if (useToi) {
        // Restore end-of-step positions if separating
        a.x += a.vx * remainingDt;
        a.z += a.vz * remainingDt;
        b.x += b.vx * remainingDt;
        b.z += b.vz * remainingDt;
      }
      continue;
    }

    if (summary && summary.firstHitColor === null) {
      if (a.color === 'cue') summary.firstHitColor = b.color;
      else if (b.color === 'cue') summary.firstHitColor = a.color;
    }

    const impulse = (1 + BALL_RESTITUTION) * velAlongNormal * 0.5;
    a.vx -= impulse * nx;
    a.vz -= impulse * nz;
    b.vx += impulse * nx;
    b.vz += impulse * nz;

    // Tangent throw from relative velocity & realistic speed-scaled side-spin gear
    // (hard phenolic impacts exhibit LESS friction throw, keeping straight hard shots true!)
    const tx = -nz;
    const tz = nx;
    const velAlongTangent = rvx * tx + rvz * tz;
    const speedThrowScale = Math.min(1, 1.8 / Math.max(0.6, velAlongNormal));
    const throwImpulse =
      velAlongTangent * BALL_FRICTION_THROW * speedThrowScale +
      (a.wy - b.wy) * BALL_RADIUS * 0.0018 * speedThrowScale;
    a.vx -= throwImpulse * tx;
    a.vz -= throwImpulse * tz;
    b.vx += throwImpulse * tx;
    b.vz += throwImpulse * tz;

    // Subtle opposite side-spin gear transfer
    const transfer = (a.wy - b.wy) * 0.06;
    a.wy -= transfer;
    b.wy += transfer;

    // Authentic phenolic ball-to-ball normal-plane friction:
    // Gentle scrub on soft shots; slightly more damping on high-speed smashes so the cue ball
    // departs smoothly without violent unnatural banana curvature.
    if (velAlongNormal > 0.12) {
      const nRollA = a.wx * nz - a.wz * nx;
      const nRollB = b.wx * nz - b.wz * nx;
      const rollExchange = (nRollA - nRollB) * 0.05;
      const retain = Math.max(0.88, 0.96 - Math.max(0, velAlongNormal - 2.2) * 0.018);
      const nextA = nRollA * retain - rollExchange;
      const nextB = nRollB * retain + rollExchange;
      const dA = nextA - nRollA;
      const dB = nextB - nRollB;
      a.wx += dA * nz;
      a.wz -= dA * nx;
      b.wx += dB * nz;
      b.wz -= dB * nx;
    }

    // Notify at the exact contact positions (before advancing remainingDt!)
    callbacks?.onBallCollision?.(velAlongNormal, a, b);

    if (useToi) {
      // Advance both balls through the exact remaining fraction of the substep
      a.x += a.vx * remainingDt;
      a.z += a.vz * remainingDt;
      b.x += b.vx * remainingDt;
      b.z += b.vz * remainingDt;
      // Nudge hair separation if float rounding left a microscopic overlap
      const postDx = b.x - a.x;
      const postDz = b.z - a.z;
      const postDist = Math.hypot(postDx, postDz);
      if (postDist < minDist && postDist > 1e-12) {
        const sep = (minDist - postDist) * 0.5 + 1e-7;
        const pnx = postDx / postDist;
        const pnz = postDz / postDist;
        a.x -= pnx * sep;
        a.z -= pnz * sep;
        b.x += pnx * sep;
        b.z += pnz * sep;
      }
      toiMoved[i] = 1;
      toiMoved[j] = 1;
    }
  }

  return anyMoving;
}

/**
 * Predicts the real curved trajectory of the cue ball including spin & massé elevation.
 * - NEVER shows cushion bounces (stops cleanly at the first cushion contact).
 * - Compact Snooker Stars-style object-ball & post-impact cue departure stubs.
 * - Computes instant O(1) reach feedback (`canReachTarget`, `minPowerToReach`, `recommendedPower`)
 *   so players get silky 60–120 FPS aiming on mobile AND learn cue power effortlessly!
 */
export function predictShot(
  balls: BallState[],
  shot: ShotInput,
  isColorLegalFn: (color: BallState['color']) => boolean,
  livePullPower?: number
): ShotPrediction {
  const simBalls = cloneBalls(balls);
  const cue = simBalls.find((b) => b.color === 'cue');
  if (!cue || cue.potted) {
    return {
      cuePath: [],
      impactPoint: null,
      hitBallId: null,
      hitBallColor: null,
      objectPath: [],
      postCuePath: [],
      isLegalFirstHit: false,
      hitCushionBeforeBall: false,
      cueStopPoint: null,
      canReachTarget: true,
      minPowerToReach: null,
      recommendedPower: null,
    };
  }

  // Compute aiming line shape with a clean reference speed so direction stays visible at rest,
  // while stopping immediately at the first ball OR first cushion (never bounces!).
  const guidePower = shot.elevationDeg > 4 ? Math.max(0.42, shot.power) : 0.62;
  applyCueStrike(cue, { ...shot, power: guidePower });

  const cuePath: TrajectoryPoint[] = [{ x: cue.x, y: cue.y + BALL_RADIUS, z: cue.z }];
  const postCuePath: TrajectoryPoint[] = [];
  const objectPath: TrajectoryPoint[] = [];

  let hitBallId: string | null = null;
  let hitBallColor: BallState['color'] | null = null;
  let impactPoint: TrajectoryPoint | null = null;
  let hitBallIndex = -1;
  let hitCushionBeforeBall = false;
  let objectHitCushion = false;
  let postCueHitCushion = false;
  let postSteps = 0;

  const summary: ShotSummary = {
    firstHitColor: null,
    potted: [],
    cuePotted: false,
    anyRailAfterContact: false,
    shotHadSpin: Math.abs(shot.spinX) > 0.05 || Math.abs(shot.spinY) > 0.05,
    shotWasElevated: shot.elevationDeg > 2,
  };

  // Clean compact Snooker Stars-style lengths (no table clutter, no pocket touch, no rail bounce)
  const MAX_CUE_GUIDE_DIST = 1.65;
  const MAX_OBJECT_STUB_DIST = 0.24;
  const MAX_POST_CUE_DIST = 0.18;
  let cueTravelDist = 0;
  let objectStubDist = 0;
  let postCueDist = 0;

  const guideDt = PHYSICS_DT * 2;
  const maxSteps = 450;
  for (let s = 0; s < maxSteps; s++) {
    const prevCueX = cue.x;
    const prevCueZ = cue.z;
    const moving = stepPhysics(simBalls, guideDt, summary, {
      onBallCollision: (_spd, a, b) => {
        if (hitBallId === null && !hitCushionBeforeBall && (a.color === 'cue' || b.color === 'cue')) {
          const target = a.color === 'cue' ? b : a;
          hitBallId = target.id;
          hitBallColor = target.color;
          hitBallIndex = simBalls.indexOf(target);
          impactPoint = { x: cue.x, y: cue.y + BALL_RADIUS, z: cue.z };
          postCuePath.push({ x: cue.x, y: cue.y + BALL_RADIUS, z: cue.z });
          objectPath.push({ x: target.x, y: target.y + BALL_RADIUS, z: target.z });
        }
      },
      onCushionCollision: (_spd, b) => {
        if (hitBallId === null && b.color === 'cue') {
          hitCushionBeforeBall = true;
        } else if (hitBallId !== null) {
          if (b.color === 'cue') postCueHitCushion = true;
          else if (b.id === hitBallId) objectHitCushion = true;
        }
      },
    });

    if (hitBallId === null) {
      if (hitCushionBeforeBall) {
        // Clamp final point right before bounce so line terminates cleanly at cushion nose
        cuePath.push({ x: prevCueX, y: cue.y + BALL_RADIUS, z: prevCueZ });
        break;
      }
      cueTravelDist += Math.hypot(cue.x - prevCueX, cue.z - prevCueZ);
      if (s % 2 === 0) {
        cuePath.push({ x: cue.x, y: cue.y + BALL_RADIUS, z: cue.z });
      }
      if (cue.potted || cueTravelDist >= MAX_CUE_GUIDE_DIST) break;
    } else {
      postSteps++;
      const hitBallRef = hitBallIndex >= 0 ? simBalls[hitBallIndex] : null;
      if (postSteps % 2 === 0) {
        if (!cue.potted && !postCueHitCushion && postCueDist < MAX_POST_CUE_DIST) {
          const lastP = postCuePath[postCuePath.length - 1];
          postCueDist += lastP ? Math.hypot(cue.x - lastP.x, cue.z - lastP.z) : 0;
          postCuePath.push({ x: cue.x, y: cue.y + BALL_RADIUS, z: cue.z });
        }
        if (hitBallRef && !hitBallRef.potted && !objectHitCushion && objectStubDist < MAX_OBJECT_STUB_DIST) {
          const lastO = objectPath[objectPath.length - 1];
          objectStubDist += lastO ? Math.hypot(hitBallRef.x - lastO.x, hitBallRef.z - lastO.z) : 0;
          objectPath.push({ x: hitBallRef.x, y: hitBallRef.y + BALL_RADIUS, z: hitBallRef.z });
        }
      }
      if (
        ((objectStubDist >= MAX_OBJECT_STUB_DIST || objectHitCushion) &&
          (postCueDist >= MAX_POST_CUE_DIST || postCueHitCushion)) ||
        postSteps > 75
      ) {
        break;
      }
    }

    if (!moving) break;
  }

  // Fast O(1) analytical minimum power to reach the target ball (no 5-pass binary-search stutter on mobile!).
  // Accounts for sliding-to-rolling transition factor (~1.18..1.35) + rolling friction deceleration (MU_ROLL * g).
  let minPowerToReach: number | null = null;
  let recommendedPower: number | null = null;
  let canReachTarget = true;
  let cueStopPoint: TrajectoryPoint | null = null;

  if (cueTravelDist > 0.02) {
    const elevRad = (Math.max(0, Math.min(82, shot.elevationDeg)) * Math.PI) / 180;
    const horizFactor = 0.36 + 0.64 * Math.cos(elevRad);
    // Sliding-to-rolling speed factor (backspin needs slightly more push to reach, topspin needs less)
    const spinLossFactor = shot.spinY < 0 ? 1.38 - shot.spinY * 0.22 : 1.32 - shot.spinY * 0.14;
    const minRollSpeed = Math.sqrt(2 * MU_ROLL * GRAVITY * cueTravelDist);
    const minLaunchSpeed = (minRollSpeed * spinLossFactor + 0.06) / horizFactor;
    const normalized = Math.max(
      0,
      Math.min(1, (minLaunchSpeed - MIN_SHOT_SPEED) / (MAX_SHOT_SPEED - MIN_SHOT_SPEED))
    );
    const estMinPower = Math.max(0.06, Math.min(0.95, Math.pow(normalized, 1 / POWER_CURVE_EXP)));

    if (hitBallId) {
      minPowerToReach = Number(estMinPower.toFixed(3));
      recommendedPower = Math.min(0.88, Math.max(minPowerToReach + 0.14, minPowerToReach * 1.45));
    }

    // While actively pulling the cue back, check reach instantaneously and place exact stop ring if short!
    if (typeof livePullPower === 'number' && livePullPower >= 0.04) {
      if (hitBallId) {
        canReachTarget = livePullPower >= estMinPower * 0.98;
      } else {
        canReachTarget = livePullPower >= estMinPower * 0.95;
      }
      if (!canReachTarget && cuePath.length > 1) {
        // Map exact stop fraction along cuePath (d_stop ~ v^2 / v_min^2)
        const vPull = MIN_SHOT_SPEED + Math.pow(livePullPower, POWER_CURVE_EXP) * (MAX_SHOT_SPEED - MIN_SHOT_SPEED);
        const frac = Math.max(0.08, Math.min(0.96, Math.pow(vPull / Math.max(0.05, minLaunchSpeed), 2)));
        const idx = Math.min(cuePath.length - 1, Math.max(1, Math.round(frac * (cuePath.length - 1))));
        cueStopPoint = cuePath[idx];
      }
    }
  }

  return {
    cuePath,
    impactPoint,
    hitBallId,
    hitBallColor,
    objectPath,
    postCuePath,
    isLegalFirstHit: hitBallColor ? isColorLegalFn(hitBallColor) : true,
    hitCushionBeforeBall,
    cueStopPoint,
    canReachTarget,
    minPowerToReach,
    recommendedPower,
  };
}
