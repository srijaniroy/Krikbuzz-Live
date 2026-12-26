# Architecture

## Diagram

```mermaid
flowchart LR
  F["Fans (mobile web, PWA)"]
  subgraph App["Node instance"]
    API["REST API"]
    HUB["WebSocket hub and ball cache"]
    SIM["Ball simulator"]
    AI["Commentary, Ask, moderation"]
  end
  DB[("Postgres")]
  R[("Redis, optional")]
  LLM["LLM provider"]
  F -->|HTTP| API
  F <-->|WebSocket| HUB
  HUB -->|balls, chat, leaderboard, summaries| F
  SIM -->|1. store ball| DB
  SIM -->|2. publish| HUB
  API --> DB
  HUB -->|load and backfill balls| DB
  API --> AI
  AI -.->|never blocks the feed| LLM
  HUB <-->|other instances| R
```

## One ball, start to finish

1. The simulator works out the next ball from the balls already stored.
2. It attaches a cached commentary line or a template.
3. It saves the ball, then sends it to every fan.
4. If the over ended, predictions are scored and the leaderboard is sent.
5. The same delivery may trigger commentary, innings-summary or wicket-push follow-up work.

The follow-up tasks are asynchronous; storing/publishing a ball is the live-feed path.

## Reconnect

The client connects with `since=<last seq>`. During connection handling, the hub sends later cached balls, sends a `synced` message and then joins the socket to the live room synchronously. There is no `await` in that connection gap. The client ignores sequence numbers it has already seen. This prevents the in-memory replay-to-room transition observed by that connection from slipping past a ball; database/API recovery is still needed for process or network failure.

After a server restart, the hub reloads stored balls for the match. The simulator deletes rows for cycles older than `keepCycles - 20` and shifts its in-memory cache, so only the retained recent cycles are available for replay.

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat : writes
  users {
    serial id PK
    text email UK
    text name
    text pass_hash
    text role
  }
  balls {
    text match_id PK "part of composite PK"
    int seq PK "part of composite PK"
    int cycle
    jsonb data
  }
  predictions {
    text match_id "part of composite unique key"
    int cycle
    int innings
    int over_no
    int user_id FK
    text bucket
    int points
  }
  chat {
    serial id PK
    text match_id
    int user_id FK
    text name
    text text
    timestamptz created_at
  }
  commentary {
    text key PK
    text line
  }
  push_subs {
    text endpoint PK
    jsonb data
  }
```

- `predictions` is unique on match, cycle, innings, over and user, so a second prediction is impossible.
- `cycle` counts loops of the demo match. The last 20 are kept.
- The score is not stored separately. It is computed from the balls, so it cannot drift from them.
- `push_subs` is keyed only by browser push endpoint. The schema does not currently associate one subscription row with a `users.id`.
- AI/provider keys and Redis URL are process configuration, not database entities.

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| One Node service, plain JavaScript UI | Easy to deploy and explain | No components or type checking |
| Ball as JSONB | Stored and sent in the same shape | Harder to query with SQL |
| Ball cache in memory | Replay without database reads | Memory per instance; limited history |
| Score computed from balls | Always correct, survives restarts | Recalculated on every ball |
| Commentary cached by outcome, batter, bowler | Fits small API limits | Lines repeat; no match situation in them |
| AI only labels questions | Cannot invent a number | Answers fewer kinds of question |
| Template fallback for unavailable AI | Feed and UX remain usable | Template source should not be presented as AI |
| Local-first moderation plus optional AI/bad-words | Works offline and covers clear abuse | When AI is unavailable or rate-limited, subtler abuse may get through |
| Redis pub/sub | Simple second instance | Messages can be missed; balls are backfilled, chat is not |
| Rule limits kept in memory without Redis | No extra service | Reset on restart and not shared across instances |
| One process/simulator for the demo | Avoid duplicate match progression | The deployed worker must stay running and be the only simulator |

## What breaks first at 100,000 fans

These are estimates, not load tests. Chat breaks first, because every message goes to every fan. Next is one process writing to all the sockets: a ball of about 600 bytes becomes about 60 MB of sending. Fixes: more hub instances behind a load balancer, sampled or batched chat, a cached leaderboard, queued prediction writes and a CDN for history.