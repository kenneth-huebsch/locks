# DynamoDB Data Model

This document defines the single-table key design for the `locks` DynamoDB table.
All Phase 2+ application code must use these patterns. Phase 1 seeded a foundation
game under `WEEK#2026#01`; that item is replaced when odds sync writes the first
real week partition using the `W` prefix documented below.

## Table

| Property | Value |
|---|---|
| Table name | `locks` |
| Partition key | `PK` (String) |
| Sort key | `SK` (String) |
| Billing | Pay per request |
| Encryption | AWS-managed |
| TTL attribute | `ttl` (Number, Unix epoch seconds) |

## Timestamp format

All application timestamps are ISO 8601 UTC strings with millisecond precision:

```text
YYYY-MM-DDTHH:mm:ss.sssZ
```

Example: `2026-09-10T00:20:00.000Z`

DynamoDB TTL uses a **Number** attribute (`ttl`) holding Unix epoch **seconds**.

## Access patterns

| Pattern | Query |
|---|---|
| Get all games for the active week | `Query` on `PK = WEEK#<year>#W<week>`, `SK begins_with GAME#` |
| Get all picks for the active week (all players) | `Query` on GSI1 where `GSI1PK = WEEK#<year>#W<week>` |
| Get a specific player's picks for the active week | `Query` on `PK = PLAYER#<cognitoSub>`, `SK begins_with PICK#<year>#W<week>#` |
| Get weekly pick count for a player | `GetItem` on `PK = PLAYER#<cognitoSub>`, `SK = COUNTER#<year>#W<week>` |
| Get a player's push subscriptions | `Query` on `PK = PLAYER#<cognitoSub>`, `SK begins_with PUSH#` |
| Get Web Push VAPID keys | `GetItem` on `PK = CONFIG#PUSH`, `SK = VAPID` |
| Get quota/API usage records | `Query` on `PK = QUOTA#ODDS_API`, `SK` sorted by ISO timestamp |
| Get the active season and week metadata | `GetItem` on `PK = SEASON#ACTIVE`, `SK = META`; then `GetItem` on the week partition |

## Key patterns

Week numbers are zero-padded to two digits. The season-week token is
`<year>#W<week>` (for example `2026#W01`).

### Active season pointer

Points at the current NFL season year and competition week. Operators advance
`week` (and eventually `season`) deliberately; automatic Tuesday 02:00
America/New_York rollover is product policy only and is not implemented here.

| Attribute | Value |
|---|---|
| PK | `SEASON#ACTIVE` |
| SK | `META` |
| season | Number — active season year (e.g. `2026`) |
| week | Number — active competition week (1–18); read by current-week, picks, and grading |
| updatedAt | String — ISO UTC timestamp |

### Week metadata

One item per NFL week. Holds slate status for grading workflows.

| Attribute | Value |
|---|---|
| PK | `WEEK#<year>#W<week>` |
| SK | `META` |
| season | Number |
| week | Number (1–18) |
| status | String — `open`, `grading`, or `complete` |
| seasonWeek | String — `<year>#W<week>` |
| oddsUpdatedAt | String or null — ISO UTC of last successful odds sync |

### Games

Cached NFL slate from The Odds API. One item per event in a week partition.

| Attribute | Value |
|---|---|
| PK | `WEEK#<year>#W<week>` |
| SK | `GAME#<eventId>` |
| id | String — vendor event ID |
| awayTeam | String — full display name |
| homeTeam | String — full display name |
| awayAbbr | String — 2–3 letter code |
| homeAbbr | String — 2–3 letter code |
| commenceTime | String — ISO UTC kickoff |
| awaySpread | Number — spread for away side at cache time |
| homeSpread | Number — spread for home side at cache time |
| awayScore | Number or null — set when final |
| homeScore | Number or null — set when final |
| status | String — `scheduled`, `in_progress`, or `final` |
| bookmaker | String — preferred `draftkings` (DraftKings); mapper falls back only if missing |
| oddsUpdatedAt | String — ISO UTC when this game row was last written |

Games are upserted by odds sync. Sync must not modify pick items or player counters.

### Picks

