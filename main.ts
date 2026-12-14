// Create-slot explosion scalp for the pump.fun 6h paper replay (agent-fun/replay/v2).
//
// Why this shape: the window is scored on net PnL alone, with a guardrail of a
// >=0.01 SOL round trip on at least 20 coins and max drawdown <= 50%, and a
// prize only above 0 SOL. On the published dev window, ordinary momentum
// chasing loses after the 2-slot fill latency and ~1.25% curve fees per side:
// by the time a gradual pump is visible at batch end, the fill lands after the
// move. The one cohort that kept a positive expectancy in local replay was
// coins that had *already* exploded inside their creation slot (real reserve
// >= 15 SOL, or price >= 2.2x the create price, or >= 10 distinct buyers with
// >= 6 SOL reserve at the first snapshot where reserve >= 1.2 SOL), scalped
// fast: take profit +12%, stop -4%, trailing stop once +6%, 90s time stop,
// and pyramiding adds only while the position is already winning. A second,
// tiny "qualifier" tier (0.012 SOL) on clean launches exists only to satisfy
// the 20-coin round-trip guardrail with minimal bleed, paced across the 6h
// block and relaxed late if the pace is behind. Stakes shrink if equity falls,
// entries stop in the last ~25 minutes of a 6h block, and everything is
// flattened near block end. Deterministic: no clock, no randomness, no env;
// all timing comes from event timestamps.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// --- strategy parameters (SOL / seconds / fractions) ---
const EVAL_RQ = 1.2; // first snapshot at/above this real reserve is judged, once
const EVAL_MAX_AGE = 90;
const BOOM_RQ = 15;
const BOOM_MULT = 2.2;
const BOOM_BUYERS = 10;
const BOOM_BUYERS_RQ = 6;
const BOOM_STAKE = 0.5;
const ADD_STAKE = 0.32;
const MAX_STAKE = 1.4;
const ADD_PROFIT = 0.06;
const ADD_COOLDOWN = 6;
const ADD_WINDOW = 90;
const TP = 0.12;
const SL = 0.04;
const TRAIL_ARM = 0.06;
const TRAIL = 0.04;
const TIME_STOP = 90;
const RQ_DROP = 0.25;
const QUAL_STAKE = 0.012;
const QUAL_TP = 0.08;
const QUAL_SL = 0.05;
const QUAL_TIME = 90;
const QUAL_TARGET_ENTRIES = 24; // per 6h block, boom + qualifier combined
const BUY_SLIPPAGE_BPS = 1500; // wide: a tight cap adversely selects dead pumps
const BLOCK_SEC = 21600; // the final window is 6 hours
const ENTRY_CUTOFF = 20100; // no new entries in the last ~25 min of a block
const FLATTEN_AT = 21300;
const CURVE_FEE = 0.0125; // protocol + creator fallback, per side

interface MintInfo {
  createdTs: number;
  firstPrice: number;
  buyers: Set<string>;
  sells: number;
  evaluated: boolean;
}

interface Held {
  tier: 'boom' | 'qual';
  entryTs: number;
  lastAddTs: number;
  peakPrice: number;
  peakRq: number;
  costLamports: number; // own ledger from fills, tx fees included
  pending: boolean;
  pendingSince: number;
}

const mints = new Map<string, MintInfo>();
const held = new Map<string, Held>();
const attempted = new Set<string>();
let firstTs = -1;
let nowTs = -1;
let blockIndex = -1;
let blockEntries = 0;

function priceOf(vq: bigint, vt: bigint): number {
  return vt > 0n ? Number(vq) / Number(vt) : 0;
}

/** Estimated net SOL lamports from selling `tokens` into the curve now. */
function sellValueLamports(
  tokens: bigint,
  vq: bigint,
  vt: bigint,
  rq: bigint,
  txFee: bigint,
): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const t = Number(tokens);
  let gross = (t * Number(vq)) / (Number(vt) + t);
  const cap = Number(rq);
  if (gross > cap) gross = cap;
  return gross * (1 - CURVE_FEE) - Number(txFee);
}

