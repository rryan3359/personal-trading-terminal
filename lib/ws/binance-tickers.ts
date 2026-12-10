import { BINANCE_WS_BASE, type SocketStatusCallback } from './binance';

export interface BinanceTickerTick { symbol: string; price: number; change: number }
export type BinanceTickerCallback = (ticks: BinanceTickerTick[]) => void;

const MAX_BACKOFF_MS = 30_000;
const backoffMs = (attempt: number) => Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS) + Math.floor(Math.random() * 500);

/** Browser combined-stream client for 24-hour Binance ticker updates. */
export class BinanceTickerSocket {
  private ws: WebSocket | null = null;
  private symbols: string[] = [];
  private onTickers: BinanceTickerCallback | null = null;
  private onStatus: SocketStatusCallback | null = null;
  private manualClose = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;

  connect(onTickers: BinanceTickerCallback, onStatus?: SocketStatusCallback): void {
    this.disconnect();
    this.onTickers = onTickers;
    this.onStatus = onStatus ?? null;
    this.manualClose = false;
    this.reconnectAttempt = 0;
    this.openSocket();
  }

  setSymbols(symbols: string[]): void {
    const next = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort();
    if (next.join(',') === this.symbols.join(',')) return;
    this.symbols = next;
    if (this.updateTimer !== null) clearTimeout(this.updateTimer);
    if (!this.manualClose) this.updateTimer = setTimeout(() => {
      this.updateTimer = null;
      this.closeCurrent();
      if (this.symbols.length) this.openSocket();
    }, 300);
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    if (this.updateTimer !== null) clearTimeout(this.updateTimer);
    this.reconnectTimer = this.updateTimer = null;
    this.closeCurrent();
    this.onStatus?.('closed', 0);
  }

  private closeCurrent(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* already closed */ } }
  }

  private openSocket(): void {
    if (this.manualClose || this.symbols.length === 0) return;
    const streams = this.symbols.map((s) => `${s.toLowerCase()}@ticker`).join('/');
    this.onStatus?.(this.reconnectAttempt === 0 ? 'connecting' : 'reconnecting', this.reconnectAttempt);
    let ws: WebSocket;
    try { ws = new WebSocket(`${BINANCE_WS_BASE}/stream?streams=${streams}`); }
    catch { this.scheduleReconnect(); return; }
    this.ws = ws;
    ws.onopen = () => { this.reconnectAttempt = 0; this.onStatus?.('live', 0); };
    ws.onmessage = (event: MessageEvent<string>) => {
      let frame: unknown;
      try { frame = JSON.parse(event.data); } catch { return; }
      const payload = frame && typeof frame === 'object' ? (frame as { data?: unknown }).data : undefined;
      if (!payload || typeof payload !== 'object') return;
      const row = payload as { s?: unknown; c?: unknown; P?: unknown };
      const symbol = typeof row.s === 'string' ? row.s.toUpperCase() : '';
      const price = Number(row.c), change = Number(row.P);
      if (symbol && this.symbols.includes(symbol) && Number.isFinite(price) && Number.isFinite(change)) {
        this.onTickers?.([{ symbol, price, change }]);
      }
    };
    ws.onclose = () => { if (this.ws === ws) this.ws = null; if (!this.manualClose) this.scheduleReconnect(); };
    ws.onerror = () => { try { ws.close(); } catch { /* onclose schedules retry */ } };
  }

  private scheduleReconnect(): void {
    if (this.manualClose || this.reconnectTimer !== null) return;
    const delay = backoffMs(this.reconnectAttempt++);
    this.onStatus?.('reconnecting', this.reconnectAttempt);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.openSocket(); }, delay);
  }
}