Immutable player selections. Player identity is the Cognito `sub` from the JWT;
never trust a client-supplied player ID.

| Attribute | Value |
|---|---|
| PK | `PLAYER#<cognitoSub>` |
| SK | `PICK#<year>#W<week>#GAME#<eventId>` |
| GSI1PK | `WEEK#<year>#W<week>` |
| GSI1SK | `PICK#<cognitoSub>#GAME#<eventId>` |
| playerId | String — Cognito `sub` |
| gameId | String — vendor event ID |
| seasonWeek | String — `<year>#W<week>` |
| pickedTeam | String — full team name or abbreviation at submission |
| spreadAtPick | Number — locked spread for the picked side |
| submittedAt | String — ISO UTC |
| result | String — `pending`, `win`, `loss`, or `push` |

Only the grading Lambda may change `result` from `pending`. No player-facing
update or delete paths exist.

### Weekly pick counter

Denormalized count for enforcing the three-pick weekly maximum.

| Attribute | Value |
|---|---|
| PK | `PLAYER#<cognitoSub>` |
| SK | `COUNTER#<year>#W<week>` |
| count | Number — picks submitted this week (0–3) |
| seasonWeek | String — `<year>#W<week>` |
| updatedAt | String — ISO UTC |

Created on first pick with `count = 1`. Incremented atomically on each subsequent pick.

### Push subscriptions

Web Push device registrations. Multiple devices per player are allowed.

| Attribute | Value |
|---|---|
| PK | `PLAYER#<cognitoSub>` |
| SK | `PUSH#<sha256(endpoint)>` |
| endpoint | String — browser push endpoint |
| p256dh | String — subscription public key |
| auth | String — subscription auth secret |
| expirationTime | Number or null |
| invalid | Boolean — set when the endpoint returns 404/410 |

### Push VAPID keys

One app-wide Web Push identity, created on first subscribe.

| Attribute | Value |
|---|---|
| PK | `CONFIG#PUSH` |
| SK | `VAPID` |
| publicKey | String — VAPID public key |
| privateKey | String — VAPID private key |

### Quota records

Diagnostic log of metered Odds API responses. Short-lived via TTL.

| Attribute | Value |
|---|---|
| PK | `QUOTA#ODDS_API` |
| SK | `<ISO UTC timestamp>` — same format as above, used as sort key |
| timestamp | String — ISO UTC (duplicate of SK for API convenience) |
| endpoint | String — e.g. `/v4/sports/americanfootball_nfl/odds` |
| creditsUsed | Number |
| creditsRemaining | Number |
| ttl | Number — Unix epoch seconds, **30 days** after write |

## Global secondary index: GSI1

| Property | Value |
|---|---|
| Index name | `GSI1` |
| Partition key | `GSI1PK` (String) |
| Sort key | `GSI1SK` (String) |
| Projection | All attributes |

Applied to **Pick and Survivor pick items**:

- Locks: `GSI1PK = WEEK#<year>#W<week>`, `GSI1SK = PICK#<cognitoSub>#GAME#<eventId>`
- Survivor: `GSI1PK = WEEK#<year>#W<week>`, `GSI1SK = SURVIVOR#<cognitoSub>`

Serves the “all picks for a week” access pattern for the picks board and
`GET /api/week/current`, `GET /api/weeks`, and `GET /api/week/{seasonWeek}`.
Clients must URL-encode season-week tokens so `#` becomes `%23`
(for example `/api/week/2026%23W01`).

### Survivor challenge

Parallel competition keyed by season year. Seed once with
`npm run seed:survivor`.

| Entity | PK | SK | Notes |
|---|---|---|---|
| Challenge meta | `SURVIVOR#<year>` | `META` | `status`: `active` \| `complete`; `winners: string[]` |
| Player state | `SURVIVOR#<year>` | `PLAYER#<cognitoSub>` | `status`: `alive` \| `eliminated` \| `winner`; `usedTeams: string[]`; `eliminatedWeek?` |
| Weekly pick | `PLAYER#<cognitoSub>` | `SURVIVOR#<year>#W<week>` | Straight-up pick; `result`: `pending` \| `win` \| `loss` (tie grades as loss) |

