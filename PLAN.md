# NFL Locks Web App Plan

## Project status

Last updated: December 5, 2026.

**Version one is feature-complete and live.** Phases 1–4 are done. Remaining
work is operational (slate sync, optional marketing link) — not missing
product features.

- **Phase 1–3:** complete and validated in production (preseason Week 1
  grading + standings; preseason data wiped for regular-season Week 1).
- **Phase 4:** complete — UI polish items shipped; ESPN grading shipped and
  smoke-tested (`2026#W01` idempotent re-finalize; active Week 2 no-op until
  finals exist). Mobile/empty-state polish cancelled.
- Production application: https://locks.inov8.cc
- CloudFront fallback: https://d141pq884g4gai.cloudfront.net
- AWS account: `580956784928`
- AWS region: `us-east-1`
- Cognito login, authenticated APIs, Odds spreads sync, ESPN score grading,
  standings, and the current-week UI have been validated end to end.
- GitHub Actions deploys `LocksAppStack` from `main` through short-lived OIDC
  credentials.
- Foundation and application deployments use separate, least-privilege roles
  and runtime permissions boundaries.
- Cognito users live: `kenneth.huebsch@gmail.com` (Kenny),
  `jdmanning88@gmail.com` (Jack), and `ebs5021@gmail.com` (Eric; logged in).
  Placeholder Kenny-2 (`kenny@puffin.dev`) is disabled.
- Preferred sportsbook: **DraftKings** (`draftkings` bookmaker key).
- Scores: ESPN scoreboard (no API key). Spreads: The Odds API only.
- No AWS Budget exists by user choice; spending is monitored manually.
- Operator AWS profiles (`coding-agent`, `locks-publish`) live in `~/.aws` on
  the host; `LocksAppPublishRole` covers publish, seed, Cognito, and Lambda
  invoke. `LocksCodingAgentReadPolicy` covers read-only inspection.

### Phase 2 completion status

- [x] DynamoDB data model documented in `docs/data-model.md`
- [x] Shared types, NFL team mappings, and DynamoDB key patterns
- [x] Odds API client with quota tracking and circuit breaker
- [x] Odds API key set in SSM Parameter Store
- [x] `sync-odds` Lambda with kickoff-window EventBridge schedules enabled
  in `America/New_York`
- [x] Live preseason source: `americanfootball_nfl_preseason`
- [x] `current-week` API endpoint (`GET /api/week/current`)
- [x] Atomic pick submission (`POST /api/picks`) with validation
- [x] Frontend: game cards, pick flow, confirmation modal, picks board
- [x] Auto-refresh of picks board
- [x] Kickoff ordering ascending with preseason day groups
- [x] DraftKings preferred sportsbook locked
- [x] Foundation dummy game removed from publish path and cleaned from live table
- [x] Jack Cognito account live (`jdmanning88@gmail.com`, sub mapped in `src/lib/players.ts`)
- [x] Eric Cognito account invited (`ebs5021@gmail.com`, sub mapped in `shared/roster.ts`)
- [x] Phase 2 end-to-end validation with real preseason game data

### Phase 3 completion status

- [x] Scheduled score sync and ATS grading (`grade-games`)
- [x] Season and weekly standings API + past-week board
- [x] Historical picks board wired to live results
- [x] Production validation on preseason Week 1 (Kenny 3-0-0, Jack 1-2-0;
  all six picks match locked-spread ATS against final scores)
- [x] Manual week advance verified (`SEASON#ACTIVE` 1 → 2)
- [x] Week 2 competition slate seeded manually (Odds API had no upcoming
  preseason listing at seed time)

### Current open items (ops / small)

1. **Optional:** link the app from inov8.cc.
2. ~~Regular-season sport key~~ — done: `ODDS_API_SPORT=americanfootball_nfl`
   with preseason competition wipe + active week reset to `2026#W01`.

## Recommendation: AWS serverless with DynamoDB caching

Use AWS serverless rather than Lightsail:

- S3 + CloudFront host the React app.
- Cognito provides invite-only login.
- API Gateway + Lambda serve authenticated APIs.
- DynamoDB stores players, games, picks, standings, cached odds, and API quota usage.
- EventBridge Scheduler triggers odds synchronization and grading.
- Systems Manager Parameter Store holds the Odds API key.

