import Peer, { type DataConnection } from 'peerjs';
import { MqttWssRelay } from './mqttRelay';
import type { FrameState, ShotInput } from './types';

export type NetRole = 'HOST' | 'GUEST' | null;
export type NetStatus = 'DISCONNECTED' | 'CONNECTING' | 'WAITING' | 'CONNECTED' | 'ERROR';
export type NetTransport = 'P2P' | 'RELAY' | null;

export type NetMessage =
  | { type: 'JOIN'; name: string }
  | { type: 'START'; frame: FrameState }
  | { type: 'SHOT'; input: ShotInput; byPlayer: 0 | 1; cuePos?: { x: number; z: number } }
  | { type: 'PLACE_CUE'; x: number; z: number; byPlayer: 0 | 1 }
  | { type: 'FOUL_ACTION'; action: 'PLAY' | 'FREE_BALL' | 'REPLAY'; byPlayer: 0 | 1 }
  | { type: 'CONCEDE'; byPlayer: 0 | 1 }
  | { type: 'NEXT_FRAME'; frame: FrameState }
  | { type: 'SYNC_FRAME'; frame: FrameState }
  | { type: 'RERACK'; frame: FrameState }
  | { type: 'PING' }
  | { type: 'PONG' }
  | { type: 'BYE' };

interface NetEnvelope {
  v: 1;
  from: string;
  id: string;
  msg: NetMessage;
}

const PEER_PREFIX = 'crucible147-';
const RELAY_PREFIX = 'crucible-147/v1/room/';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Live public STUN servers (dropped dead PeerJS eu-0/us-0 TURN hosts)
const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

function makeShortId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

export function buildInviteUrl(roomCode: string): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.searchParams.set('room', roomCode);
  return url.toString();
}

export function readRoomCodeFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const code = new URLSearchParams(window.location.search).get('room');
  if (!code) return null;
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || null;
}

export interface MultiplayerCallbacks {
  onStatusChange: (status: NetStatus, detail?: string, transport?: NetTransport) => void;
  onMessage: (msg: NetMessage) => void;
  onPeerConnected: () => void;
  onPeerDisconnected: () => void;
}

/**
 * Dual-transport multiplayer for Online 1v1:
 * - Launches BOTH PeerJS WebRTC (direct P2P, JSON serialization for iOS Safari)
 *   AND a firewall-proof MQTT-over-WSS relay (ports 8081/8884/8084) in parallel.
 * - Whichever connects first wins immediately with message-ID deduplication,
 *   so players never get stuck on "Connecting..." across Wi-Fi / 4G / 5G / iPad Safari.
 */
export class SnookerMultiplayer {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private relay: MqttWssRelay | null = null;
  private callbacks: MultiplayerCallbacks;

  public role: NetRole = null;
  public roomCode: string | null = null;
  public activeTransport: NetTransport = null;

  private sessionId = makeShortId();
  private msgCounter = 0;
  private seenIds = new Set<string>();
  private seenOrder: string[] = [];

  private peerReady = false;
  private relayReady = false;
  private peerFailed = false;
  private relayFailed = false;
  private handshakeComplete = false;
  private disconnectNotified = false;
  private lastJoinName = 'Friend';
  private lastHostGuestId: string | null = null;

  private pingTimer: number | null = null;
  private joinRetryTimer: number | null = null;
  private connectTimeoutTimer: number | null = null;
  private lastPongAt = 0;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  private getPubTopic(): string {
    return `${RELAY_PREFIX}${this.roomCode}/${this.role === 'HOST' ? 'to-guest' : 'to-host'}`;
  }

  private getSubTopic(): string {
    return `${RELAY_PREFIX}${this.roomCode}/${this.role === 'HOST' ? 'to-host' : 'to-guest'}`;
  }