### Survivor pick submission (`POST /api/survivor/picks`)

Transaction:

1. Condition-check game exists, not started, and team is away or home.
2. Condition-check player is `alive` and team not in `usedTeams`.
3. Put weekly survivor pick (`attribute_not_exists`).
4. Append team to `usedTeams`.

### Survivor grading

`grade-games` grades pending survivor picks straight-up after scores land.
When every game on the slate is final, alive players without a pick are
eliminated. Lifecycle then resolves sole winner, mass-elim co-winners, or
Week 18 co-winners.

### Playoff confidence pool

Separate competition for the same roster. It does not reuse week partitions
or regular-season pick items, so existing locks history stays put. No seed
and no backfill: `grade-games` opens the pool on the run that first sees
every Week 18 game final, then keeps syncing until the Super Bowl is final.

ESPN postseason scoreboard (`seasontype=3`, weeks 1–5, `dates=<season year>`)
is the schedule and score source. Round comes from the competition-note
headline (`Wild Card`, `Divisional`, `Championship`, `Super Bowl`), not the
week index — the Super Bowl is week 5 when the Pro Bowl occupies week 4, and
week 4 when it does not. Pro Bowl headlines and `TBD` teams are ignored.
Straight-up picks do not use The Odds API.

| Entity | PK | SK | Notes |
|---|---|---|---|
| Pool meta | `PLAYOFF#<year>` | `META` | `status`: `open` \| `complete`. Missing item means `pending` |
| Game | `PLAYOFF#<year>` | `GAME#<espnEventId>` | `round`, teams, kickoff, scores. Kickoff freezes the row; later writes only fill a final score |
| Pick | `PLAYER#<cognitoSub>` | `PLAYOFFPICK#<year>#GAME#<eventId>` | Editable until kickoff. `confidence` 1–13, `result`: `pending` \| `win` \| `loss` \| `miss`, `points`, `burned` |
| Value claim | `PLAYER#<cognitoSub>` | `PLAYOFFVAL#<year>#<nn>` | `gameId` holds the game using that value. Cleared to empty when the player moves the value. Preview reset and rewind delete the pick and this claim together; a voided placeholder left behind when delete is denied can be replaced by the next save |

Pick GSI1: `GSI1PK = PLAYOFF#<year>`, `GSI1SK = PICK#<cognitoSub>#GAME#<eventId>`.

A correct final scores `confidence` points. A wrong final scores 0. A game
with no pick at kickoff burns immediately: it scores 0 and consumes the
player's lowest unused value (`burned: true`). Grading does not wait for
the four-hour final window. A stored ESPN final is copied onto the game
only once kickoff plus four hours is at or before the clock. Values are
unique for the whole postseason.

A round is complete when the slate has every game for it (Wild Card 6,
Divisional 4, Conference 2, Super Bowl 1), each of those games is `final`,
and the clock is at least four hours past every kickoff. The board shows a
round only after the previous one is complete. Games in a hidden round
cannot be picked or burned and do not use a confidence value.

The production runtime boundary cannot delete items, so a changed value
releases the old claim by setting `gameId` to empty inside the same
transaction that claims the new value. Preview reset and rewind delete the
pick and the claim together when `LocksPreviewRuntimeBoundary` allows
`dynamodb:DeleteItem`. Until that boundary is deployed, a denied delete
leaves a voided row the next save can replace.

`GET /api/playoffs` returns the caller’s own picks immediately. Other players’
teams and confidence values are omitted until that game’s kickoff; the
response only says that they have picked. Their remaining-value lists are
empty, and point totals count only games that have already kicked off, so an
unlocked pick cannot be inferred. Regular-season picks stay visible on submit.

The submit path reads that player's picks with a consistent base-table query
(`PK = PLAYER#<sub>`, `SK begins_with PLAYOFFPICK#<year>#`), not GSI1. The
pick write is conditional on that read: `attribute_not_exists(PK)` for a new
pick, or `confidence = <previous value>` when editing. A burn claim also
accepts `gameId` already equal to that game, so a retry is a no-op instead of
a conflict. One player's burn conflict does not stop the others.

