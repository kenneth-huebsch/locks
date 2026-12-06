# Locks Codebase Guide

Detailed map of how the pieces fit together.

## Frontend (src/)

### Entry Flow
```
index.html → src/main.tsx → src/App.tsx → components/
```

`main.tsx` renders `App` into `#root`. `App` handles auth state, loads runtime
config, and renders either the login flow or `WeekView`.

### Runtime Config
`src/runtime-config.ts` fetches `/runtime-config.json` (same-origin via
CloudFront). This file is generated at deploy time by
`scripts/deploy-app.ts` and contains the API endpoint, Cognito user pool ID,
client ID, and authority URL.

### API Client
`src/api.ts` contains all HTTP calls to the API Gateway. Components never call
`fetch` directly. Add new endpoints here.

### Components
| Component | Purpose |
|---|---|
| `App.tsx` | Auth gate, week dropdown, current WeekView, past PicksBoard, or Playoffs |
| `WeekView.tsx` | Current week: game cards; Lock/Survive actions after team tap |
| `GameCard.tsx` | Single game display with pick selection, scores, and submitted picks |
| `NotificationPrompt.tsx` | Enable Web Push / iOS Home Screen instructions |
| `ConfirmPickModal.tsx` | Confirmation dialog before locking picks |
| `PicksBoard.tsx` | Past-week board of all players' submitted picks |
| `PlayoffView.tsx` | Postseason confidence board. Values 1–13, straight up, editable until kickoff |
| `PickResultChip.tsx` | Shared win/loss/push pick chip |

### Utilities
- `src/lib/players.ts` — Player display helpers
- `src/lib/time.ts` — Eastern Time formatting

## Backend (backend/)

### Lambda Functions

Each function is a Node.js Lambda bundled by CDK's `NodejsFunction`.

| Function | Route | Method | Purpose |
|---|---|---|---|
| `current-week.ts` | `/api/week/current` | GET | Returns current week's games and picks |
| `current-week.ts` | `/api/weeks` | GET | Week summaries (`1…active`) for the dropdown |
| `current-week.ts` | `/api/week/{seasonWeek}` | GET | Selected week games + picks (`YYYY#Wnn`, URL-encoded) |
| `submit-pick.ts` | `/api/picks` | POST | Atomic ATS pick submission with validation |
| `submit-survivor-pick.ts` | `/api/survivor/picks` | POST | Atomic survivor pick (straight-up, unused team) |
| `notify-survivor-pick.ts` | (async from submit-survivor-pick) | — | Push when someone survives with a team |
| `push-subscription.ts` | `/api/push/vapid` | GET | Web Push VAPID public key |
| `push-subscription.ts` | `/api/push/subscription` | PUT | Save this device’s push subscription |
| `notify-pick.ts` | (async from submit-pick) | — | Sends one lock/swing banner to everybody else |
| `remind-incomplete.ts` | (scheduled Sun 12pm ET) | — | Web-push nudge for incomplete locks and missing survivor picks |
| `standings.ts` | `/api/standings` | GET | Season standings through the active week, plus the regular-season winner once Week 18 is final |
| `playoffs.ts` | `/api/playoffs` | GET | Playoff confidence pool, picks, and points |
| `submit-playoff-pick.ts` | `/api/playoffs/picks` | POST | Create or edit a straight-up confidence pick until kickoff |
| `sync-odds.ts` | (scheduled) | — | Fetches Odds API spreads; Tuesday 2am may advance `SEASON#ACTIVE` |
| `grade-games.ts` | (scheduled) | — | Fetches ESPN finals by kickoff date, matches by team name, grades picks. Once Week 18 is final, also opens and grades the playoff pool |

### Handler Structure
Each handler:
1. Parses the API Gateway event (JWT claims, path params, body)
2. Reads/writes DynamoDB via `@aws-sdk/lib-dynamodb`
3. Returns a typed response or error

### Backend Libraries
- `backend/lib/odds-api-client.ts` — The Odds API client with quota tracking (spreads/events; used by `sync-odds`)
- `backend/lib/odds-api-types.ts` — Odds API response types
- `backend/lib/game-mapper.ts` — Maps Odds API events to Game models
- `backend/lib/espn-scoreboard-client.ts` — ESPN NFL scoreboard client (finals for `grade-games`, postseason slate for the playoff pool; no API key)
- `backend/lib/playoff-sync.ts` — Opens the playoff pool after Week 18, upserts ESPN matchups, burns misses, grades finals
- `backend/lib/web-push-sender.ts` — Web Push send helper and subscription parsing

