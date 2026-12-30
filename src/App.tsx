import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Eye,
  Flag,
  GraduationCap,
  Link2,
  Move,
  RotateCw,
  Share2,
  ShieldAlert,
  SlidersHorizontal,
  Trophy,
  Undo2,
  Users,
  Volume2,
  VolumeX,
  Bot,
  Sparkles,
  Crosshair,
  Home,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { AimWheel } from './components/AimWheel';
import { CuePowerControl } from './components/CuePowerControl';
import { InstallAppButton } from './components/InstallAppButton';
import { LearningPanel } from './components/LearningPanel';
import { SpinElevationPad } from './components/SpinElevationPad';
import { SnookerScene } from './game/SnookerScene';
import { chooseBotShot, findBestDPlacementForBot, getLastBotShotIntent, getSuggestedAimAngle } from './game/ai';
import { snookerAudio } from './game/audio';
import { BALL_HEX, BALL_RADIUS, PHYSICS_DT, TABLE_HALF_LEN, TABLE_HALF_WID } from './game/constants';
import {
  analyzeAimFraction,
  buildDrillSetup,
  DRILLS,
  type DrillId,
} from './game/drills';
import {
  buildInviteUrl,
  readRoomCodeFromUrl,
  SnookerMultiplayer,
  type NetMessage,
  type NetRole,
  type NetStatus,
  type NetTransport,
} from './game/multiplayer';
import { applyCueStrike, clampToD, hasOverlap, predictShot, stepPhysics } from './game/physics';
import {
  BOT_DISPLAY_NAMES,
  concedeFrame,
  createNewFrame,
  createNextFrameInMatch,
  getBallOnLabel,
  getLegalTargetColors,
  getPointsRemaining,
  isColorLegal,
  isPlayerSnookered,
  normalizeBestOf,
  placeCueBallSafelyInD,
  resolveShot,
} from './game/rules';
import type {
  BallState,
  BotDifficulty,
  CameraMode,
  FrameState,
  GameMode,
  GuideLevel,
  HistorySnapshot,
  ShotInput,
  ShotSummary,
  TargetZone,
} from './game/types';

const DEFAULT_SHOT: ShotInput = {
  aimAngle: 0,
  power: 0.56,
  spinX: 0,
  spinY: 0,
  elevationDeg: 0,
};

