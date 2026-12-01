/**
 * 倉位工具 v2（3 點模型）純函式模組。
 *
 * 資料模型（klinecharts overlay，3 個 points）：
 *   points[0] = { timestamp: tStart, value: entry }
 *   points[1] = { timestamp: tEnd,   value: target }
 *   points[2] = { timestamp: tEnd,   value: stop }
 * 不變量：points[1].timestamp === points[2].timestamp > points[0].timestamp。
 * side 由 sign(target - entry) 推導，不存檔。
 *
 * 本檔不依賴 klinecharts，只做純計算；拖曳 session 與 overlay 操作
 * 由 lib/drawing-controller.ts 負責，figure 渲染由 lib/chart-theme.ts 負責。
 */

import { getCachedTickSize } from './symbols';

/** 倉位建立預設值（Ryan 2026-11-30 23:50 定）。不做設定介面。 */
export const POSITION_DEFAULTS = {
  /** 寬度預設（根 K 線） */
  widthBars: 20,
  /** 停損距離預設（可視價格範圍的比例） */
  stopPctOfVisibleRange: 0.03,
  /** 目標 RR 預設 */
  rr: 2,
} as const;

/** 倉位資料版本（extendData.v）。 */
export const POSITION_V2 = 2;

export interface PositionPoint {
  timestamp: number;
  value: number;
}

export type PositionControlId =
  | 'entryStart'
  | 'entryEnd'
  | 'target'
  | 'stop'
  | 'entry'
  | 'body';

export interface PositionSnapConfig {
  tickSize: number;
  intervalMs: number;
}

export interface PositionCursor {
  timestamp: number;
  value: number;
}

/** 控制點 figure key 的點序 → 控制點。見 chart-theme.ts buildPointFigures。 */
export function positionControlIdFromPointIndex(
  index: number,
): PositionControlId | null {
  switch (index) {
    case 0:
      return 'entryStart';
    case 1:
      return 'target';
    case 2:
      return 'stop';
    case 3:
      return 'entryEnd';
    default:
      return null;
  }
}

/**
 * 控制點的資料座標（Phase B §4.3：按壓分類與游標分類共用）。
 *   0 entryStart — 進場線左端 (tStart, entry)
 *   1 target     — 目標線中點 ((tStart+tEnd)/2, target)
 *   2 stop       — 停損線中點 ((tStart+tEnd)/2, stop)
 *   3 entryEnd   — 進場線右端 (tEnd, entry)，衍生點
 * 與 chart-theme.ts 的 renderPts 同一幾何。
 */
export function positionControlPoint(
  points: PositionPoint[],
  index: number,
): PositionPoint | null {
  if (points.length < 3) return null;
  const [p0, p1, p2] = points;
  switch (index) {
    case 0:
      return { timestamp: p0.timestamp, value: p0.value };
    case 1:
      return {
        timestamp: (p0.timestamp + p1.timestamp) / 2,
        value: p1.value,
      };
    case 2:
      return {
        timestamp: (p0.timestamp + p2.timestamp) / 2,
        value: p2.value,
      };
    case 3:
      return { timestamp: p1.timestamp, value: p0.value };
    default:
      return null;
  }
}

/** tick 的小數位數（用來消除浮點殘渣）。 */
function tickDecimals(tick: number): number {
  if (!Number.isFinite(tick) || tick <= 0) return 8;
  let d = 0;
  let t = tick;
  while (d < 12 && Math.abs(Math.round(t) - t) > 1e-9) {
    t *= 10;
    d++;
  }
  return d;
}

/** 把價格磁吸到最接近的 tick 倍數（消除浮點殘渣）。 */
export function snapToTick(value: number, tickSize: number): number {
  const tick = tickSize > 0 ? tickSize : 1e-8;
  const snapped = Math.round(value / tick) * tick;
  return Number(snapped.toFixed(tickDecimals(tick)));
}

