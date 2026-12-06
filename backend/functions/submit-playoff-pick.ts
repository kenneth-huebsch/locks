import {
  gamesInVisibleRounds,
  validatePlayoffSubmission,
} from '../../shared/playoffs.js';
import {
  type ApiErrorResponse,
  ErrorCodes,
  type ErrorCode,
  type PlayoffPick,
  type SubmitPlayoffPickRequest,
  type SubmitPlayoffPickResponse,
} from '../../shared/types.js';
import { resolveNow } from '../lib/preview-clock.js';
import {
  commitPlayoffPick,
  loadPlayerPlayoffPicks,
  loadPlayoffPool,
  persistMissedBurns,
  PlayoffSubmissionError,
  PlayoffWriteConflict,
  resolvePlayoffSeason,
  type PlayoffDocumentClient,
  type PlayoffPool,
} from '../lib/playoff-store.js';

export interface ApiGatewayJwtEvent {
  body?: string;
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

interface SubmitPlayoffPickDependencies {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  clock: Clock;
  /** Preview reads a stored instant. Production omits this and uses clock. */
  resolveNow?: () => Promise<Date>;
  logger?: Pick<Console, 'error'>;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

function getPlayerSub(event: ApiGatewayJwtEvent): string | null {
  const sub = event.requestContext.authorizer?.jwt?.claims.sub;
  return typeof sub === 'string' && sub.length > 0 ? sub : null;
}

function parseRequest(body: string | undefined): SubmitPlayoffPickRequest | null {
  if (!body) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as SubmitPlayoffPickRequest).gameId !== 'string' ||
    (parsed as SubmitPlayoffPickRequest).gameId.length === 0 ||
    typeof (parsed as SubmitPlayoffPickRequest).pickedTeam !== 'string' ||
    (parsed as SubmitPlayoffPickRequest).pickedTeam.length === 0 ||
    typeof (parsed as SubmitPlayoffPickRequest).confidence !== 'number' ||
    !Number.isFinite((parsed as SubmitPlayoffPickRequest).confidence)
  ) {
    return null;
  }
  return parsed as SubmitPlayoffPickRequest;
}

function errorResponse(
  statusCode: number,
  code: ErrorCode,
  message: string,
): LambdaResponse {
  const response: ApiErrorResponse = { error: { code, message } };
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(response),
  };
}

function messageFor(code: ErrorCode, pool: PlayoffPool): string {
  switch (code) {
    case ErrorCodes.PLAYOFFS_NOT_OPEN:
      return pool.status === 'complete'
        ? 'The playoff pool is already complete'
        : 'Playoffs open automatically once every Week 18 game is final';
    case ErrorCodes.INVALID_CONFIDENCE:
      return 'Confidence must be a whole number from 1 to 13';
    case ErrorCodes.INVALID_TEAM:
      return 'Pick one of the two teams in this game';
    case ErrorCodes.GAME_NOT_FOUND:
      return 'Game not found';
    case ErrorCodes.GAME_STARTED:
      return 'This game has already started';
    case ErrorCodes.CONFIDENCE_TAKEN:
      return 'That confidence value is already used';
    default:
      return 'Playoff pick could not be saved';
  }
}

async function burnsForPlayer(
  dependencies: SubmitPlayoffPickDependencies,
  season: number,
  playerId: string,
  pool: PlayoffPool,
  now: Date,
): Promise<{ pool: PlayoffPool; picks: PlayoffPick[] }> {
  const readMine = () =>
    loadPlayerPlayoffPicks(
      dependencies.dynamoClient,
      dependencies.tableName,
      season,
      playerId,
    );
  const burn = (picks: PlayoffPick[]) =>
    persistMissedBurns({
      dynamoClient: dependencies.dynamoClient,
      tableName: dependencies.tableName,
      season,
      playerId,
      games: pool.games,
      picks,
      now,
    });

  try {
    const current = await readMine();
    const written = await burn(current);
    return { pool, picks: [...current, ...written] };
  } catch (error) {
    if (!(error instanceof PlayoffWriteConflict)) {
      throw error;
    }
  }

  try {
    const current = await readMine();
    const written = await burn(current);
    return { pool, picks: [...current, ...written] };
  } catch (error) {
    if (error instanceof PlayoffWriteConflict) {
      throw new PlayoffSubmissionError(
        409,
        ErrorCodes.CONFIDENCE_TAKEN,
        'That confidence value is already used',
      );
    }
    throw error;
  }
}

export function createSubmitPlayoffPickHandler(
  dependencies: SubmitPlayoffPickDependencies,
): (event: ApiGatewayJwtEvent) => Promise<LambdaResponse> {
  const logger = dependencies.logger ?? console;

  return async (event) => {
    const playerId = getPlayerSub(event);
    if (!playerId) {
      return errorResponse(
        500,
        ErrorCodes.INTERNAL_ERROR,
        'Authenticated player identity is missing',
      );
    }
    const request = parseRequest(event.body);
    if (!request) {
      return errorResponse(
        400,
        ErrorCodes.INVALID_REQUEST,
        'Invalid request body',
      );
    }

    try {
      const instant = dependencies.resolveNow
        ? await dependencies.resolveNow()
        : dependencies.clock.now();
      const clock = { now: () => instant };
      const season = await resolvePlayoffSeason(
        dependencies.dynamoClient,
        dependencies.tableName,
      );
      const loaded = await loadPlayoffPool(
        dependencies.dynamoClient,
        dependencies.tableName,
        season,
      );
      const { pool, picks } = await burnsForPlayer(
        dependencies,
        season,
        playerId,
        loaded,
        instant,
      );
      const visibleIds = new Set(
        gamesInVisibleRounds(pool.games, instant).map((game) => game.id),
      );
      const openPicks = picks.filter((pick) => visibleIds.has(pick.gameId));
      const code = validatePlayoffSubmission({
        status: pool.status,
        game: pool.games.find((game) => game.id === request.gameId),
        slate: pool.games,
        existingPicks: openPicks,
        gameId: request.gameId,
        pickedTeam: request.pickedTeam,
        confidence: request.confidence,
        now: clock.now(),
      });
      if (code) {
        const statusCode =
          code === ErrorCodes.GAME_NOT_FOUND
            ? 404
            : code === ErrorCodes.INVALID_CONFIDENCE ||
                code === ErrorCodes.INVALID_TEAM
              ? 400
              : 409;
        return errorResponse(statusCode, code, messageFor(code, pool));
      }

      const pick = await commitPlayoffPick({
        dynamoClient: dependencies.dynamoClient,
        tableName: dependencies.tableName,
        season,
        playerId,
        gameId: request.gameId,
        pickedTeam: request.pickedTeam,
        confidence: request.confidence,
        existingPicks: openPicks,
        now: clock.now(),
      });
      const response: SubmitPlayoffPickResponse = { pick };
      return {
        statusCode: 200,
        headers: JSON_HEADERS,
        body: JSON.stringify(response),
      };
    } catch (error) {
      if (error instanceof PlayoffSubmissionError) {
        return errorResponse(error.statusCode, error.code, error.message);
      }
      logger.error('Playoff pick submission failed', error);
      return errorResponse(
        500,
        ErrorCodes.INTERNAL_ERROR,
        'Unable to save playoff pick',
      );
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
  runtimeHandler = createSubmitPlayoffPickHandler({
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
