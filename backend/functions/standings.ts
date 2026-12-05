import {
  GetCommand,
  QueryCommand,
  type GetCommandOutput,
  type QueryCommandOutput,
} from '@aws-sdk/lib-dynamodb';
import {
  ACTIVE_SEASON_PARTITION_KEY,
  ACTIVE_SEASON_SORT_KEY,
  PLAYOFF_META_SORT_KEY,
  SURVIVOR_META_SORT_KEY,
  playoffGsi1PartitionKey,
  playoffPartitionKey,
  survivorChallengePartitionKey,
  survivorPlayerSortKey,
  weekPartitionKey,
} from '../../shared/dynamo.js';
import { FOUNDATION_WEEK } from '../../shared/foundation.js';
import {
  playoffLeaderIds,
  playoffStandings,
} from '../../shared/playoffs.js';
import {
  computeStandingsFromPicks,
  crownSeasonWinners,
  isRegularSeasonComplete,
  REGULAR_SEASON_WEEK_COUNT,
} from '../../shared/records.js';
import { LEAGUE_ROSTER } from '../../shared/roster.js';
import { loadPreviewRoster } from '../lib/preview-roster.js';
import type { PlayoffPick, PlayoffPoolStatus } from '../../shared/types.js';
import {
  type ApiErrorResponse,
  type Pick as PickRecord,
  type StandingsResponse,
  type SurvivorPlayerStatus,
} from '../../shared/types.js';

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

export interface DynamoStandingsClient {
  send(command: GetCommand): Promise<GetCommandOutput>;
  send(command: QueryCommand): Promise<QueryCommandOutput>;
}

interface StandingsDependencies {
  dynamoClient: DynamoStandingsClient;
  tableName: string;
  playerIds?: readonly string[];
  logger?: Pick<Console, 'error'>;
}

const JSON_HEADERS = { 'content-type': 'application/json' };
const GSI1_INDEX_NAME = 'GSI1';

function toPick(item: Record<string, unknown>): PickRecord {
  return {
    playerId: item.playerId as string,
    gameId: item.gameId as string,
    seasonWeek: item.seasonWeek as string,
    pickedTeam: item.pickedTeam as string,
    spreadAtPick: item.spreadAtPick as number,
    submittedAt: item.submittedAt as string,
    result: item.result as PickRecord['result'],
  };
}

function getPlayerSub(event: ApiGatewayJwtEvent): string | null {
  const sub = event.requestContext.authorizer?.jwt?.claims.sub;
  return typeof sub === 'string' && sub.length > 0 ? sub : null;
}

function emptyStandingsResponse(season: number, currentWeek: number): StandingsResponse {
  return {
    season,
    currentWeek,
    players: [],
    regularSeasonComplete: false,
    seasonWinners: [],
    playoffStatus: 'pending',
    playoffLeaders: [],
  };
}

async function queryWeekPicks(
  dynamoClient: DynamoStandingsClient,
  tableName: string,
  season: number,
  week: number,
): Promise<PickRecord[]> {
  const result = await dynamoClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: GSI1_INDEX_NAME,
      KeyConditionExpression: 'GSI1PK = :weekPk',
      FilterExpression: 'begins_with(SK, :pickPrefix)',
      ExpressionAttributeValues: {
        ':weekPk': weekPartitionKey(season, week),
        ':pickPrefix': 'PICK#',
      },
    }),
  );

  return (result.Items ?? []).map((item) => toPick(item));
}

async function loadPlayoffPoolStatus(
  dynamoClient: DynamoStandingsClient,
  tableName: string,
  season: number,
): Promise<PlayoffPoolStatus> {
  const result = await dynamoClient.send(
    new GetCommand({
      TableName: tableName,
      Key: {
        PK: playoffPartitionKey(season),
        SK: PLAYOFF_META_SORT_KEY,
      },
    }),
  );
  if (result.Item?.status === 'open' || result.Item?.status === 'complete') {
    return result.Item.status;
  }
  return 'pending';
}

async function loadPlayoffPicks(
  dynamoClient: DynamoStandingsClient,
  tableName: string,
  season: number,
): Promise<PlayoffPick[]> {
  const result = await dynamoClient.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: GSI1_INDEX_NAME,
      KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :pick)',
      ExpressionAttributeValues: {
        ':pk': playoffGsi1PartitionKey(season),
        ':pick': 'PICK#',
      },
    }),
  );
  return (result.Items ?? []).flatMap((item) => {
    if (
      typeof item.playerId !== 'string' ||
      typeof item.gameId !== 'string' ||
      typeof item.confidence !== 'number' ||
      (item.result !== 'pending' &&
        item.result !== 'win' &&
        item.result !== 'loss' &&
        item.result !== 'miss')
    ) {
      return [];
    }
    const pick: PlayoffPick = {
      playerId: item.playerId,
      gameId: item.gameId,
      pickedTeam: typeof item.pickedTeam === 'string' ? item.pickedTeam : '',
      confidence: item.confidence,
      submittedAt: typeof item.submittedAt === 'string' ? item.submittedAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      result: item.result,
      points: typeof item.points === 'number' ? item.points : 0,
      burned: item.burned === true,
    };
    return [pick];
  });
}

async function loadWeekGameStatuses(
  dynamoClient: DynamoStandingsClient,
  tableName: string,
  season: number,
): Promise<{ status: string }[]> {
  const result = await dynamoClient.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :game)',
      ExpressionAttributeValues: {
        ':pk': weekPartitionKey(season, REGULAR_SEASON_WEEK_COUNT),
        ':game': 'GAME#',
      },
    }),
  );
  return (result.Items ?? []).map((item) => ({
    status: typeof item.status === 'string' ? item.status : 'scheduled',
  }));
}