/**
 * 解析 tick size：優先用交易所 tickSize（/api/symbols 快取），
 * 快取未命中時用價格小數位數推導 10^-n。
 */
export function resolveTickSize(
  symbol: string,
  pricePrecision: number,
): number {
  const cached = getCachedTickSize(symbol);
  if (cached !== null && Number.isFinite(cached) && cached > 0) {
    return cached;
  }
  const precision = Number.isFinite(pricePrecision) ? pricePrecision : 2;
  return Math.pow(10, -precision);
}

/**
 * 拖曳核心純函式（四條根治規則的實作）。
 *
 * - 每次呼叫都從 startPoints 複製出新 points，只覆寫該控制點對應的欄位，
 *   不在上一幀累加（規則 1）。
 * - 以 controlId 決定讀哪個座標，另一軸直接忽略（規則 2）。
 * - 約束在每次計算時就套用，順序：原始游標值 → 磁吸 → clamp → 寫入（規則 3）。
 * - preview 與 commit 共用此函式（規則 4）。
 *
 * 註：Ryan 指定的 4 參數簽名無法表達整盒拖曳（需要按壓錨點才能算位移），
 * 故補第 5 參數 pressCursor，controlId === 'body' 時讀取；Phase B 起
 * entry／entryStart／entryEnd 也讀取（見 movedEntry：進場價改走按壓錨點
 * 的位移量，否則純水平拖會因按壓像素四捨五入而漂移進場價）。
 */
export function computePoints(
  startPoints: PositionPoint[],
  controlId: PositionControlId,
  cursor: PositionCursor,
  snap: PositionSnapConfig,
  pressCursor?: PositionCursor,
): PositionPoint[] {
  if (startPoints.length < 3) {
    return startPoints.map((p) => ({ ...p }));
  }
  const [p0, p1, p2] = startPoints;
  const entry = p0.value;
  const tick = snap.tickSize > 0 ? snap.tickSize : 1e-8;
  const barMs = snap.intervalMs > 0 ? snap.intervalMs : 0;
  // side 由 sign(target - entry) 推導；零風險（target === entry）時視為 Long。
  const isLong = p1.value >= entry;
  // Phase B §4.3：進場價夾在 TP／SL 之間各留 1 tick（Long：
  // SL＋tick ≤ entry ≤ TP−tick；Short 反之）。呼叫端維持的
  // 不變量（target ≥ entry＋tick、stop ≤ entry−tick）保證區間非空。
  const clampEntry = (v: number): number => {
    const snapped = snapToTick(v, tick);
    return isLong
      ? Math.min(Math.max(snapped, p2.value + tick), p1.value - tick)
      : Math.min(Math.max(snapped, p1.value + tick), p2.value - tick);
  };
  // Phase B §4.3：進場價走「按壓錨點位移量」，不走游標絕對價。
  // 按壓像素會四捨五入到整數，游標絕對價在按壓當下就與已存進場價差
  // 最多 ~0.5px（約 $2.3），純水平拖 entryStart／entryEnd 也會把
  // 進場價拖走（探針 c4／c5／d4：59430.41 → 59429.24）。位移量形式
  // 下游標不動時位移恆為 0，進場價 bit-identical；垂直拖時與絕對價
  // 形式等價（按壓錨點價 ≈ 已存進場價）。pressCursor 缺失時退回以
  // 已存進場價為錨點（同樣是位移量形式）。
  const movedEntry = clampEntry(
    entry +
      snapToTick(cursor.value - (pressCursor?.value ?? entry), tick),
  );

  switch (controlId) {
    case 'target': {
      const v = snapToTick(cursor.value, tick);
      const clamped = isLong
        ? Math.max(v, entry + tick)
        : Math.min(v, entry - tick);
      return [{ ...p0 }, { ...p1, value: clamped }, { ...p2 }];
    }
    case 'stop': {
      const v = snapToTick(cursor.value, tick);
      const clamped = isLong
        ? Math.min(v, entry - tick)
        : Math.max(v, entry + tick);
      return [{ ...p0 }, { ...p1 }, { ...p2, value: clamped }];
    }
    case 'entry': {
      // 進場線中段按壓：只改進場價（垂直），時間不動，TP／SL 不動。
      return [
        { ...p0, value: movedEntry },
        { ...p1 },
        { ...p2 },
      ];
    }
    case 'entryStart': {
      // 時間吸附到 K 線（以 tEnd 為錨對齊 bar 格）；只改 tStart。
      // Phase B §4.3：加垂直自由度——游標價改進場價（TP／SL 不動）。
      let t = cursor.timestamp;
      if (barMs > 0) {
        t = p1.timestamp - Math.round((p1.timestamp - t) / barMs) * barMs;
        t = Math.min(t, p1.timestamp - barMs);
      }
      return [
        { ...p0, timestamp: t, value: movedEntry },
        { ...p1 },
        { ...p2 },
      ];
    }
    case 'entryEnd': {
      // 時間吸附到 K 線（以 tStart 為錨對齊 bar 格）；p1/p2 時間戳同步。
      // Phase B §4.3：加垂直自由度——游標價改進場價（TP／SL 不動）。
      let t = cursor.timestamp;
      if (barMs > 0) {
        t = p0.timestamp + Math.round((t - p0.timestamp) / barMs) * barMs;
        t = Math.max(t, p0.timestamp + barMs);
      }
      return [
        { ...p0, value: movedEntry },
        { ...p1, timestamp: t },
        { ...p2, timestamp: t },
      ];
    }
    case 'body': {
      if (!pressCursor) {
        return startPoints.map((p) => ({ ...p }));
      }
      // 時間位移取整根數；價格位移取整 tick 數；不 clamp。
      let dtMs = cursor.timestamp - pressCursor.timestamp;
      if (barMs > 0) {
        dtMs = Math.round(dtMs / barMs) * barMs;
      }
      const dv = snapToTick(cursor.value - pressCursor.value, tick);
      return startPoints.map((p) => ({
        timestamp: p.timestamp + dtMs,
        value: p.value + dv,
      }));
    }
    default:
      return startPoints.map((p) => ({ ...p }));
  }
}

