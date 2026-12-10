import type { SocketStatusCallback } from './binance';

export const OKX_WS_BASE = process.env.NEXT_PUBLIC_OKX_WS_BASE ?? 'wss://ws.okx.com/ws/v5/public';
export interface OkxTick { instId: string; price: number; changePct: number }
export type OkxTickCallback = (tick: OkxTick) => void;
export type OkxCandleCallback = (candle: { instId: string; bar: string; row: unknown[] }) => void;
type Arg = { channel: string; instId: string };
const key = (a: Arg) => `${a.channel}:${a.instId}`;
const MAX_BACKOFF_MS = 30_000;
const backoffMs = (attempt: number) => Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS) + Math.floor(Math.random() * 500);

/** One public OKX socket shared by ticker and candle subscriptions. */
export class OkxPublicSocket {
  private ws: WebSocket | null = null;
  private manualClose = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private tickCallbacks = new Map<string, OkxTickCallback>();
  private candleCallbacks = new Map<string, OkxCandleCallback>();
  private pendingTicks = new Map<string, OkxTick>();
  private onStatus: SocketStatusCallback | null = null;

  connect(onStatus?: SocketStatusCallback): void {
    this.disconnect();
    this.onStatus = onStatus ?? null;
    this.manualClose = false;
    this.reconnectAttempt = 0;
    this.openSocket();
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.reconnectTimer = this.flushTimer = null;
    const ws = this.ws; this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* already closed */ } }
    this.onStatus?.('closed', 0);
  }

  subscribeTickers(instIds: string[], onTick: OkxTickCallback): void {
    const fresh: Arg[] = [];
    for (const instId of instIds) {
      const arg = { channel: 'tickers', instId };
      if (!this.tickCallbacks.has(key(arg))) fresh.push(arg);
      this.tickCallbacks.set(key(arg), onTick);
    }
    this.sendSubscription('subscribe', fresh);
  }
  unsubscribeTickers(instIds: string[]): void {
    const args = instIds.map((instId) => ({ channel: 'tickers', instId }));
    for (const a of args) { this.tickCallbacks.delete(key(a)); this.pendingTicks.delete(a.instId); }
    this.sendSubscription('unsubscribe', args);
  }
  subscribeCandles(instId: string, bar: string, onCandle: OkxCandleCallback): void {
    const arg = { channel: `candle${bar}`, instId };
    const fresh = !this.candleCallbacks.has(key(arg));
    this.candleCallbacks.set(key(arg), onCandle);
    if (fresh) this.sendSubscription('subscribe', [arg]);
  }
  unsubscribeCandles(instId: string, bar: string): void {
    const arg = { channel: `candle${bar}`, instId };
    this.candleCallbacks.delete(key(arg));
    this.sendSubscription('unsubscribe', [arg]);
  }

  private allArgs(): Arg[] {
    return [...this.tickCallbacks.keys(), ...this.candleCallbacks.keys()].map((v) => {
      const split = v.indexOf(':'); return { channel: v.slice(0, split), instId: v.slice(split + 1) };
    });
  }
  private sendSubscription(op: 'subscribe' | 'unsubscribe', args: Arg[]): void {
    if (this.ws?.readyState === WebSocket.OPEN && args.length) this.ws.send(JSON.stringify({ op, args }));
  }
  private openSocket(): void {
    if (this.manualClose) return;
    this.onStatus?.(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting', this.reconnectAttempt);
    let ws: WebSocket;
    try { ws = new WebSocket(OKX_WS_BASE); } catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.reconnectAttempt = 0; this.onStatus?.('live', 0);
      const args = this.allArgs();
      if (args.length) ws.send(JSON.stringify({ op: 'subscribe', args }));
    };
    ws.onmessage = (event: MessageEvent<string>) => this.handleMessage(event.data);
    ws.onclose = () => { if (this.ws === ws) this.ws = null; if (!this.manualClose) this.scheduleReconnect(); };
    ws.onerror = () => { try { ws.close(); } catch { /* onclose schedules retry */ } };
  }
  private handleMessage(raw: string): void {
    let frame: unknown;
    try { frame = JSON.parse(raw); } catch { return; }
    if (!frame || typeof frame !== 'object') return;
    const f = frame as { event?: string; arg?: Arg; data?: unknown };
    if (f.event) return; // subscribe acknowledgements, per-arg errors, notices
    const arg = f.arg;
    if (!arg || typeof arg.channel !== 'string' || typeof arg.instId !== 'string' || !Array.isArray(f.data)) return;
    if (arg.channel === 'tickers') {
      const row = f.data[0] as { last?: unknown; open24h?: unknown } | undefined;
      const price = Number(row?.last), open = Number(row?.open24h);
      if (!Number.isFinite(price) || !Number.isFinite(open) || open === 0) return;
      this.pendingTicks.set(arg.instId, { instId: arg.instId, price, changePct: (price - open) / open * 100 });
      if (this.flushTimer === null) this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        for (const tick of this.pendingTicks.values()) this.tickCallbacks.get(key({ channel: 'tickers', instId: tick.instId }))?.(tick);
        this.pendingTicks.clear();
      }, 500);
      return;
    }
    if (arg.channel.startsWith('candle')) {
      const callback = this.candleCallbacks.get(key(arg));
      if (callback) for (const row of f.data) if (Array.isArray(row)) callback({ instId: arg.instId, bar: arg.channel.slice(6), row });
    }
  }
  private scheduleReconnect(): void {
    if (this.manualClose || this.reconnectTimer !== null) return;
    const delay = backoffMs(this.reconnectAttempt++);
    this.onStatus?.('reconnecting', this.reconnectAttempt);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.openSocket(); }, delay);
  }
}