async function loadSeasonPicks(
  dynamoClient: DynamoStandingsClient,
  tableName: string,
  season: number,
  throughWeek: number,
): Promise<PickRecord[]> {
  const weekNumbers = Array.from({ length: throughWeek }, (_, index) => index + 1);
  const picksByWeek = await Promise.all(
    weekNumbers.map((week) => queryWeekPicks(dynamoClient, tableName, season, week)),
  );

  return picksByWeek.flat();
}

async function loadSurvivorStatuses(
  dynamoClient: DynamoStandingsClient,
  tableName: string,
  season: number,
  playerIds: readonly string[],
): Promise<Map<string, SurvivorPlayerStatus | null>> {
  const challengePk = survivorChallengePartitionKey(season);
  const meta = await dynamoClient.send(
    new GetCommand({
      TableName: tableName,
      Key: { PK: challengePk, SK: SURVIVOR_META_SORT_KEY },
    }),
  );

  const statuses = new Map<string, SurvivorPlayerStatus | null>();
  if (!meta.Item) {
    for (const playerId of playerIds) {
      statuses.set(playerId, null);
    }
    return statuses;
  }

  const playerResults = await Promise.all(
    playerIds.map((playerId) =>
      dynamoClient.send(
        new GetCommand({
          TableName: tableName,
          Key: {
            PK: challengePk,
            SK: survivorPlayerSortKey(playerId),
          },
        }),
      ),
    ),
  );

  for (const [index, playerId] of playerIds.entries()) {
    const status = playerResults[index]?.Item?.status;
    if (
      status === 'alive' ||
      status === 'eliminated' ||
      status === 'winner'
    ) {
      statuses.set(playerId, status);
    } else {
      statuses.set(playerId, null);
    }
  }

  return statuses;
}

export function createStandingsHandler(
  dependencies: StandingsDependencies,
): (event: ApiGatewayJwtEvent) => Promise<LambdaResponse> {
  const logger = dependencies.logger ?? console;

  return async (event) => {
    const playerSub = getPlayerSub(event);
    if (!playerSub) {
      const response: ApiErrorResponse = {
        error: {
          code: 'INTERNAL_ERROR',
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
      const activeSeasonResult = await dependencies.dynamoClient.send(
        new GetCommand({
          TableName: dependencies.tableName,
          Key: {
            PK: ACTIVE_SEASON_PARTITION_KEY,
            SK: ACTIVE_SEASON_SORT_KEY,
          },
        }),
      );

      if (typeof activeSeasonResult.Item?.season !== 'number') {
        const response = emptyStandingsResponse(
          FOUNDATION_WEEK.season,
          FOUNDATION_WEEK.week,
        );

        return {
          statusCode: 200,
          headers: JSON_HEADERS,
          body: JSON.stringify(response),
        };
      }

      const season = activeSeasonResult.Item.season;
      const currentWeek =
        typeof activeSeasonResult.Item.week === 'number'
          ? activeSeasonResult.Item.week
          : FOUNDATION_WEEK.week;
      const picks = await loadSeasonPicks(
        dependencies.dynamoClient,
        dependencies.tableName,
        season,
        currentWeek,
      );
      const previewRoster = await loadPreviewRoster(
        dependencies.dynamoClient,
        dependencies.tableName,
      );
      const playerIds = previewRoster
        ? previewRoster.map((player) => player.sub)
        : (dependencies.playerIds ?? LEAGUE_ROSTER.map((player) => player.sub));
      const displayNames = new Map(
        (previewRoster ?? []).map((player) => [player.sub, player.displayName]),
      );
      const week18Games =
        currentWeek === REGULAR_SEASON_WEEK_COUNT
          ? await loadWeekGameStatuses(
              dependencies.dynamoClient,
              dependencies.tableName,
              season,
            )
          : [];
      const regularSeasonComplete = isRegularSeasonComplete(
        currentWeek,
        week18Games,
      );
      const response = computeStandingsFromPicks(
        picks,
        season,
        currentWeek,
        playerIds,
        { applyMissedPicksToCurrentWeek: regularSeasonComplete },
      );
      response.regularSeasonComplete = regularSeasonComplete;
      response.seasonWinners = regularSeasonComplete
        ? crownSeasonWinners(response.players)
        : [];
      response.playoffStatus = await loadPlayoffPoolStatus(
        dependencies.dynamoClient,
        dependencies.tableName,
        season,
      );
      if (response.playoffStatus === 'complete') {
        const playoffPicks = await loadPlayoffPicks(
          dependencies.dynamoClient,
          dependencies.tableName,
          season,
        );
        const rows = playoffStandings(playerIds, playoffPicks);
        const leaders = new Set(playoffLeaderIds(rows));
        response.playoffLeaders = rows
          .filter((row) => leaders.has(row.playerId))
          .map((row) => ({ playerId: row.playerId, points: row.points }));
      }
      const survivorStatuses = await loadSurvivorStatuses(
        dependencies.dynamoClient,
        dependencies.tableName,
        season,
        playerIds,
      );
      response.players = response.players.map((player) => ({
        ...player,
        displayName: displayNames.get(player.playerId),
        survivorStatus: survivorStatuses.get(player.playerId) ?? null,
      }));

      return {
        statusCode: 200,
        headers: JSON_HEADERS,
        body: JSON.stringify(response),
      };
    } catch (error) {
      logger.error('Failed to load standings', error);
      const response: ApiErrorResponse = {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unable to load standings',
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

  runtimeHandler = createStandingsHandler({
    dynamoClient: DynamoDBDocumentClient.from(new DynamoDBClient({})),
    tableName,
  });

  return runtimeHandler;
}

export async function handler(
  event: ApiGatewayJwtEvent,
): Promise<LambdaResponse> {
  const run = await getRuntimeHandler();
  return run(event);
}
