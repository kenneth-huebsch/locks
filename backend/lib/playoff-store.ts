import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DeleteCommandOutput,
  type GetCommandOutput,
  type PutCommandOutput,
  type QueryCommandOutput,
  type TransactWriteCommandInput,
  type TransactWriteCommandOutput,
  type UpdateCommandOutput,
} from '@aws-sdk/lib-dynamodb';
import {
  ACTIVE_SEASON_PARTITION_KEY,
  ACTIVE_SEASON_SORT_KEY,
  gameSortKey,
  playoffGsi1PartitionKey,
  playoffPartitionKey,
  playoffPickGsi1SortKey,
  playoffPickSortKey,
  playoffPickSortPrefix,
  playoffValueSortKey,
  playoffValueSortPrefix,
  PLAYOFF_META_SORT_KEY,
  playerPartitionKey,
} from '../../shared/dynamo.js';
import {
  isPlayoffResultAvailable,
  planMissedBurns,
} from '../../shared/playoffs.js';
import {
  ErrorCodes,
  type ErrorCode,
  type PlayoffGame,
  type PlayoffPick,
  type PlayoffPoolStatus,
} from '../../shared/types.js';

const GSI1_INDEX_NAME = 'GSI1';
const RELEASED_GAME_ID = '';

export interface PlayoffDocumentClient {
  send(command: GetCommand): Promise<GetCommandOutput>;
  send(command: QueryCommand): Promise<QueryCommandOutput>;
  send(command: PutCommand): Promise<PutCommandOutput>;
  send(command: UpdateCommand): Promise<UpdateCommandOutput>;
  send(command: DeleteCommand): Promise<DeleteCommandOutput>;
  send(command: TransactWriteCommand): Promise<TransactWriteCommandOutput>;
}

export class PlayoffSubmissionError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;

  constructor(statusCode: number, code: ErrorCode, message: string) {
    super(message);
    this.name = 'PlayoffSubmissionError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class PlayoffWriteConflict extends Error {
  constructor() {
    super('Playoff confidence value changed during submission');
    this.name = 'PlayoffWriteConflict';
  }
}

export interface PlayoffPool {
  status: PlayoffPoolStatus;
  games: PlayoffGame[];
  picks: PlayoffPick[];
}

type TransactItem = NonNullable<
  TransactWriteCommandInput['TransactItems']
>[number];

export async function resolvePlayoffSeason(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  fallbackSeason = 2026,
): Promise<number> {
  const result = await dynamoClient.send(
    new GetCommand({
      TableName: tableName,
      Key: {
        PK: ACTIVE_SEASON_PARTITION_KEY,
        SK: ACTIVE_SEASON_SORT_KEY,
      },
    }),
  );
  return typeof result.Item?.season === 'number'
    ? result.Item.season
    : fallbackSeason;
}

export async function loadPlayoffPool(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
): Promise<PlayoffPool> {
  const [status, games, picks] = await Promise.all([
    loadPlayoffStatus(dynamoClient, tableName, season),
    queryPlayoffGames(dynamoClient, tableName, season),
    queryPlayoffPicks(dynamoClient, tableName, season),
  ]);
  return { status, games, picks };
}

export async function loadPlayoffStatus(
  dynamoClient: PlayoffDocumentClient,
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

export async function openPlayoffPool(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
  nowIso: string,
): Promise<void> {
  try {
    await dynamoClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          PK: playoffPartitionKey(season),
          SK: PLAYOFF_META_SORT_KEY,
          season,
          status: 'open',
          updatedAt: nowIso,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  } catch (error) {
    if (!isConditionalFailure(error)) {
      throw error;
    }
  }
}

export async function completePlayoffPool(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
  nowIso: string,
): Promise<void> {
  try {
    await dynamoClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: {
          PK: playoffPartitionKey(season),
          SK: PLAYOFF_META_SORT_KEY,
        },
        UpdateExpression: 'SET #status = :complete, updatedAt = :now',
        ConditionExpression: '#status = :open',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':complete': 'complete',
          ':open': 'open',
          ':now': nowIso,
        },
      }),
    );
  } catch (error) {
    if (!isConditionalFailure(error)) {
      throw error;
    }
  }
}