At three users, expected AWS usage is far below the published free allowances for Lambda, DynamoDB, and EventBridge. CloudFront, S3, and API Gateway may incur small charges, but expected cost is approximately $0–1/month.

AWS spending will be monitored manually. A Budget alert was intentionally not
created.

AWS does not reduce The Odds API usage by itself; caching was already planned. It removes Netlify/Airtable dependencies and gives us control over caching, schedules, and retention.

## Current workflow

Based on `lockgen.py`, the spreadsheet, and the generated HTML:

- Three competitors: Kenny, Jack, and Eric.
- Each player selects three teams against the spread each week.
- The selected spread is recorded alongside the team.
- Results are recorded as win, loss, or push.
- Season and weekly W-L-T records are displayed.
- Historical seasons through 2025 remain on inov8.cc.
- The app starts with the next season or launch week.
- K/D badges will not carry over.

## Architecture

```mermaid
flowchart TB
  subgraph clients [Players]
    Browser[Mobile / Desktop Browser]
  end

  subgraph aws [AWS]
    StaticSite[S3 and CloudFront]
    Identity[Cognito]
    Api[API Gateway]
    FnAPI[Lambda: picks and standings]
    Scheduler[EventBridge Scheduler]
    FnSync[Lambda: sync odds]
    FnGrade[Lambda: grade games]
    Store[DynamoDB cache and records]
    Secrets[Parameter Store]
  end

  subgraph external [External APIs]
    OddsAPI[The Odds API]
    EspnAPI[ESPN Scoreboard]
  end

  Browser --> StaticSite
  Browser --> Identity
  Browser --> Api
  Api --> FnAPI
  FnAPI --> Store
  Scheduler --> FnSync
  Scheduler --> FnGrade
  FnSync --> Secrets
  FnSync --> OddsAPI
  FnSync --> Store
  FnGrade --> EspnAPI
  FnGrade --> Store
```

The Odds API key lives in Parameter Store and is readable only by the
`sync-odds` Lambda role. `grade-games` uses ESPN and has no Odds SSM access.
The browser never talks directly to DynamoDB, The Odds API, or ESPN. Cognito
JWTs protect every API route.

## Competition rules

1. Spread locks at pick time.
   - Save `picked_team` and `spread_at_pick` when the pick is submitted.
2. Each game has its own deadline.
   - A game becomes unavailable when its kickoff time passes.
   - Players can still choose later games if earlier games have started.
3. Submitted picks are visible immediately.
   - A player can always see their own picks.
   - Other players’ picks become visible as soon as they are submitted.
   - One push notification goes to everybody else: `🔒 Kenny locked Dallas -3`, or `🚨 Kenny swung Dallas -3` when the pick is the other side of an existing pick on that game.
4. Submitted picks are final.
   - A pick cannot be changed or deleted.
   - A player can submit additional picks later until reaching three.
5. Maximum three picks per player per week.
   - Picks may be submitted incrementally.
6. Results are graded automatically.
   - Finished games produce win, loss, or push results using the locked spread.
7. Standings use W-L-T only.
   - K/D badges are removed.

## Survivor challenge (parallel)

Runs alongside ATS locks for the same three players. One straight-up team pick
per week; a team may be used only once per season. Loss or tie eliminates.
Missed pick eliminates when the week slate is fully final. Picks lock at that
game’s kickoff and are visible immediately. Sole survivor wins immediately;
Week 18 (or mass-elim) co-winners. Same week UI: tap a team → **Lock** and/or
**Survive**. Used survivor teams show an icon. Push on survivor submit;
Sunday noon ET reminder if alive without a survivor pick.

## DynamoDB data model

Use one DynamoDB table with explicit partition and sort keys plus focused
secondary indexes. Phase 1 created the encrypted table and a minimal seeded game
shape. Final Phase 2 key patterns must be documented in `docs/data-model.md`
before implementing picks or odds caching.

### Players

- `name`
- `display_name`
- `avatar_url` (optional)
- `identity_email`, mapped to Cognito

### Seasons

- `year`
- `is_active`

### Weeks

- `season_id`
- `week_number`, 1–18
- `status`: open, grading, or complete

### Games

