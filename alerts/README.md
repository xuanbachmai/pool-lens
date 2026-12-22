# Scheduled alerts

The web app computes alert levels but cannot send anything — it is a static page with no
backend, so nothing runs once you close the tab. This directory is what runs instead.

`check.mjs` re-fetches live pool state on a schedule, evaluates the same thresholds, and posts
what has fired. Dependency-free: Node 18+ has `fetch` built in.

## Setup

1. **List your positions** in `positions.json`:

```json
[
  {
    "label": "WETH/USDC 0.05% — Uniswap v3",
    "network": "eth",
    "address": "0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640",
    "entryPrice": 2400,
    "rangePct": 15,
    "sizeUsd": 10000,
    "tvlAtEntry": 99000000
  }
]
```

`network` and `address` are the two values in the pool's GeckoTerminal URL. `entryPrice` is the
base token in quote terms — the same number the analyser shows as your entry price. Set
`rangePct` to `0` for a full-range position.

2. **Pick a channel.** Add these as repository secrets under Settings → Secrets and variables →
   Actions. Set either the Telegram pair or the webhook, not both:

| Secret | For |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` | Telegram |
| `ALERT_WEBHOOK_URL` | Discord or Slack incoming webhook |

With no channel configured the job prints to the Actions log instead of failing, which is a
fine way to try it first.

3. **The workflow is already installed** at `.github/workflows/alerts.yml`, and runs every
   30 minutes. Adjust the cron inside it, or trigger a run by hand from the Actions tab.

   **How often it really runs.** It is configured for every 30 minutes and does not get it.
   Measured over the first three days: 14 scheduled runs where 136 were expected, a median gap
   of **5 hours** and a worst case of 7.3 — about 10x slower than configured. GitHub
   deprioritises scheduled workflows on public repos and the queue is worst on the hour, so the
   cron is offset to :07 and :37 rather than :00 and :30, which reduces the wait but does not
   remove it.

   Size your expectations accordingly: this is an hours-granularity alarm, not a minutes one.
   The edge-triggered state means a late run still fires the correct alert — it just fires it
   late, which matters most for the 24-hour campaign-expiry warning. For minute-level alerting
   you need a runner that is not GitHub's free scheduler.

   `alerts/workflow.yml` is kept as the pristine copy of the same file. Pushing to
   `.github/workflows/` needs a GitHub token carrying the `workflow` scope — if you ever edit the
   installed copy from a machine whose token lacks it, the push is rejected with a message about
   the scope rather than about the file. `gh auth refresh -h github.com -s workflow` grants it,
   or edit the file in the GitHub web UI, which needs no scope at all.

   **To stop it**: delete `.github/workflows/alerts.yml`, or disable it under the Actions tab.
   It commits `alerts/state.json` back to the repo when something fires, so that an alert goes
   out once on the edge rather than every half hour.

## Try it locally

```bash
node alerts/check.mjs --dry-run
```

`--dry-run` evaluates and prints without sending anything or writing state.

## Why state.json exists

Alerts fire on the **edge**, not on every run. `state.json` records which conditions were
already active last time, so a broken range notifies once rather than every thirty minutes for
a week. A job that repeats itself is one you mute, and a muted alert is the same as no alert.

A failed fetch carries the previous state forward rather than clearing it, so a transient
network problem does not re-fire everything on the next successful run.

## What it checks

- **Range broken**, above or below, and a warning when the price enters the last 10% of either
  side while still inside.
- **Volume below the 0.25 V/R benchmark** — the pool has gone quiet.
- **Pool grown past 1.75× its size at entry** — your share of the fees has been diluted.

Those work from pool state alone. Two more are dated events, which pool state cannot show you:

- **An incentive campaign ending.** Checked against Merkl. The message carries what the campaign
  is worth over the life it has left rather than its annualised rate — “3.39% APR, 7 days to
  run, about 0.07% of capital”.
- **A Pendle market approaching expiry.** GeckoTerminal indexes no Pendle markets, so a Pendle
  position fails the pool lookup entirely; that failure is the cue to check Pendle instead. Without
  this a Pendle position produced a weekly “pool not found” and nothing else.

Both count down through 30, 14, 7, 3 and 1 day. The threshold is part of the state key, so each
one fires once as it is crossed instead of either going silent after the first or repeating every
run. The bucket is taken from the *rounded* day count that the message displays: bucketing the raw
value sent two alerts a day apart both reading “expires in 14 days”.

### Fees against the arbitrage bleed

One more, and it asks a different kind of question. The checks above ask whether something has
*happened*. This asks whether the position is still structurally worth holding — because a pool
can sit in the middle of its range, pay a respectable APR, and still hand more to arbitrageurs
over a year than it collects in fees. Nothing in the price or the volume says so. It only shows up
when the fee income is put next to σ²/8.

It needs no network of its own: the volatility table is committed at `data/token-vol.json` and the
pool state is already in hand. So it cannot fail a run, only decline to answer.

The figures come from the shipped `js/lvr.js` and `js/vol.js`, loaded into this Node process by
`tools/browser-modules.mjs`, rather than from a second copy of the formulas. Two implementations
of one formula do not stay equal, and an alert that quietly disagreed with the page it tells you
to open would be worse than no alert.

Keyed on the verdict band, so a position crossing from *clearing* to *barely clearing* to *not
clearing* reports twice. Getting worse inside a band stays quiet on purpose — you have already
been told.

It refuses rather than guesses in four situations, each reported as a problem rather than a
verdict:

| Situation | Why it refuses |
|---|---|
| The volatility table is missing or more than 21 days old | Absent history is not a calm market, and a two-month-old σ is not this month's σ |
| The swap fee had to be assumed | Fee APR scales linearly with it, so a 0.30% default would decide the answer rather than inform it |
| Fewer than 30 overlapping days of price history | Not enough to estimate a volatility from |
| One of the two tokens is not in the table | There is no honest substitute; a guessed σ is always lower than a real one |

A pair too steady to measure — two stablecoins — is reported as *negligible* rather than dropped,
so a check that said nothing cannot be mistaken for one that broke.

Emissions are excluded, so a pool whose incentives currently cover the gap still reports that its
fees do not: a subsidy that ends is not a reason the pool works. Concentration is not adjusted
for either, because a tighter range multiplies the fees and the bleed by the same factor while the
price stays inside it.

### Notes

The alert runner calls Merkl and Pendle directly rather than through `api/merkl.js` and
`api/pendle.js`. Those proxies exist only to add a CORS header for the browser, and this is Node.

Every evaluator takes state as an argument and returns what fired, so all of them are testable
without the network — see `test/alerts.test.mjs`.