await runBot({
  onBatch(state, batch) {
    const txFee = state.txFeeLamports();
    const orders: OrderInput[] = [];
    const traded: string[] = [];

    // --- fold fills into the own ledger; clear pending flags ---
    for (const f of batch.fills) {
      const h = held.get(f.mint);
      if (h) {
        h.pending = false;
        if (f.status === 'filled' && f.side === 'buy') {
          h.costLamports += Number(f.quote_lamports) + Number(f.tx_fee_lamports);
        }
      }
    }
    // positions the harness closed (complete/flatten) or fully sold: drop them
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && ![...state.pending.values()].some((p) => p.order.mint === mint)) {
        held.delete(mint);
      }
    }

    // --- track creates / buyers / sells; learn the current time ---
    for (const e of batch.events) {
      const ts = Number(e.timestamp);
      if (Number.isFinite(ts) && ts > nowTs) nowTs = ts;
      if (e.event === 'CreateEvent') {
        if (!mints.has(e.mint)) {
          mints.set(e.mint, {
            createdTs: ts,
            firstPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            buyers: new Set(),
            sells: 0,
            evaluated: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        const info = mints.get(e.mint);
        if (info && !info.evaluated) {
          if (e.is_buy) info.buyers.add(e.user);
          else info.sells += 1;
        }
        traded.push(e.mint);
      }
    }
    if (nowTs < 0) return orders;
    if (firstTs < 0) firstTs = nowTs;
    const elapsed = nowTs - firstTs;
    const block = Math.floor(elapsed / BLOCK_SEC);
    if (block !== blockIndex) {
      blockIndex = block;
      blockEntries = 0;
    }
    const blockT = elapsed - block * BLOCK_SEC;

    // --- equity estimate drives stake scaling (drawdown guardrail is 50%) ---
    let equity = Number(state.cash);
    for (const [mint, pos] of state.positions) {
      const c = state.curves.get(mint);
      if (c) {
        equity += Math.max(
          0,
          sellValueLamports(pos.token_amount, c.virtual_quote_reserves, c.virtual_token_reserves, c.real_quote_reserves, txFee),
        );
      }
    }
    const startEquity = Number(state.hello.capital.lamports);
    const equityFrac = startEquity > 0 ? equity / startEquity : 1;
    const stakeScale = equityFrac > 0.85 ? 1 : equityFrac > 0.75 ? 0.5 : 0.25;

    // --- exits first, then pyramiding adds on winning boom positions ---
    for (const [mint, h] of held) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || !curve || curve.complete) continue;
      if (h.pending && nowTs - h.pendingSince <= 30) continue;
      h.pending = false;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const rq = Number(curve.real_quote_reserves) / SOL;
      if (price > h.peakPrice) h.peakPrice = price;
      if (rq > h.peakRq) h.peakRq = rq;
      const cost = h.costLamports > 0 ? h.costLamports : Number(pos.cost_lamports);
      const value = sellValueLamports(
        pos.token_amount,
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
        curve.real_quote_reserves,
        txFee,
      );
      const ret = cost > 0 ? value / cost - 1 : 0;
      const age = nowTs - h.entryTs;
      const entryPrice = pos.token_amount > 0n ? cost / Number(pos.token_amount) : price;
      const peakRet = entryPrice > 0 ? h.peakPrice / entryPrice - 1 : 0;
      const tp = h.tier === 'boom' ? TP : QUAL_TP;
      const sl = h.tier === 'boom' ? SL : QUAL_SL;
      const tStop = h.tier === 'boom' ? TIME_STOP : QUAL_TIME;

      let exit = false;
      if (ret >= tp || ret <= -sl) exit = true;
      else if (peakRet >= TRAIL_ARM && price <= h.peakPrice * (1 - TRAIL)) exit = true;
      else if (age >= tStop) exit = true;
      else if (age > 30 && h.peakRq > 0 && rq < h.peakRq * (1 - RQ_DROP)) exit = true;
      else if (blockT > FLATTEN_AT) exit = true;

      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        h.pending = true;
        h.pendingSince = nowTs;
        continue;
      }

      // pyramid: only into strength, only early, capped total stake
      if (
        h.tier === 'boom' &&
        ret >= ADD_PROFIT &&
        age <= ADD_WINDOW &&
        nowTs - h.lastAddTs >= ADD_COOLDOWN &&
        cost < MAX_STAKE * stakeScale * SOL &&
        blockT < ENTRY_CUTOFF
      ) {
        const capLamports = state.maxBuyLamports(mint);
        let spend = Math.min(
          Number(capLamports),
          ADD_STAKE * stakeScale * SOL,
          MAX_STAKE * stakeScale * SOL - cost,
        );
        spend = Math.floor(spend);
        if (spend >= 0.03 * SOL && state.freeCashLamports() > BigInt(spend) + txFee) {
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(spend), max_slippage_bps: BUY_SLIPPAGE_BPS });
          h.pending = true;
          h.pendingSince = nowTs;
          h.lastAddTs = nowTs;
        }
      }
    }

    // --- entries: judge each coin once, at its first liquid snapshot ---
    if (blockT < ENTRY_CUTOFF && orders.length < state.hello.caps.max_orders_per_batch) {
      interface Cand {
        mint: string;
        tier: 'boom' | 'qual';
        rq: number;
      }
      const cands: Cand[] = [];
      // qualifier bar relaxes late in the block if entry pace is behind,
      // so the 20-coin guardrail is met even in a quiet window
      const behind = blockEntries < QUAL_TARGET_ENTRIES * Math.min(1, blockT / 18000 + 0.25);
      const qualRq = blockT > 16200 && blockEntries < 20 ? 1.5 : blockT > 10800 && behind ? 2.5 : 4;
      const qualBuyers = blockT > 16200 && blockEntries < 20 ? 2 : blockT > 10800 && behind ? 3 : 5;
      const qualSells = blockT > 16200 && blockEntries < 20 ? 1 : 0;

      for (const mint of new Set(traded)) {
        const info = mints.get(mint);
        const curve = state.curves.get(mint);
        if (!info || !curve || curve.complete || info.evaluated || attempted.has(mint)) continue;
        if (nowTs - info.createdTs > EVAL_MAX_AGE) {
          info.evaluated = true;
          info.buyers.clear();
          continue;
        }
        const rq = Number(curve.real_quote_reserves) / SOL;
        if (rq < EVAL_RQ) continue;
        info.evaluated = true;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const mult = info.firstPrice > 0 ? price / info.firstPrice : 1;
        const buyers = info.buyers.size;
        info.buyers.clear();
        const boom = rq >= BOOM_RQ || mult >= BOOM_MULT || (buyers >= BOOM_BUYERS && rq >= BOOM_BUYERS_RQ);
        const qual = rq >= qualRq && buyers >= qualBuyers && info.sells <= qualSells;
        if (boom) cands.push({ mint, tier: 'boom', rq });
        else if (qual) cands.push({ mint, tier: 'qual', rq });
      }
      // strongest reserve first; mint tiebreak keeps it deterministic
      cands.sort((a, b) => (a.tier === b.tier ? b.rq - a.rq || (a.mint < b.mint ? -1 : 1) : a.tier === 'boom' ? -1 : 1));

      for (const cand of cands) {
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const committed = state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length;
        if (cand.tier === 'boom' && committed >= state.hello.caps.max_open_positions) continue;
        if (cand.tier === 'qual') {
          // reserve slots for boom signals; qualifiers only fill the pace gap
          if (committed >= 3) continue;
          if (!behind && blockT > 3600) continue;
        }
        const capLamports = Number(state.maxBuyLamports(cand.mint));
        const target = (cand.tier === 'boom' ? BOOM_STAKE * stakeScale : QUAL_STAKE) * SOL;
        const spend = Math.floor(Math.min(capLamports, target));
        if (spend < 0.011 * SOL) continue;
        if (state.freeCashLamports() <= BigInt(spend) + txFee + BigInt(Math.floor(0.02 * SOL))) continue;
        orders.push({
          side: 'buy',
          mint: cand.mint,
          quote_lamports: BigInt(spend),
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        attempted.add(cand.mint);
        blockEntries += 1;
        const curve = state.curves.get(cand.mint);
        held.set(cand.mint, {
          tier: cand.tier,
          entryTs: nowTs,
          lastAddTs: nowTs,
          peakPrice: curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0,
          peakRq: cand.rq,
          costLamports: 0,
          pending: true,
          pendingSince: nowTs,
        });
      }
    }

    return orders;
  },
});