- `season_week`
- `odds_event_id`
- `away_team`
- `home_team`
- `away_abbr`
- `home_abbr`
- `commence_time` in UTC
- `away_spread`
- `home_spread`
- `away_score`
- `home_score`
- `status`: scheduled, in progress, or final
- `bookmaker`

### Picks

- `player_id`
- `game_id`
- `season_week`
- `picked_team`
- `spread_at_pick`
- `submitted_at`
- `result`: pending, win, loss, or push

A DynamoDB transaction will:

1. Conditionally insert the pick.
2. Reject an existing player/game combination.
3. Increment the weekly pick count only if it is below three.

Player-facing update and delete operations will not exist. Only the grading Lambda can update a pick’s result.

### API usage

- `timestamp`
- `endpoint`
- `credits_used`
- `credits_remaining`

Old usage records will expire through DynamoDB TTL after a short diagnostic period.

## Application pages

### Login

- Cognito invitation-only accounts.
- Public registration disabled.
- Redirect authenticated users to the current week.

### Weeks navigation

- Single **Weeks** dropdown in the header (no separate This Week / Picks Board tabs).
- Default selection is the current week.
- **Current week:** pick-entry view only (WeekView).
- **Past weeks:** Picks Board for that week only (read-only).
- Until historical week APIs ship, the UI can run on mock three-week demo data via `VITE_USE_MOCK_WEEKS` (default on unless set to `false`).

### Current week (pick entry)

- Display the player’s current record.
- Display the number of remaining picks.
- Prominent notice:

> Picks are final once submitted — you cannot change them.

- Group game cards by Thursday, Sunday early, Sunday late, and Monday.
- Each card displays:
  - Away and home teams
  - Kickoff time in Eastern Time
  - Current cached spread
  - Last odds update time
- Exactly one pending selection at a time: tap a team to select, tap again to clear, tap another team to move the selection.
- Sticky singular **Submit pick** after selection; confirmation modal before lock-in.
- Started games are disabled.
- Previously picked games show the locked team and spread in read-only mode.

Before submission, show a confirmation modal:

> This cannot be undone. Lock in this pick?

The submission API validates:

- The game has not started.
- The player has not already picked the game.
- The player has fewer than three weekly picks.
- The submitted team and spread match the current cached game data.

After submission:

- Show the locked pick and spread.
- Show a lock icon.

### Standings

- Season W-L-T leaderboard.
- Weekly records.
- Optional current-week scoreboard as games finish.

### Picks Board (past weeks)

- Shown when a past week is selected in the Weeks dropdown.
- Multi-player table of submitted picks for that week’s games.
- All submitted picks for past weeks are visible.
- Result colors:
  - Win: green
  - Loss: red
  - Push: yellow
  - Pending: neutral

## API and Lambda functions

### User APIs

- `GET /api/week/current`
  - Current games and every submitted pick for the week.
- `POST /api/picks`
  - Insert new immutable picks.
  - Reject duplicates, edits, started games, and selections beyond the weekly limit.
- `GET /api/standings`
  - Season and weekly records.
- `GET /api/picks/history`
  - Full season picks board.

### Scheduled functions

- `sync-odds`
  - Fetch the NFL slate in one bulk request.
  - Update cached games and spreads in DynamoDB.
  - Track API quota consumption.
- `grade-games`
  - Fetch completed scores from ESPN scoreboard by kickoff calendar dates.
  - Match Dynamo games by `awayTeam` / `homeTeam` full names; update by Dynamo `id`.
  - Grade pending picks (kill switch: `GRADE_GAMES_ENABLED`).
  - Does not call The Odds API (spreads stay on `sync-odds` only).

## Grading logic

For an away-team pick with a locked spread of `+6.5`:

```text
adjusted_score = away_score + 6.5
```

- Win if `adjusted_score > home_score`
- Push if `adjusted_score == home_score`
- Loss otherwise

Apply the equivalent calculation when the selected team is the home team.

## Odds API free-tier strategy

The goal is to remain below 500 credits every month.

### API costs

- Events endpoint: 0 credits
- NFL odds with one region and spreads only: 1 credit
- Scores endpoint: 2 credits — **do not call**; grading uses ESPN instead
- Browser page loads: 0 vendor credits
- ESPN scoreboard for finals: 0 Odds API credits (no ESPN API key)

Odds requests use only:

- Region: `us`
- Market: `spreads`
- One bulk request for the entire NFL slate