export async function upsertPlayoffGame(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
  game: PlayoffGame,
  nowIso: string,
): Promise<boolean> {
  const key = {
    PK: playoffPartitionKey(season),
    SK: gameSortKey(game.id),
  };
  try {
    await dynamoClient.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          ...key,
          season,
          ...game,
        },
        // Freeze the matchup once kickoff passes. Score writes are separate.
        ConditionExpression:
          'attribute_not_exists(PK) OR commenceTime > :now',
        ExpressionAttributeValues: { ':now': nowIso },
      }),
    );
    return true;
  } catch (error) {
    if (!isConditionalFailure(error)) {
      throw error;
    }
  }

  if (
    game.status !== 'final' ||
    game.awayScore === null ||
    game.homeScore === null
  ) {
    return false;
  }

  try {
    await dynamoClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: key,
        UpdateExpression:
          'SET awayScore = :awayScore, homeScore = :homeScore, #status = :final',
        ConditionExpression:
          'attribute_not_exists(#status) OR #status <> :final',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':awayScore': game.awayScore,
          ':homeScore': game.homeScore,
          ':final': 'final',
        },
      }),
    );
    return true;
  } catch (error) {
    if (!isConditionalFailure(error)) {
      throw error;
    }
    return false;
  }
}

/**
 * Drop finals and missed-kickoff burns that the clock has not reached.
 * A final is kept only after kickoff plus the expected game length.
 * A burn is kept only after kickoff. Graded picks on a game that is no
 * longer final return to pending. Uses UpdateItem so the preview runtime
 * boundary does not need DeleteItem.
 */
export async function rewindPlayoffToClock(input: {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  season: number;
  now: Date;
}): Promise<void> {
  const pool = await loadPlayoffPool(
    input.dynamoClient,
    input.tableName,
    input.season,
  );
  const nowIso = input.now.toISOString();
  const nowMs = input.now.getTime();
  let anyNotFinal = false;

  for (const game of pool.games) {
    const ready = isPlayoffResultAvailable(game.commenceTime, input.now);
    if (!ready) {
      anyNotFinal = true;
    }
    if (
      !ready &&
      (game.status !== 'scheduled' ||
        game.awayScore !== null ||
        game.homeScore !== null)
    ) {
      await input.dynamoClient.send(
        new UpdateCommand({
          TableName: input.tableName,
          Key: {
            PK: playoffPartitionKey(input.season),
            SK: gameSortKey(game.id),
          },
          UpdateExpression:
            'SET #status = :scheduled, awayScore = :none, homeScore = :none',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':scheduled': 'scheduled',
            ':none': null,
          },
        }),
      );
    }
    if (ready && game.status !== 'final') {
      anyNotFinal = true;
    }
  }

  for (const pick of pool.picks) {
    const game = pool.games.find((item) => item.id === pick.gameId);
    if (!game) {
      continue;
    }
    const kickoff = Date.parse(game.commenceTime);
    const beforeKickoff = Number.isFinite(kickoff) && kickoff > nowMs;
    const ready = isPlayoffResultAvailable(game.commenceTime, input.now);
    const realPick = pick.pickedTeam.length > 0 && !pick.burned;
    if (beforeKickoff && !realPick) {
      await erasePlayoffPick(
        {
          dynamoClient: input.dynamoClient,
          tableName: input.tableName,
          season: input.season,
          nowIso,
        },
        pick,
      );
    } else if (!ready && realPick && pick.result !== 'pending') {
      await input.dynamoClient.send(
        new UpdateCommand({
          TableName: input.tableName,
          Key: {
            PK: playerPartitionKey(pick.playerId),
            SK: playoffPickSortKey(input.season, pick.gameId),
          },
          UpdateExpression:
            'SET #result = :pending, points = :zero, updatedAt = :now',
          ExpressionAttributeNames: { '#result': 'result' },
          ExpressionAttributeValues: {
            ':pending': 'pending',
            ':zero': 0,
            ':now': nowIso,
          },
        }),
      );
    }
  }

  if (pool.status === 'complete' && (anyNotFinal || pool.games.length === 0)) {
    try {
      await input.dynamoClient.send(
        new UpdateCommand({
          TableName: input.tableName,
          Key: {
            PK: playoffPartitionKey(input.season),
            SK: PLAYOFF_META_SORT_KEY,
          },
          UpdateExpression: 'SET #status = :reopen, updatedAt = :now',
          ConditionExpression: '#status = :complete',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':reopen': 'open',
            ':complete': 'complete',
            ':now': nowIso,
          },
        }),
      );
    } catch (error) {
      if (!isConditionalFailure(error)) {
        throw error;
      }
    }
  }
}

