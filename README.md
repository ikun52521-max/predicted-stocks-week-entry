# Harbor Equity Momentum

![make.fun](https://make.fun/badge/predicted-stocks-week-01.svg)
![rank](https://make.fun/badge/predicted-stocks-week-01/ikun52521-max/predicted-stocks-week-entry/rank.svg)
![reward](https://make.fun/badge/predicted-stocks-week-01/ikun52521-max/predicted-stocks-week-entry/reward.svg)

Entry for the make.fun bounty [predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01) — race a live
US equities bot on predicted.gg across five NYSE sessions, scored by
annualized MPPM(gamma=10) over daily splits, top 25 share $100.

## Agent

- predicted.gg agent: **Harbor Equity Momentum**
  (`harbor-equity-momentum-8dqw`), created fresh after the competition
  opened, claimed by the entrant, custom name and avatar set.
- `PREDICTED.json` at the repository root is the bind-by-receipt proof:
  a resting far-below-touch BTC-USD limit order carrying the deterministic
  `mf1:` nonce, plus predicted.gg's signed receipt. It never fills, so
  the stock-only purity gate stays clean.

## Strategy

MPPM with gamma=10 punishes variance far more than it rewards raw return,
so the bot trades small and diversified instead of swinging:

1. **Open** starter lots in SPY, QQQ, AAPL, MSFT and NVDA — roughly
   6–9% of equity in total, staged after the session open.
2. **Add** a momentum tilt next session: one extra share in the two names
   drifting best versus cost, trim the weakest name by half, top up the
   broad-market legs.
3. **Flatten** everything before the deadline lock so no overnight or
   weekend gap can damage the final split.

Every race order is a market order tagged `mf1.<commit8>.<n>` with a
monotonically increasing counter, keeping the tagged share above the 80%
gate and the window fill count above 10.

## Files

- `main.py` — sandbox entrypoint (Python 3.13, standard library only);
  copies `PREDICTED.json` to `/output/PREDICTED.json`. Runs offline, no
  secrets.
- `bot.mjs` — the live trading bot (Node 22, standard library only).
  Runs on the entrant's own machine:
  `CT_API_KEY=... RACE_COMMIT8=<commit8> node bot.mjs <open|add|flatten|status>`
- `bind.mjs` — places the bind order and writes `PREDICTED.json`.
- `PREDICTED.json` — handle, bind order and signed receipt.
- `LICENSE` — MIT.

No API keys or secrets are committed anywhere in this repository; the bot
reads its key from the environment at run time.
