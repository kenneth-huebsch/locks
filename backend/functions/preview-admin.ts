import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { isPreviewStage } from '../../shared/stage.js';
import { ErrorCodes, type ApiErrorResponse } from '../../shared/types.js';
import {
  PREVIEW_CLOCK_PK,
  PREVIEW_CLOCK_SK,
  describePreviewClock,
  resolveNow,
} from '../lib/preview-clock.js';
import { createEspnScoreboardClient } from '../lib/espn-scoreboard-client.js';
import { syncPlayoffPool } from '../lib/playoff-sync.js';
import {
  resetPlayerPlayoffPicks,
  resolvePlayoffSeason,
  rewindPlayoffToClock,
} from '../lib/playoff-store.js';
import { LEAGUE_ROSTER } from '../../shared/roster.js';
import { loadPreviewRoster } from '../lib/preview-roster.js';
import { createGradeGamesHandler } from './grade-games.js';

interface ApiEvent {
  routeKey?: string;
  body?: string;
  requestContext: {
    authorizer?: { jwt?: { claims: Record<string, string> } };
  };
}

interface LambdaResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

function json(statusCode: number, body: unknown): LambdaResponse {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  };
}

function notFound(): LambdaResponse {
  const response: ApiErrorResponse = {
    error: { code: ErrorCodes.INVALID_REQUEST, message: 'Not found' },
  };
  return json(404, response);
}

export function createPreviewAdminHandler(dependencies: {
  dynamoClient: {
    send(command: unknown): Promise<unknown>;
  };
  tableName: string;
  grade: () => Promise<unknown>;
}): (event: ApiEvent) => Promise<LambdaResponse> {
  return async (event) => {
    if (!isPreviewStage(process.env) || dependencies.tableName !== 'locks-preview') {
      return notFound();
    }
    const route = event.routeKey ?? '';
    if (route === 'GET /api/preview/clock') {
      const clock = await describePreviewClock(
        dependencies.dynamoClient as never,
        dependencies.tableName,
      );
      return json(200, { ...clock, stage: 'preview' });
    }
    if (route === 'PUT /api/preview/clock') {
      let parsed: unknown;
      try {
        parsed = event.body ? JSON.parse(event.body) : null;
      } catch {
        return json(400, {
          error: { code: ErrorCodes.INVALID_REQUEST, message: 'Invalid request body' },
        });
      }
      const now =
        parsed && typeof parsed === 'object' && 'now' in parsed
          ? (parsed as { now?: unknown }).now
          : undefined;
      if (now !== null && typeof now !== 'string') {
        return json(400, {
          error: {
            code: ErrorCodes.INVALID_REQUEST,
            message: 'now must be an ISO timestamp or null',
          },
        });
      }
      if (typeof now === 'string' && !Number.isFinite(Date.parse(now))) {
        return json(400, {
          error: { code: ErrorCodes.INVALID_REQUEST, message: 'now is not a valid time' },
        });
      }
      if (now === null) {
        await dependencies.dynamoClient.send(
          new PutCommand({
            TableName: dependencies.tableName,
            Item: {
              PK: PREVIEW_CLOCK_PK,
              SK: PREVIEW_CLOCK_SK,
              now: null,
            },
          }),
        );
      } else {
        await dependencies.dynamoClient.send(
          new PutCommand({
            TableName: dependencies.tableName,
            Item: {
              PK: PREVIEW_CLOCK_PK,
              SK: PREVIEW_CLOCK_SK,
              now: new Date(now).toISOString(),
            },
          }),
        );
      }
      const instant = typeof now === 'string' ? new Date(now) : new Date();
      const season = await resolvePlayoffSeason(
        dependencies.dynamoClient as never,
        dependencies.tableName,
      );
      await rewindPlayoffToClock({
        dynamoClient: dependencies.dynamoClient as never,
        tableName: dependencies.tableName,
        season,
        now: instant,
      });
      return json(200, {
        now: typeof now === 'string' ? instant.toISOString() : null,
        usingRealTime: now === null,
      });
    }
    if (route === 'POST /api/preview/picks/reset') {
      const playerId = event.requestContext.authorizer?.jwt?.claims.sub;
      if (!playerId) {
        return json(401, {
          error: {
            code: ErrorCodes.INVALID_REQUEST,
            message: 'Sign in is required',
          },
        });
      }
      const season = await resolvePlayoffSeason(
        dependencies.dynamoClient as never,
        dependencies.tableName,
      );
      const deleted = await resetPlayerPlayoffPicks({
        dynamoClient: dependencies.dynamoClient as never,
        tableName: dependencies.tableName,
        season,
        playerId,
        now: new Date(),
      });
      return json(200, { deleted });
    }
    if (route === 'POST /api/preview/grade') {
      const result = await dependencies.grade();
      return json(200, { result });
    }
    return notFound();
  };
}

let runtimeHandler: ((event: ApiEvent) => Promise<LambdaResponse>) | undefined;

async function getRuntimeHandler(): Promise<
  (event: ApiEvent) => Promise<LambdaResponse>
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
  const grade = createGradeGamesHandler({
    dynamoClient: dynamoClient as never,
    espnClient: createEspnScoreboardClient({
      httpClient: { get: (url) => fetch(url) },
    }),
    tableName,
    syncPlayoffs: async (input) => {
      const roster = await loadPreviewRoster(dynamoClient as never, tableName);
      return syncPlayoffPool({
        dynamoClient: dynamoClient as never,
        tableName,
        season: input.season,
        week: input.week,
        weekGames: input.weekGames,
        now: await resolveNow(dynamoClient as never, tableName),
        playerIds: roster?.map((player) => player.sub) ?? LEAGUE_ROSTER.map((player) => player.sub),
        loadEvents: async () => {
          const { fetchPostseasonEvents } = await import(
            '../lib/espn-scoreboard-client.js'
          );
          return fetchPostseasonEvents(
            { get: (url) => fetch(url) },
            input.season,
          );
        },
      });
    },
  });
  runtimeHandler = createPreviewAdminHandler({
    dynamoClient: dynamoClient as never,
    tableName,
    grade: () => grade(),
  });
  return runtimeHandler;
}

export async function handler(event: ApiEvent): Promise<LambdaResponse> {
  const run = await getRuntimeHandler();
  return run(event);
}
