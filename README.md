# Krikbuzz Live

A real-time cricket match centre that shows its receipts: AI answers and innings highlights link to the exact balls behind each number. Teams and players are fictional.

**Live link:** 

## Setup

Needs Node 22+ and Postgres. Redis is optional.

```bash
npm install
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
createdb krikbuzz           # local Postgres only
node --env-file=.env src/server.js
```

Open http://localhost:3000. Tables are created on startup.

```bash
npm test                    # unit tests, no database or API key needed
node check.mjs http://localhost:3000 admin@krikbuzz.test admin-demo-123   # contract test
```

### Deployment and simulator

The demo simulator can run on a persistent hosted Node process. Before deploying:

- set `DATABASE_URL` to the shared production PostgreSQL/Supabase database;
- set `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`;
- set `PORT` when the hosting platform requires it;
- run exactly one persistent process with `RUN_SIMULATOR=true` (or leave it unset);
- set `RUN_SIMULATOR=false` on additional web instances;
- use a health check for `/api/health`;
- keep the process/worker running continuously; a sleeping or autoscaled process will pause the demo;
- redeploy/restart overlap should be monitored because a second simulator must not run against the shared match;
- Redis pub/sub is optional and not required for a single deployed instance.

One instance is the simplest safe deployment. Horizontal scaling should use a dedicated simulator/worker or a database/distributed lock so that only one simulator owns the demo cycle.

### Supabase

The application can connect directly to Supabase PostgreSQL through `DATABASE_URL`; no Supabase browser or service-role key is used:

1. Create a Supabase project and copy a PostgreSQL connection string from **Connect** or **Project Settings > Database**.
2. Prefer the direct connection if your network supports IPv6, or the provider's IPv4/session pooler connection if IPv6 or IPv4 access is limited.
3. Replace the placeholder password in the URI with the database password.
4. Set `DB_SSL=true` in `.env`. Keep `DB_SSL_REJECT_UNAUTHORIZED=true` unless certificate verification is genuinely unavailable.
5. Run `npm run db-check`, then `npm start`.

If Supabase or your network provides an approved PEM CA file, set `DB_SSL_CA_FILE` to its path and keep `DB_SSL_REJECT_UNAUTHORIZED=true`. If `DB_SSL_REJECT_UNAUTHORIZED=false` is used for temporary local diagnosis, re-enable verification before production use.

Example `.env` shape (use the URI from your Supabase dashboard; do not copy a provider URI verbatim):

```dotenv
DATABASE_URL=postgresql://postgres:YOUR_DATABASE_PASSWORD@YOUR_SUPABASE_HOST:5432/postgres
DB_SSL=true
DB_SSL_REJECT_UNAUTHORIZED=true
JWT_SECRET=<at-least-16-random-characters>
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD=<your-admin-password>
```

## .env.example

| Variable | Needed | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `JWT_SECRET` | yes | Signs login tokens, 16+ characters |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | for admin | Admin account created at startup |
| `FAN_EMAIL`, `FAN_PASSWORD` | no | Demo fan created at startup |
| `DB_SSL` | no | `true` if the database requires SSL |
| `DEMO_OVERS`, `TICK_MS` | no | Overs per innings (10), milliseconds per ball (2500) |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | no | Any OpenAI-compatible provider |
| `LLM2_BASE_URL`, `LLM2_API_KEY`, `LLM2_MODEL` | no | Backup provider |
| `LLM_DAILY_LIMIT`, `LLM_BATCH_MS` | no | Call budget and commentary interval |
| `REDIS_URL`, `RUN_SIMULATOR` | 2+ instances | Run the simulator on one instance only |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | no | Wicket push alerts |
| `PORT` | no | HTTP port (default 3000) |
| `DB_SSL_REJECT_UNAUTHORIZED`, `DB_SSL_CA_FILE` | no | TLS certificate verification and optional PEM CA |

For Groq, use `LLM_BASE_URL=https://api.groq.com/openai/v1` and an enabled Groq model ID such as `openai/gpt-oss-20b` (confirm current availability in the Groq Console). Restart the server after changing `LLM_*` values. Without provider credentials, the app runs with local commentary/moderation fallbacks.

## Test logins

| Role | Email | Password |
|---|---|---|
| Fan | `fan@krikbuzz.test` | `fan-demo-123` |
| Admin | `admin@krikbuzz.test` | `admin-demo-123` |

They exist only if the matching variables are set as in `.env.example`. They are public, so use them for the demo only.

## API

`GET /api/health`, `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/matches`, and under `/api/matches/demo`: `GET balls?since=N`, `GET scorecard`, `GET leaderboard`, `GET chat`, `POST predictions`, `POST chat`, `POST ask`, `POST simulate` (admin). WebSocket: `/ws?matchId=demo&since=N`.

Over numbers start at 1. Only the next unstarted over can be predicted.

## Feature status

"Tested" means checked locally. Nothing has been checked on a live deployment yet.

| Feature | Status |
|---|---|
| M1 Auth and roles | Tested |
| M2 Sequenced balls and scorecard | Tested |
| M3 WebSocket fan-out and replay | Tested with 50 local clients |
| M4 Predictions and leaderboard | Tested |
| M5 Chat, rate limit, moderation | Rate limit and local filter tested; live AI moderation not verified |
| M6 Commentary and Ask the match | Local Ask/commentary fallbacks tested; live provider calls depend on provider availability |
| M7 Mobile UI and states | Checked in a headless browser; no screen-reader audit |
| G1 Two instances with Redis | Code present; not validated |
| G2 Innings summary | Code present; provider/fallback behavior not fully validated |
| Offline scorecard (PWA) | Built; real-browser offline test not completed |
| Voice question | Built, not tested |
| Wicket push alerts | Backend code present; UI omitted and browser delivery not tested |

## AI usage log

### AI used to build the project

| Date | Tool | What it did |
|---|---|---|
| 2026-12-25 | Claude Sonnet 5.6 | Designed and wrote the code, tests, contract checker, prompt pack and these documents; ran the local tests and fixed the bugs found |
| 2026-12-25 | Claude Haiku | Recreated an earlier version of the code files from the prompt pack, as a test of the pack |

Bugs caught by testing: "what's the score" was refused, one abuse spelling passed the filter, and the filter blocked the name "Shitij".


### AI used inside the app

| Use | What the model receives | Guardrail | If it fails |
|---|---|---|---|
| Ball commentary | Outcome, batter, bowler | Rejects digits and false four, six or wicket | Template line |
| Ask the match | The question, only if rules cannot label it and every word is known | Returns a label only; code computes the answer | Refusal |
| Chat and name moderation | The text, after local checks | Local/custom and `bad-words` checks run first; AI can add context classification | Local checks only, so some abuse may get through |
| Innings headline | Team, top batter, top bowler | Rejects digits | Plain headline |

Provider usage is optional and separate from Supabase/database setup. Groq returned 429 (rate limit) responses at times during local checks; the app then relies on its fallbacks.