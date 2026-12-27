import Peer, { type DataConnection } from 'peerjs';
import type { FrameState, ShotInput } from './types';

export type NetRole = 'HOST' | 'GUEST' | null;
export type NetStatus = 'DISCONNECTED' | 'CONNECTING' | 'WAITING' | 'CONNECTED' | 'ERROR';

export type NetMessage =
  | { type: 'JOIN'; name: string }
  | { type: 'START'; frame: FrameState }
  | { type: 'SHOT'; input: ShotInput; byPlayer: 0 | 1 }
  | { type: 'PLACE_CUE'; x: number; z: number; byPlayer: 0 | 1 }
  | { type: 'FOUL_ACTION'; action: 'PLAY' | 'FREE_BALL' | 'REPLAY'; byPlayer: 0 | 1 }
  | { type: 'CONCEDE'; byPlayer: 0 | 1 }
  | { type: 'NEXT_FRAME'; frame: FrameState }
  | { type: 'SYNC_FRAME'; frame: FrameState }
  | { type: 'RERACK'; frame: FrameState }
  | { type: 'PING' }
  | { type: 'PONG' };

const PEER_PREFIX = 'crucible147-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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
  onStatusChange: (status: NetStatus, detail?: string) => void;
  onMessage: (msg: NetMessage) => void;
  onPeerConnected: () => void;
  onPeerDisconnected: () => void;
}

export class SnookerMultiplayer {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private callbacks: MultiplayerCallbacks;
  public role: NetRole = null;
  public roomCode: string | null = null;
  private pingTimer: number | null = null;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  public hostRoom(customCode?: string): string {
    this.destroy();
    const code = (customCode || generateRoomCode()).toUpperCase();
    this.role = 'HOST';
    this.roomCode = code;
    this.callbacks.onStatusChange('CONNECTING', 'Opening room...');

    const peer = new Peer(`${PEER_PREFIX}${code}`, {
      debug: 0,
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
        ],
      },
    });
    this.peer = peer;

    peer.on('open', () => {
      this.callbacks.onStatusChange('WAITING', 'Waiting for friend to join...');
    });

    peer.on('connection', (incoming) => {
      if (this.conn && this.conn.open) {
        incoming.close();
        return;
      }
      this.attachConnection(incoming);
    });

    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        this.callbacks.onStatusChange('ERROR', 'Room code already in use — try generating a new one.');
      } else {
        this.callbacks.onStatusChange('ERROR', `Connection issue: ${err.type || 'network error'}`);
      }
    });

    return code;
  }

  public joinRoom(rawCode: string, displayName: string): void {
    this.destroy();
    const code = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (code.length < 4) {
      this.callbacks.onStatusChange('ERROR', 'Enter a valid 6-character room code.');
      return;
    }
    this.role = 'GUEST';
    this.roomCode = code;
    this.callbacks.onStatusChange('CONNECTING', `Connecting to room ${code}...`);

    const peer = new Peer({
      debug: 0,
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
        ],
      },
    });
    this.peer = peer;

    peer.on('open', () => {
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      this.attachConnection(conn, () => {
        this.send({ type: 'JOIN', name: displayName.trim() || 'Friend' });
      });
    });

    peer.on('error', (err) => {
      if (err.type === 'peer-unavailable') {
        this.callbacks.onStatusChange('ERROR', `Room ${code} not found. Check the code with your friend.`);
      } else {
        this.callbacks.onStatusChange('ERROR', `Connection issue: ${err.type || 'network error'}`);
      }
    });
  }

  private attachConnection(conn: DataConnection, onOpen?: () => void) {
    this.conn = conn;

    conn.on('open', () => {
      this.callbacks.onStatusChange('CONNECTED', 'Connected!');
      this.callbacks.onPeerConnected();
      onOpen?.();

      // Lightweight keepalive ping
      if (this.pingTimer) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        this.send({ type: 'PING' });
      }, 8000);
    });

    conn.on('data', (data) => {
      const msg = data as NetMessage;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'PING') {
        this.send({ type: 'PONG' });
        return;
      }
      if (msg.type === 'PONG') return;
      this.callbacks.onMessage(msg);
    });

    conn.on('close', () => {
      this.stopPing();
      this.callbacks.onStatusChange('DISCONNECTED', 'Opponent disconnected.');
      this.callbacks.onPeerDisconnected();
    });

    conn.on('error', () => {
      this.callbacks.onStatusChange('ERROR', 'Peer link dropped.');
    });
  }

  public send(msg: NetMessage): void {
    if (this.conn && this.conn.open) {
      try {
        this.conn.send(msg);
      } catch {
        // ignore transient send error
      }
    }
  }

  private stopPing() {
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  public destroy(): void {
    this.stopPing();
    if (this.conn) {
      try { this.conn.close(); } catch { /* ignore */ }
      this.conn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch { /* ignore */ }
      this.peer = null;
    }
    this.role = null;
    this.roomCode = null;
  }
}
