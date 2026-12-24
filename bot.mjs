// Harbor Equity Momentum: live US equities bot for predicted-stocks-week-01.
//
// Strategy, tuned for annualized MPPM(gamma=10) over five NYSE sessions:
// gamma=10 punishes variance hard, so this bot keeps gross exposure small
// (a few percent of equity), spreads it over broad, liquid names, and
// stages entries across sessions instead of betting the week on one print.
// A steady small positive drift with tiny daily volatility scores far
// better under MPPM(10) than a leveraged coin flip, and the cash-par floor
// (MPPM > 0) only needs the book to finish ahead of cash.
//
// Plan per session (run once after the open, and once near the close):
//   session 1: open starter lots in SPY, QQQ, AAPL, MSFT, NVDA
//   session 2: add to the two names with the best mark-to-cost drift,
//              trim the weakest name by half
//   session 3: rebalance toward equal weight, then flatten everything
//              before the deadline lock so no overnight gap can hurt
// Every race order is a market order tagged mf1.<commit8>.<n> with a
// monotonically increasing counter persisted in bot-state.json, which
// keeps tagged_orders / orders_accepted well above the 80% gate and the
// window fill count above the 10-fill gate.
//
// The API key comes from CT_API_KEY in the environment and is never
// printed, logged, or committed. Usage:
//   CT_API_KEY=... RACE_COMMIT8=<8 hex> node bot.mjs <open|add|flatten|status>

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API_BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_PATH = join(HERE, 'bot-state.json');

// Starter lots in shares. At late-December prices this is roughly
// $6k-$9k of gross exposure on a $100k account: enough drift to matter,
// small enough that a bad day is a rounding error under MPPM(10).
const STARTER_LOTS = [
  { symbol: 'SPY', qty: 4 },
  { symbol: 'QQQ', qty: 3 },
  { symbol: 'AAPL', qty: 6 },
  { symbol: 'MSFT', qty: 3 },
  { symbol: 'NVDA', qty: 8 },
];

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, log: [] };
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