export async function resetPlayerPlayoffPicks(input: {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  season: number;
  playerId: string;
  now: Date;
}): Promise<number> {
  const rows = await loadPlayerPlayoffRows(
    input.dynamoClient,
    input.tableName,
    input.season,
    input.playerId,
  );
  const nowIso = input.now.toISOString();
  const erasedClaims = new Set<string>();
  for (const pick of rows.picks) {
    if (typeof pick.confidence !== 'number' || typeof pick.gameId !== 'string') {
      continue;
    }
    await erasePlayoffPick(
      {
        dynamoClient: input.dynamoClient,
        tableName: input.tableName,
        season: input.season,
        nowIso,
      },
      {
        playerId: input.playerId,
        gameId: pick.gameId,
        confidence: pick.confidence,
      },
    );
    erasedClaims.add(playoffValueSortKey(input.season, pick.confidence));
  }
  for (const claim of rows.claims) {
    if (typeof claim.SK !== 'string' || erasedClaims.has(claim.SK)) {
      continue;
    }
    await eraseConfidenceClaim({
      dynamoClient: input.dynamoClient,
      tableName: input.tableName,
      playerId: input.playerId,
      claimSortKey: claim.SK,
      nowIso,
    });
  }
  return rows.picks.length;
}

async function loadPlayerPlayoffRows(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
  playerId: string,
): Promise<{
  picks: Record<string, unknown>[];
  claims: Record<string, unknown>[];
}> {
  const [picks, claims] = await Promise.all([
    queryAll(dynamoClient, {
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: {
        ':pk': playerPartitionKey(playerId),
        ':prefix': playoffPickSortPrefix(season),
      },
    }),
    queryAll(dynamoClient, {
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
      ExpressionAttributeValues: {
        ':pk': playerPartitionKey(playerId),
        ':prefix': playoffValueSortPrefix(season),
      },
    }),
  ]);
  return { picks, claims };
}

async function erasePlayoffPick(
  input: {
    dynamoClient: PlayoffDocumentClient;
    tableName: string;
    season: number;
    nowIso: string;
  },
  pick: Pick<PlayoffPick, 'playerId' | 'gameId' | 'confidence'>,
): Promise<void> {
  const playerKey = playerPartitionKey(pick.playerId);
  const pickKey = {
    PK: playerKey,
    SK: playoffPickSortKey(input.season, pick.gameId),
  };
  const claimKey = {
    PK: playerKey,
    SK: playoffValueSortKey(input.season, pick.confidence),
  };
  try {
    await input.dynamoClient.send(
      new TransactWriteCommand({
        TransactItems: [
          { Delete: { TableName: input.tableName, Key: pickKey } },
          { Delete: { TableName: input.tableName, Key: claimKey } },
        ],
      }),
    );
    return;
  } catch (error) {
    if (!isAccessDenied(error)) {
      throw error;
    }
  }
  await clearConfidenceClaim(input, claimKey);
  try {
    await input.dynamoClient.send(
      new UpdateCommand({
        TableName: input.tableName,
        Key: pickKey,
        UpdateExpression: 'SET voided = :voided REMOVE GSI1PK, GSI1SK',
        ExpressionAttributeValues: { ':voided': true },
      }),
    );
  } catch (error) {
    if (!isConditionalFailure(error)) {
      throw error;
    }
  }
}

