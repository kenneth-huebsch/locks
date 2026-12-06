import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  createSubmitPlayoffPickHandler,
  type ApiGatewayJwtEvent,
} from './submit-playoff-pick.js';

const NOW = new Date('2027-01-15T18:00:00.000Z');
const FUTURE = '2027-01-17T18:00:00.000Z';
const PAST = '2027-01-14T18:00:00.000Z';

function request(body: unknown): ApiGatewayJwtEvent {
  return {
    body: JSON.stringify(body),
    requestContext: {
      authorizer: { jwt: { claims: { sub: 'kenny' } } },
    },
  };
}

function gameItem(id: string, commenceTime: string) {
  return {
    id,
    round: 'wild_card',
    awayTeam: 'Buffalo Bills',
    homeTeam: 'Jacksonville Jaguars',
    awayAbbr: 'BUF',
    homeAbbr: 'JAX',
    commenceTime,
    awayScore: null,
    homeScore: null,
    status: 'scheduled',
  };
}

function pickItem(gameId: string, confidence: number) {
  return {
    playerId: 'kenny',
    gameId,
    pickedTeam: 'Buffalo Bills',
    confidence,
    submittedAt: '2027-01-10T12:00:00.000Z',
    updatedAt: '2027-01-10T12:00:00.000Z',
    result: 'pending',
    points: 0,
    burned: false,
  };
}

function createHandler(
  games: ReturnType<typeof gameItem>[],
  picks: ReturnType<typeof pickItem>[] = [],
  now = NOW,
) {
  const send = vi.fn(async (command) => {
    if (command instanceof GetCommand) {
      const pk = command.input.Key?.PK;
      if (pk === 'SEASON#ACTIVE') {
        return { Item: { season: 2026, week: 18 } };
      }
      return { Item: { status: 'open', season: 2026 } };
    }
    if (command instanceof QueryCommand) {
      const values = command.input.ExpressionAttributeValues ?? {};
      if (values[':game'] === 'GAME#') {
        return { Items: games };
      }
      return { Items: picks };
    }
    return {};
  });
  const handler = createSubmitPlayoffPickHandler({
    dynamoClient: { send } as never,
    tableName: 'locks',
    clock: { now: () => now },
    logger: { error: vi.fn() },
  });
  return { handler, send };
}

function transactions(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls
    .map(([command]) => command)
    .filter((command) => command instanceof TransactWriteCommand);
}