export function App() {
  const [frame, setFrame] = useState<FrameState>(() => ({
    ...createNewFrame('BOT', 'EASY'),
    phase: 'MENU',
  }));
  const [shotInput, setShotInput] = useState<ShotInput>(DEFAULT_SHOT);
  const [cuePullPower, setCuePullPower] = useState(0);
  const [lastShotPower, setLastShotPower] = useState<number | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('PLAYER');
  const [showCameraMenu, setShowCameraMenu] = useState(false);
  const [muted, setMuted] = useState(false);
  const [showSpinPad, setShowSpinPad] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : false
  );
  const [camResetToken, setCamResetToken] = useState(0);
  const [cameraViewLabel, setCameraViewLabel] = useState<string | null>(null);
  const [freePlacement, setFreePlacement] = useState(false);
  const [history, setHistory] = useState<HistorySnapshot[]>([]);
  const [showOnlineModal, setShowOnlineModal] = useState(false);
  const [selectedBotDiff, setSelectedBotDiff] = useState<BotDifficulty>('EASY');
  const [matchBestOf, setMatchBestOf] = useState<number>(3);
  const [matchToWin, setMatchToWin] = useState<number>(2);
  const [showConcedeConfirm, setShowConcedeConfirm] = useState(false);
  const [drillId, setDrillId] = useState<DrillId>('CUT_LADDER');
  const [drillStep, setDrillStep] = useState(0);
  const [guideLevel, setGuideLevel] = useState<GuideLevel>('FULL');
  const [drillZones, setDrillZones] = useState<TargetZone[]>([]);
  const [drillPrompt, setDrillPrompt] = useState('');
  const [drillTargetBallId, setDrillTargetBallId] = useState<string | null>(null);
  const [drillTargetPocketId, setDrillTargetPocketId] = useState<string | null>(null);
  const [drillPotted, setDrillPotted] = useState(0);
  const [drillAttempts, setDrillAttempts] = useState(0);
  const [drillStreak, setDrillStreak] = useState(0);
  const [drillTravelSum, setDrillTravelSum] = useState(0);
  const [drillTravelCount, setDrillTravelCount] = useState(0);
  const [drillFeedback, setDrillFeedback] = useState<string | null>(null);
  const [drillSuggested, setDrillSuggested] = useState<{ power: number; spinX: number; spinY: number }>({
    power: 0.30,
    spinX: 0,
    spinY: 0,
  });
  const cueTravelRef = useRef(0);
  const prevPhaseRef = useRef(frame.phase);
  const prevPlayerRef = useRef(frame.currentPlayer);

  const handleSetBestOf = (nextBestOf: number) => {
    const clean = normalizeBestOf(nextBestOf);
    setMatchBestOf(clean);
    setMatchToWin(Math.floor(clean / 2) + 1);
  };

  const handleSetFramesToWin = (nextToWin: number) => {
    const clean = Math.max(1, Math.min(18, Math.round(nextToWin)));
    setMatchToWin(clean);
    setMatchBestOf(clean * 2 - 1);
  };

  // Online 1v1 (free WebRTC peer-to-peer room links)
  const [playerName, setPlayerName] = useState('Player');
  const [joinCode, setJoinCode] = useState('');
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [netRole, setNetRole] = useState<NetRole>(null);
  const [netStatus, setNetStatus] = useState<NetStatus>('DISCONNECTED');
  const [netDetail, setNetDetail] = useState('');
  const [netTransport, setNetTransport] = useState<NetTransport>(null);
  const [copiedKey, setCopiedKey] = useState<'CODE' | 'LINK' | null>(null);

  const mpRef = useRef<SnookerMultiplayer | null>(null);
  const pendingSyncRef = useRef<FrameState | null>(null);
  const lastPlaceCueSendRef = useRef(0);
  const frameRef = useRef<FrameState>(frame);
  frameRef.current = frame;

  // High-frequency physics state lives in refs for silky 60fps animation
  const ballsRef = useRef<BallState[]>(frame.balls.map((b) => ({ ...b })));
  const simActiveRef = useRef(false);
  const simSummaryRef = useRef<ShotSummary>({
    firstHitColor: null,
    potted: [],
    cuePotted: false,
    anyRailAfterContact: false,
    shotHadSpin: false,
    shotWasElevated: false,
  });
  const cueStrikeAnimRef = useRef({ active: false, startTime: 0, power: 0.5 });
  const preShotSnapshotRef = useRef<{
    balls: BallState[];
    targetPhase: FrameState['targetPhase'];
    clearanceIndex: number;
    nominatedColor: FrameState['nominatedColor'];
    freeBallActive: boolean;
    snookered: boolean;
  } | null>(null);

  // Sync ballsRef whenever React frame resets or restores history
  useEffect(() => {
    if (!simActiveRef.current) {
      ballsRef.current = frame.balls.map((b) => ({ ...b }));
    }
  }, [frame]);

  // Toggle audio mute
  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    snookerAudio.muted = next;
  };

  // Internal shot executor (used by local player, bot, and incoming WebRTC opponent shot)
  const executeShotInternal = useCallback((input: ShotInput, sourceFrame: FrameState) => {
    const cue = ballsRef.current.find((b) => b.color === 'cue');
    if (!cue || cue.potted || simActiveRef.current) return;

    snookerAudio.unlock();
    snookerAudio.playCueStrike(input.power);

    // Save exact pre-shot state for official "Put opponent back in" miss replay!
    preShotSnapshotRef.current = {
      balls: ballsRef.current.map((b) => ({ ...b })),
      targetPhase: sourceFrame.targetPhase,
      clearanceIndex: sourceFrame.clearanceIndex,
      nominatedColor: sourceFrame.nominatedColor,
      freeBallActive: sourceFrame.freeBallActive,
      snookered: sourceFrame.snookered,
    };

    // Save undo snapshot for Practice mode
    if (sourceFrame.mode === 'PRACTICE') {
      setHistory((prev) => [
        ...prev.slice(-19),
        {
          frame: { ...sourceFrame, balls: ballsRef.current.map((b) => ({ ...b })) },
          shotInput: { ...input },
        },
      ]);
    }

    cueStrikeAnimRef.current = { active: true, startTime: performance.now(), power: input.power };
    simSummaryRef.current = {
      firstHitColor: null,
      potted: [],
      cuePotted: false,
      anyRailAfterContact: false,
      shotHadSpin: Math.abs(input.spinX) > 0.05 || Math.abs(input.spinY) > 0.05,
      shotWasElevated: input.elevationDeg > 2,
    };

    applyCueStrike(cue, input);
    simActiveRef.current = true;
    setFreePlacement(false);
    setFrame((prev) => ({
      ...prev,
      balls: ballsRef.current.map((b) => ({ ...b })),
      phase: 'SIMULATING',
    }));
  }, []);

  // Local player fires a shot (and broadcasts over WebRTC if Online 1v1)
  const executeShot = useCallback(
    (input: ShotInput, sourceFrame: FrameState) => {
      if (sourceFrame.mode === 'ONLINE_1V1') {
        const localIdx: 0 | 1 = netRole === 'HOST' ? 0 : 1;
        if (sourceFrame.currentPlayer !== localIdx) return;
        const cue = ballsRef.current.find((b) => b.color === 'cue');
        mpRef.current?.send({
          type: 'SHOT',
          input,
          byPlayer: localIdx,
          cuePos: cue && !cue.potted ? { x: cue.x, z: cue.z } : undefined,
        });
      }
      setLastShotPower(input.power);
      executeShotInternal(input, sourceFrame);
    },
    [executeShotInternal, netRole]
  );

  // Cue ball placement helper
  const placeCueBallInternal = useCallback((x: number, z: number, allowFree: boolean) => {
    setFrame((prev) => {
      const nextBalls = prev.balls.map((b) => ({ ...b }));
      const cue = nextBalls.find((b) => b.color === 'cue');
      if (!cue) return prev;
      let target = { x, z };
      if (!allowFree && prev.phase === 'BALL_IN_HAND') {
        target = clampToD(x, z);
      } else {
        target.x = Math.max(-TABLE_HALF_LEN + BALL_RADIUS + 0.01, Math.min(TABLE_HALF_LEN - BALL_RADIUS - 0.01, x));
        target.z = Math.max(-TABLE_HALF_WID + BALL_RADIUS + 0.01, Math.min(TABLE_HALF_WID - BALL_RADIUS - 0.01, z));
      }
      if (hasOverlap(nextBalls, target.x, target.z, cue.id)) return prev;
      cue.x = target.x;
      cue.z = target.z;
      cue.y = 0;
      cue.vx = 0;
      cue.vy = 0;
      cue.vz = 0;
      cue.wx = 0;
      cue.wy = 0;
      cue.wz = 0;
      ballsRef.current = nextBalls.map((b) => ({ ...b }));
      return {
        ...prev,
        balls: nextBalls,
        // Keep BALL_IN_HAND active so the player can smoothly slide & adjust inside the D until ready!
        bannerMessage: prev.phase === 'BALL_IN_HAND'
          ? 'Drag cue ball inside D · Aim · Pull cue to break'
          : 'Cue ball placed — pull cue to shoot',
      };
    });
  }, []);

  // Foul action helper (follows official WPBSA rules including restoring pre-shot balls on REPLAY!)
  const applyFoulActionInternal = useCallback((action: 'PLAY' | 'FREE_BALL' | 'REPLAY') => {
    setFrame((prev) => {
      if (action === 'PLAY') {
        const nextFrame: FrameState = {
          ...prev,
          phase: prev.mode === 'BOT' && prev.currentPlayer === 1 ? 'BOT_THINKING' : 'AIMING',
          freeBallActive: false,
          nominatedColor: null,
          consecutiveMisses: 0,
          lastFoul: null,
          bannerMessage: `${prev.playerNames[prev.currentPlayer]} plays from here`,
        };
        nextFrame.snookered = isPlayerSnookered(nextFrame);
        return nextFrame;
      }
      if (action === 'FREE_BALL') {
        return {
          ...prev,
          phase: prev.mode === 'BOT' && prev.currentPlayer === 1 ? 'BOT_THINKING' : 'AIMING',
          freeBallActive: true,
          nominatedColor: null,
          consecutiveMisses: 0,
          lastFoul: null,
          bannerMessage: 'FREE BALL awarded — you may nominate any colour!',
        };
      }
      // Put opponent back in: restore exact pre-shot ball positions & phase while keeping foul penalty & miss count!
      const nextPlayer: 0 | 1 = prev.lastFoul?.byPlayer ?? (prev.currentPlayer === 0 ? 1 : 0);
      const snap = preShotSnapshotRef.current;
      const restoredBalls = snap ? snap.balls.map((b) => ({ ...b })) : prev.balls.map((b) => ({ ...b }));
      ballsRef.current = restoredBalls.map((b) => ({ ...b }));
      const restoredFrame: FrameState = {
        ...prev,
        balls: restoredBalls,
        targetPhase: snap ? snap.targetPhase : prev.targetPhase,
        clearanceIndex: snap ? snap.clearanceIndex : prev.clearanceIndex,
        nominatedColor: snap ? snap.nominatedColor : null,
        freeBallActive: snap ? snap.freeBallActive : false,
        snookered: snap ? snap.snookered : false,
        currentPlayer: nextPlayer,
        lastFoul: null,
        phase: prev.mode === 'BOT' && nextPlayer === 1 ? 'BOT_THINKING' : 'AIMING',
        bannerMessage: `Balls replaced — ${prev.playerNames[nextPlayer]} must play again!`,
      };
      if (restoredFrame.mode === 'ONLINE_1V1' && mpRef.current?.role === 'HOST') {
        mpRef.current.send({ type: 'SYNC_FRAME', frame: restoredFrame });
      }
      return restoredFrame;
    });
  }, []);

  // Setup Dual-Transport (P2P + WSS Relay) callbacks
  const handleNetMessage = useCallback(
    (msg: NetMessage) => {
      const curr = frameRef.current;
      if (msg.type === 'JOIN' && mpRef.current?.role === 'HOST') {
        // If match already started (guest retried JOIN because first START raced), re-send current frame without resetting!
        if (curr.mode === 'ONLINE_1V1' && curr.phase !== 'MENU') {
          setShowOnlineModal(false);
          mpRef.current.send({ type: 'START', frame: curr });
          return;
        }
        const fresh = createNewFrame(
          'ONLINE_1V1',
          'EASY',
          [playerName.trim() || 'Host', msg.name || 'Friend'],
          { bestOf: matchBestOf, framesToWin: matchToWin }
        );
        ballsRef.current = fresh.balls.map((b) => ({ ...b }));
        simActiveRef.current = false;
        pendingSyncRef.current = null;
        setShotInput(DEFAULT_SHOT);
        setShowOnlineModal(false);
        setShowConcedeConfirm(false);
        setFrame(fresh);
        mpRef.current.send({ type: 'START', frame: fresh });
      } else if (msg.type === 'START' || msg.type === 'RERACK' || msg.type === 'NEXT_FRAME') {
        // Ignore duplicate START once guest is already playing/simulating the same frame
        if (msg.type === 'START' && curr.mode === 'ONLINE_1V1' && curr.phase !== 'MENU' && curr.frameNumber === msg.frame.frameNumber) {
          setShowOnlineModal(false);
          return;
        }
        ballsRef.current = msg.frame.balls.map((b) => ({ ...b }));
        simActiveRef.current = false;
        pendingSyncRef.current = null;
        setShotInput(DEFAULT_SHOT);
        setShowOnlineModal(false);
        setShowConcedeConfirm(false);
        setFrame(msg.frame);
      } else if (msg.type === 'SHOT') {
        if (msg.cuePos) {
          const cue = ballsRef.current.find((b) => b.color === 'cue');
          if (cue) {
            cue.x = msg.cuePos.x;
            cue.z = msg.cuePos.z;
          }
        }
        setShotInput(msg.input);
        executeShotInternal(msg.input, curr);
      } else if (msg.type === 'PLACE_CUE') {
        placeCueBallInternal(msg.x, msg.z, false);
      } else if (msg.type === 'FOUL_ACTION') {
        applyFoulActionInternal(msg.action);
      } else if (msg.type === 'CONCEDE') {
        setShowConcedeConfirm(false);
        simActiveRef.current = false;
        pendingSyncRef.current = null;
        setFrame((prev) => concedeFrame(prev, msg.byPlayer));
      } else if (msg.type === 'SYNC_FRAME') {
        if (simActiveRef.current) {
          pendingSyncRef.current = msg.frame;
        } else {
          pendingSyncRef.current = null;
          ballsRef.current = msg.frame.balls.map((b) => ({ ...b }));
          setFrame(msg.frame);
        }
      }
    },
    [playerName, matchBestOf, matchToWin, executeShotInternal, placeCueBallInternal, applyFoulActionInternal]
  );

  // Store latest message handler in ref so multiplayer instance never goes stale
  const netMsgHandlerRef = useRef(handleNetMessage);
  netMsgHandlerRef.current = handleNetMessage;

  const ensureMultiplayer = useCallback(() => {
    if (!mpRef.current) {
      mpRef.current = new SnookerMultiplayer({
        onStatusChange: (status, detail, transport) => {
          setNetStatus(status);
          setNetDetail(detail || '');
          if (transport !== undefined) {
            setNetTransport(transport);
          }
        },
        onMessage: (msg) => netMsgHandlerRef.current(msg),
        onPeerConnected: () => {
          snookerAudio.playChalk();
        },
        onPeerDisconnected: () => {
          setFrame((prev) =>
            prev.mode === 'ONLINE_1V1'
              ? { ...prev, bannerMessage: 'Opponent disconnected — share the link to reconnect.' }
              : prev
          );
        },
      });
    }
    return mpRef.current;
  }, []);

  // Auto-detect ?room=CODE invite URL on page load
  useEffect(() => {
    const urlCode = readRoomCodeFromUrl();
    if (urlCode) {
      setJoinCode(urlCode);
      setShowOnlineModal(true);
    }
    return () => {
      mpRef.current?.destroy();
    };
  }, []);

  const handleHostRoom = () => {
    snookerAudio.unlock();
    const mp = ensureMultiplayer();
    const code = mp.hostRoom();
    setRoomCode(code);
    setNetRole('HOST');
    setNetTransport(null);
  };

  const handleJoinRoom = () => {
    snookerAudio.unlock();
    const mp = ensureMultiplayer();
    setNetRole('GUEST');
    setRoomCode(joinCode.toUpperCase());
    setNetTransport(null);
    mp.joinRoom(joinCode, playerName);
  };

  const handleLeaveRoom = () => {
    mpRef.current?.destroy();
    pendingSyncRef.current = null;
    setNetStatus('DISCONNECTED');
    setNetDetail('');
    setNetTransport(null);
    setRoomCode(null);
    setNetRole(null);
  };

  const handleCopy = async (kind: 'CODE' | 'LINK') => {
    if (!roomCode) return;
    const text = kind === 'CODE' ? roomCode : buildInviteUrl(roomCode);
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Fallback for iOS Safari / in-app browsers (WhatsApp, WeChat)
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedKey(kind);
      window.setTimeout(() => setCopiedKey(null), 1800);
    }
  };

  const handleShareInvite = async () => {
    if (!roomCode) return;
    const url = buildInviteUrl(roomCode);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Crucible 147 Snooker Match',
          text: `Join my snooker room! Code: ${roomCode}`,
          url,
        });
        return;
      } catch {
        // User cancelled or share unsupported — fall back to copy
      }
    }
    await handleCopy('LINK');
  };

  const loadDrill = useCallback(
    (nextDrillId: DrillId, stepIdx: number, resetStats = false) => {
      snookerAudio.unlock();
      handleLeaveRoom();
      const setup = buildDrillSetup(nextDrillId, stepIdx);
      const fresh = createNewFrame('LEARNING', 'EASY');
      fresh.balls = setup.balls.map((b) => ({ ...b }));
      fresh.phase = 'AIMING';
      fresh.bannerMessage = null;
      ballsRef.current = fresh.balls.map((b) => ({ ...b }));
      simActiveRef.current = false;
      cueTravelRef.current = 0;
      setHistory([]);
      setFreePlacement(false);
      setShowConcedeConfirm(false);
      setShowOnlineModal(false);
      setDrillId(nextDrillId);
      setDrillStep(stepIdx);
      setDrillZones(setup.targetZones);
      setDrillPrompt(setup.prompt);
      setDrillTargetBallId(setup.targetBallId);
      setDrillTargetPocketId(setup.targetPocketId);
      setDrillFeedback(null);
      setDrillSuggested({
        power: setup.suggestedPower,
        spinX: setup.suggestedSpinX ?? 0,
        spinY: setup.suggestedSpinY ?? 0,
      });
      if (resetStats) {
        setDrillPotted(0);
        setDrillAttempts(0);
        setDrillStreak(0);
        setDrillTravelSum(0);
        setDrillTravelCount(0);
      }
      setShotInput({
        aimAngle: setup.aimAngle,
        power: setup.suggestedPower,
        spinX: setup.suggestedSpinX ?? 0,
        spinY: setup.suggestedSpinY ?? 0,
        elevationDeg: 0,
      });
      setCamResetToken((t) => t + 1);
      setFrame(fresh);
    },
    []
  );

  // Start a fresh match
  const startGame = useCallback(
    (mode: GameMode, diff: BotDifficulty = selectedBotDiff) => {
      snookerAudio.unlock();
      if (mode === 'LEARNING') {
        setCameraMode('BEST');
        loadDrill(drillId, 0, true);
        return;
      }
      setGuideLevel('FULL');
      setDrillZones([]);
      setDrillFeedback(null);
      if (mode === 'ONLINE_1V1') {
        if (mpRef.current?.role === 'HOST') {
          const fresh = createNewFrame('ONLINE_1V1', 'EASY', frameRef.current.playerNames, {
            bestOf: matchBestOf,
            framesToWin: matchToWin,
          });
          ballsRef.current = fresh.balls.map((b) => ({ ...b }));
          simActiveRef.current = false;
          setShotInput(DEFAULT_SHOT);
          setShowConcedeConfirm(false);
          setFrame(fresh);
          mpRef.current.send({ type: 'RERACK', frame: fresh });
        } else {
          setShowOnlineModal(true);
        }
        return;
      }
      handleLeaveRoom();
      const fresh = createNewFrame(mode, diff, undefined, {
        bestOf: matchBestOf,
        framesToWin: matchToWin,
      });
      ballsRef.current = fresh.balls.map((b) => ({ ...b }));
      simActiveRef.current = false;
      setHistory([]);
      setFreePlacement(false);
      setShowConcedeConfirm(false);
      setShotInput(DEFAULT_SHOT);
      setShowOnlineModal(false);
      setFrame(fresh);
    },
    [selectedBotDiff, matchBestOf, matchToWin, drillId, loadDrill]
  );

  const handleNextFrame = useCallback(() => {
    snookerAudio.unlock();
    const curr = frameRef.current;
    const next = createNextFrameInMatch(curr);
    ballsRef.current = next.balls.map((b) => ({ ...b }));
    simActiveRef.current = false;
    setShowConcedeConfirm(false);
    setShotInput(DEFAULT_SHOT);
    setFrame(next);
    if (curr.mode === 'ONLINE_1V1' && mpRef.current?.role === 'HOST') {
      mpRef.current.send({ type: 'NEXT_FRAME', frame: next });
    }
  }, []);

  const handleConcedeFrame = useCallback(() => {
    const curr = frameRef.current;
    const concedingPlayer: 0 | 1 = curr.currentPlayer;
    if (curr.mode === 'ONLINE_1V1') {
      const localIdx: 0 | 1 = netRole === 'HOST' ? 0 : 1;
      if (curr.currentPlayer !== localIdx) return;
      mpRef.current?.send({ type: 'CONCEDE', byPlayer: localIdx });
    }
    setShowConcedeConfirm(false);
    simActiveRef.current = false;
    setFrame((prev) => concedeFrame(prev, concedingPlayer));
  }, [netRole]);

  // Fixed-timestep physics animation loop while simulating
  useEffect(() => {
    if (frame.phase !== 'SIMULATING') return;
    let rafId = 0;
    let lastTime = performance.now();
    let accumulator = 0;
    let lastBallSound = 0;
    let lastCushionSound = 0;
    cueTravelRef.current = 0;
    const initCue = ballsRef.current.find((b) => b.color === 'cue');
    let prevCueX = initCue?.x ?? 0;
    let prevCueZ = initCue?.z ?? 0;

    const tick = (now: number) => {
      const dtSec = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      accumulator += dtSec;

      let moving = true;
      let steps = 0;
      while (accumulator >= PHYSICS_DT && steps < 32) {
        moving = stepPhysics(ballsRef.current, PHYSICS_DT, simSummaryRef.current, {
          onBallCollision: (spd) => {
            if (now - lastBallSound > 24 && spd > 0.1) {
              snookerAudio.playBallHit(spd);
              lastBallSound = now;
            }
          },
          onCushionCollision: (spd) => {
            if (now - lastCushionSound > 45 && spd > 0.12) {
              snookerAudio.playCushionHit(spd);
              lastCushionSound = now;
            }
          },
          onPocket: () => {
            snookerAudio.playPocketDrop();
          },
        });
        const liveCue = ballsRef.current.find((b) => b.color === 'cue');
        if (liveCue && !liveCue.potted) {
          if (simSummaryRef.current.firstHitColor !== null) {
            cueTravelRef.current += Math.hypot(liveCue.x - prevCueX, liveCue.z - prevCueZ);
          }
          prevCueX = liveCue.x;
          prevCueZ = liveCue.z;
        }
        accumulator -= PHYSICS_DT;
        steps++;
      }

      if (!moving) {
        simActiveRef.current = false;
        const shotSummary = simSummaryRef.current;
        const cueTravel = cueTravelRef.current;

        if (frameRef.current.mode === 'LEARNING') {
          const restCue = ballsRef.current.find((b) => b.color === 'cue');
          const pottedAny = shotSummary.potted.length > 0 && !shotSummary.cuePotted;
          setDrillAttempts((a) => a + 1);
          setDrillTravelSum((s) => s + cueTravel);
          setDrillTravelCount((c) => c + 1);

          if (drillId === 'SAFETY_BAULK') {
            const zone = drillZones[0];
            const distToZone =
              restCue && !restCue.potted && zone
                ? Math.hypot(restCue.x - zone.x, restCue.z - zone.z)
                : 99;
            if (shotSummary.firstHitColor !== null && !shotSummary.cuePotted && distToZone <= (zone?.radius ?? 0.34)) {
              setDrillPotted((p) => p + 1);
              setDrillStreak((s) => s + 1);
              setDrillFeedback(`Textbook safety! Tucked nicely into the Baulk zone (${cueTravel.toFixed(2)}m cue travel).`);
            } else if (shotSummary.firstHitColor === null) {
              setDrillStreak(0);
              setDrillFeedback('Missed the red — aim for a thin edge to keep speed back into baulk.');
            } else {
              setDrillStreak(0);
              setDrillFeedback('Good contact! Adjust pace slightly so the white finishes inside the blue Baulk zone.');
            }
          } else if (pottedAny) {
            setDrillPotted((p) => p + 1);
            setDrillStreak((s) => s + 1);

            if (
              (drillId === 'STUN_SCREW_FOLLOW' ||
                drillId === 'RED_TO_COLOR' ||
                drillId === 'SPIN_BREAK_BUILDER') &&
              drillZones[0] &&
              restCue &&
              !restCue.potted
            ) {
              const z = drillZones[0];
              const d = Math.hypot(restCue.x - z.x, restCue.z - z.z);
              if (d <= z.radius) {
                setDrillFeedback(`Spot-on position! Potted & landed right inside the ${z.label ?? 'target zone'} (${cueTravel.toFixed(2)}m white travel).`);
              } else {
                setDrillFeedback(`Great pot! White missed the ${z.label ?? 'zone'} by ${(d - z.radius).toFixed(2)}m — try "Apply Tip & Power" or tweak spin/pace.`);
              }
            } else if (cueTravel <= 0.85) {
              setDrillFeedback(`Clean pot! White moved only ${cueTravel.toFixed(2)}m — Ronnie / Ding level control! Tap Next for the next angle.`);
            } else if (cueTravel > 1.55) {
              setDrillFeedback(`Great pot! Notice the white traveled ${cueTravel.toFixed(2)}m — try a softer stun/roll to stay closer.`);
            } else {
              setDrillFeedback(`Clean pot! White traveled ${cueTravel.toFixed(2)}m. Tap Repeat to burn it in or Next to advance.`);
            }
          } else if (shotSummary.cuePotted) {
            setDrillStreak(0);
            setDrillFeedback('In-off! Use slightly more stun or gentle angle so the white stays away from the pocket line.');
          } else if (shotSummary.firstHitColor === null) {
            setDrillStreak(0);
            setDrillFeedback('Missed contact — tap "Ideal" or toggle "Ghost" guide to check the true ghost-ball line.');
          } else {
            setDrillStreak(0);
            setDrillFeedback('Almost! Watch which jaw it grazed — tap "Repeat" to adjust a fraction fuller or thinner.');
          }
        }

        setFrame((prev) => {
          const snapshot: FrameState = {
            ...prev,
            balls: ballsRef.current.map((b) => ({ ...b })),
          };
          const resolved = resolveShot(snapshot, simSummaryRef.current);
          // Host acts as authoritative state sync in Online 1v1 so balls never drift
          if (resolved.mode === 'ONLINE_1V1') {
            if (mpRef.current?.role === 'HOST') {
              mpRef.current.send({ type: 'SYNC_FRAME', frame: resolved });
            } else if (pendingSyncRef.current) {
              const synced = pendingSyncRef.current;
              pendingSyncRef.current = null;
              ballsRef.current = synced.balls.map((b) => ({ ...b }));
              return synced;
            }
          }
          return resolved;
        });
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [frame.phase]);

  // Bot turn thinker (handles normal play, ball-in-hand after player in-off, foul choice & re-spotted black — never freezes!)
  useEffect(() => {
    if (frame.mode !== 'BOT' || frame.currentPlayer !== 1) return;
    if (
      frame.phase !== 'BOT_THINKING' &&
      frame.phase !== 'BALL_IN_HAND' &&
      frame.phase !== 'FOUL_CHOICE'
    ) {
      return;
    }

    const thinkDelay =
      frame.botDifficulty === 'RONNIE' ? 420 : frame.botDifficulty === 'SELBY' ? 1050 : 750;
    const fireDelay =
      frame.botDifficulty === 'RONNIE' ? 380 : frame.botDifficulty === 'SELBY' ? 720 : 580;

    let fireTimer: number | null = null;
    const thinkTimer = window.setTimeout(() => {
      const liveFrame = frameRef.current;
      if (liveFrame.mode !== 'BOT' || liveFrame.currentPlayer !== 1 || simActiveRef.current) return;

      // Auto-concede if the bot has fallen behind 2 snookers (needs 3+ snookers),
      // EXCEPT Mark Selby — "The Jester" never quits and deliberately hunts snookers!
      const ptsLeft = getPointsRemaining(liveFrame);
      const botDeficit = liveFrame.scores[0] - liveFrame.scores[1];
      const botSnookersNeeded =
        botDeficit > ptsLeft && ptsLeft > 0 ? Math.ceil((botDeficit - ptsLeft) / 4) : 0;
      if (liveFrame.botDifficulty !== 'SELBY' && botSnookersNeeded > 2) {
        setFrame((prev) => concedeFrame(prev, 1));
        return;
      }

      // Smartly resolve foul choice if it landed on the bot
      if (liveFrame.phase === 'FOUL_CHOICE') {
        if (liveFrame.lastFoul?.freeBallAvailable) {
          applyFoulActionInternal('FREE_BALL');
        } else if (
          (liveFrame.botDifficulty === 'SELBY' || liveFrame.botDifficulty === 'HARD' || liveFrame.botDifficulty === 'RONNIE') &&
          liveFrame.snookered
        ) {
          applyFoulActionInternal('REPLAY');
        } else {
          applyFoulActionInternal('PLAY');
        }
        return;
      }

      // If bot has ball-in-hand (player scratch, opening break, or re-spotted black tie), self-place inside D visibly!
      const workingBalls = liveFrame.balls.map((b) => ({ ...b }));
      let workingFrame: FrameState = { ...liveFrame, balls: workingBalls };
      const cue = workingBalls.find((b) => b.color === 'cue');
      if (
        cue &&
        (cue.potted ||
          liveFrame.shotCount === 0 ||
          liveFrame.phase === 'BALL_IN_HAND' ||
          liveFrame.lastFoul?.reason.startsWith('In-off'))
      ) {
        if (cue.potted) {
          placeCueBallSafelyInD(workingBalls, cue);
        }
        const bestD = findBestDPlacementForBot(workingFrame);
        if (!hasOverlap(workingBalls, bestD.x, bestD.z, cue.id)) {
          cue.x = bestD.x;
          cue.z = bestD.z;
          cue.y = 0;
        }
        ballsRef.current = workingBalls.map((b) => ({ ...b }));
        workingFrame = { ...workingFrame, balls: workingBalls, phase: 'BOT_THINKING' };
        setFrame((prev) => ({
          ...prev,
          balls: workingBalls.map((b) => ({ ...b })),
          phase: 'BOT_THINKING',
        }));
      }

      const botShot = chooseBotShot(workingFrame, workingFrame.botDifficulty);
      const intent = getLastBotShotIntent();
      if (intent) {
        setFrame((prev) => ({
          ...prev,
          bannerMessage: `${prev.playerNames[1]} · ${intent}`,
        }));
      }
      setShotInput(botShot);
      fireTimer = window.setTimeout(() => {
        const current = frameRef.current;
        if (current.mode !== 'BOT' || current.currentPlayer !== 1 || simActiveRef.current) return;
        const liveCue = ballsRef.current.find((b) => b.color === 'cue');
        if (liveCue && liveCue.potted) {
          placeCueBallSafelyInD(ballsRef.current, liveCue);
        }
        executeShotInternal(botShot, {
          ...current,
          balls: ballsRef.current.map((b) => ({ ...b })),
        });
      }, fireDelay);
    }, thinkDelay);

    return () => {
      window.clearTimeout(thinkTimer);
      if (fireTimer !== null) window.clearTimeout(fireTimer);
    };
  }, [frame.phase, frame.currentPlayer, frame.mode, frame.shotCount, executeShotInternal, applyFoulActionInternal]);

  // Smart turn-start camera alignment:
  // Whenever a turn begins (new frame, after shot simulation, after bot, or after foul choice),
  // automatically align the camera toward the highest-probability legal shot instead of staying
  // stuck on the previous shot's angle (e.g., looking at an empty cushion!).
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    const prevPlayer = prevPlayerRef.current;
    prevPhaseRef.current = frame.phase;
    prevPlayerRef.current = frame.currentPlayer;

    const myTurn =
      frame.mode === 'ONLINE_1V1'
        ? frame.currentPlayer === (netRole === 'HOST' ? 0 : 1)
        : !(frame.mode === 'BOT' && frame.currentPlayer === 1);

    const enteringPlay =
      (frame.phase === 'AIMING' || frame.phase === 'BALL_IN_HAND') &&
      (prevPhase !== frame.phase || prevPlayer !== frame.currentPlayer);

    // Don't hijack aim when transitioning from BALL_IN_HAND -> AIMING (e.g. placing cue ball)
    const comingFromTurnEnd =
      prevPhase === 'MENU' ||
      prevPhase === 'SIMULATING' ||
      prevPhase === 'BOT_THINKING' ||
      prevPhase === 'FOUL_CHOICE' ||
      prevPhase === 'FRAME_OVER' ||
      prevPlayer !== frame.currentPlayer;

    if (myTurn && enteringPlay && comingFromTurnEnd) {
      const smartAngle = getSuggestedAimAngle(frame);
      setShotInput((prev) => ({
        ...prev,
        aimAngle: smartAngle,
        // Reset accidental spin/elevation on new turns (keep in Practice so players can repeat drills)
        spinX: frame.mode === 'PRACTICE' || frame.mode === 'LEARNING' ? prev.spinX : 0,
        spinY: frame.mode === 'PRACTICE' || frame.mode === 'LEARNING' ? prev.spinY : 0,
        elevationDeg: frame.mode === 'PRACTICE' || frame.mode === 'LEARNING' ? prev.elevationDeg : 0,
      }));
      setCamResetToken((t) => t + 1);
    }
  }, [frame, netRole]);

  // Live curved trajectory prediction (includes spin, massé, cushion-stop, and live reach!)
  const prediction = useMemo(() => {
    if (frame.phase !== 'AIMING' && frame.phase !== 'BALL_IN_HAND') {
      return {
        cuePath: [],
        impactPoint: null,
        hitBallId: null,
        hitBallColor: null,
        objectPath: [],
        postCuePath: [],
        isLegalFirstHit: true,
        hitCushionBeforeBall: false,
        cueStopPoint: null,
        canReachTarget: true,
        minPowerToReach: null,
        recommendedPower: null,
      };
    }
    return predictShot(
      frame.balls,
      shotInput,
      (color) =>
        frame.mode === 'PRACTICE' || frame.mode === 'LEARNING'
          ? true
          : isColorLegal(frame, color),
      cuePullPower
    );
  }, [frame, shotInput, cuePullPower]);

  // Desktop keyboard precision aiming (ArrowLeft/Right = 0.02° micro step, Shift = 0.18° fast)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const curr = frameRef.current;
      const myTurn =
        curr.mode === 'ONLINE_1V1'
          ? curr.currentPlayer === (netRole === 'HOST' ? 0 : 1)
          : !(curr.mode === 'BOT' && curr.currentPlayer === 1);
      if (!myTurn || (curr.phase !== 'AIMING' && curr.phase !== 'BALL_IN_HAND')) return;

      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        const step = e.shiftKey ? 0.0032 : 0.00035;
        setShotInput((prev) => ({ ...prev, aimAngle: prev.aimAngle - step }));
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        const step = e.shiftKey ? 0.0032 : 0.00035;
        setShotInput((prev) => ({ ...prev, aimAngle: prev.aimAngle + step }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [netRole]);

  // Handlers
  const handleAimDrag = useCallback((deltaRad: number) => {
    setShotInput((prev) => ({ ...prev, aimAngle: prev.aimAngle + deltaRad }));
  }, []);

  const handlePlaceCueBall = useCallback(
    (x: number, z: number) => {
      const curr = frameRef.current;
      if (curr.mode === 'ONLINE_1V1') {
        const localIdx: 0 | 1 = netRole === 'HOST' ? 0 : 1;
        if (curr.currentPlayer !== localIdx || curr.phase !== 'BALL_IN_HAND') return;
        const now = performance.now();
        if (now - lastPlaceCueSendRef.current >= 80) {
          lastPlaceCueSendRef.current = now;
          mpRef.current?.send({ type: 'PLACE_CUE', x, z, byPlayer: localIdx });
        }
      }
      placeCueBallInternal(x, z, freePlacement);
    },
    [freePlacement, netRole, placeCueBallInternal]
  );

  const handleFoulAction = (action: 'PLAY' | 'FREE_BALL' | 'REPLAY') => {
    if (frame.mode === 'ONLINE_1V1') {
      const localIdx: 0 | 1 = netRole === 'HOST' ? 0 : 1;
      if (frame.currentPlayer !== localIdx) return;
      mpRef.current?.send({ type: 'FOUL_ACTION', action, byPlayer: localIdx });
    }
    applyFoulActionInternal(action);
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const last = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    simActiveRef.current = false;
    ballsRef.current = last.frame.balls.map((b) => ({ ...b }));
    setShotInput(last.shotInput);
    setFrame(last.frame);
  };

  const CAMERA_OPTIONS: Array<{ id: CameraMode; label: string; desc: string }> = [
    { id: 'PLAYER', label: 'Original', desc: 'Behind cue ball' },
    { id: 'OVERHEAD', label: 'Top View', desc: 'Full overhead table' },
    { id: 'BEST', label: 'Best View', desc: 'Object ball to pocket' },
    { id: 'FREE', label: 'Look Around', desc: 'Free 360° orbit' },
  ];

  const activeCameraLabel =
    cameraMode === 'PLAYER'
      ? 'Original'
      : cameraMode === 'OVERHEAD'
      ? 'Top'
      : cameraMode === 'BEST'
      ? 'Best'
      : 'Look';

  const handleSelectCamera = (mode: CameraMode) => {
    setCameraMode(mode);
    setShowCameraMenu(false);
  };

  const handleElevationChange = (deg: number) => {
    setShotInput((prev) => ({ ...prev, elevationDeg: deg }));
  };

  const isLocalTurn =
    frame.mode === 'ONLINE_1V1'
      ? frame.currentPlayer === (netRole === 'HOST' ? 0 : 1)
      : !(frame.mode === 'BOT' && frame.currentPlayer === 1);

  const isSoloMode = frame.mode === 'PRACTICE' || frame.mode === 'LEARNING';
  const isBotTurn = frame.mode === 'BOT' && frame.currentPlayer === 1;
  const activeDrill = DRILLS.find((d) => d.id === drillId) ?? DRILLS[0];
  const avgCueTravel = drillTravelCount > 0 ? drillTravelSum / drillTravelCount : null;

  const canShoot = (frame.phase === 'AIMING' || frame.phase === 'BALL_IN_HAND') && isLocalTurn;
  const canPlaceCue =
    (frame.phase === 'BALL_IN_HAND' && isLocalTurn) || (freePlacement && isSoloMode);

  const aimAnalysis = useMemo(() => {
    if (frame.mode !== 'LEARNING' || !canShoot) return null;
    const cue = frame.balls.find((b) => b.color === 'cue');
    return analyzeAimFraction(
      frame.balls,
      cue,
      shotInput.aimAngle,
      drillTargetBallId,
      drillTargetPocketId
    );
  }, [frame.mode, frame.balls, canShoot, shotInput.aimAngle, drillTargetBallId, drillTargetPocketId]);

  const legalColors = getLegalTargetColors(frame);
  const pointsLeft = getPointsRemaining(frame);
  const scoreDiff = Math.abs(frame.scores[0] - frame.scores[1]);
  const snookersNeeded =
    !isSoloMode && scoreDiff > pointsLeft && pointsLeft > 0
      ? Math.ceil((scoreDiff - pointsLeft) / 4)
      : 0;
  const currentIsTrailing =
    frame.scores[frame.currentPlayer] < frame.scores[frame.currentPlayer === 0 ? 1 : 0];
  const canConcede =
    !isSoloMode && canShoot && currentIsTrailing && snookersNeeded > 2;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#090d0b]">
      {/* Full-viewport 3D Table */}
      <SnookerScene
        ballsRef={ballsRef}
        shotInput={shotInput}
        prediction={prediction}
        cameraMode={cameraMode}
        showCueAndGuides={canShoot}
        cuePullPower={cuePullPower}
        cueStrikeAnimRef={cueStrikeAnimRef}
        ballInHand={frame.phase === 'BALL_IN_HAND' && isLocalTurn}
        freePlacement={freePlacement}
        isSimulating={frame.phase === 'SIMULATING'}
        isBotTurn={isBotTurn}
        guideLevel={frame.mode === 'LEARNING' ? guideLevel : 'FULL'}
        targetZones={frame.mode === 'LEARNING' ? drillZones : undefined}
        camResetToken={camResetToken}
        onCameraViewChange={setCameraViewLabel}
        onAimDrag={handleAimDrag}
        onPlaceCueBall={handlePlaceCueBall}
      />

      {/* Interactive Snooker Academy Coach Panel */}
      {frame.mode === 'LEARNING' && frame.phase !== 'MENU' && (
        <LearningPanel
          activeDrill={activeDrill}
          stepIndex={drillStep}
          drillPrompt={drillPrompt}
          analysis={aimAnalysis}
          guideLevel={guideLevel}
          pottedCount={drillPotted}
          attemptCount={drillAttempts}
          streak={drillStreak}
          avgCueTravel={avgCueTravel}
          feedback={drillFeedback}
          suggestedPower={drillSuggested.power}
          suggestedSpinX={drillSuggested.spinX}
          suggestedSpinY={drillSuggested.spinY}
          onSelectDrill={(id) => loadDrill(id, 0, true)}
          onChangeGuideLevel={setGuideLevel}
          onSnapIdealAim={() => {
            if (!aimAnalysis) return;
            setShotInput((prev) => ({ ...prev, aimAngle: aimAnalysis.idealAimAngle }));
          }}
          onApplySpinPower={() => {
            setShotInput((prev) => ({
              ...prev,
              power: drillSuggested.power,
              spinX: drillSuggested.spinX,
              spinY: drillSuggested.spinY,
            }));
            setShowSpinPad(true);
          }}
          onRepeatShot={() => loadDrill(drillId, drillStep, false)}
          onNextShot={() => loadDrill(drillId, drillStep + 1, false)}
        />
      )}

      {/* TOP SCOREBOARD BAR (visible during gameplay) */}
      {frame.phase !== 'MENU' && (
        <div className="pointer-events-none fixed top-0 inset-x-0 z-20 p-2.5 sm:p-3 flex flex-wrap items-start justify-between gap-2">
          {/* Scoreboard Pill */}
          <div className="pointer-events-auto flex items-center gap-2 sm:gap-3 bg-[#0c1410]/90 backdrop-blur-md border border-[#d4af37]/35 rounded-2xl px-3 py-2 shadow-2xl">
            {/* Player 1 */}
            <div
              className={`flex items-center gap-2 px-2.5 py-1 rounded-xl transition ${
                frame.currentPlayer === 0
                  ? 'bg-[#d4af37]/20 border border-[#d4af37]/50'
                  : 'opacity-70'
              }`}
            >
              <div className="text-left leading-tight">
                <div className="text-[10px] uppercase tracking-wider text-[#d4af37] font-semibold">
                  {frame.playerNames[0]}
                </div>
                <div className="text-lg sm:text-xl font-bold tabular-nums text-white flex items-baseline gap-1.5">
                  {frame.scores[0]}
                  {!isSoloMode && frame.bestOf > 1 && (
                    <span className="text-[11px] font-semibold text-[#d4af37]/90">({frame.framesWon[0]})</span>
                  )}
                </div>
              </div>
            </div>

            {/* Center Info */}
            <div className="flex flex-col items-center px-2 border-x border-white/10 min-w-[96px]">
              {!isSoloMode && frame.bestOf > 1 && (
                <div className="text-[9px] uppercase tracking-[0.14em] text-[#d4af37]/85 font-semibold mb-0.5 tabular-nums">
                  F{frame.frameNumber} · Best of {frame.bestOf}
                </div>
              )}
              <div className="flex items-center gap-1.5">
                {legalColors.slice(0, 1).map((c) => (
                  <span
                    key={c}
                    className="w-2.5 h-2.5 rounded-full border border-white/40 inline-block"
                    style={{ backgroundColor: BALL_HEX[c] }}
                  />
                ))}
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#e5e0d4]">
                  {frame.mode === 'LEARNING' ? activeDrill.category : getBallOnLabel(frame)}
                </span>
              </div>
              <div className="text-[10px] text-[#a7b3ab] tabular-nums mt-0.5">
                Break <strong className="text-emerald-300">{frame.currentBreak}</strong>
                {!isSoloMode && (
                  <> · Left <strong className="text-white">{pointsLeft}</strong></>
                )}
              </div>
              {snookersNeeded > 0 && (
                <div className="text-[9px] text-amber-300 font-semibold mt-0.5">
                  {snookersNeeded} snooker{snookersNeeded > 1 ? 's' : ''} needed
                </div>
              )}
            </div>

            {/* Player 2 / Bot */}
            {!isSoloMode && (
              <div
                className={`flex items-center gap-2 px-2.5 py-1 rounded-xl transition ${
                  frame.currentPlayer === 1
                    ? 'bg-[#d4af37]/20 border border-[#d4af37]/50'
                    : 'opacity-70'
                }`}
              >
                <div className="text-right leading-tight">
                  <div className="text-[10px] uppercase tracking-wider text-[#d4af37] font-semibold">
                    {frame.playerNames[1]}
                  </div>
                  <div className="text-lg sm:text-xl font-bold tabular-nums text-white flex items-baseline justify-end gap-1.5">
                    {frame.bestOf > 1 && (
                      <span className="text-[11px] font-semibold text-[#d4af37]/90">({frame.framesWon[1]})</span>
                    )}
                    {frame.scores[1]}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right Utility Controls */}
          <div className="pointer-events-auto flex items-center gap-1.5">
            {frame.mode === 'ONLINE_1V1' && (
              <div
                className={`h-9 px-2.5 rounded-xl backdrop-blur border text-[11px] font-semibold flex items-center gap-1.5 ${
                  netStatus === 'CONNECTED'
                    ? 'bg-emerald-950/85 border-emerald-500/40 text-emerald-300'
                    : 'bg-amber-950/85 border-amber-500/40 text-amber-300'
                }`}
                title={netDetail || 'Peer-to-peer room status'}
              >
                {netStatus === 'CONNECTED' ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">
                  {roomCode || '1v1'}
                  {netStatus === 'CONNECTED' && netTransport ? ` · ${netTransport === 'P2P' ? 'P2P' : 'Relay'}` : ''}
                </span>
              </div>
            )}

            {isSoloMode && (
              <>
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={history.length === 0 || frame.phase === 'SIMULATING'}
                  className="h-9 px-2.5 rounded-xl bg-[#0c1410]/90 backdrop-blur border border-white/15 text-xs font-medium text-[#e7e2d5] hover:border-[#d4af37]/60 flex items-center gap-1.5 disabled:opacity-35 cursor-pointer"
                  title="Undo last shot"
                >
                  <Undo2 className="w-3.5 h-3.5 text-[#d4af37]" />
                  <span className="hidden sm:inline">Undo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFreePlacement((v) => !v)}
                  className={`h-9 px-2.5 rounded-xl backdrop-blur border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                    freePlacement
                      ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                      : 'bg-[#0c1410]/90 border-white/15 text-[#e7e2d5] hover:border-[#d4af37]/60'
                  }`}
                  title="Click anywhere on table to move cue ball"
                >
                  <Move className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Place Ball</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowSpinPad((v) => !v)}
              className="h-9 px-2.5 rounded-xl bg-[#0c1410]/90 backdrop-blur border border-white/15 text-xs font-medium text-[#e7e2d5] hover:border-[#d4af37]/60 flex items-center gap-1.5 cursor-pointer"
              title="Toggle Spin & Angle panel"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#d4af37]" />
              <span className="hidden sm:inline">Spin</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setShowCameraMenu((v) => !v)}
                className={`h-9 px-2.5 rounded-xl backdrop-blur border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                  cameraMode === 'FREE'
                    ? 'bg-sky-500/25 border-sky-400/70 text-sky-100'
                    : cameraMode === 'BEST'
                    ? 'bg-[#d4af37]/25 border-[#d4af37]/80 text-[#fff4d1]'
                    : 'bg-[#0c1410]/90 border-white/15 text-[#e7e2d5] hover:border-[#d4af37]/60'
                }`}
                title="Camera view options"
              >
                {cameraMode === 'FREE' ? (
                  <Eye className="w-3.5 h-3.5 text-sky-300" />
                ) : (
                  <Camera className="w-3.5 h-3.5 text-[#d4af37]" />
                )}
                <span>{activeCameraLabel}</span>
              </button>

              {showCameraMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowCameraMenu(false)}
                  />
                  <div className="absolute right-0 mt-1.5 w-48 z-40 rounded-2xl bg-[#0e1712]/96 backdrop-blur-md border border-[#d4af37]/40 shadow-2xl p-1.5 space-y-1">
                    {CAMERA_OPTIONS.map((opt) => {
                      const active = cameraMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleSelectCamera(opt.id)}
                          className={`w-full text-left px-2.5 py-2 rounded-xl border transition cursor-pointer flex items-center justify-between gap-2 ${
                            active
                              ? 'bg-[#d4af37]/20 border-[#d4af37]/70 text-[#fff4d1]'
                              : 'border-transparent text-[#d8deda] hover:bg-white/8'
                          }`}
                        >
                          <div className="leading-tight">
                            <div className="text-xs font-semibold">{opt.label}</div>
                            <div className="text-[10px] opacity-70 mt-0.5">{opt.desc}</div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={handleToggleMute}
              className="w-9 h-9 rounded-xl bg-[#0c1410]/90 backdrop-blur border border-white/15 flex items-center justify-center text-[#e7e2d5] hover:border-[#d4af37]/60 cursor-pointer"
              title={muted ? 'Unmute' : 'Mute'}
            >
              {muted ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4 text-[#d4af37]" />}
            </button>

            <button
              type="button"
              onClick={() => startGame(frame.mode, frame.botDifficulty)}
              className="w-9 h-9 rounded-xl bg-[#0c1410]/90 backdrop-blur border border-white/15 flex items-center justify-center text-[#e7e2d5] hover:border-[#d4af37]/60 cursor-pointer"
              title="Re-rack frame"
            >
              <RotateCw className="w-4 h-4 text-[#d4af37]" />
            </button>

            <button
              type="button"
              onClick={() => {
                handleLeaveRoom();
                setFrame((prev) => ({ ...prev, phase: 'MENU' }));
              }}
              className="w-9 h-9 rounded-xl bg-[#0c1410]/90 backdrop-blur border border-white/15 flex items-center justify-center text-[#e7e2d5] hover:border-[#d4af37]/60 cursor-pointer"
              title="Main Menu"
            >
              <Home className="w-4 h-4 text-[#d4af37]" />
            </button>
          </div>
        </div>
      )}

      {/* Status Banner + Concede Option when > 2 snookers needed */}
      {frame.phase !== 'MENU' && (frame.bannerMessage || !isLocalTurn || canConcede) && (
        <div className="pointer-events-none fixed top-[74px] sm:top-[82px] left-1/2 -translate-x-1/2 z-10 max-w-[92vw] flex flex-col items-center gap-1.5">
          {(frame.bannerMessage || !isLocalTurn) && (
            <div className="bg-[#0b130e]/85 backdrop-blur-sm border border-[#d4af37]/25 rounded-full px-4 py-1 text-[11px] sm:text-xs text-[#f0eadc] whitespace-nowrap overflow-hidden text-ellipsis shadow-lg">
              {frame.phase === 'BOT_THINKING'
                ? frame.lastFoul
                  ? `${frame.bannerMessage} · Bot thinking...`
                  : 'Bot is lining up a shot...'
                : frame.mode === 'ONLINE_1V1' && !isLocalTurn && frame.phase !== 'SIMULATING'
                ? `Waiting for ${frame.playerNames[frame.currentPlayer]}'s shot...`
                : canPlaceCue && frame.phase === 'BALL_IN_HAND'
                ? 'Drag cue ball anywhere in the glowing D · Pull cue right to shoot'
                : frame.bannerMessage}
            </div>
          )}
          {canConcede && (
            <button
              type="button"
              onClick={() => setShowConcedeConfirm(true)}
              className="pointer-events-auto flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-amber-950/90 hover:bg-amber-900 border border-amber-400/55 text-amber-200 text-[11px] font-semibold shadow-lg cursor-pointer transition"
            >
              <Flag className="w-3 h-3" />
              Concede Frame ({snookersNeeded} snookers needed)
            </button>
          )}
        </div>
      )}

      {/* CONCEDE CONFIRMATION MODAL */}
      {showConcedeConfirm && frame.phase !== 'MENU' && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#101a14] border border-amber-400/45 rounded-3xl p-6 max-w-sm w-full shadow-2xl text-center">
            <Flag className="w-8 h-8 text-amber-400 mx-auto mb-2" />
            <h3 className="font-display text-2xl font-bold text-white mb-1">Concede Frame?</h3>
            <p className="text-xs text-[#cfc9ba] mb-5">
              You need <strong className="text-amber-300">{snookersNeeded} snookers</strong> to tie.
              Award Frame {frame.frameNumber} to{' '}
              <strong className="text-white">
                {frame.playerNames[frame.currentPlayer === 0 ? 1 : 0]}
              </strong>
              ?
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={handleConcedeFrame}
                className="flex-1 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#111713] font-bold text-sm cursor-pointer"
              >
                Concede Frame
              </button>
              <button
                type="button"
                onClick={() => setShowConcedeConfirm(false)}
                className="flex-1 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-sm cursor-pointer"
              >
                Keep Playing
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Subtle Camera View Mode Toast when dragging vertically */}
      {frame.phase !== 'MENU' && cameraViewLabel && (
        <div className="pointer-events-none fixed bottom-16 left-1/2 -translate-x-1/2 z-30">
          <div className="bg-[#0b130e]/90 backdrop-blur-md border border-[#d4af37]/40 rounded-full px-3.5 py-1 text-[11px] font-semibold text-[#fff1c2] shadow-xl">
            {cameraViewLabel}
          </div>
        </div>
      )}

      {/* LEFT SIDE: Collapsible Cue Tip Spin & Elevation Angle Pad (compact cue-ball button on mobile!) */}
      {frame.phase !== 'MENU' && (
        <div className="fixed left-3 bottom-20 sm:bottom-5 z-20">
          {showSpinPad ? (
            <SpinElevationPad
              spinX={shotInput.spinX}
              spinY={shotInput.spinY}
              elevationDeg={shotInput.elevationDeg}
              onSpinChange={(spinX, spinY) => setShotInput((prev) => ({ ...prev, spinX, spinY }))}
              onElevationChange={handleElevationChange}
              onClose={() => setShowSpinPad(false)}
              disabled={!canShoot}
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowSpinPad(true)}
              className="relative w-14 h-14 sm:w-16 sm:h-16 rounded-full shadow-2xl border-2 border-[#d4af37]/55 hover:border-[#f0d16e] active:scale-95 transition cursor-pointer flex items-center justify-center"
              style={{
                background:
                  'radial-gradient(circle at 34% 28%, #ffffff 0%, #f1ece1 45%, #c7beb0 82%, #7d766b 100%)',
                boxShadow: 'inset 0 -4px 10px rgba(0,0,0,0.35), 0 6px 18px rgba(0,0,0,0.55)',
              }}
              title="Open Cue Tip Spin & Angle controls"
              aria-label="Open Cue Tip Spin and Angle controls"
            >
              {/* Crosshair */}
              <span className="absolute inset-x-2.5 top-1/2 h-px bg-black/15 -translate-y-1/2 pointer-events-none" />
              <span className="absolute inset-y-2.5 left-1/2 w-px bg-black/15 -translate-x-1/2 pointer-events-none" />
              {/* Live red tip offset dot */}
              <span
                className="absolute w-3 h-3 rounded-full bg-red-600 border-2 border-white shadow -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                style={{
                  left: `${50 + shotInput.spinX * 32}%`,
                  top: `${50 - shotInput.spinY * 32}%`,
                }}
              />
              {/* Active elevation pill */}
              {shotInput.elevationDeg > 0 && (
                <span className="absolute -top-1.5 -right-1.5 px-1.5 py-0.5 rounded-full bg-sky-500 text-white text-[9px] font-bold shadow">
                  {shotInput.elevationDeg}°
                </span>
              )}
              <span className="absolute -bottom-5 text-[9px] font-bold uppercase tracking-[0.12em] text-[#fff1c2] bg-black/65 px-2 py-0.5 rounded-full whitespace-nowrap pointer-events-none">
                Spin
              </span>
            </button>
          )}
        </div>
      )}

      {/* BOTTOM CENTER: Brass Fine-Tune Aim Wheel */}
      {frame.phase !== 'MENU' && (
        <div className="fixed bottom-3 left-1/2 -translate-x-1/2 z-20">
          <AimWheel
            aimAngle={shotInput.aimAngle}
            onNudge={handleAimDrag}
            disabled={!canShoot}
          />
        </div>
      )}

      {/* RIGHT SIDE: Real-Time Pull-Back Cue Stick with Power Learning Markers */}
      {frame.phase !== 'MENU' && (
        <div className="fixed right-3 bottom-20 sm:bottom-5 z-20">
          <CuePowerControl
            power={cuePullPower}
            minPowerToReach={prediction.minPowerToReach}
            recommendedPower={prediction.recommendedPower}
            lastShotPower={lastShotPower}
            canReachTarget={prediction.canReachTarget}
            hasTargetBall={Boolean(prediction.hitBallId)}
            disabled={!canShoot}
            onPowerChange={(p) => {
              setCuePullPower(p);
              if (p > 0.05) {
                setShotInput((prev) => ({ ...prev, power: p }));
              }
            }}
            onShoot={(firedPower) => {
              setCuePullPower(0);
              const shotToFire: ShotInput = { ...shotInput, power: firedPower };
              setShotInput(shotToFire);
              executeShot(shotToFire, frame);
            }}
          />
        </div>
      )}

      {/* FOUL CHOICE MODAL */}
      {frame.phase === 'FOUL_CHOICE' && frame.lastFoul && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#101a14] border border-[#d4af37]/45 rounded-3xl p-6 max-w-md w-full shadow-2xl">
            <div className="flex items-center gap-2.5 text-amber-400 mb-2">
              <ShieldAlert className="w-6 h-6" />
              <h2 className="font-display text-2xl font-bold text-white">
                Foul · +{frame.lastFoul.points} Points
              </h2>
            </div>
            <p className="text-sm text-[#d4cec0] mb-4">{frame.lastFoul.reason}</p>
            {frame.lastFoul.isMiss && (
              <p className="text-xs text-amber-300 mb-4">
                Consecutive misses: {frame.lastFoul.missCount} / 3
                {frame.lastFoul.missCount === 2 ? ' — One more awards the frame!' : ''}
              </p>
            )}

            {frame.mode === 'ONLINE_1V1' && !isLocalTurn ? (
              <p className="text-sm text-[#c7c0b0] italic">
                Waiting for {frame.playerNames[frame.currentPlayer]} to decide...
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => handleFoulAction('PLAY')}
                  className="w-full py-2.5 rounded-xl bg-[#d4af37] text-[#111713] font-bold text-sm hover:bg-[#e5c452] cursor-pointer"
                >
                  Play from here
                </button>

                {frame.lastFoul.freeBallAvailable && (
                  <button
                    type="button"
                    onClick={() => handleFoulAction('FREE_BALL')}
                    className="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-500 cursor-pointer"
                  >
                    Take Free Ball (Snookered after foul)
                  </button>
                )}

                {frame.lastFoul.canAskReplay && (
                  <button
                    type="button"
                    onClick={() => handleFoulAction('REPLAY')}
                    className="w-full py-2.5 rounded-xl bg-white/10 border border-white/15 text-white font-semibold text-sm hover:bg-white/20 cursor-pointer"
                  >
                    Put opponent back in (replace balls)
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* FRAME / MATCH OVER MODAL */}
      {frame.phase === 'FRAME_OVER' && (
        <div className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#101a14] border border-[#d4af37]/50 rounded-3xl p-7 max-w-md w-full text-center shadow-2xl">
            <Trophy className="w-12 h-12 text-[#d4af37] mx-auto mb-3" />
            <h2 className="font-display text-3xl font-bold text-white mb-1">
              {frame.bestOf > 1 && frame.matchWinner !== null
                ? 'Match Complete'
                : frame.bestOf > 1
                ? `Frame ${frame.frameNumber} Complete`
                : 'Frame Complete'}
            </h2>
            {frame.bestOf > 1 && (
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-[#d4af37] mb-2 tabular-nums">
                Match {frame.framesWon[0]} – {frame.framesWon[1]} · Best of {frame.bestOf} (First to {frame.framesToWin})
              </div>
            )}
            <p className="text-sm text-[#cfc9ba] mb-5">{frame.bannerMessage}</p>
            <div className="grid grid-cols-2 gap-3 mb-6">
              <div className="bg-black/30 rounded-2xl p-3 border border-white/10">
                <div className="text-[11px] uppercase text-[#d4af37]">{frame.playerNames[0]}</div>
                <div className="text-2xl font-bold text-white tabular-nums">
                  {frame.scores[0]}
                </div>
                {frame.bestOf > 1 && (
                  <div className="text-[11px] font-semibold text-emerald-300 tabular-nums">
                    Frames: {frame.framesWon[0]}
                  </div>
                )}
                <div className="text-[10px] text-[#9aa89e]">High Break: {frame.highestBreak[0]}</div>
              </div>
              <div className="bg-black/30 rounded-2xl p-3 border border-white/10">
                <div className="text-[11px] uppercase text-[#d4af37]">{frame.playerNames[1]}</div>
                <div className="text-2xl font-bold text-white tabular-nums">
                  {frame.scores[1]}
                </div>
                {frame.bestOf > 1 && (
                  <div className="text-[11px] font-semibold text-emerald-300 tabular-nums">
                    Frames: {frame.framesWon[1]}
                  </div>
                )}
                <div className="text-[10px] text-[#9aa89e]">High Break: {frame.highestBreak[1]}</div>
              </div>
            </div>
            <div className="flex gap-2.5">
              {frame.bestOf > 1 && frame.matchWinner === null ? (
                <button
                  type="button"
                  disabled={frame.mode === 'ONLINE_1V1' && netRole === 'GUEST'}
                  onClick={handleNextFrame}
                  className="flex-1 py-3 rounded-xl bg-[#d4af37] text-[#111713] font-bold text-sm hover:bg-[#e7c655] disabled:opacity-55 cursor-pointer"
                >
                  {frame.mode === 'ONLINE_1V1' && netRole === 'GUEST'
                    ? 'Waiting for Host...'
                    : `Start Frame ${frame.frameNumber + 1}`}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={frame.mode === 'ONLINE_1V1' && netRole === 'GUEST'}
                  onClick={() => startGame(frame.mode, frame.botDifficulty)}
                  className="flex-1 py-3 rounded-xl bg-[#d4af37] text-[#111713] font-bold text-sm hover:bg-[#e7c655] disabled:opacity-55 cursor-pointer"
                >
                  {frame.mode === 'ONLINE_1V1' && netRole === 'GUEST'
                    ? 'Waiting for Host...'
                    : frame.bestOf > 1
                    ? 'Play New Match'
                    : 'Play Another Frame'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  handleLeaveRoom();
                  setFrame((prev) => ({ ...prev, phase: 'MENU' }));
                }}
                className="px-4 py-3 rounded-xl bg-white/10 text-white text-sm font-semibold hover:bg-white/20 cursor-pointer"
              >
                Menu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ONLINE 1v1 FREE P2P ROOM MODAL */}
      {showOnlineModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#101a14] border border-[#d4af37]/45 rounded-3xl p-6 max-w-md w-full shadow-2xl relative">
            <button
              type="button"
              onClick={() => setShowOnlineModal(false)}
              className="absolute top-4 right-4 w-8 h-8 rounded-lg bg-white/5 hover:bg-white/15 flex items-center justify-center text-[#c7c0b0] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2.5 mb-1">
              <Link2 className="w-5 h-5 text-[#d4af37]" />
              <h3 className="font-display text-2xl font-bold text-white">Online 1v1 Room</h3>
            </div>
            <p className="text-xs text-[#b7c1ba] mb-4">
              Live 1v1 with automatic P2P + Cloud Relay — works across Wi-Fi, 4G/5G &amp; iPads with no sign-in.
            </p>

            {/* Display Name */}
            <label className="block mb-4">
              <span className="text-[10px] uppercase tracking-[0.14em] text-[#d4af37] font-semibold">
                Your Name
              </span>
              <input
                type="text"
                maxLength={16}
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="Enter your name"
                className="mt-1 w-full px-3.5 py-2.5 rounded-xl bg-black/35 border border-white/15 text-sm text-white focus:outline-none focus:border-[#d4af37]"
              />
            </label>

            {/* Match Format (Host sets Best of N & First to K) */}
            <div className="mb-4 bg-black/25 border border-white/10 rounded-2xl p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] uppercase tracking-[0.14em] text-[#d4af37] font-semibold">
                  Match Format
                </span>
                <span className="text-[10px] text-[#cfd6d1] tabular-nums">
                  Best of <strong>{matchBestOf}</strong> · First to <strong>{matchToWin}</strong>
                </span>
              </div>
              <div className="flex gap-1.5 mb-2">
                {[1, 3, 5, 7, 9, 11].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => handleSetBestOf(n)}
                    className={`flex-1 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer tabular-nums ${
                      matchBestOf === n
                        ? 'bg-[#d4af37]/25 border-[#d4af37] text-[#fff4d1]'
                        : 'bg-black/30 border-white/10 text-[#b5bfb8] hover:border-white/25'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="flex items-center justify-between bg-black/30 rounded-lg px-2 py-1 border border-white/10">
                  <span className="text-[#b5bfb8]">Best of</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => handleSetBestOf(matchBestOf - 2)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">-</button>
                    <span className="w-5 text-center font-bold text-white tabular-nums">{matchBestOf}</span>
                    <button type="button" onClick={() => handleSetBestOf(matchBestOf + 2)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">+</button>
                  </div>
                </div>
                <div className="flex items-center justify-between bg-black/30 rounded-lg px-2 py-1 border border-white/10">
                  <span className="text-[#b5bfb8]">To win</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => handleSetFramesToWin(matchToWin - 1)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">-</button>
                    <span className="w-5 text-center font-bold text-white tabular-nums">{matchToWin}</span>
                    <button type="button" onClick={() => handleSetFramesToWin(matchToWin + 1)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">+</button>
                  </div>
                </div>
              </div>
            </div>

            {/* Waiting as Host */}
            {netRole === 'HOST' && roomCode && netStatus !== 'ERROR' ? (
              <div className="bg-black/35 border border-[#d4af37]/35 rounded-2xl p-4 text-center mb-3">
                <div className="text-[10px] uppercase tracking-[0.18em] text-[#b7c1ba] mb-1">
                  Share Room Code
                </div>
                <div className="text-3xl font-bold tracking-[0.22em] text-[#fff2c2] mb-3">
                  {roomCode}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleShareInvite}
                    className="flex-1 py-2 rounded-xl bg-[#d4af37] text-[#111713] font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {copiedKey === 'LINK' ? <Check className="w-3.5 h-3.5" /> : <Share2 className="w-3.5 h-3.5" />}
                    {copiedKey === 'LINK' ? 'Link Copied!' : 'Share Invite'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy('LINK')}
                    className="px-3 py-2 rounded-xl bg-white/10 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    title="Copy invite link"
                  >
                    {copiedKey === 'LINK' ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                    Link
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy('CODE')}
                    className="px-3 py-2 rounded-xl bg-white/10 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                    title="Copy room code"
                  >
                    {copiedKey === 'CODE' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Code
                  </button>
                </div>
                <div className="mt-3 text-[11px] text-emerald-300 animate-pulse">
                  {netDetail || 'Waiting for your friend to join...'}
                  {netTransport && netStatus === 'WAITING' && (
                    <span className="ml-1.5 text-[10px] text-[#b7c1ba] font-normal">
                      ({netTransport === 'P2P' ? 'Direct P2P' : 'Cloud Relay ready'})
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleLeaveRoom}
                  className="mt-2 text-[11px] text-[#9aa89e] hover:text-white underline cursor-pointer"
                >
                  Cancel Room
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={handleHostRoom}
                  className="w-full py-3 rounded-xl bg-gradient-to-b from-[#e5c158] to-[#b88f1e] text-[#101712] font-bold text-sm shadow-lg cursor-pointer"
                >
                  Create New Room Link
                </button>

                <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest text-white/35">
                  <div className="flex-1 h-px bg-white/10" /> or join <div className="flex-1 h-px bg-white/10" />
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={6}
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                    placeholder="ROOM CODE"
                    className="flex-1 px-3.5 py-2.5 rounded-xl bg-black/35 border border-white/15 text-sm uppercase tracking-[0.2em] text-center text-white focus:outline-none focus:border-[#d4af37]"
                  />
                  <button
                    type="button"
                    disabled={joinCode.length < 4 || netStatus === 'CONNECTING'}
                    onClick={handleJoinRoom}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm disabled:opacity-40 cursor-pointer"
                  >
                    Join
                  </button>
                </div>

                {netStatus === 'CONNECTING' && (
                  <div className="text-center space-y-1">
                    <p className="text-xs text-sky-300 animate-pulse">{netDetail || 'Connecting...'}</p>
                    <button
                      type="button"
                      onClick={handleLeaveRoom}
                      className="text-[11px] text-[#9aa89e] hover:text-white underline cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {netStatus === 'CONNECTED' && (
                  <p className="text-xs text-emerald-300 text-center">
                    {netDetail || 'Connected! Starting match...'}
                  </p>
                )}
                {netStatus === 'ERROR' && (
                  <p className="text-xs text-red-400 text-center">{netDetail}</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* FULL-SCREEN WELCOME / MODE MENU */}
      {frame.phase === 'MENU' && (
        <div className="fixed inset-0 z-30 bg-gradient-to-t from-[#080d0a]/95 via-[#09110c]/75 to-[#09110c]/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="max-w-xl w-full max-h-[92vh] overflow-y-auto bg-[#0e1712]/92 border border-[#d4af37]/40 rounded-3xl p-5 sm:p-7 shadow-2xl">
            <div className="flex items-center gap-2 text-[#d4af37] text-[11px] font-semibold uppercase tracking-[0.22em] mb-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Official 15-Red British Snooker
            </div>
            <h1 className="font-display text-3xl sm:text-5xl font-bold text-white tracking-tight mb-1.5">
              Crucible 147
            </h1>
            <p className="text-xs sm:text-sm text-[#c8c2b4] mb-4 leading-relaxed">
              Realistic 3D physics with curved spin guidelines, cue elevation for swerve &amp; massé
              shots, fine-tune aim wheel, full rules engine, and zero paywalls.
            </p>

            {/* Opponent Selector */}
            <div className="mb-3.5">
              <div className="text-[10px] uppercase tracking-[0.16em] text-[#d4af37] font-semibold mb-1.5">
                Choose Opponent
              </div>
              <div className="grid grid-cols-3 gap-2 mb-2">
                {(
                  [
                    { id: 'EASY', label: 'Easy', sub: 'Casual play' },
                    { id: 'MEDIUM', label: 'Medium', sub: '30–50 break' },
                    { id: 'HARD', label: 'Hard', sub: '60+ break' },
                  ] as Array<{ id: BotDifficulty; label: string; sub: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSelectedBotDiff(opt.id)}
                    className={`py-1.5 px-1.5 rounded-xl border transition cursor-pointer text-center ${
                      selectedBotDiff === opt.id
                        ? 'bg-[#d4af37]/25 border-[#d4af37] text-[#fff4d1]'
                        : 'bg-black/25 border-white/10 text-[#b5bfb8] hover:border-white/25'
                    }`}
                  >
                    <div className="text-xs font-bold leading-tight">{opt.label}</div>
                    <div className="text-[9px] opacity-75 mt-0.5">{opt.sub}</div>
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'RONNIE', label: "Ronnie O'Sullivan", sub: 'Master cue control · 100+ breaks' },
                    { id: 'SELBY', label: 'Mark Selby', sub: 'Ultimate safety & snookers' },
                  ] as Array<{ id: BotDifficulty; label: string; sub: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSelectedBotDiff(opt.id)}
                    className={`py-1.5 px-2.5 rounded-xl border transition cursor-pointer text-center ${
                      selectedBotDiff === opt.id
                        ? opt.id === 'RONNIE'
                          ? 'bg-red-500/20 border-red-400 text-red-100'
                          : 'bg-sky-500/20 border-sky-400 text-sky-100'
                        : 'bg-black/25 border-white/10 text-[#b5bfb8] hover:border-white/25'
                    }`}
                  >
                    <div className="text-xs font-bold leading-tight">{opt.label}</div>
                    <div className="text-[9px] opacity-80 mt-0.5">{opt.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Match Format (Applies to Bot, Local 1v1, and Online 1v1) */}
            <div className="mb-4 bg-black/25 border border-white/10 rounded-2xl p-2.5">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] uppercase tracking-[0.16em] text-[#d4af37] font-semibold">
                  Match Format
                </span>
                <span className="text-[10px] text-[#cfd6d1] tabular-nums">
                  Best of <strong>{matchBestOf}</strong> · First to <strong>{matchToWin}</strong> wins
                </span>
              </div>
              <div className="flex gap-1.5 mb-2">
                {[1, 3, 5, 7, 9, 11].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => handleSetBestOf(n)}
                    className={`flex-1 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer tabular-nums ${
                      matchBestOf === n
                        ? 'bg-[#d4af37]/25 border-[#d4af37] text-[#fff4d1]'
                        : 'bg-black/30 border-white/10 text-[#b5bfb8] hover:border-white/25'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="flex items-center justify-between bg-black/30 rounded-lg px-2 py-1 border border-white/10">
                  <span className="text-[#b5bfb8]">Total frames</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => handleSetBestOf(matchBestOf - 2)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">-</button>
                    <span className="w-5 text-center font-bold text-white tabular-nums">{matchBestOf}</span>
                    <button type="button" onClick={() => handleSetBestOf(matchBestOf + 2)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">+</button>
                  </div>
                </div>
                <div className="flex items-center justify-between bg-black/30 rounded-lg px-2 py-1 border border-white/10">
                  <span className="text-[#b5bfb8]">Frames to win</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => handleSetFramesToWin(matchToWin - 1)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">-</button>
                    <span className="w-5 text-center font-bold text-white tabular-nums">{matchToWin}</span>
                    <button type="button" onClick={() => handleSetFramesToWin(matchToWin + 1)} className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-white font-bold cursor-pointer">+</button>
                  </div>
                </div>
              </div>
            </div>

            {/* Mode Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => startGame('BOT', selectedBotDiff)}
                className="p-3.5 rounded-2xl bg-gradient-to-br from-[#e5c158] to-[#b58d1b] text-[#101712] text-left hover:brightness-105 transition shadow-xl cursor-pointer"
              >
                <Bot className="w-5 h-5 mb-1.5" />
                <div className="font-bold text-base">Vs {BOT_DISPLAY_NAMES[selectedBotDiff]}</div>
                <div className="text-xs opacity-80">
                  Best of {matchBestOf} · First to {matchToWin}
                </div>
              </button>

              <button
                type="button"
                onClick={() => startGame('PRACTICE')}
                className="p-4 rounded-2xl bg-white/8 border border-white/15 text-white text-left hover:border-[#d4af37]/60 hover:bg-white/12 transition cursor-pointer"
              >
                <Crosshair className="w-5 h-5 text-[#d4af37] mb-2" />
                <div className="font-bold text-base">Solo Practice</div>
                <div className="text-xs text-[#b7c1ba]">Undo shots, free ball placement</div>
              </button>

              <button
                type="button"
                onClick={() => startGame('LOCAL_1V1')}
                className="p-4 rounded-2xl bg-white/8 border border-white/15 text-white text-left hover:border-[#d4af37]/60 hover:bg-white/12 transition cursor-pointer"
              >
                <Users className="w-5 h-5 text-emerald-400 mb-2" />
                <div className="font-bold text-base">Local 1v1</div>
                <div className="text-xs text-[#b7c1ba]">Pass &amp; play on one device</div>
              </button>

              <button
                type="button"
                onClick={() => setShowOnlineModal(true)}
                className="p-4 rounded-2xl bg-white/8 border border-[#d4af37]/45 text-white text-left hover:bg-[#d4af37]/10 transition cursor-pointer"
              >
                <Link2 className="w-5 h-5 text-sky-400 mb-2" />
                <div className="font-bold text-base">Online 1v1</div>
                <div className="text-xs text-[#b7c1ba]">Free room link · live WebRTC</div>
              </button>
            </div>

            <button
              type="button"
              onClick={() => startGame('LEARNING')}
              className="mt-2.5 w-full p-3.5 rounded-2xl bg-gradient-to-r from-emerald-900/70 to-[#142c20]/90 border border-emerald-400/50 hover:border-emerald-300 text-left text-white flex items-center justify-between gap-3 transition cursor-pointer shadow-lg"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
                  <GraduationCap className="w-5 h-5 text-emerald-300" />
                </div>
                <div>
                  <div className="font-bold text-sm sm:text-base flex items-center gap-2">
                    Snooker Academy
                    <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-400/20 text-emerald-200 font-semibold">
                      Learn Mode
                    </span>
                  </div>
                  <div className="text-[11px] text-[#b8cfc2]">
                    9 real-life drills · Angle ladder, red→colour, spin &amp; power breaks, ghost &amp; blind mode
                  </div>
                </div>
              </div>
              <span className="text-xs font-semibold text-emerald-300 shrink-0 hidden sm:inline">Start →</span>
            </button>

            <InstallAppButton />
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