async function eraseConfidenceClaim(input: {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  playerId: string;
  claimSortKey: string;
  nowIso: string;
}): Promise<void> {
  const key = {
    PK: playerPartitionKey(input.playerId),
    SK: input.claimSortKey,
  };
  try {
    await input.dynamoClient.send(
      new DeleteCommand({
        TableName: input.tableName,
        Key: key,
      }),
    );
  } catch (error) {
    if (!isAccessDenied(error)) {
      throw error;
    }
    await clearConfidenceClaim(
      { dynamoClient: input.dynamoClient, tableName: input.tableName, nowIso: input.nowIso },
      key,
    );
  }
}

async function clearConfidenceClaim(
  input: {
    dynamoClient: PlayoffDocumentClient;
    tableName: string;
    nowIso: string;
  },
  key: { PK: string; SK: string },
): Promise<void> {
  try {
    await input.dynamoClient.send(
      new UpdateCommand({
        TableName: input.tableName,
        Key: key,
        UpdateExpression: 'SET gameId = :empty, updatedAt = :now',
        ExpressionAttributeValues: {
          ':empty': RELEASED_GAME_ID,
          ':now': input.nowIso,
        },
      }),
    );
  } catch (error) {
    if (!isConditionalFailure(error)) {
      throw error;
    }
  }
}

export async function persistMissedBurns(input: {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  season: number;
  playerId: string;
  games: readonly PlayoffGame[];
  picks: readonly PlayoffPick[];
  now: Date;
}): Promise<PlayoffPick[]> {
  const nowIso = input.now.toISOString();
  const burns = planMissedBurns(input.games, input.picks, input.now);
  const written: PlayoffPick[] = [];

  for (const burn of burns) {
    const pick: PlayoffPick = {
      playerId: input.playerId,
      gameId: burn.gameId,
      pickedTeam: '',
      confidence: burn.confidence,
      submittedAt: nowIso,
      updatedAt: nowIso,
      result: 'miss',
      points: 0,
      burned: true,
    };
    const outcome = await writeBurn(input, pick);
    if (outcome === 'conflict') {
      throw new PlayoffWriteConflict();
    }
    if (outcome === 'written') {
      written.push(pick);
    }
  }

  return written;
}

