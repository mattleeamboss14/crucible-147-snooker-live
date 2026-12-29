/**
 * Lightweight MQTT 3.1.1 over WebSocket (WSS) client with zero external dependencies.
 * Used as a firewall-proof relay alongside WebRTC P2P so Online 1v1 works across
 * phones/iPads on different Wi-Fi networks, 4G/5G CGNAT, and Safari Private Relay.
 */

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

function encodeUtf8(str: string): Uint8Array {
  return utf8Encoder.encode(str);
}

function encodeString(str: string): Uint8Array {
  const bytes = encodeUtf8(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeVarLength(value: number): number[] {
  const out: number[] = [];
  let x = value;
  do {
    let byte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) byte |= 0x80;
    out.push(byte);
  } while (x > 0);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function buildPacket(headerByte: number, payload: Uint8Array): Uint8Array {
  const rem = encodeVarLength(payload.length);
  const out = new Uint8Array(1 + rem.length + payload.length);
  out[0] = headerByte;
  for (let i = 0; i < rem.length; i++) out[1 + i] = rem[i];
  out.set(payload, 1 + rem.length);
  return out;
}

function buildConnectPacket(clientId: string, keepAliveSec = 30): Uint8Array {
  const protoName = encodeString('MQTT');
  const flags = new Uint8Array([
    0x04, // Protocol level 4 (MQTT 3.1.1)
    0x02, // Clean session
    (keepAliveSec >> 8) & 0xff,
    keepAliveSec & 0xff,
  ]);
  const idBytes = encodeString(clientId);
  return buildPacket(0x10, concatBytes([protoName, flags, idBytes]));
}

function buildSubscribePacket(packetId: number, topic: string): Uint8Array {
  const idBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeString(topic);
  const qos = new Uint8Array([0x00]); // QoS 0 (low latency; app handles retries/dedupe)
  return buildPacket(0x82, concatBytes([idBytes, topicBytes, qos]));
}

function buildPublishPacket(topic: string, message: string): Uint8Array {
  const topicBytes = encodeString(topic);
  const msgBytes = encodeUtf8(message);
  // Header 0x30 = PUBLISH, DUP=0, QoS=0, RETAIN=0 (never retain stale match messages)
  return buildPacket(0x30, concatBytes([topicBytes, msgBytes]));
}

const PINGREQ_PACKET = new Uint8Array([0xc0, 0x00]);
const DISCONNECT_PACKET = new Uint8Array([0xe0, 0x00]);

export const DEFAULT_MQTT_BROKERS = [
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
];

export interface MqttRelayCallbacks {
  onReady: (brokerUrl: string) => void;
  onMessage: (topic: string, payload: string) => void;
  onError: (reason: string) => void;
  onClose?: () => void;
}

export class MqttWssRelay {
  private ws: WebSocket | null = null;
  private rxBuffer: Uint8Array = new Uint8Array(0);
  private pingTimer: number | null = null;
  private connectTimer: number | null = null;
  private packetId = 1;
  private brokerIndex = 0;
  private closedByUser = false;
  private ready = false;
  private subscribeTopic: string;
  private clientId: string;
  private brokers: string[];
  private callbacks: MqttRelayCallbacks;
  private pendingPublishes: Array<{ topic: string; payload: string }> = [];

  constructor(
    subscribeTopic: string,
    clientId: string,
    callbacks: MqttRelayCallbacks,
    brokers: string[] = DEFAULT_MQTT_BROKERS
  ) {
    this.subscribeTopic = subscribeTopic;
    this.clientId = clientId.slice(0, 23); // MQTT 3.1.1 safe max length
    this.callbacks = callbacks;
    this.brokers = brokers;
  }

  public isReady(): boolean {
    return this.ready && this.ws?.readyState === WebSocket.OPEN;
  }

  public connect(): void {
    this.closedByUser = false;
    this.brokerIndex = 0;
    this.openCurrentBroker();
  }

  private openCurrentBroker(): void {
    if (this.closedByUser) return;
    if (this.brokerIndex >= this.brokers.length) {
      this.callbacks.onError('All relay servers unreachable.');
      return;
    }

    this.cleanupSocket();
    const url = this.brokers[this.brokerIndex];
    this.ready = false;
    this.rxBuffer = new Uint8Array(0);

    let ws: WebSocket;
    try {
      ws = new WebSocket(url, 'mqtt');
    } catch {
      this.brokerIndex++;
      this.openCurrentBroker();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    this.connectTimer = window.setTimeout(() => {
      if (!this.ready && this.ws === ws) {
        try { ws.close(); } catch { /* ignore */ }
        this.brokerIndex++;
        this.openCurrentBroker();
      }
    }, 4500);

    ws.onopen = () => {
      if (this.ws !== ws || this.closedByUser) return;
      ws.send(buildConnectPacket(this.clientId, 25));
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws || this.closedByUser) return;
      if (!(event.data instanceof ArrayBuffer)) return;
      this.handleChunk(new Uint8Array(event.data), url);
    };

    ws.onerror = () => {
      if (this.ws !== ws || this.closedByUser) return;
      if (!this.ready) {
        this.clearConnectTimer();
        this.brokerIndex++;
        this.openCurrentBroker();
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.stopPing();
      this.clearConnectTimer();
      const wasReady = this.ready;
      this.ready = false;
      if (this.closedByUser) return;
      if (!wasReady) {
        this.brokerIndex++;
        this.openCurrentBroker();
      } else {
        // Reconnect quickly from the first broker if dropped mid-session
        this.callbacks.onClose?.();
        window.setTimeout(() => {
          if (!this.closedByUser) {
            this.brokerIndex = 0;
            this.openCurrentBroker();
          }
        }, 1200);
      }
    };
  }

  private handleChunk(chunk: Uint8Array, brokerUrl: string): void {
    this.rxBuffer = concatBytes([this.rxBuffer, chunk]);

    while (this.rxBuffer.length >= 2) {
      const header = this.rxBuffer[0];
      const pktType = header >> 4;

      // Decode MQTT variable-length remaining length
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let completeLen = false;
      while (idx < this.rxBuffer.length) {
        const encoded = this.rxBuffer[idx++];
        remLen += (encoded & 0x7f) * multiplier;
        if ((encoded & 0x80) === 0) {
          completeLen = true;
          break;
        }
        multiplier *= 128;
        if (idx > 4) {
          // Malformed stream; reset buffer safely
          this.rxBuffer = new Uint8Array(0);
          return;
        }
      }
      if (!completeLen) return;

      const totalLen = idx + remLen;
      if (this.rxBuffer.length < totalLen) return;

      const body = this.rxBuffer.subarray(idx, totalLen);
      this.rxBuffer = this.rxBuffer.subarray(totalLen);

      if (pktType === 2) {
        // CONNACK: byte 1 is return code (0 = accepted)
        if (body.length >= 2 && body[1] === 0) {
          const pid = this.packetId++;
          if (this.packetId > 65000) this.packetId = 1;
          this.ws?.send(buildSubscribePacket(pid, this.subscribeTopic));
        } else {
          this.clearConnectTimer();
          this.brokerIndex++;
          this.openCurrentBroker();
          return;
        }
      } else if (pktType === 9) {
        // SUBACK: subscribed and ready to send/receive!
        this.clearConnectTimer();
        this.ready = true;
        this.startPing();
        // Flush queued publishes from before SUBACK completed
        const queue = this.pendingPublishes;
        this.pendingPublishes = [];
        for (const item of queue) {
          this.publish(item.topic, item.payload);
        }
        this.callbacks.onReady(brokerUrl);
      } else if (pktType === 3) {
        // PUBLISH
        if (body.length < 2) continue;
        const topicLen = (body[0] << 8) | body[1];
        if (body.length < 2 + topicLen) continue;
        const qos = (header >> 1) & 0x03;
        const topic = utf8Decoder.decode(body.subarray(2, 2 + topicLen));
        const payloadOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
        if (payloadOffset > body.length) continue;
        const payload = utf8Decoder.decode(body.subarray(payloadOffset));
        this.callbacks.onMessage(topic, payload);
      }
      // PINGRESP (13) requires no action
    }
  }

  public publish(topic: string, payload: string): boolean {
    if (!this.isReady() || !this.ws) {
      if (this.pendingPublishes.length < 16) {
        this.pendingPublishes.push({ topic, payload });
      }
      return false;
    }
    try {
      this.ws.send(buildPublishPacket(topic, payload));
      return true;
    } catch {
      return false;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        try { this.ws.send(PINGREQ_PACKET); } catch { /* ignore */ }
      }
    }, 18000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private cleanupSocket(): void {
    this.stopPing();
    this.clearConnectTimer();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        if (old.readyState === WebSocket.OPEN) {
          old.send(DISCONNECT_PACKET);
        }
        old.close();
      } catch {
        // ignore close errors
      }
    }
  }

  public destroy(): void {
    this.closedByUser = true;
    this.ready = false;
    this.pendingPublishes = [];
    this.cleanupSocket();
  }
}