/**
 * 對已存的 3 點 v2 points 套用約束（對話框提交、還原驗證用）。
 * 目標／停損先磁吸到 tick 再夾在進場 ± 1 tick；tEnd 以 p1 為準，
 * 且不小於 tStart + 1 根。進場價原樣保留（不磁吸使用者輸入的進場價）。
 * snapPrices = false 時不重 snap 已存價格（還原路徑：只修結構違規，
 * 不改已存的價格，避免浮點殘渣觸發無謂寫回）。
 */
export function clampPositionPoints(
  points: PositionPoint[],
  tickSize: number,
  intervalMs: number,
  isLong: boolean,
  snapPrices = true,
): PositionPoint[] {
  if (points.length < 3) {
    return points.map((p) => ({ ...p }));
  }
  const [p0, p1, p2] = points;
  const entry = p0.value;
  const tick = tickSize > 0 ? tickSize : 1e-8;
  let target = snapPrices ? snapToTick(p1.value, tick) : p1.value;
  let stop = snapPrices ? snapToTick(p2.value, tick) : p2.value;
  if (isLong) {
    target = Math.max(target, entry + tick);
    stop = Math.min(stop, entry - tick);
  } else {
    target = Math.min(target, entry - tick);
    stop = Math.max(stop, entry + tick);
  }
  let tEnd = p1.timestamp;
  if (intervalMs > 0) {
    tEnd = Math.max(tEnd, p0.timestamp + intervalMs);
  }
  return [
    { ...p0 },
    { timestamp: tEnd, value: target },
    { timestamp: tEnd, value: stop },
  ];
}

