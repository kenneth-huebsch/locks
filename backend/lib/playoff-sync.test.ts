import {
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { PostseasonEventInput } from '../../shared/playoffs.js';
import { syncPlayoffPool } from './playoff-sync.js';

const NOW = new Date('2027-01-20T12:00:00.000Z');

function event(overrides: Partial<PostseasonEventInput> = {}): PostseasonEventInput {
  return {
    id: 'wc-1',
    week: 1,
    headline: 'AFC Wild Card Playoffs',
    awayTeam: 'Buffalo Bills',
    homeTeam: 'Jacksonville Jaguars',
    awayAbbr: 'BUF',
    homeAbbr: 'JAX',
    commenceTime: '2027-01-16T21:30:00.000Z',
    awayScore: 31,
    homeScore: 17,
    status: 'final',
    ...overrides,
  };
}

describe('syncPlayoffPool', () => {
  it('does nothing before the regular season is complete', async () => {
    const send = vi.fn();
    const loadEvents = vi.fn();
    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 17,
      weekGames: [{ status: 'final' }],
      now: NOW,
      playerIds: ['kenny'],
      loadEvents,
    });

    expect(result.status).toBe('skipped');
    expect(loadEvents).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('opens the pool and grades a correct pick once Week 18 is final', async () => {
    const send = vi.fn(async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { status: 'open', season: 2026 } };
      }
      if (command instanceof QueryCommand) {
        const values = command.input.ExpressionAttributeValues ?? {};
        if (values[':game'] === 'GAME#') {
          return {
            Items: [
              {
                id: 'wc-1',
                round: 'wild_card',
                awayTeam: 'Buffalo Bills',
                homeTeam: 'Jacksonville Jaguars',
                awayAbbr: 'BUF',
                homeAbbr: 'JAX',
                commenceTime: '2027-01-16T21:30:00.000Z',
                awayScore: 31,
                homeScore: 17,
                status: 'final',
              },
            ],
          };
        }
        return {
          Items: [
            {
              playerId: 'kenny',
              gameId: 'wc-1',
              pickedTeam: 'Buffalo Bills',
              confidence: 8,
              submittedAt: '2027-01-10T12:00:00.000Z',
              updatedAt: '2027-01-10T12:00:00.000Z',
              result: 'pending',
              points: 0,
              burned: false,
            },
          ],
        };
      }
      return {};
    });

    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: NOW,
      playerIds: ['kenny'],
      loadEvents: async () => [event()],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.status).toBe('open');
    expect(result.picksGraded).toBe(1);
    expect(result.burns).toBe(0);
    expect(
      send.mock.calls.some(([command]) => command instanceof PutCommand),
    ).toBe(true);
    const grade = send.mock.calls
      .map(([command]) => command)
      .find(
        (command) =>
          command instanceof UpdateCommand &&
          command.input.ExpressionAttributeValues?.[':points'] === 8,
      );
    expect(grade).toBeDefined();
  });

  it('opens a pending pool once Week 18 is final', async () => {
    const { send, items } = memoryDynamo();
    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: NOW,
      playerIds: ['kenny'],
      loadEvents: async () => [event({ commenceTime: '2027-02-01T18:00:00.000Z' })],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.status).toBe('open');
    expect(items.get('PLAYOFF#2026|META')).toMatchObject({ status: 'open' });
    expect(
      [...items.keys()].some((key) => key.startsWith('PLAYOFF#2026|GAME#')),
    ).toBe(true);
  });

  it('does not copy a final until the game should be over', async () => {
    const { send, items } = memoryDynamo();
    const kickoff = '2026-01-11T18:00:00.000Z';
    const during = new Date('2026-01-11T20:00:00.000Z');
    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2025,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: during,
      playerIds: ['kenny'],
      loadEvents: async () => [event({ commenceTime: kickoff, id: 'wc-live' })],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.status).toBe('open');
    expect(items.get('PLAYOFF#2025|GAME#wc-live')).toMatchObject({
      status: 'scheduled',
      awayScore: null,
      homeScore: null,
    });
  });

  it('clears a stored final and burn when the clock moves before kickoff', async () => {
    const { send, items } = memoryDynamo();
    items.set('PLAYOFF#2025|META', {
      PK: 'PLAYOFF#2025',
      SK: 'META',
      status: 'complete',
      season: 2025,
    });
    items.set('PLAYOFF#2025|GAME#wc-1', {
      PK: 'PLAYOFF#2025',
      SK: 'GAME#wc-1',
      id: 'wc-1',
      round: 'wild_card',
      awayTeam: 'Buffalo Bills',
      homeTeam: 'Jacksonville Jaguars',
      awayAbbr: 'BUF',
      homeAbbr: 'JAX',
      commenceTime: '2026-01-11T18:00:00.000Z',
      awayScore: 27,
      homeScore: 24,
      status: 'final',
    });
    items.set('PLAYER#kenny|PLAYOFFPICK#2025#GAME#wc-1', {
      PK: 'PLAYER#kenny',
      SK: 'PLAYOFFPICK#2025#GAME#wc-1',
      GSI1PK: 'PLAYOFF#2025',
      GSI1SK: 'PICK#kenny#GAME#wc-1',
      playerId: 'kenny',
      gameId: 'wc-1',
      pickedTeam: '',
      confidence: 1,
      submittedAt: '2026-01-12T00:00:00.000Z',
      updatedAt: '2026-01-12T00:00:00.000Z',
      result: 'miss',
      points: 0,
      burned: true,
    });

    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2025,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: new Date('2026-01-09T18:00:00.000Z'),
      playerIds: ['kenny'],
      loadEvents: async () => [
        event({ id: 'wc-1', commenceTime: '2026-01-11T18:00:00.000Z' }),
      ],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.status).toBe('open');
    expect(items.get('PLAYOFF#2025|META')).toMatchObject({ status: 'open' });
    expect(items.get('PLAYOFF#2025|GAME#wc-1')).toMatchObject({
      status: 'scheduled',
      awayScore: null,
      homeScore: null,
    });
    expect(items.get('PLAYER#kenny|PLAYOFFPICK#2025#GAME#wc-1')).toMatchObject({
      burned: false,
      result: 'pending',
      points: 0,
    });
  });

  it('marks the pool complete when all 13 games are final', async () => {
    const { send, items } = memoryDynamo();
    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: new Date('2027-02-10T00:00:00.000Z'),
      playerIds: ['kenny'],
      loadEvents: async () => fullSlate(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.status).toBe('complete');
    expect(items.get('PLAYOFF#2026|META')).toMatchObject({ status: 'complete' });
  });

  it('keeps grading the other players when one burn conflicts', async () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const send = vi.fn(async (command) => {
      if (command instanceof GetCommand) {
        return { Item: { status: 'open', season: 2026 } };
      }
      if (command instanceof QueryCommand) {
        const values = command.input.ExpressionAttributeValues ?? {};
        if (values[':game'] === 'GAME#') {
          return {
            Items: [
              {
                id: 'wc-1',
                round: 'wild_card',
                awayTeam: 'Buffalo Bills',
                homeTeam: 'Jacksonville Jaguars',
                awayAbbr: 'BUF',
                homeAbbr: 'JAX',
                commenceTime: '2027-01-16T21:30:00.000Z',
                awayScore: null,
                homeScore: null,
                status: 'scheduled',
              },
            ],
          };
        }
        return { Items: [] };
      }
      if (command instanceof TransactWriteCommand) {
        const owner = command.input.TransactItems?.[1]?.Put?.Item?.PK;
        if (owner === 'PLAYER#kenny') {
          const error = new Error('claim held');
          error.name = 'TransactionCanceledException';
          (
            error as Error & { CancellationReasons: { Code: string }[] }
          ).CancellationReasons = [
            { Code: 'None' },
            { Code: 'ConditionalCheckFailed' },
          ];
          throw error;
        }
      }
      return {};
    });

    const result = await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: NOW,
      playerIds: ['kenny', 'jack'],
      loadEvents: async () => [event()],
      logger,
    });

    expect(result.status).toBe('open');
    expect(result.burns).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      'Playoff burn conflict for kenny',
      expect.any(Error),
    );
  });
});