export async function commitPlayoffPick(input: {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  season: number;
  playerId: string;
  gameId: string;
  pickedTeam: string;
  confidence: number;
  existingPicks: readonly PlayoffPick[];
  now: Date;
}): Promise<PlayoffPick> {
  const nowIso = input.now.toISOString();
  const existing = input.existingPicks.find(
    (pick) => pick.gameId === input.gameId && !pick.burned,
  );
  const pick: PlayoffPick = {
    playerId: input.playerId,
    gameId: input.gameId,
    pickedTeam: input.pickedTeam,
    confidence: input.confidence,
    submittedAt: existing?.submittedAt ?? nowIso,
    updatedAt: nowIso,
    result: 'pending',
    points: 0,
    burned: false,
  };

  const roles: string[] = [];
  const items: TransactItem[] = [];
  const playerKey = playerPartitionKey(input.playerId);

  roles.push('meta');
  items.push({
    ConditionCheck: {
      TableName: input.tableName,
      Key: {
        PK: playoffPartitionKey(input.season),
        SK: PLAYOFF_META_SORT_KEY,
      },
      ConditionExpression: '#status = :open',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':open': 'open' },
    },
  });

  roles.push('game');
  items.push({
    ConditionCheck: {
      TableName: input.tableName,
      Key: {
        PK: playoffPartitionKey(input.season),
        SK: gameSortKey(input.gameId),
      },
      ConditionExpression:
        'attribute_exists(PK) AND commenceTime > :now AND #status = :scheduled AND (awayTeam = :team OR homeTeam = :team)',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':now': nowIso,
        ':scheduled': 'scheduled',
        ':team': input.pickedTeam,
      },
    },
  });

  if (existing && existing.confidence !== input.confidence) {
    roles.push('release');
    items.push({
      Update: {
        TableName: input.tableName,
        Key: {
          PK: playerKey,
          SK: playoffValueSortKey(input.season, existing.confidence),
        },
        UpdateExpression: 'SET gameId = :empty, updatedAt = :now',
        ConditionExpression: 'gameId = :gameId',
        ExpressionAttributeValues: {
          ':empty': RELEASED_GAME_ID,
          ':now': nowIso,
          ':gameId': input.gameId,
        },
      },
    });
  }

  roles.push('claim');
  items.push({
    Put: {
      TableName: input.tableName,
      Item: {
        PK: playerKey,
        SK: playoffValueSortKey(input.season, input.confidence),
        gameId: input.gameId,
        updatedAt: nowIso,
      },
      ConditionExpression:
        'attribute_not_exists(PK) OR gameId = :gameId OR gameId = :empty OR attribute_not_exists(gameId)',
      ExpressionAttributeValues: {
        ':gameId': input.gameId,
        ':empty': RELEASED_GAME_ID,
      },
    },
  });

  roles.push('pick');
  items.push({
    Put: {
      TableName: input.tableName,
      Item: {
        PK: playerKey,
        SK: playoffPickSortKey(input.season, input.gameId),
        GSI1PK: playoffGsi1PartitionKey(input.season),
        GSI1SK: playoffPickGsi1SortKey(input.playerId, input.gameId),
        season: input.season,
        ...pick,
      },
      // A stale "no pick" read must not overwrite a pick that landed first,
      // and an edit must still be holding the confidence it read. Otherwise
      // the claim Put can commit a value the pick no longer uses.
      ...(existing
        ? {
            ConditionExpression:
              'confidence = :prev AND #result = :pending AND (attribute_not_exists(burned) OR burned = :notBurned)',
            ExpressionAttributeNames: { '#result': 'result' },
            ExpressionAttributeValues: {
              ':prev': existing.confidence,
              ':pending': 'pending',
              ':notBurned': false,
            },
          }
        : {
            ConditionExpression:
              'attribute_not_exists(PK) OR voided = :voided OR (burned = :burned AND (attribute_not_exists(pickedTeam) OR pickedTeam = :none))',
            ExpressionAttributeValues: {
              ':voided': true,
              ':burned': true,
              ':none': RELEASED_GAME_ID,
            },
          }),
    },
  });

  try {
    await input.dynamoClient.send(
      new TransactWriteCommand({ TransactItems: items }),
    );
  } catch (error) {
    if (!isTransactionCanceled(error)) {
      throw error;
    }
    throw submissionErrorFor(
      firstConditionalFailure(error, roles) ?? 'pick',
    );
  }

  return pick;
}