### Caching requirements

1. DynamoDB is the cache.
2. The browser never calls The Odds API.
3. Never request odds separately for each game.
4. Use the free events endpoint when only schedule information is needed.
5. Record quota headers after every metered response.
6. Stop synchronization when fewer than 50 credits remain.
7. Disable schedules during the offseason.
8. Display the last odds update time to users.

### Odds schedule

- Tuesday 2:00 AM: advance the active competition week and sync its slate
- Thursday 5:00 PM
- Sunday 8:00 AM, 12:30 PM, 3:30 PM, and 7:30 PM
- Monday 5:00 PM

Estimated cost: approximately 28–35 credits/month.

### Score schedule

Same kickoff windows as today; scores come from ESPN:

- Friday 1:00 AM: after Thursday games
- Saturday 1:00 AM: after Friday or holiday games
- Sunday 5:00 PM and 9:30 PM: after early and late windows
- Monday 1:00 AM: after Sunday Night Football
- Tuesday 1:00 AM: after Monday Night Football

Odds API cost for score pulls: **0 credits**.

### Monthly estimate

Current free-tier estimate:

- Spreads only on The Odds API: approximately 28–35 credits/month
- Scores from ESPN: 0 Odds API credits
- Approximately 465+ credits of free-tier buffer

### Enforcement

- One shared Odds API client controls allowed endpoints.
- Store quota usage in DynamoDB.
- Check quota before scheduled calls.
- Stop calls below the configured reserve.
- Add `ODDS_API_ENABLED=false` as an emergency/offseason kill switch.
- Add `GRADE_GAMES_ENABLED=false` as the grading kill switch (independent of Odds).
- Show “Lines last updated…” in the UI.

## Technology stack

- React
- Vite
- TypeScript
- Tailwind CSS
- Amazon S3
- Amazon CloudFront
- Amazon Cognito
- API Gateway HTTP API
- AWS Lambda
- Amazon DynamoDB
- EventBridge Scheduler
- Systems Manager Parameter Store
- AWS CDK in TypeScript
- GitHub Actions using AWS OIDC
- No long-lived AWS credentials in GitHub

## Proposed repository structure

```text
locks/
  src/                 # React application
  backend/functions/   # API and scheduled Lambda handlers
  infrastructure/      # AWS CDK stacks
  shared/              # Types, grading logic, team mapping
  docs/data-model.md   # DynamoDB keys and indexes
```

## Implementation phases

### Phase 1: Foundation — complete

- [x] Scaffold React, Vite, TypeScript, and Tailwind.
- [x] Add tested TypeScript CDK infrastructure.
- [x] Provision private S3, CloudFront, Cognito, API Gateway, Lambda,
  DynamoDB, and EventBridge Scheduler resources.
- [x] Provision exact future Parameter Store access without creating a fake
  Odds API key.
- [x] Configure GitHub Actions deployment through branch-restricted AWS OIDC.
- [x] Separate foundation and application deployment identities.
- [x] Apply least-privilege execution policies and a runtime permissions
  boundary.
- [x] Create the initial invite-only Cognito account.
- [x] Seed a dummy game and validate the authenticated flow end to end.
- [x] Document human and agent infrastructure operations.

Approved Phase 1 deviations:

- No AWS Budget alert; spending is monitored manually.
- Kenny, Jack, and Eric Cognito accounts are live (Eric invited;
  Kenny-2 placeholder disabled).
- The Odds API parameter value is deferred until Phase 2.

### Phase 2: Picks and odds — complete

- Document final DynamoDB keys, indexes, transactions, and TTL records in
  `docs/data-model.md`.
- Add the approved Odds API key to Parameter Store without exposing it to the
  browser, logs, GitHub, or source control.
- Create Eric's Cognito account when Kenny provides an email and asks to invite
  available.
- Implement the scheduled odds synchronization Lambda.
- Cache games and spreads in DynamoDB.
- Add free-tier quota tracking and the circuit breaker.
- Add NFL team-name and abbreviation mappings.
- Implement atomic pick submission.
- Enforce:
  - Spread snapshot
  - Per-game deadline
  - Immutable picks
  - Three-pick weekly maximum
- Refresh shared picks after submission, on window focus, and at a short interval.