  private markSeen(id: string): boolean {
    if (this.seenIds.has(id)) return false;
    this.seenIds.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > 256) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenIds.delete(oldest);
    }
    return true;
  }

  private wrapEnvelope(msg: NetMessage): NetEnvelope {
    const id = `${this.sessionId}-${++this.msgCounter}`;
    return { v: 1, from: this.sessionId, id, msg };
  }

  private unwrapIncoming(raw: unknown): { from: string; msg: NetMessage } | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (obj.v === 1 && typeof obj.from === 'string' && typeof obj.id === 'string' && obj.msg && typeof obj.msg === 'object') {
      if (obj.from === this.sessionId) return null;
      if (!this.markSeen(obj.id)) return null;
      return { from: obj.from, msg: obj.msg as NetMessage };
    }
    // Backwards compatibility if older client sends raw NetMessage
    if (typeof obj.type === 'string') {
      return { from: 'legacy', msg: obj as unknown as NetMessage };
    }
    return null;
  }

  public hostRoom(customCode?: string): string {
    this.destroy();
    const code = (customCode || generateRoomCode()).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    this.sessionId = makeShortId();
    this.role = 'HOST';
    this.roomCode = code;
    this.peerReady = false;
    this.relayReady = false;
    this.peerFailed = false;
    this.relayFailed = false;
    this.handshakeComplete = false;
    this.disconnectNotified = false;
    this.lastHostGuestId = null;

    this.callbacks.onStatusChange('CONNECTING', 'Opening room...', null);

    // 1. Start firewall-proof WSS relay immediately
    const relay = new MqttWssRelay(this.getSubTopic(), `h_${code}_${this.sessionId}`, {
      onReady: () => {
        if (this.relay !== relay) return;
        this.relayReady = true;
        if (!this.handshakeComplete) {
          this.callbacks.onStatusChange(
            'WAITING',
            'Room ready! Share code or link with your friend.',
            this.conn?.open ? 'P2P' : 'RELAY'
          );
        }
      },
      onMessage: (_topic, payload) => {
        if (this.relay !== relay) return;
        try {
          const parsed = JSON.parse(payload);
          this.handleIncoming(parsed, 'RELAY');
        } catch {
          // ignore malformed packet
        }
      },
      onError: () => {
        if (this.relay !== relay) return;
        this.relayFailed = true;
        if (!this.peerReady && this.peerFailed && !this.handshakeComplete) {
          this.callbacks.onStatusChange('ERROR', 'Unable to open room — check your internet connection.', null);
        }
      },
    });
    this.relay = relay;
    relay.connect();

    // 2. Start PeerJS direct WebRTC in parallel (bonus direct low-latency link)
    try {
      const peer = new Peer(`${PEER_PREFIX}${code}`, {
        debug: 0,
        secure: true,
        config: RTC_CONFIG,
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.peer !== peer) return;
        this.peerReady = true;
        if (!this.handshakeComplete) {
          this.callbacks.onStatusChange('WAITING', 'Room ready! Share code or link with your friend.', this.activeTransport ?? (this.relayReady ? 'RELAY' : 'P2P'));
        }
      });

      peer.on('connection', (incoming) => {
        if (this.peer !== peer) return;
        this.attachPeerConnection(incoming);
      });

      peer.on('disconnected', () => {
        if (this.peer !== peer) return;
        try { peer.reconnect(); } catch { /* ignore */ }
      });

      peer.on('error', (err) => {
        if (this.peer !== peer) return;
        if (err.type === 'unavailable-id' && !this.relayReady) {
          // Another host may hold the PeerJS ID, but relay uses the room code cleanly
          this.peerFailed = true;
          return;
        }
        this.peerFailed = true;
        if (!this.relayReady && this.relayFailed && !this.handshakeComplete) {
          this.callbacks.onStatusChange('ERROR', `Connection issue: ${err.type || 'network error'}`, null);
        }
      });
    } catch {
      this.peerFailed = true;
    }

    return code;
  }

  public joinRoom(rawCode: string, displayName: string): void {
    this.destroy();
    const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length < 4) {
      this.callbacks.onStatusChange('ERROR', 'Enter a valid 6-character room code.', null);
      return;
    }

    this.sessionId = makeShortId();
    this.role = 'GUEST';
    this.roomCode = code;
    this.lastJoinName = displayName.trim() || 'Friend';
    this.peerReady = false;
    this.relayReady = false;
    this.peerFailed = false;
    this.relayFailed = false;
    this.handshakeComplete = false;
    this.disconnectNotified = false;

    this.callbacks.onStatusChange('CONNECTING', `Connecting to room ${code}...`, null);

    // 1. Start firewall-proof WSS relay immediately & send JOIN retries until START arrives
    const relay = new MqttWssRelay(this.getSubTopic(), `g_${code}_${this.sessionId}`, {
      onReady: () => {
        if (this.relay !== relay) return;
        this.relayReady = true;
        if (!this.handshakeComplete) {
          this.callbacks.onStatusChange('CONNECTING', `Joining room ${code}...`, 'RELAY');
          this.sendJoinViaActiveChannels();
          this.startJoinRetries();
        }
      },
      onMessage: (_topic, payload) => {
        if (this.relay !== relay) return;
        try {
          const parsed = JSON.parse(payload);
          this.handleIncoming(parsed, 'RELAY');
        } catch {
          // ignore malformed packet
        }
      },
      onError: () => {
        if (this.relay !== relay) return;
        this.relayFailed = true;
        if (this.peerFailed && !this.handshakeComplete) {
          this.clearConnectTimeout();
          this.callbacks.onStatusChange('ERROR', 'Unable to reach game servers — check your internet.', null);
        }
      },
    });
    this.relay = relay;
    relay.connect();

    // 2. Also attempt direct PeerJS WebRTC (JSON serialization avoids iOS Safari BinaryPack issues)
    try {
      const peer = new Peer({
        debug: 0,
        secure: true,
        config: RTC_CONFIG,
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.peer !== peer) return;
        this.peerReady = true;
        if (this.handshakeComplete && this.activeTransport === 'RELAY') return;
        try {
          const conn = peer.connect(`${PEER_PREFIX}${code}`, {
            reliable: true,
            serialization: 'json',
          });
          this.attachPeerConnection(conn, () => {
            if (!this.handshakeComplete) {
              this.sendJoinViaActiveChannels();
              this.startJoinRetries();
            }
          });
        } catch {
          this.peerFailed = true;
        }
      });

      peer.on('disconnected', () => {
        if (this.peer !== peer) return;
        try { peer.reconnect(); } catch { /* ignore */ }
      });

      peer.on('error', () => {
        if (this.peer !== peer) return;
        this.peerFailed = true;
        // Do NOT fail Guest immediately when PeerJS fails — WSS relay connects right through NATs/firewalls!
        if (this.relayFailed && !this.handshakeComplete) {
          this.clearConnectTimeout();
          this.callbacks.onStatusChange('ERROR', `Room ${code} not found. Check the code with your friend.`, null);
        }
      });
    } catch {
      this.peerFailed = true;
    }

    // 3. Hard 14-second timeout so Guest never hangs on "Connecting..." forever
    this.clearConnectTimeout();
    this.connectTimeoutTimer = window.setTimeout(() => {
      if (!this.handshakeComplete && this.role === 'GUEST') {
        this.stopJoinRetries();
        this.callbacks.onStatusChange(
          'ERROR',
          `Room ${code} did not respond. Ask your friend to keep the room open and double-check the code.`,
          null
        );
      }
    }, 14000);
  }

  private attachPeerConnection(conn: DataConnection, onOpen?: () => void) {
    // Clean up any stale previous P2P connection without triggering disconnect callbacks
    if (this.conn && this.conn !== conn) {
      const old = this.conn;
      this.conn = null;
      try { old.close(); } catch { /* ignore */ }
    }
    this.conn = conn;

    conn.on('open', () => {
      if (this.conn !== conn) return;
      if (!this.activeTransport) {
        this.activeTransport = 'P2P';
      }
      // Prefer direct P2P when open!
      this.activeTransport = 'P2P';
      this.disconnectNotified = false;
      this.lastPongAt = Date.now();
      this.startKeepalive();
      onOpen?.();
      if (this.handshakeComplete) {
        this.callbacks.onStatusChange('CONNECTED', 'Connected (Direct P2P)', 'P2P');
      }
    });

    conn.on('data', (data) => {
      if (this.conn !== conn) return;
      this.handleIncoming(data, 'P2P');
    });

    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.conn = null;
      // Seamless fallback to relay if WSS relay is live!
      if (this.relay?.isReady()) {
        this.activeTransport = 'RELAY';
        if (this.handshakeComplete) {
          this.callbacks.onStatusChange('CONNECTED', 'Connected (Cloud Relay)', 'RELAY');
        }
        return;
      }
      this.handleDisconnect('Opponent disconnected.');
    });

    conn.on('error', () => {
      if (this.conn !== conn) return;
      this.conn = null;
      if (this.relay?.isReady()) {
        this.activeTransport = 'RELAY';
      }
    });

    // Monitor underlying RTCPeerConnection ICE failure for fast cleanup
    const pc = conn.peerConnection;
    if (pc) {
      pc.addEventListener('iceconnectionstatechange', () => {
        if (this.conn !== conn) return;
        if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
          try { conn.close(); } catch { /* ignore */ }
        }
      });
    }
  }

  private handleIncoming(raw: unknown, via: 'P2P' | 'RELAY'): void {
    const unwrapped = this.unwrapIncoming(raw);
    if (!unwrapped) return;
    const { from, msg } = unwrapped;

    if (msg.type === 'PING') {
      this.sendRaw(this.wrapEnvelope({ type: 'PONG' }), via);
      return;
    }
    if (msg.type === 'PONG') {
      this.lastPongAt = Date.now();
      return;
    }
    if (msg.type === 'BYE') {
      this.handleDisconnect('Your friend left the room.');
      return;
    }

    // Track active winning transport & complete handshake cleanly
    if (!this.activeTransport || (via === 'P2P' && this.conn?.open)) {
      this.activeTransport = via;
    }

    if (msg.type === 'JOIN' && this.role === 'HOST') {
      // If same guest retries JOIN because START raced, re-send cleanly via message callback
      this.lastHostGuestId = from;
      if (!this.handshakeComplete) {
        this.handshakeComplete = true;
        this.disconnectNotified = false;
        this.lastPongAt = Date.now();
        this.startKeepalive();
        this.callbacks.onStatusChange(
          'CONNECTED',
          this.activeTransport === 'P2P' ? 'Connected (Direct P2P)' : 'Connected (Cloud Relay)',
          this.activeTransport
        );
        this.callbacks.onPeerConnected();
      }
      this.callbacks.onMessage(msg);
      return;
    }

    if (msg.type === 'START' && this.role === 'GUEST') {
      this.clearConnectTimeout();
      this.stopJoinRetries();
      if (!this.handshakeComplete) {
        this.handshakeComplete = true;
        this.disconnectNotified = false;
        this.lastPongAt = Date.now();
        this.startKeepalive();
        this.callbacks.onStatusChange(
          'CONNECTED',
          this.activeTransport === 'P2P' ? 'Connected (Direct P2P)' : 'Connected (Cloud Relay)',
          this.activeTransport
        );
        this.callbacks.onPeerConnected();
      }
      this.callbacks.onMessage(msg);
      return;
    }

    this.lastPongAt = Date.now();
    this.callbacks.onMessage(msg);
  }

  private sendJoinViaActiveChannels(): void {
    const env = this.wrapEnvelope({ type: 'JOIN', name: this.lastJoinName });
    if (this.conn?.open) this.sendRaw(env, 'P2P');
    if (this.relay?.isReady()) this.sendRaw(env, 'RELAY');
  }

  private startJoinRetries(): void {
    this.stopJoinRetries();
    let tries = 0;
    this.joinRetryTimer = window.setInterval(() => {
      if (this.handshakeComplete || this.role !== 'GUEST' || tries >= 8) {
        this.stopJoinRetries();
        return;
      }
      tries++;
      this.sendJoinViaActiveChannels();
    }, 1300);
  }

  private stopJoinRetries(): void {
    if (this.joinRetryTimer !== null) {
      window.clearInterval(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutTimer !== null) {
      window.clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
  }

  private startKeepalive(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (!this.handshakeComplete) return;
      this.send({ type: 'PING' });
      // Detect silent mobile background / dropped opponent after 30s without any packet
      if (this.lastPongAt > 0 && Date.now() - this.lastPongAt > 30000) {
        this.handleDisconnect('Connection lost — opponent stopped responding.');
      }
    }, 7000);
  }

  private handleDisconnect(reason: string): void {
    this.stopPing();
    this.stopJoinRetries();
    this.clearConnectTimeout();
    this.handshakeComplete = false;
    if (!this.disconnectNotified) {
      this.disconnectNotified = true;
      this.callbacks.onStatusChange('DISCONNECTED', reason, null);
      this.callbacks.onPeerDisconnected();
    }
  }

  private sendRaw(env: NetEnvelope, target: 'P2P' | 'RELAY'): boolean {
    if (target === 'P2P' && this.conn?.open) {
      try {
        this.conn.send(env);
        return true;
      } catch {
        return false;
      }
    }
    if (target === 'RELAY' && this.relay?.isReady() && this.roomCode && this.role) {
      return this.relay.publish(this.getPubTopic(), JSON.stringify(env));
    }
    return false;
  }

  public send(msg: NetMessage): void {
    const env = this.wrapEnvelope(msg);
    // Prefer direct P2P if open; mirror over relay for critical state transitions or if P2P isn't open
    const isCritical =
      msg.type === 'START' ||
      msg.type === 'SHOT' ||
      msg.type === 'RERACK' ||
      msg.type === 'NEXT_FRAME' ||
      msg.type === 'SYNC_FRAME' ||
      msg.type === 'CONCEDE' ||
      msg.type === 'FOUL_ACTION';

    let sent = false;
    if (this.conn?.open) {
      sent = this.sendRaw(env, 'P2P') || sent;
    }
    if (this.relay?.isReady() && (isCritical || !sent || this.activeTransport === 'RELAY')) {
      sent = this.sendRaw(env, 'RELAY') || sent;
    }
    void sent;
  }

  public getLastHostGuestId(): string | null {
    return this.lastHostGuestId;
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  public destroy(): void {
    if (this.handshakeComplete && (this.conn?.open || this.relay?.isReady())) {
      this.send({ type: 'BYE' });
    }
    this.stopPing();
    this.stopJoinRetries();
    this.clearConnectTimeout();
    if (this.conn) {
      const old = this.conn;
      this.conn = null;
      try { old.close(); } catch { /* ignore */ }
    }
    if (this.peer) {
      const old = this.peer;
      this.peer = null;
      try { old.destroy(); } catch { /* ignore */ }
    }
    if (this.relay) {
      const old = this.relay;
      this.relay = null;
      try { old.destroy(); } catch { /* ignore */ }
    }
    this.role = null;
    this.roomCode = null;
    this.activeTransport = null;
    this.handshakeComplete = false;
    this.disconnectNotified = false;
    this.peerReady = false;
    this.relayReady = false;
    this.peerFailed = false;
    this.relayFailed = false;
    this.lastHostGuestId = null;
    this.seenIds.clear();
    this.seenOrder = [];
  }
}
