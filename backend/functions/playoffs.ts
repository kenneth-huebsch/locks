import {
  applyMissedBurns,
  gamesInVisibleRounds,
  playoffBoardForViewer,
  PLAYOFF_ROUNDS,
} from '../../shared/playoffs.js';
import { LEAGUE_ROSTER } from '../../shared/roster.js';
import {
  type ApiErrorResponse,
  ErrorCodes,
  type PlayoffGame,
  type PlayoffResponse,
} from '../../shared/types.js';
import { resolveNow } from '../lib/preview-clock.js';
import { loadPreviewRoster } from '../lib/preview-roster.js';
import {
  loadPlayoffPool,
  resolvePlayoffSeason,
  type PlayoffDocumentClient,
} from '../lib/playoff-store.js';

export interface ApiGatewayJwtEvent {
  requestContext: {
    authorizer?: {
      jwt?: {
        claims: Record<string, string>;
      };
    };
  };
}

interface LambdaResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export interface Clock {
  now(): Date;
}

interface PlayoffsDependencies {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  clock: Clock;
  playerIds?: readonly string[];
  resolveNow?: () => Promise<Date>;
  logger?: Pick<Console, 'error'>;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

function getPlayerSub(event: ApiGatewayJwtEvent): string | null {
  const sub = event.requestContext.authorizer?.jwt?.claims.sub;
  return typeof sub === 'string' && sub.length > 0 ? sub : null;
}

function sortGames(games: readonly PlayoffGame[]): PlayoffGame[] {
  return [...games].sort((left, right) => {
    const byRound =
      PLAYOFF_ROUNDS.indexOf(left.round) - PLAYOFF_ROUNDS.indexOf(right.round);
    if (byRound !== 0) {
      return byRound;
    }
    return Date.parse(left.commenceTime) - Date.parse(right.commenceTime);
  });
}

export function createPlayoffsHandler(
  dependencies: PlayoffsDependencies,
): (event: ApiGatewayJwtEvent) => Promise<LambdaResponse> {
  const logger = dependencies.logger ?? console;
  const playerIds =
    dependencies.playerIds ?? LEAGUE_ROSTER.map((player) => player.sub);

  return async (event) => {
    const viewerId = getPlayerSub(event);
    if (!viewerId) {
      const response: ApiErrorResponse = {
        error: {
          code: ErrorCodes.INTERNAL_ERROR,
          message: 'Authenticated player identity is missing',
        },
      };
      return {
        statusCode: 500,
        headers: JSON_HEADERS,
        body: JSON.stringify(response),
      };
    }

    try {
      const season = await resolvePlayoffSeason(
        dependencies.dynamoClient,
        dependencies.tableName,
      );
      const pool = await loadPlayoffPool(
        dependencies.dynamoClient,
        dependencies.tableName,
        season,
      );
      const now = dependencies.resolveNow
        ? await dependencies.resolveNow()
        : dependencies.clock.now();
      const previewRoster = await loadPreviewRoster(
        dependencies.dynamoClient,
        dependencies.tableName,
      );
      const ids = previewRoster
        ? previewRoster.map((player) => player.sub)
        : playerIds;
      const shownGames = gamesInVisibleRounds(pool.games, now);
      const picks = applyMissedBurns(ids, pool.games, pool.picks, now);
      const board = playoffBoardForViewer(
        viewerId,
        ids,
        pool.games,
        picks,
        now,
      );
      const names = new Map(
        (previewRoster ?? []).map((player) => [player.sub, player.displayName]),
      );
      board.standings = board.standings.map((row) => ({
        ...row,
        displayName: names.get(row.playerId),
      }));
      const body: PlayoffResponse = {
        season,
        status: pool.status,
        now: now.toISOString(),
        games: sortGames(shownGames),
        picks: board.picks,
        opponentsPicked: board.opponentsPicked,
        standings: board.standings,
      };
      return {
        statusCode: 200,
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      };
    } catch (error) {
      logger.error('Failed to load playoffs', error);
      const response: ApiErrorResponse = {
        error: {
          code: ErrorCodes.INTERNAL_ERROR,
          message: 'Unable to load playoffs',
        },
      };
      return {
        statusCode: 500,
        headers: JSON_HEADERS,
        body: JSON.stringify(response),
      };
    }
  };
}

let runtimeHandler:
  | ((event: ApiGatewayJwtEvent) => Promise<LambdaResponse>)
  | undefined;

async function getRuntimeHandler(): Promise<
  (event: ApiGatewayJwtEvent) => Promise<LambdaResponse>
> {
  if (runtimeHandler) {
    return runtimeHandler;
  }
  const tableName = process.env.TABLE_NAME;
  if (!tableName) {
    throw new Error('TABLE_NAME is required');
  }
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
  const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  runtimeHandler = createPlayoffsHandler({
    dynamoClient,
    tableName,
    clock: { now: () => new Date() },
    resolveNow: () => resolveNow(dynamoClient, tableName),
  });
  return runtimeHandler;
}

export async function handler(
  event: ApiGatewayJwtEvent,
): Promise<LambdaResponse> {
  const run = await getRuntimeHandler();
  return run(event);
}