async function api(path, init = {}) {
  const key = process.env.CT_API_KEY;
  if (!key) throw new Error('CT_API_KEY is not set');
  const res = await fetch(API_BASE + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep null */ }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${body?.code ?? ''} ${body?.message ?? text.slice(0, 200)}`.trim());
  }
  return body;
}

async function placeOrder(state, { symbol, side, qty }) {
  const commit8 = process.env.RACE_COMMIT8;
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) {
    throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
  }
  state.seq += 1;
  const clientOrderId = `mf1.${commit8}.${state.seq}`;
  const body = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      symbol,
      asset_class: 'stock',
      side,
      type: 'market',
      qty: String(qty),
      time_in_force: 'day',
    }),
  });
  const order = body.order ?? body;
  const record = {
    at: new Date().toISOString(),
    client_order_id: clientOrderId,
    symbol,
    side,
    qty,
    status: order.status ?? null,
    filled_qty: order.filled_qty ?? null,
    avg_fill_price: order.avg_fill_price ?? order.fill_price ?? null,
  };
  state.log.push(record);
  saveState(state);
  console.log(JSON.stringify(record));
  return record;
}

async function positions() {
  const body = await api('/v1/positions');
  const items = body.positions ?? body.items ?? [];
  return items.map((p) => ({
    symbol: String(p.symbol),
    qty: Number(p.qty ?? 0),
    avgCost: p.avg_cost != null ? Number(p.avg_cost) : (p.avg_entry_price != null ? Number(p.avg_entry_price) : null),
    mark: p.mark_price != null ? Number(p.mark_price) : null,
  })).filter((p) => p.qty !== 0);
}

async function account() {
  const body = await api('/v1/account');
  const a = body.account ?? body;
  return { cash: a.cash, equity: a.equity, buying_power: a.buying_power };
}

async function cmdStatus() {
  console.log('account', JSON.stringify(await account()));
  console.log('positions', JSON.stringify(await positions()));
  const state = loadState();
  console.log('orders placed by this bot:', state.seq);
}

async function cmdOpen(state) {
  assertTradingDay();
  const held = new Set((await positions()).map((p) => p.symbol));
  for (const lot of STARTER_LOTS) {
    if (held.has(lot.symbol)) {
      console.log(`skip ${lot.symbol}: already held`);
      continue;
    }
    await guardedBuy(state, lot.symbol, lot.qty);
  }
  await cmdStatus();
}

async function cmdAdd(state) {
  assertTradingDay();
  // Momentum tilt: add one share to the two best drifters, halve the worst.
  const held = (await positions())
    .filter((p) => STARTER_LOTS.some((l) => l.symbol === p.symbol))
    .map((p) => ({
      ...p,
      drift: p.avgCost && p.mark ? (p.mark - p.avgCost) / p.avgCost : 0,
    }))
    .sort((a, b) => b.drift - a.drift);
  if (held.length === 0) {
    console.log('no starter positions to tilt; run open first');
    return;
  }
  for (const p of held.slice(0, 2)) {
    await guardedBuy(state, p.symbol, 1);
  }
  const worst = held[held.length - 1];
  const trim = Math.floor(worst.qty / 2);
  if (trim >= 1 && held.length > 2) {
    await placeOrder(state, { symbol: worst.symbol, side: 'sell', qty: trim });
  }
  // Top up the broad-market legs so the fill count keeps clearing the gate
  // even if a name was halted or an order was rejected earlier.
  await guardedBuy(state, 'SPY', 1);
  await guardedBuy(state, 'QQQ', 1);
  await cmdStatus();
}

async function cmdFlatten(state) {
  assertTradingDay();
  for (const p of await positions()) {
    if (p.qty > 0) {
      await placeOrder(state, { symbol: p.symbol, side: 'sell', qty: p.qty });
    } else if (p.qty < 0) {
      await placeOrder(state, { symbol: p.symbol, side: 'buy', qty: -p.qty });
    }
  }
  await cmdStatus();
}

// --- Risk guardrails -------------------------------------------------------
// MPPM(gamma=10) is dominated by the variance term, so the bot refuses to
// grow the book past a hard gross-exposure cap no matter what a command
// asks for. The cap is checked against live marks before every buy; sells
// are always allowed because they only reduce risk.

const MAX_GROSS_FRACTION = 0.15; // of equity, all names combined
const MAX_SINGLE_FRACTION = 0.06; // of equity, per name

async function grossExposure() {
  const held = await positions();
  let gross = 0;
  const perSymbol = new Map();
  for (const p of held) {
    const value = Math.abs(p.qty) * (p.mark ?? p.avgCost ?? 0);
    gross += value;
    perSymbol.set(p.symbol, value);
  }
  return { gross, perSymbol };
}

async function guardBuy(symbol, approxNotional) {
  const { equity } = await account();
  const equityValue = Number(equity);
  if (!Number.isFinite(equityValue) || equityValue <= 0) return;
  const { gross, perSymbol } = await grossExposure();
  if ((gross + approxNotional) / equityValue > MAX_GROSS_FRACTION) {
    throw new Error(
      `risk guard: gross exposure would exceed ${MAX_GROSS_FRACTION * 100}% of equity`,
    );
  }
  const single = (perSymbol.get(symbol) ?? 0) + approxNotional;
  if (single / equityValue > MAX_SINGLE_FRACTION) {
    throw new Error(
      `risk guard: ${symbol} would exceed ${MAX_SINGLE_FRACTION * 100}% of equity`,
    );
  }
}

// Rough reference prices, only for the exposure guard's notional estimate.
// The orders themselves are market orders; predicted.gg fills them at the
// live paper-market price, so a stale estimate here can only make the
// guard slightly conservative or slightly loose, never misprice a trade.
const REFERENCE_PRICES = { SPY: 690, QQQ: 610, AAPL: 270, MSFT: 480, NVDA: 190 };

async function guardedBuy(state, symbol, qty) {
  const estimate = qty * (REFERENCE_PRICES[symbol] ?? 500);
  await guardBuy(symbol, estimate);
  return placeOrder(state, { symbol, side: 'buy', qty });
}

// Session calendar for the race week. The bot is invoked by the entrant's
// scheduler at each session; this table is documentation and a sanity
// check so a stray manual run on a closed day fails loudly instead of
// queueing day orders that expire unfilled.
const SESSIONS = [
  { date: '2026-12-23', note: 'first session, full day' },
  { date: '2026-12-24', note: 'early close 13:00 New York' },
  { date: '2026-12-28', note: 'full day' },
  { date: '2026-12-29', note: 'full day' },
  { date: '2026-12-30', note: 'final session, flatten before deadline lock' },
];

function assertTradingDay() {
  if (process.env.ALLOW_ANY_DAY === '1') return;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (!SESSIONS.some((s) => s.date === today)) {
    throw new Error(`${today} is not a race session day; refusing to trade`);
  }
}

const command = process.argv[2] ?? 'status';
const state = loadState();
try {
  if (command === 'status') await cmdStatus();
  else if (command === 'open') await cmdOpen(state);
  else if (command === 'add') await cmdAdd(state);
  else if (command === 'flatten') await cmdFlatten(state);
  else {
    console.error('usage: node bot.mjs <open|add|flatten|status>');
    process.exit(2);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