export interface PositionMigrationInput {
  /** 建立時的 RR 預設（ext.posRR），沒有時用 POSITION_DEFAULTS.rr。 */
  posRR?: number;
  /** 更舊的左緣遷移欄位（ext.posBoxLeft），有值時覆寫 p0.timestamp。 */
  posBoxLeft?: number | null;
}

export interface PositionMigrationResult {
  points: PositionPoint[];
  /** 是否有任何欄位被轉換／修正（true 時呼叫端須寫回 localStorage）。 */
  changed: boolean;
}

/**
 * 舊格式 → 3 點 v2 遷移（呼叫端須先確認 extendData.v !== 2）。
 *
 * - 4 點（e4a8be33）：[p0 入場左, p1 停損右, p2 目標右, p3 入場右]
 *   → [p0, p2, p1]（p3 丟棄，p1/p2 對調）。
 * - 3 點舊版（0dd091e3）：[p0 入場左, p1 停損右, p2 目標右]
 *   → [p0, p2, p1]（p1/p2 對調）。
 * - 2 點 legacy：[p0 入場, p1 停損] → 目標由 rr 預設產生；
 *   零風險（risk = 0）時停損先推到進場 ∓ 1 tick，再以 1 tick 風險產生目標。
 * 轉換後一律套用 clampPositionPoints（tEnd、目標／停損邊界）。
 */
export function migratePositionPoints(
  isLong: boolean,
  points: PositionPoint[],
  ext: PositionMigrationInput,
  tickSize: number,
  intervalMs: number,
): PositionMigrationResult {
  if (points.length < 2) {
    return { points: points.map((p) => ({ ...p })), changed: false };
  }
  const pts = points.map((p) => ({ ...p }));
  let changed = false;

  // 更舊的左緣遷移欄位：先以它覆寫 p0.timestamp。
  if (typeof ext.posBoxLeft === 'number' && Number.isFinite(ext.posBoxLeft)) {
    if (pts[0].timestamp !== ext.posBoxLeft) {
      pts[0].timestamp = ext.posBoxLeft;
      changed = true;
    }
  }

  let next: PositionPoint[];
  if (pts.length >= 4) {
    // 4 點：p3 丟棄，p1/p2 對調。
    next = [pts[0], pts[2], pts[1]];
    changed = true;
  } else if (pts.length === 3) {
    // 3 點舊版：p1/p2 對調。
    next = [pts[0], pts[2], pts[1]];
    changed = true;
  } else {
    // 2 點：目標由 rr 預設產生；零風險時停損先推開 1 tick。
    const entry = pts[0].value;
    const tick = tickSize > 0 ? tickSize : 1e-8;
    let stop = pts[1].value;
    let risk = Math.abs(entry - stop);
    if (risk === 0) {
      stop = isLong ? entry - tick : entry + tick;
      risk = tick;
    }
    const rr =
      typeof ext.posRR === 'number' &&
      Number.isFinite(ext.posRR) &&
      ext.posRR > 0
        ? ext.posRR
        : POSITION_DEFAULTS.rr;
    const target = isLong ? entry + rr * risk : entry - rr * risk;
    next = [
      pts[0],
      { timestamp: pts[1].timestamp, value: target },
      { timestamp: pts[1].timestamp, value: stop },
    ];
    changed = true;
  }

  const clamped = clampPositionPoints(next, tickSize, intervalMs, isLong);
  if (
    clamped[0].timestamp !== next[0].timestamp ||
    clamped[0].value !== next[0].value ||
    clamped[1].timestamp !== next[1].timestamp ||
    clamped[1].value !== next[1].value ||
    clamped[2].timestamp !== next[2].timestamp ||
    clamped[2].value !== next[2].value
  ) {
    changed = true;
  }
  return { points: clamped, changed };
}

/**
 * 單擊建立完整倉位（totalStep: 2 的 onDrawEnd 用）。
 * 進場價＝點擊價（磁吸到 tick）；寬度 20 根；停損＝可視範圍 3%（無資料時
 * fallback 為進場價的 3%），至少 1 tick；目標依 RR 2:1 產生。
 */