## Transaction boundaries

### Pick submission (`POST /api/picks`)

Use a single `TransactWriteItems` call with up to three operations:

1. **Condition-check the game** (`Get` is not transactional; use `ConditionCheck` on the game item):
   - Item exists: `PK = WEEK#<year>#W<week>`, `SK = GAME#<eventId>`.
   - `commenceTime > :now` (game has not started).
   - `awaySpread` / `homeSpread` match the submitted team and `spreadAtPick`.

2. **Put pick** (conditional insert):
   - `attribute_not_exists(PK)` — no duplicate pick for this player/game/week.

3. **Update counter** (conditional increment):
   - `PK = PLAYER#<cognitoSub>`, `SK = COUNTER#<year>#W<week>`.
   - If counter exists: `count < 3` and `ADD count :one`.
   - If counter does not exist: create with `count = 1` and
     `attribute_not_exists(PK)`.

All three must succeed or the transaction rolls back. Map conditional failures:

| Condition failure | API error code |
|---|---|
| Game missing | `GAME_NOT_FOUND` |
| `commenceTime <= now` | `GAME_STARTED` |
| Spread/team mismatch | `STALE_LINES` |
| Pick already exists | `DUPLICATE_PICK` |
| `count >= 3` | `WEEKLY_LIMIT` |

### Odds sync

Use individual `PutItem` / `UpdateItem` calls per game (not a transaction with picks).
Sync may batch writes but must never delete or overwrite pick or counter items.

### Grading (Phase 3)

Update game scores/status and pick `result` fields in **separate** writes
(`UpdateItem` / `PutItem`). Grading does **not** use the pick-submission
transaction and must not alter pick identity fields (`pickedTeam`,
`spreadAtPick`, `submittedAt`, keys).

Rules:

- Grade only picks whose `result` is currently `pending`. Use a conditional
  update (`result = pending`) so terminal `win` / `loss` / `push` values are
  never overwritten. Score corrections after a game is final are out of scope.
- Write final `awayScore` / `homeScore` and `status = final` on the game item
  when ESPN reports a completed matchup whose `displayName` teams match the
  Dynamo `awayTeam` / `homeTeam` (matched by name, not vendor event id).
- Skip incomplete, in-progress, or unmatched ESPN events; leave those picks
  `pending`.
- Do **not** write aggregate standings items in the grading Lambda (Phase 3b+).
- A competition week starts **Tuesday 02:00 America/New_York**. The scheduled
  Tuesday odds sync materializes and filters the new Tuesday-to-Tuesday slate
  before conditionally moving the pointer, so a vendor/write failure leaves
  the prior week active. Its stable Scheduler token prevents retries from
  advancing twice, and week 18 is a hard cap. Operators can invoke the same
  path manually.

Quota diagnostic records are written by **spreads sync only**
(`QUOTA#ODDS_API`, 30-day TTL). Grading uses ESPN and does not write quota
rows.

## Conditional expressions (summary)

| Operation | Expression |
|---|---|
| Insert pick | `attribute_not_exists(PK)` |
| Increment counter | `attribute_not_exists(PK) OR count < :max` with `:max = 3` |
| Check game not started | `commenceTime > :now` |
| Check spread snapshot | `awaySpread = :spread OR homeSpread = :spread` (combined with picked-team logic in application code before submit) |

## TTL strategy

| Item type | TTL |
|---|---|
| Quota records | Yes — `ttl` set to 30 days after write |
| Picks | No |
| Games | No |
| Week/season metadata | No |
| Player counters | No |

TTL is for diagnostic quota history only. Picks and games are retained for the
season; archival or deletion is an explicit future operator decision.

## Foundation migration

Phase 1 wrote one game at:

```text
PK = WEEK#2026#01
SK = GAME#foundation-week-1-game
```

Phase 2 odds sync writes the canonical partition `WEEK#2026#W01`. The seed script
and current-week Lambda are updated in later phases to read `SEASON#ACTIVE` and the
`W`-prefixed week key. The old foundation item should be deleted after the first
successful sync or left orphaned; it is not read once consumers migrate.
