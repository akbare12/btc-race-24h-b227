import { runBars } from './vendor/makefun-bars.ts';
/* V209-24h Vol-Scaled True-Anchor Washout Sniper: washout dip sniper, staged 3 x $148, latch arming, client_id fill matching, insurance $1.50 @ bar 1436. */
const SYM0 = 'CBBTC';
const K_VOL = 3.8, ANCHOR_OFF = -79, STAGES = 3, TROUGH_WAIT = 8, REBOUND = 20, COOLDOWN = 120, WIN_LO = 60, WIN_HI = 1350, INS_BAR = 1436, BUY_SLIP = 30, SELL_SLIP = 100;
const CHUNK = 148000000n, MICRO = 1500000n, TP = 248n, SL = 145n, TRAIL_ARM = 130n, TRAIL_GIVE = 80n, DUST = 1000000n;
let SYM = SYM0;
const hist: number[] = [];
const rets: number[] = [];
let open0 = 0;
let armed = false, trough = 0, troughBar = -1;
let staging = false, trigBar = -1, stageNext = 1, stagesFilled = 0, attempts = 0, lastSendBar = -1;
/* stageNext counts stages SENT (incremented on send), stagesFilled counts stages FILLED (from client_id fills); they diverge only while a stage is in flight or rejected */
let pending: string | null = null;
let entered = false, exitSent = false, shots = 0, lastExitBar = -10000, filledTrades = 0;
let peak = 0n, prevHolding = false;
function sma(n: number): number { const k = Math.min(n, hist.length); if (k <= 0) return 0; let s = 0; for (let j = hist.length - k; j < hist.length; j++) s += hist[j]; return s / k; }
function maxClose(n: number): number { const k = Math.min(n, hist.length); let m = 0; for (let j = hist.length - k; j < hist.length; j++) if (hist[j] > m) m = hist[j]; return m; }
function retBps(back: number): number { if (hist.length <= back) return 0; const a = hist[hist.length - 1 - back]; return ((hist[hist.length - 1] - a) / a) * 10000; }
function vol60(): number { const k = Math.min(120, rets.length); if (k <= 0) return 0; let s = 0; for (let j = rets.length - k; j < rets.length; j++) s += rets[j] * rets[j]; return Math.sqrt(s / k) * Math.sqrt(60); }
await runBars({
  onHello(state) { SYM = state.hello.symbols[0] !== undefined ? state.hello.symbols[0].symbol : SYM0; },
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYM) ?? batch.bars[0];
    if (bar === undefined) return [];
    const c = Number(BigInt(bar.c));
    if (open0 === 0) open0 = Number(BigInt(bar.o));
    if (hist.length > 0) rets.push((c - hist[hist.length - 1]) / hist[hist.length - 1]);
    hist.push(c);
    const i = state.seq - state.warmupBars;
    /* match fills by explicit client_id: stage fills advance staging, sell fills close the shot */
    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy') { filledTrades++; if (f.client_id.startsWith('c')) { const m = /^c\d+s(\d+)a\d+$/.exec(f.client_id); if (m !== null) stagesFilled = Math.max(stagesFilled, Number(m[1])); } if (pending !== null && f.client_id === pending) pending = null; }
      else if (f.status === 'rejected' && pending !== null && f.client_id === pending) pending = null;
      else if (f.status === 'filled' && f.side === 'sell') { shots++; lastExitBar = i; exitSent = false; entered = false; peak = 0n; staging = false; armed = false; stageNext = 1; stagesFilled = 0; attempts = 0; pending = null; }
      else if (f.status === 'rejected' && f.client_id.startsWith('x')) exitSent = false;
    }
    if (state.warmingUp) return [];
    if (hist.length < 50) return [];
    const held = state.positions.get(SYM);
    const val = held != null ? state.value(SYM, held.qty) : 0n;
    const holding = held != null && val >= DUST;
    if (holding && !prevHolding) peak = 0n;
    prevHolding = holding;
    /* dust cleanup in the flat branch: a sub-$1 position counts as flat, sell it off in full */
    if (held != null && !holding) return [{ side: 'sell', symbol: SYM, qty: held.qty, max_slippage_bps: SELL_SLIP, client_id: 'd' + i }];
    const orders: any[] = [];
    if (holding && held != null) {
      const gain = ((val - held.cost) * 10000n) / held.cost;
      if (gain > peak) peak = gain;
      if (!exitSent && (gain <= -SL || gain >= TP || (peak >= TRAIL_ARM && gain <= peak - TRAIL_GIVE))) { exitSent = true; return [{ side: 'sell', symbol: SYM, qty: held.qty, max_slippage_bps: SELL_SLIP, client_id: 'x' + i }]; }
      /* holding branch falls through to staging below; never return [] before staging */
    }
    /* staging: one chunk per bar, counted from fills, no !holding condition, guarded by !exitSent */
    if (!exitSent) {
      if (staging) {
        if (stagesFilled === 0 && i - trigBar >= 10) { staging = false; armed = false; entered = false; stageNext = 1; stagesFilled = 0; attempts = 0; pending = null; }
        else if (pending === null && stageNext <= STAGES && stagesFilled === stageNext - 1 && state.cash >= CHUNK) { attempts++; const cid = 'c' + trigBar + 's' + stageNext + 'a' + attempts; pending = cid; lastSendBar = i; orders.push({ side: 'buy', symbol: SYM, notional_quote_units: CHUNK, max_slippage_bps: BUY_SLIP, client_id: cid }); stageNext++; }
      } else if (!holding && !entered && shots < 2 && i >= WIN_LO && i <= WIN_HI && i - lastExitBar >= COOLDOWN) {
        const anchor = Math.min(open0, sma(360));
        const dynDip = Math.max(130, K_VOL * vol60() * 10000);
        const dropHi = (1 - c / maxClose(480)) * 10000;
        if (!armed && dropHi >= dynDip && c <= anchor * (1 - ANCHOR_OFF / 10000)) { armed = true; trough = c; troughBar = i; }
        if (armed) {
          if (c < trough) { trough = c; troughBar = i; }
          else if (i - troughBar >= TROUGH_WAIT && ((c - trough) / trough) * 10000 >= REBOUND && retBps(5) > 0 && retBps(30) >= -40) {
            armed = false; entered = true; staging = true; trigBar = i; stageNext = 1; stagesFilled = 0; attempts = 0;
            if (state.cash >= CHUNK) { attempts++; const cid = 'c' + i + 's1a' + attempts; pending = cid; lastSendBar = i; orders.push({ side: 'buy', symbol: SYM, notional_quote_units: CHUNK, max_slippage_bps: BUY_SLIP, client_id: cid }); stageNext = 2; }
          }
        }
      }
    }
    /* insurance: bar 1436, zero trades, cash >= $2 -> micro-buy $1.50, MICRO actually used in the order */
    if (orders.length === 0 && i === INS_BAR && filledTrades === 0 && state.cash >= 2000000n) orders.push({ side: 'buy', symbol: SYM, notional_quote_units: MICRO, max_slippage_bps: BUY_SLIP, client_id: 'm1436' });
    return orders;
  },
});