function fullSlate(): PostseasonEventInput[] {
  const rows: Array<[number, number, string, string]> = [
    [6, 1, 'Wild Card Playoffs', 'wc'],
    [4, 2, 'Divisional Playoffs', 'div'],
    [2, 3, 'AFC Championship', 'cc'],
    [1, 4, 'Super Bowl LXI', 'sb'],
  ];
  return rows.flatMap(([count, week, headline, prefix]) =>
    Array.from({ length: count }, (_, index) =>
      event({
        id: `${prefix}-${index}`,
        week,
        headline,
        commenceTime: `2027-02-${String(week).padStart(2, '0')}T${String(18 + index).padStart(2, '0')}:00:00.000Z`,
        status: 'final',
        awayScore: 24,
        homeScore: 17,
      }),
    ),
  );
}

function memoryDynamo() {
  const items = new Map<string, Record<string, unknown>>();
  const send = vi.fn(async (command) => {
    if (command instanceof GetCommand) {
      const key = command.input.Key ?? {};
      return { Item: items.get(`${key.PK}|${key.SK}`) };
    }
    if (command instanceof PutCommand) {
      const item = command.input.Item as Record<string, unknown>;
      const id = `${item.PK}|${item.SK}`;
      if (
        command.input.ConditionExpression?.includes('attribute_not_exists') &&
        items.has(id)
      ) {
        const error = new Error('exists');
        error.name = 'ConditionalCheckFailedException';
        throw error;
      }
      items.set(id, { ...item });
      return {};
    }
    if (command instanceof UpdateCommand) {
      const key = command.input.Key ?? {};
      const current = items.get(`${key.PK}|${key.SK}`);
      if (!current) {
        const error = new Error('missing');
        error.name = 'ConditionalCheckFailedException';
        throw error;
      }
      const values = command.input.ExpressionAttributeValues ?? {};
      if (values[':complete']) {
        current.status = values[':complete'];
      }
      if (values[':final']) {
        current.status = values[':final'];
        current.awayScore = values[':awayScore'];
        current.homeScore = values[':homeScore'];
      }
      const expression = command.input.UpdateExpression ?? '';
      if (expression.includes(':scheduled')) {
        current.status = 'scheduled';
        current.awayScore = null;
        current.homeScore = null;
      }
      if (expression.includes(':notBurned')) {
        current.burned = false;
        current.result = 'pending';
        current.points = 0;
      } else if (expression.includes('#result = :pending')) {
        current.result = 'pending';
        current.points = 0;
      }
      if (expression.includes(':reopen')) {
        current.status = 'open';
      }
      return {};
    }
    if (command instanceof QueryCommand) {
      const values = command.input.ExpressionAttributeValues ?? {};
      if (values[':game'] === 'GAME#') {
        return {
          Items: [...items.values()].filter(
            (item) =>
              item.PK === values[':pk'] && String(item.SK).startsWith('GAME#'),
          ),
        };
      }
      if (values[':pick'] === 'PICK#') {
        return {
          Items: [...items.values()].filter(
            (item) =>
              item.GSI1PK === values[':pk'] &&
              String(item.GSI1SK).startsWith('PICK#'),
          ),
        };
      }
      if (typeof values[':prefix'] === 'string') {
        return {
          Items: [...items.values()].filter(
            (item) =>
              item.PK === values[':pk'] &&
              String(item.SK).startsWith(values[':prefix']),
          ),
        };
      }
      return { Items: [] };
    }
    return {};
  });
  return { send, items };
}