## Shared (shared/)

| File | Purpose |
|---|---|
| `types.ts` | All domain types: Game, Pick, Player, Week, API request/response shapes |
| `teams.ts` | NFL team name ↔ abbreviation mapping |
| `dynamo.ts` | DynamoDB partition/sort key patterns and helpers |
| `push-copy.ts` | Lock vs swing notification copy |
| `foundation.ts` | Foundation fixture constants (seeded Week 1 game) |
| `runtime-config.ts` | Runtime config type shared by build scripts and SPA |
| `playoffs.ts` | Confidence uniqueness, kickoff lock, straight-up scoring, missed-game burns |
| `records.ts` | W-L-P rollups and the regular-season winner |

### DynamoDB Key Patterns (shared/dynamo.ts)

All DynamoDB key construction goes through `shared/dynamo.ts`. Key patterns:

- **Active season:** `ACTIVE_SEASON_PARTITION_KEY` / `ACTIVE_SEASON_SORT_KEY`
- **Week:** `weekPartitionKey(season, week)` / `WEEK_META_SORT_KEY`
- **Game:** `weekPartitionKey(...)` / `gameSortKey(gameId)`
- **Player:** `playerPartitionKey(sub)` / various
- **Pick:** `playerPartitionKey(sub)` / `pickSortKey(seasonWeek, gameId)`
- **Pick GSI1:** `pickGsi1PartitionKey(seasonWeek)` / `pickGsi1SortKey(playerId, gameId)`
- **Quota:** `QUOTA_PARTITION_KEY` / timestamp sort key
- **Counter:** `weekPartitionKey(...)` / `counterSortKey(playerId)`
- **Playoff pool:** `playoffPartitionKey(season)` / `PLAYOFF_META_SORT_KEY`, `GAME#<id>`, `PLAYOFFPICK#`, `PLAYOFFVAL#`

Never inline key construction. Always use or add helpers in `dynamo.ts`.

## Infrastructure (infrastructure/)

### Stacks

- `LocksGitHubOidcStack` — Foundation: OIDC, deploy roles, IAM policies, permissions boundary
- `LocksAppStack` — Application: S3, CloudFront, Cognito, API Gateway, Lambda, DynamoDB, EventBridge

### CDK App Entry
`infrastructure/bin/locks.ts` creates both stacks targeting account
`580956784928` in `us-east-1`.

### API Gateway
HTTP API (`aws-cdk-lib/aws-apigatewayv2`) with JWT authorizer backed by
Cognito. Routes are added via `httpApi.addRoutes()` in `locks-app-stack.ts`.

### CloudFront
S3 origin for the SPA. `/api/*` path pattern proxies to the API Gateway.
A CloudFront function (`SpaRewrite`) handles SPA routing.

## Scripts (scripts/)

| Script | Purpose |
|---|---|
| `deploy-app.ts` | Builds SPA, syncs S3, writes runtime-config, seeds, invalidates CloudFront |
| `seed-foundation.ts` | Seeds the canonical Week 1 foundation game |
| `seed-active-week.ts` | Seeds active week metadata + fake game slate |
| `seed-week.ts` | Seeds a fake game slate for a specific week |
| `seed-week-2.ts` | Seeds competition Week 2 from ESPN preseason matchups |
| `invoke-grade-games.ts` | Operator invoke for `grade-games` (optional `seasonWeek`) |
| `invoke-advance-week.ts` | Operator advance active week + sync odds |
| `verify-deployment.ts` | Post-deploy verification (curl probes, stack outputs) |
| `synth.sh` | Wrapper for CDK synth |
| `aws-context.ts` | AWS context helpers |
| `runtime-config.ts` | Runtime config generation |
| `deployment-order.ts` | Deployment order validation |
| `npm-command.ts` | NPM command helpers |

## GitHub Actions (.github/workflows/deploy.yml)

Triggers on push to `main`. Uses OIDC to assume `LocksGitHubDeployRole`
with the id-qualified subject
`repo:kenneth-huebsch@25780362/locks@1317783805:ref:refs/heads/main`
(see `GITHUB_SUBJECT` in `infrastructure/lib/github-oidc-stack.ts`).
Runs lint, typecheck, test, build, synth, then deploys `LocksAppStack` and
publishes the app. Cannot deploy foundation/OIDC changes — those need local
`deploy:oidc` after explicit approval.