describe('submit playoff pick', () => {
  it('rejects a confidence value that is already used on another game', async () => {
    const { handler, send } = createHandler(
      [gameItem('early', FUTURE), gameItem('late', '2027-01-18T18:00:00.000Z')],
      [pickItem('early', 5)],
    );

    const response = await handler(
      request({ gameId: 'late', pickedTeam: 'Buffalo Bills', confidence: 5 }),
    );

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error.code).toBe('CONFIDENCE_TAKEN');
    expect(transactions(send)).toHaveLength(0);
  });

  it('locks edits once the game has kicked off and burns the lowest value', async () => {
    const { handler, send } = createHandler(
      [gameItem('sat', PAST)],
      [],
      new Date('2027-01-15T18:00:00.000Z'),
    );

    const response = await handler(
      request({ gameId: 'sat', pickedTeam: 'Buffalo Bills', confidence: 13 }),
    );

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error.code).toBe('GAME_STARTED');
    const writes = transactions(send);
    expect(writes).toHaveLength(1);
    const burned = writes[0]?.input.TransactItems?.find(
      (item: { Put?: { Item?: { burned?: boolean; confidence?: number } } }) =>
        item.Put?.Item?.burned === true,
    );
    expect(burned?.Put?.Item?.confidence).toBe(1);
  });

  it('saves a new pick and can move the confidence value until kickoff', async () => {
    const created = createHandler([gameItem('late', FUTURE)]);
    const createdResponse = await created.handler(
      request({ gameId: 'late', pickedTeam: 'Buffalo Bills', confidence: 12 }),
    );
    expect(createdResponse.statusCode).toBe(200);
    expect(JSON.parse(createdResponse.body).pick).toMatchObject({
      pickedTeam: 'Buffalo Bills',
      confidence: 12,
      burned: false,
      result: 'pending',
    });
    expect(transactions(created.send)).toHaveLength(1);

    const edited = createHandler(
      [gameItem('late', FUTURE)],
      [pickItem('late', 12)],
    );
    const editedResponse = await edited.handler(
      request({
        gameId: 'late',
        pickedTeam: 'Jacksonville Jaguars',
        confidence: 3,
      }),
    );
    expect(editedResponse.statusCode).toBe(200);
    expect(JSON.parse(editedResponse.body).pick).toMatchObject({
      pickedTeam: 'Jacksonville Jaguars',
      confidence: 3,
    });
    const command = edited.send.mock.calls
      .map(([entry]) => entry)
      .find((entry) => entry instanceof TransactWriteCommand);
    const items = command?.input.TransactItems ?? [];
    const release = items.find(
      (item: { Update?: { Key?: { SK?: string } } }) => item.Update,
    );
    expect(release?.Update?.Key?.SK).toBe('PLAYOFFVAL#2026#12');
    expect(release?.Update?.ConditionExpression).toBe('gameId = :gameId');
    const claim = items.find(
      (item: { Put?: { Item?: { SK?: string } } }) =>
        item.Put?.Item?.SK === 'PLAYOFFVAL#2026#03',
    );
    expect(claim?.Put?.ConditionExpression).toContain('gameId = :gameId');
    expect(claim?.Put?.ConditionExpression).toContain('gameId = :empty');
    const pickPut = items.find(
      (item: { Put?: { Item?: { confidence?: number; burned?: boolean } } }) =>
        item.Put?.Item?.confidence === 3 && item.Put?.Item?.burned !== true,
    );
    expect(pickPut?.Put?.ConditionExpression).toContain('confidence = :prev');
    expect(pickPut?.Put?.ExpressionAttributeValues?.[':prev']).toBe(12);

    const createdCommand = created.send.mock.calls
      .map(([entry]) => entry)
      .find((entry) => entry instanceof TransactWriteCommand);
    const createdPick = createdCommand?.input.TransactItems?.find(
      (item: { Put?: { Item?: { confidence?: number; burned?: boolean } } }) =>
        item.Put?.Item?.confidence === 12 && item.Put?.Item?.burned !== true,
    );
    expect(createdPick?.Put?.ConditionExpression).toContain('attribute_not_exists(PK)');
    expect(createdPick?.Put?.ConditionExpression).toContain('voided = :voided');
    expect(
      createdCommand?.input.TransactItems?.some(
        (item: { Update?: unknown }) => item.Update,
      ),
    ).toBe(false);
  });

  it('burns a missed earlier game before accepting a later value', async () => {
    const { handler, send } = createHandler([
      gameItem('sat', PAST),
      gameItem('sun', FUTURE),
    ]);

    const response = await handler(
      request({ gameId: 'sun', pickedTeam: 'Jacksonville Jaguars', confidence: 4 }),
    );

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).pick.confidence).toBe(4);
    const writes = transactions(send);
    expect(writes).toHaveLength(2);
    const burn = writes[0]?.input.TransactItems?.find(
      (item: { Put?: { Item?: { burned?: boolean } } }) =>
        item.Put?.Item?.burned === true,
    );
    expect(burn?.Put?.Item).toMatchObject({
      gameId: 'sat',
      confidence: 1,
      points: 0,
    });
  });

  it('re-saves the same confidence value on the same game', async () => {
    const { handler, send } = createHandler(
      [gameItem('late', FUTURE)],
      [pickItem('late', 13)],
    );
    const response = await handler(
      request({ gameId: 'late', pickedTeam: 'Buffalo Bills', confidence: 13 }),
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).pick).toMatchObject({
      gameId: 'late',
      confidence: 13,
      burned: false,
    });
    const items = transactions(send)[0]?.input.TransactItems ?? [];
    expect(items.some((item: { Update?: unknown }) => item.Update)).toBe(false);
    const pickPut = items.find(
      (item: { Put?: { Item?: { SK?: string } } }) =>
        item.Put?.Item?.SK === 'PLAYOFFPICK#2026#GAME#late',
    );
    expect(pickPut?.Put?.ConditionExpression).toContain('confidence = :prev');
    expect(pickPut?.Put?.ExpressionAttributeValues?.[':prev']).toBe(13);
    const claim = items.find(
      (item: { Put?: { Item?: { SK?: string } } }) =>
        item.Put?.Item?.SK === 'PLAYOFFVAL#2026#13',
    );
    expect(claim?.Put?.ConditionExpression).toContain('gameId = :gameId');
  });

  it('returns INVALID_REQUEST when the body is not a pick', async () => {
    const { handler } = createHandler([gameItem('late', FUTURE)]);
    const response = await handler(request({ gameId: 'late' }));
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code).toBe('INVALID_REQUEST');
  });

  it('rejects the loser of two submits for the same new game', async () => {
    const { handler, send } = createHandler([gameItem('late', FUTURE)]);
    send.mockImplementation(async (command) => {
      if (command instanceof TransactWriteCommand) {
        const pickPut = command.input.TransactItems?.find(
          (item: { Put?: { ConditionExpression?: string; Item?: { SK?: string } } }) =>
            item.Put?.Item?.SK === 'PLAYOFFPICK#2026#GAME#late',
        );
        expect(pickPut?.Put?.ConditionExpression).toContain('attribute_not_exists(PK)');
        expect(pickPut?.Put?.ConditionExpression).toContain('voided = :voided');
        const error = new Error('canceled');
        error.name = 'TransactionCanceledException';
        (error as Error & { CancellationReasons: { Code: string }[] }).CancellationReasons =
          [
            { Code: 'None' },
            { Code: 'None' },
            { Code: 'None' },
            { Code: 'ConditionalCheckFailed' },
          ];
        throw error;
      }
      if (command instanceof GetCommand) {
        const pk = command.input.Key?.PK;
        if (pk === 'SEASON#ACTIVE') {
          return { Item: { season: 2026, week: 18 } };
        }
        return { Item: { status: 'open', season: 2026 } };
      }
      if (command instanceof QueryCommand) {
        const values = command.input.ExpressionAttributeValues ?? {};
        if (values[':game'] === 'GAME#') {
          return { Items: [gameItem('late', FUTURE)] };
        }
        return { Items: [] };
      }
      return {};
    });

    const response = await handler(
      request({ gameId: 'late', pickedTeam: 'Buffalo Bills', confidence: 9 }),
    );

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error.code).toBe('CONFIDENCE_TAKEN');
    expect(JSON.parse(response.body).error.message).toMatch(/refresh/i);
  });

  it('maps a lost value claim to CONFIDENCE_TAKEN', async () => {
    const { handler, send } = createHandler([gameItem('late', FUTURE)]);
    send.mockImplementation(async (command) => {
      if (command instanceof TransactWriteCommand) {
        const error = new Error('canceled');
        error.name = 'TransactionCanceledException';
        (error as Error & { CancellationReasons: { Code: string }[] }).CancellationReasons =
          [
            { Code: 'None' },
            { Code: 'None' },
            { Code: 'ConditionalCheckFailed' },
            { Code: 'None' },
          ];
        throw error;
      }
      if (command instanceof GetCommand) {
        const pk = command.input.Key?.PK;
        if (pk === 'SEASON#ACTIVE') {
          return { Item: { season: 2026, week: 18 } };
        }
        return { Item: { status: 'open', season: 2026 } };
      }
      if (command instanceof QueryCommand) {
        const values = command.input.ExpressionAttributeValues ?? {};
        if (values[':game'] === 'GAME#') {
          return { Items: [gameItem('late', FUTURE)] };
        }
        return { Items: [] };
      }
      return {};
    });

    const response = await handler(
      request({ gameId: 'late', pickedTeam: 'Buffalo Bills', confidence: 9 }),
    );

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error).toMatchObject({
      code: 'CONFIDENCE_TAKEN',
      message: 'That confidence value is already used',
    });
  });
});