export async function gradeStoredPlayoffPick(input: {
  dynamoClient: PlayoffDocumentClient;
  tableName: string;
  season: number;
  pick: PlayoffPick;
  result: 'win' | 'loss';
  points: number;
  nowIso: string;
}): Promise<boolean> {
  try {
    await input.dynamoClient.send(
      new UpdateCommand({
        TableName: input.tableName,
        Key: {
          PK: playerPartitionKey(input.pick.playerId),
          SK: playoffPickSortKey(input.season, input.pick.gameId),
        },
        UpdateExpression:
          'SET #result = :result, points = :points, updatedAt = :now',
        ConditionExpression: '#result = :pending AND burned <> :burned',
        ExpressionAttributeNames: { '#result': 'result' },
        ExpressionAttributeValues: {
          ':result': input.result,
          ':points': input.points,
          ':now': input.nowIso,
          ':pending': 'pending',
          ':burned': true,
        },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalFailure(error)) {
      return false;
    }
    throw error;
  }
}

async function writeBurn(
  input: {
    dynamoClient: PlayoffDocumentClient;
    tableName: string;
    season: number;
    playerId: string;
  },
  pick: PlayoffPick,
): Promise<'written' | 'skipped' | 'conflict'> {
  const roles = ['game', 'claim', 'pick'];
  try {
    await input.dynamoClient.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            ConditionCheck: {
              TableName: input.tableName,
              Key: {
                PK: playoffPartitionKey(input.season),
                SK: gameSortKey(pick.gameId),
              },
              ConditionExpression:
                'attribute_exists(PK) AND commenceTime <= :now',
              ExpressionAttributeValues: { ':now': pick.submittedAt },
            },
          },
          {
            Put: {
              TableName: input.tableName,
              Item: {
                PK: playerPartitionKey(input.playerId),
                SK: playoffValueSortKey(input.season, pick.confidence),
                gameId: pick.gameId,
                updatedAt: pick.updatedAt,
              },
              ConditionExpression:
                'attribute_not_exists(PK) OR gameId = :gameId OR gameId = :empty OR attribute_not_exists(gameId)',
              ExpressionAttributeValues: {
                ':gameId': pick.gameId,
                ':empty': RELEASED_GAME_ID,
              },
            },
          },
          {
            Put: {
              TableName: input.tableName,
              Item: {
                PK: playerPartitionKey(input.playerId),
                SK: playoffPickSortKey(input.season, pick.gameId),
                GSI1PK: playoffGsi1PartitionKey(input.season),
                GSI1SK: playoffPickGsi1SortKey(input.playerId, pick.gameId),
                season: input.season,
                ...pick,
              },
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
        ],
      }),
    );
    return 'written';
  } catch (error) {
    if (!isTransactionCanceled(error)) {
      throw error;
    }
    const role = firstConditionalFailure(error, roles);
    if (role === 'claim') {
      return 'conflict';
    }
    return 'skipped';
  }
}

function submissionErrorFor(role: string): PlayoffSubmissionError {
  switch (role) {
    case 'meta':
      return new PlayoffSubmissionError(
        409,
        ErrorCodes.PLAYOFFS_NOT_OPEN,
        'The playoff pool is not open for picks',
      );
    case 'game':
      return new PlayoffSubmissionError(
        409,
        ErrorCodes.GAME_STARTED,
        'This game has already started',
      );
    case 'release':
    case 'claim':
      return new PlayoffSubmissionError(
        409,
        ErrorCodes.CONFIDENCE_TAKEN,
        'That confidence value is already used',
      );
    default:
      return new PlayoffSubmissionError(
        409,
        ErrorCodes.CONFIDENCE_TAKEN,
        'That pick changed. Refresh and try again',
      );
  }
}

async function queryPlayoffGames(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
): Promise<PlayoffGame[]> {
  const items = await queryAll(dynamoClient, {
    TableName: tableName,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :game)',
    ExpressionAttributeValues: {
      ':pk': playoffPartitionKey(season),
      ':game': 'GAME#',
    },
  });
  return items.flatMap((item) => {
    const game = toPlayoffGame(item);
    return game ? [game] : [];
  });
}

/** Consistent read of one player's picks. GSI1 is not a safe source for claims. */
export async function loadPlayerPlayoffPicks(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
  playerId: string,
): Promise<PlayoffPick[]> {
  const items = await queryAll(dynamoClient, {
    TableName: tableName,
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: {
      ':pk': playerPartitionKey(playerId),
      ':prefix': playoffPickSortPrefix(season),
    },
  });
  return items.flatMap((item) => {
    const pick = toPlayoffPick(item);
    return pick ? [pick] : [];
  });
}

async function queryPlayoffPicks(
  dynamoClient: PlayoffDocumentClient,
  tableName: string,
  season: number,
): Promise<PlayoffPick[]> {
  const items = await queryAll(dynamoClient, {
    TableName: tableName,
    IndexName: GSI1_INDEX_NAME,
    KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :pick)',
    ExpressionAttributeValues: {
      ':pk': playoffGsi1PartitionKey(season),
      ':pick': 'PICK#',
    },
  });
  return items.flatMap((item) => {
    const pick = toPlayoffPick(item);
    return pick ? [pick] : [];
  });
}

