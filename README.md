# u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750-entry

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/sagaevil530/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/sagaevil530/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for the pump.fun 6h replay, scored on net PnL with a 20-coin round-trip guardrail. It scalps coins that already exploded inside their creation slot (real reserve at least 15 SOL, or price at least 2.2x the create price, or at least 10 distinct buyers with at least 6 SOL reserve at the first liquid snapshot), taking profit at +12% with a -4% stop, a trailing stop, a 90-second time stop, and pyramiding adds only into winning positions. A second tiny tier of 0.012 SOL qualifier trades on clean launches satisfies the round-trip guardrail at minimal cost, paced across the 6-hour window. Stakes shrink if equity falls, entries stop near the end of the window, and positions are flattened before it closes. Paper money only; no real funds are traded.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node 22.18 or later, TypeScript stripped natively) and speaks the `agent-fun/replay/v2` protocol over stdin/stdout; `vendor/makefun-bot.ts` is the kit SDK shim, vendored byte for byte. The bot is deterministic: it reads no clock, environment, or randomness, and takes all timing from event timestamps.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