### Phase 3: Grading and standings — complete

- [x] Implement scheduled score synchronization.
- [x] Implement W-L-P grading.
- [x] Build season and weekly standings.
- [x] Build the historical picks board.
- [x] Deploy and validate Phase 3 end to end in production
  (preseason Week 1 grading + manual week advance to Week 2).

### Phase 4: Polish and final release — complete

Shipped:

- Show final scores on past-week game cards.
- Show week-only W-L-P records at the top of each past-week board.
- Count a roster player who submits zero picks in a past week as `0-3-0`;
  include those losses in the overall season record.
- Add an overall records view with each contestant's portrait and season W-L-P.
- Map the third contestant to Eric's live Cognito invite (`ebs5021@gmail.com`).
- Weeks / Standings top navigation; Eastern kickoff times.
- `grade-games` uses ESPN scoreboard finals matched by team names; The Odds API
  is spreads-only. Deployed and smoke-tested. Handoff:
  [`docs/handoffs/espn-grading.md`](docs/handoffs/espn-grading.md).

Cancelled:

- Mobile UX polish and empty states (product is good enough; not blocking).

Later / optional:

- Optionally link the app from inov8.cc.

## Required from you

All launch prerequisites are complete:

1. AWS account `580956784928`, region `us-east-1`, CDK/OIDC access.
2. Kenny, Jack, and Eric Cognito accounts live.
3. Free-tier Odds API key in SSM; preferred sportsbook DraftKings.
4. Preseason competition running (Week 1 graded; Week 2 active).

Remaining asks are only the small ops items under **Current open items** above.

## Risks and mitigations

- **Odds quota exhaustion**
  - Quota tracking, conservative schedules, reserve threshold, and kill switch.
- **Stale odds**
  - Show the last update time and synchronize before major kickoff windows.
- **Team-name mismatches**
  - Spreads sync still keys Odds events by vendor id. Grading matches ESPN
    finals to Dynamo games by `awayTeam`/`homeTeam` full names from
    `shared/teams.ts`.
- **Postponed games**
  - Keep picks pending; resolve unusual outcomes with an operator DynamoDB
    update rather than an in-app admin override UI.
- **API outage**
  - Continue displaying cached lines and provide a manual grading fallback.
- **Unexpected AWS charges**
  - Use only serverless resources, monitor billing manually, and avoid NAT
    Gateway or always-on compute.
- **Concurrent or repeated submissions**
  - Use DynamoDB conditional transactions to enforce uniqueness, immutability, and the weekly limit atomically.

## Out of scope for version one

- Importing historical 2025 picks
- K/D crown badges
- Office Football Pool
- Anonymous public access
- Player pick editing or deletion
- In-app admin grading override UI (operator DynamoDB updates instead)
- Extra immutable-pick banner copy beyond the existing confirm modal
- Survivor prize tracking

## Playoffs

Shipped in the app. Regular-season locks are unchanged.

Regular-season winner and the postseason confidence pool:

- The regular-season winner is the best W-L-P record (most wins, then fewest
  losses). Equal wins and losses are shown as co-leaders. The crown appears
  once every Week 18 game is final, and that week's missed slate counts as
  `0-3-0`, same as earlier empty weeks.
- The playoff pool is a separate competition for the same roster. Thirteen
  straight-up games, one use of each confidence value 1–13, editable until
  kickoff. A correct pick scores its value. A missed kickoff burns the
  lowest unused value for 0 at kickoff, before the game is graded.
- A final is applied only when the clock is at least four hours past
  kickoff. A round is complete when it has its full slate (6 Wild Card, 4
  Divisional, 2 Conference, 1 Super Bowl) and every game is final under that
  rule. The next round stays hidden until then, newest round on top.
- Scored lines read `Name · Abbr · value`. Correct is one green chip. Wrong
  picks and burns share one red chip. A burn reads `Name · Missed · value`.
  Update pick stays gray until the card changes. Discard restores the saved
  values without an API call.
- No operator seed. The next `grade-games` run after Week 18 is final opens
  the pool, ingests ESPN postseason matchups (skipping TBD and the Pro Bowl),
  burns misses, and grades finals. Round labels come from ESPN headlines
  because the Super Bowl week index is not stable. The preview replay is
  documented in `.agent/skills/operating-locks/preview.md`.
