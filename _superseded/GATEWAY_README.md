# Licensed Data Gateway — real HTTP 402 demo server

A real Express server implementing the licensing handshake described in the pitch.
No internet dependency — runs entirely on localhost, so it's safe to demo on stage
without relying on venue wifi.

## What's real vs simulated

**Real:** the HTTP 402 response, the machine-readable licence JSON, token issuance,
retrieval metering, royalty balance calculation, and the rate-limit safeguard that
blocks draining the dataset via cheap per-record calls.

**Simulated:** the payment itself (no real money moves — the `/pay` endpoint
issues a token immediately rather than confirming an actual transaction).

## Setup (5 minutes)

```bash
npm install
node server.js
```

You should see:
```
Licensed Data Gateway running at http://localhost:4000
Dataset: RadiologySafe NZ (radiologysafe-nz)
Passport hash: 8b1d645f...
```

Leave this terminal running. Open a **second terminal tab** for the demo commands
in `demo-commands.md`.

## Before the pitch — rehearse this at least twice

1. Run through `demo-commands.md` start to finish, out loud, with a timer.
2. Confirm the laptop you'll actually present from has Node.js installed
   (`node --version` — anything v18+ works) and `npm install` has been run.
3. Record a screen-capture backup of the full sequence succeeding, in case
   live terminal demo has any hiccup on stage (nerves, projector switch, etc).

## Files

- `server.js` — the gateway itself
- `package.json` — dependencies (just Express)
- `demo-commands.md` — exact commands to run on stage, with what to say
