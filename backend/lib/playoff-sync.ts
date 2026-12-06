import {
  PLAYOFF_GAME_COUNT,
  gradePlayoffPick,
  isPlayoffResultAvailable,
  playoffGamesFromEvents,
  type PostseasonEventInput,
} from '../../shared/playoffs.js';
import { isRegularSeasonComplete } from '../../shared/records.js';
import type { PlayoffGame, PlayoffPick } from '../../shared/types.js';
import {
  completePlayoffPool,
  gradeStoredPlayoffPick,
  loadPlayerPlayoffPicks,
  loadPlayoffPool,
  loadPlayoffStatus,
  openPlayoffPool,
  persistMissedBurns,
  rewindPlayoffToClock,
  PlayoffWriteConflict,
  upsertPlayoffGame,
  type PlayoffDocumentClient,
} from './playoff-store.js';

export interface PlayoffSyncInput {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  season: number;
  week: number;
  weekGames: readonly { status: string }[];
  now: Date;
  playerIds: readonly string[];
  loadEvents: () => Promise<PostseasonEventInput[]>;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export interface PlayoffSyncResult {
  status: 'skipped' | 'open' | 'complete';
  gamesUpserted: number;
  burns: number;
  picksGraded: number;
}

export async function syncPlayoffPool(
  input: PlayoffSyncInput,
): Promise<PlayoffSyncResult> {
  const logger = input.logger ?? console;
  const skipped: PlayoffSyncResult = {
    status: 'skipped',
    gamesUpserted: 0,
    burns: 0,
    picksGraded: 0,
  };
  if (input.week < 18) {
    return skipped;
  }

  let status = await loadPlayoffStatus(
    input.dynamoClient,
    input.tableName,
    input.season,
  );
  const seasonOver = isRegularSeasonComplete(input.week, input.weekGames);
  if (!seasonOver && status !== 'open' && status !== 'complete') {
    return skipped;
  }

  await rewindPlayoffToClock({
    dynamoClient: input.dynamoClient,
    tableName: input.tableName,
    season: input.season,
    now: input.now,
  });
  status = await loadPlayoffStatus(
    input.dynamoClient,
    input.tableName,
    input.season,
  );
  if (status === 'complete') {
    return { ...skipped, status: 'complete' };
  }

  const nowIso = input.now.toISOString();
  const events = await input.loadEvents();
  const games = playoffGamesFromEvents(events);
  let gamesUpserted = 0;
  for (const game of games) {
    const notYet = isPlayoffResultAvailable(game.commenceTime, input.now)
      ? game
      : {
          ...game,
          status: 'scheduled' as const,
          awayScore: null,
          homeScore: null,
        };
    const wrote = await upsertPlayoffGame(
      input.dynamoClient,
      input.tableName,
      input.season,
      notYet,
      nowIso,
    );
    if (wrote) {
      gamesUpserted += 1;
    }
  }

  if (status !== 'open') {
    await openPlayoffPool(
      input.dynamoClient,
      input.tableName,
      input.season,
      nowIso,
    );
  }

  const pool = await loadPlayoffPool(
    input.dynamoClient,
    input.tableName,
    input.season,
  );
  let burns = 0;
  const picks: PlayoffPick[] = [];
  for (const playerId of input.playerIds) {
    try {
      const mine = await loadPlayerPlayoffPicks(
        input.dynamoClient,
        input.tableName,
        input.season,
        playerId,
      );
      const written = await persistMissedBurns({
        dynamoClient: input.dynamoClient,
        tableName: input.tableName,
        season: input.season,
        playerId,
        games: pool.games,
        picks: mine,
        now: input.now,
      });
      burns += written.length;
      picks.push(...mine, ...written);
    } catch (error) {
      if (!(error instanceof PlayoffWriteConflict)) {
        throw error;
      }
      // One player's claim race must not stop burns or grading for the rest.
      logger.error(`Playoff burn conflict for ${playerId}`, error);
    }
  }

  let picksGraded = 0;
  for (const game of pool.games) {
    if (!isFinal(game)) {
      continue;
    }
    for (const pick of picks) {
      if (
        pick.gameId !== game.id ||
        pick.result !== 'pending' ||
        pick.burned
      ) {
        continue;
      }
      const graded = gradePlayoffPick(pick, game);
      if (graded.result === 'miss') {
        continue;
      }
      const updated = await gradeStoredPlayoffPick({
        dynamoClient: input.dynamoClient,
        tableName: input.tableName,
        season: input.season,
        pick,
        result: graded.result,
        points: graded.points,
        nowIso,
      });
      if (updated) {
        picksGraded += 1;
      }
    }
  }

  const finalGames = pool.games.filter(isFinal);
  const complete =
    pool.games.length >= PLAYOFF_GAME_COUNT &&
    finalGames.length === pool.games.length;
  if (complete) {
    await completePlayoffPool(
      input.dynamoClient,
      input.tableName,
      input.season,
      nowIso,
    );
  }

  logger.info(
    `Playoff sync for ${input.season}: upserted ${gamesUpserted}, ` +
      `burned ${burns}, graded ${picksGraded}, ` +
      `${complete ? 'complete' : 'open'}`,
  );

  return {
    status: complete ? 'complete' : 'open',
    gamesUpserted,
    burns,
    picksGraded,
  };
}

function isFinal(
  game: PlayoffGame,
): game is PlayoffGame & { awayScore: number; homeScore: number } {
  return (
    game.status === 'final' &&
    game.awayScore !== null &&
    game.homeScore !== null
  );
}
