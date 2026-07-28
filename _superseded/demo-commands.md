# Demo script for the live terminal segment
# Run these ONE AT A TIME on stage, reading the output out loud.
# Server must already be running: node server.js (in a separate terminal tab)

# ── 1. AI client tries to access the dataset WITHOUT paying ──────────────
# Say: "Here's an AI agent hitting our gateway with no licence."
curl -i http://localhost:4000/gateway/radiologysafe-nz

# Expected: real HTTP/1.1 402 Payment Required, with machine-readable
# licence terms in the JSON body (both retrieval and bulk pricing).


# ── 2. The agent reads the terms and pays for a retrieval licence ────────
# Say: "It reads the terms, decides retrieval pricing fits its budget, and pays."
curl -s -X POST "http://localhost:4000/gateway/radiologysafe-nz/pay?type=retrieval" | python3 -m json.tool

# Copy the "token" value from the output for the next step.


# ── 3. Same request, now WITH the licence token ──────────────────────────
# Say: "Same request, now with a licence token attached — real data comes back."
TOKEN="<paste token from step 2>"
curl -s -H "X-License-Token: $TOKEN" http://localhost:4000/gateway/radiologysafe-nz | python3 -m json.tool


# ── 4. Check the seller dashboard — royalty really moved ─────────────────
# Say: "And on the seller's side, the royalty balance just updated — for real."
curl -s http://localhost:4000/gateway/radiologysafe-nz/dashboard | python3 -m json.tool


# ── 5. (Optional, if time allows) Show the anti-drain safeguard ──────────
# Say: "What stops someone draining the whole dataset via cheap retrieval
#       calls instead of buying the bulk licence? Rate limiting."
for i in 1 2 3 4 5 6; do
  curl -s -o /dev/null -w "Request $i: HTTP %{http_code}\n" \
    -H "X-License-Token: $TOKEN" http://localhost:4000/gateway/radiologysafe-nz
done
# Requests 1-5 succeed (HTTP 200), request 6 is blocked (HTTP 429).


# ────────────────────────────────────────────────────────────────────────
# SAFETY NET: if live terminal fails on stage (wifi, laptop issue, nerves),
# fall back immediately to the pre-recorded screen capture of this exact
# sequence. Have that video cued up and ready before you start.
# ────────────────────────────────────────────────────────────────────────
