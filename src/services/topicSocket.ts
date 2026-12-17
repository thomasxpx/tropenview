/**
 * One WebSocket for many topics: subscribers come and go, the socket opens with the first one, closes with the
 * last, pings, reconnects with backoff (1 s doubling to 30 s) and subscribes again. The exchange adapters describe
 * their protocol (how to subscribe, how a message names its topic); the plumbing is here once.
 */

export interface TopicSocketProtocol {
  name: string;
  url: string | (() => string | null);
  /** Messages that subscribe to a batch of topics. */
  subscribe: (topics: string[]) => unknown[];
  unsubscribe: (topics: string[]) => unknown[];
  /** The topics a message carries data for. */
  route: (msg: any) => Array<{ topic: string; data: any }> | null;
  ping?: { everyMs: number; payload: unknown };
  /** Topics per subscribe message (Bybit spot takes 10). */
  batch?: number;
  /** A login before any subscription: `start` sends it, `done` tells the answer (true ready, false refused). */
  handshake?: { start: (send: (payload: unknown) => void, msg: any | null) => void; done: (msg: any) => boolean | null };
  /** A refusal that must not be retried (bad keys, connection limit): the socket stays closed until `reset()`. */
  fatal?: (msg: any) => string | null;
}

type Handler = (data: any) => void;

export class TopicSocket {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private active = new Set<string>();
  private ready = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryMs = 1000;
  private lastMessageAt = 0;
  private statusListeners = new Set<(connected: boolean) => void>();
  /** Why the socket gave up (bad keys...), or null. */
  refused: string | null = null;
  // A plain field, not a parameter property: the alerts service on the box loads this file in Node as it is,
  // which only strips types.
  private protocol: TopicSocketProtocol;

  constructor(protocol: TopicSocketProtocol) {
    this.protocol = protocol;
  }

  subscribe(topic: string, handler: Handler): () => void {
    let set = this.handlers.get(topic);
    if (!set) {
      set = new Set();
      this.handlers.set(topic, set);
    }
    set.add(handler);
    this.scheduleFlush();
    return () => {
      const current = this.handlers.get(topic);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) this.handlers.delete(topic);
      this.scheduleFlush();
    };
  }

  isConnected(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN && this.ready;
  }

  onStatus(listener: (connected: boolean) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /** Forget a refusal (new keys were entered) and connect again if anyone is subscribed. */
  reset(): void {
    this.refused = null;
    this.retryMs = 1000;
    this.close();
    this.scheduleFlush();
  }

  private notifyStatus(): void {
    const connected = this.isConnected();
    this.statusListeners.forEach((l) => l(connected));
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 80);
  }

  private send = (payload: unknown): void => {
    try {
      this.ws?.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    } catch (err) {
      console.warn(`${this.protocol.name} stream send failed`, err);
    }
  };

  private flush(): void {
    if (this.handlers.size === 0) {
      this.close();
      return;
    }
    if (this.refused) return;
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
      if (this.reconnectTimer === null) this.connect();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN || !this.ready) return;
    const add = [...this.handlers.keys()].filter((t) => !this.active.has(t));
    const drop = [...this.active].filter((t) => !this.handlers.has(t));
    const size = this.protocol.batch ?? 100;
    for (let i = 0; i < add.length; i += size) {
      const chunk = add.slice(i, i + size);
      this.protocol.subscribe(chunk).forEach(this.send);
      chunk.forEach((t) => this.active.add(t));
    }
    for (let i = 0; i < drop.length; i += size) {
      const chunk = drop.slice(i, i + size);
      this.protocol.unsubscribe(chunk).forEach(this.send);
      chunk.forEach((t) => this.active.delete(t));
    }
  }

  private connect(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const url = typeof this.protocol.url === 'function' ? this.protocol.url() : this.protocol.url;
    if (!url) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      console.warn(`${this.protocol.name} stream connect failed`, err);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.active.clear();
    this.ready = false;

    ws.onopen = () => {
      this.lastMessageAt = Date.now();
      this.startPing();
      if (this.protocol.handshake) {
        this.protocol.handshake.start(this.send, null);
      } else {
        this.ready = true;
        this.retryMs = 1000;
        this.flush();
        this.notifyStatus();
      }
    };
    ws.onmessage = (event) => {
      this.lastMessageAt = Date.now();
      let msg: any;
      try {
        msg = JSON.parse(event.data as string);
      } catch {
        return; // "pong"
      }
      const fatal = this.protocol.fatal?.(msg);
      if (fatal) {
        this.refused = fatal;
        console.warn(`${this.protocol.name} stream refused: ${fatal}`);
        this.close();
        this.notifyStatus();
        return;
      }
      if (!this.ready && this.protocol.handshake) {
        const done = this.protocol.handshake.done(msg);
        if (done === true) {
          this.ready = true;
          this.retryMs = 1000;
          this.flush();
          this.notifyStatus();
        } else if (done === null) {
          this.protocol.handshake.start(this.send, msg);
        }
        return;
      }
      const routed = this.protocol.route(msg);
      if (!routed) return;
      for (const { topic, data } of routed) {
        const set = this.handlers.get(topic);
        if (set) set.forEach((h) => h(data));
      }
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.active.clear();
      this.ready = false;
      this.stopPing();
      this.notifyStatus();
      if (this.handlers.size > 0 && !this.refused) this.scheduleReconnect();
    };
  }

  private startPing(): void {
    this.stopPing();
    const every = this.protocol.ping?.everyMs ?? 30000;
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      // Nothing (not even a pong) for 75 s: the socket is dead, reconnect.
      if (Date.now() - this.lastMessageAt > 75000) {
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        return;
      }
      if (this.protocol.ping) this.send(this.protocol.ping.payload);
    }, every);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.handlers.size > 0 && !this.refused) this.connect();
    }, wait);
  }

  private close(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    this.active.clear();
    this.ready = false;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }
}