export function createPositionPoints(
  isLong: boolean,
  clickTimestamp: number,
  clickValue: number,
  visibleRange: { min: number; max: number } | null,
  tickSize: number,
  intervalMs: number,
): PositionPoint[] {
  const tick = tickSize > 0 ? tickSize : 1e-8;
  const entry = snapToTick(clickValue, tick);
  const range =
    visibleRange && visibleRange.max > visibleRange.min
      ? visibleRange.max - visibleRange.min
      : Math.abs(entry);
  let risk = snapToTick(
    POSITION_DEFAULTS.stopPctOfVisibleRange * range,
    tick,
  );
  risk = Math.max(risk, tick);
  const stop = snapToTick(isLong ? entry - risk : entry + risk, tick);
  const target = isLong
    ? entry + POSITION_DEFAULTS.rr * risk
    : entry - POSITION_DEFAULTS.rr * risk;
  const tEnd =
    clickTimestamp +
    POSITION_DEFAULTS.widthBars * (intervalMs > 0 ? intervalMs : 1);
  return [
    { timestamp: clickTimestamp, value: entry },
    { timestamp: tEnd, value: snapToTick(target, tick) },
    { timestamp: tEnd, value: stop },
  ];
}

/**
 * 繪製共用數學（Phase B §4.2：draw-end 與 draw 預覽同一來源）。
 * 由進場價與止盈候選價推導：side = sign(TP − entry)（等於進場時視
 * 為 Long）、磁吸後的目標價、預設停損（進場 ∓ 可視範圍 3%，至少
 * 1 tick）。預覽與提交用同一函式，兩者永遠一致。
 */
export function positionDrawTargets(
  entryValue: number,
  tpValue: number,
  visibleRange: { min: number; max: number } | null,
  tickSize: number,
): { entry: number; target: number; stop: number; isLong: boolean } {
  const tick = tickSize > 0 ? tickSize : 1e-8;
  const entry = snapToTick(entryValue, tick);
  const target = snapToTick(tpValue, tick);
  const isLong = target >= entry;
  const range =
    visibleRange && visibleRange.max > visibleRange.min
      ? visibleRange.max - visibleRange.min
      : Math.abs(entry);
  let risk = snapToTick(
    POSITION_DEFAULTS.stopPctOfVisibleRange * range,
    tick,
  );
  risk = Math.max(risk, tick);
  const stop = isLong ? entry - risk : entry + risk;
  return { entry, target, stop, isLong };
}

/**
 * 二步繪製建立完整倉位（totalStep: 3 的 onDrawEnd 用）。
 * pts[0]＝進場（第一次點擊）、pts[1]＝止盈候選（第二次點擊或拖曳
 * 放開點）；side 由 sign(TP−entry) 推導，停損依預設比例建立，
 * tEnd＝pts[1].timestamp。只信 committed points：目標／停損一律
 * 經 clampPositionPoints 收尾（目標越過進場時推到進場 ± 1 tick、
 * tEnd 不小於 tStart＋1 根）。
 */
export function createPositionPointsFromDraw(
  entryTimestamp: number,
  entryValue: number,
  tpTimestamp: number,
  tpValue: number,
  visibleRange: { min: number; max: number } | null,
  tickSize: number,
  intervalMs: number,
): PositionPoint[] {
  const { entry, target, stop, isLong } = positionDrawTargets(
    entryValue,
    tpValue,
    visibleRange,
    tickSize,
  );
  const tEnd =
    intervalMs > 0
      ? Math.max(tpTimestamp, entryTimestamp + intervalMs)
      : tpTimestamp;
  return clampPositionPoints(
    [
      { timestamp: entryTimestamp, value: entry },
      { timestamp: tEnd, value: target },
      { timestamp: tEnd, value: stop },
    ],
    tickSize,
    intervalMs,
    isLong,
  );
}