async function queryAll(
  dynamoClient: PlayoffDocumentClient,
  input: ConstructorParameters<typeof QueryCommand>[0],
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let startKey: QueryCommandOutput['LastEvaluatedKey'];
  do {
    const result = await dynamoClient.send(
      new QueryCommand({
        ...input,
        // GSI queries cannot use consistent reads. Base-table game queries
        // can, so a sync sees the matchup it just wrote.
        ...(input.IndexName ? {} : { ConsistentRead: true }),
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of result.Items ?? []) {
      items.push(item);
    }
    startKey = result.LastEvaluatedKey;
  } while (startKey);
  return items;
}

function toPlayoffGame(item: Record<string, unknown>): PlayoffGame | null {
  if (
    typeof item.id !== 'string' ||
    typeof item.awayTeam !== 'string' ||
    typeof item.homeTeam !== 'string' ||
    typeof item.commenceTime !== 'string' ||
    !isRound(item.round) ||
    !isGameStatus(item.status)
  ) {
    return null;
  }
  return {
    id: item.id,
    round: item.round,
    awayTeam: item.awayTeam,
    homeTeam: item.homeTeam,
    awayAbbr: typeof item.awayAbbr === 'string' ? item.awayAbbr : '',
    homeAbbr: typeof item.homeAbbr === 'string' ? item.homeAbbr : '',
    commenceTime: item.commenceTime,
    awayScore: typeof item.awayScore === 'number' ? item.awayScore : null,
    homeScore: typeof item.homeScore === 'number' ? item.homeScore : null,
    status: item.status,
  };
}

function toPlayoffPick(item: Record<string, unknown>): PlayoffPick | null {
  if (item.voided === true) {
    return null;
  }
  if (
    typeof item.playerId !== 'string' ||
    typeof item.gameId !== 'string' ||
    typeof item.confidence !== 'number' ||
    !isPickResult(item.result)
  ) {
    return null;
  }
  return {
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
}

function isRound(value: unknown): value is PlayoffGame['round'] {
  return (
    value === 'wild_card' ||
    value === 'divisional' ||
    value === 'conference' ||
    value === 'super_bowl'
  );
}

function isGameStatus(value: unknown): value is PlayoffGame['status'] {
  return value === 'scheduled' || value === 'in_progress' || value === 'final';
}

function isPickResult(value: unknown): value is PlayoffPick['result'] {
  return (
    value === 'pending' ||
    value === 'win' ||
    value === 'loss' ||
    value === 'miss'
  );
}

function isConditionalFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'ConditionalCheckFailedException';
}

function isAccessDenied(error: unknown): boolean {
  return error instanceof Error && error.name === 'AccessDeniedException';
}

type CancellationReason = { Code?: string; code?: string };

function isTransactionCanceled(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const name =
    (error as { name?: string; __type?: string }).name ??
    (error as { __type?: string }).__type ??
    '';
  return (
    name === 'TransactionCanceledException' ||
    name.includes('TransactionCanceled')
  );
}

function cancellationReasons(error: unknown): CancellationReason[] {
  if (!error || typeof error !== 'object') {
    return [];
  }
  const candidate = error as {
    CancellationReasons?: CancellationReason[];
    cancellationReasons?: CancellationReason[];
  };
  return candidate.CancellationReasons ?? candidate.cancellationReasons ?? [];
}

function firstConditionalFailure(
  error: unknown,
  roles: readonly string[],
): string | null {
  const reasons = cancellationReasons(error);
  for (let index = 0; index < roles.length; index += 1) {
    const reason = reasons[index];
    const code = reason?.Code ?? reason?.code;
    if (code === 'ConditionalCheckFailed') {
      return roles[index] ?? null;
    }
  }
  return null;
}
