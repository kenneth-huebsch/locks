import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  playoffBoardForViewer,
  type PostseasonEventInput,
} from '../../shared/playoffs.js';
import type { PlayoffGame, PlayoffPick } from '../../shared/types.js';
import { loadPlayerPlayoffPicks, rewindPlayoffToClock } from './playoff-store.js';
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
    expect(items.get('PLAYER#kenny|PLAYOFFPICK#2025#GAME#wc-1')).toBeUndefined();
  });

  it('drops burns after a full graded run is rewound and keeps a real pick', async () => {
    const { send, items } = memoryDynamo();
    const afterSuperBowl = new Date('2027-02-10T18:00:00.000Z');
    const beforeWildCard = new Date('2027-01-09T18:00:00.000Z');
    items.set('PLAYER#qa|PLAYOFFPICK#2026#GAME#wc-0', {
      PK: 'PLAYER#qa',
      SK: 'PLAYOFFPICK#2026#GAME#wc-0',
      GSI1PK: 'PLAYOFF#2026',
      GSI1SK: 'PICK#qa#GAME#wc-0',
      playerId: 'qa',
      gameId: 'wc-0',
      pickedTeam: 'Buffalo Bills',
      confidence: 13,
      submittedAt: '2027-01-10T12:00:00.000Z',
      updatedAt: '2027-01-10T12:00:00.000Z',
      result: 'win',
      points: 13,
      burned: false,
    });

    await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: afterSuperBowl,
      playerIds: ['kenneth', 'qa'],
      loadEvents: async () => fullSlate(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const burnedBeforeRewind = [...items.values()].filter(
      (item) => item.burned === true,
    );
    expect(burnedBeforeRewind.length).toBeGreaterThan(0);
    expect(burnedBeforeRewind.some((item) => item.playerId === 'kenneth')).toBe(
      true,
    );

    await syncPlayoffPool({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      week: 18,
      weekGames: [{ status: 'final' }],
      now: beforeWildCard,
      playerIds: ['kenneth', 'qa'],
      loadEvents: async () => fullSlate(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    const picks = storedPicks(items);
    expect(picks.filter((pick) => pick.burned || pick.pickedTeam.length === 0)).toEqual(
      [],
    );
    expect(picks.filter((pick) => pick.playerId === 'kenneth')).toEqual([]);
    expect(picks).toEqual([
      expect.objectContaining({
        playerId: 'qa',
        gameId: 'wc-0',
        pickedTeam: 'Buffalo Bills',
        confidence: 13,
        result: 'pending',
        points: 0,
        burned: false,
      }),
    ]);
    expect(
      [...items.values()].filter((item) => String(item.SK).startsWith('GAME#')),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'scheduled', awayScore: null, homeScore: null }),
      ]),
    );

    const board = playoffBoardForViewer(
      'viewer',
      ['viewer', 'kenneth', 'qa'],
      storedGames(items),
      picks,
      beforeWildCard,
    );
    expect(board.opponentsPicked).toEqual([{ playerId: 'qa', gameId: 'wc-0' }]);
    expect(board.opponentsPicked.some((pick) => pick.playerId === 'kenneth')).toBe(
      false,
    );
    expect(
      board.standings.find((row) => row.playerId === 'viewer')?.remainingValues,
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(board.standings.find((row) => row.playerId === 'kenneth')?.points).toBe(0);
  });

  it('voids a future burn when delete is denied and stops counting it', async () => {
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
      commenceTime: '2026-01-11T18:00:00.000Z',
      awayScore: 27,
      homeScore: 24,
      status: 'final',
    });
    items.set('PLAYER#kenneth|PLAYOFFPICK#2025#GAME#wc-1', {
      PK: 'PLAYER#kenneth',
      SK: 'PLAYOFFPICK#2025#GAME#wc-1',
      GSI1PK: 'PLAYOFF#2025',
      GSI1SK: 'PICK#kenneth#GAME#wc-1',
      playerId: 'kenneth',
      gameId: 'wc-1',
      pickedTeam: '',
      confidence: 1,
      result: 'miss',
      points: 0,
      burned: true,
    });
    items.set('PLAYER#kenneth|PLAYOFFVAL#2025#01', {
      PK: 'PLAYER#kenneth',
      SK: 'PLAYOFFVAL#2025#01',
      gameId: 'wc-1',
    });
    const wrapped = vi.fn(async (command: unknown) => {
      if (command instanceof DeleteCommand) {
        const error = new Error('denied');
        error.name = 'AccessDeniedException';
        throw error;
      }
      return send(command);
    });

    await rewindPlayoffToClock({
      dynamoClient: { send: wrapped } as never,
      tableName: 'locks',
      season: 2025,
      now: new Date('2026-01-09T18:00:00.000Z'),
    });

    expect(items.get('PLAYER#kenneth|PLAYOFFPICK#2025#GAME#wc-1')).toMatchObject({
      voided: true,
    });
    expect(
      items.get('PLAYER#kenneth|PLAYOFFPICK#2025#GAME#wc-1')?.GSI1PK,
    ).toBeUndefined();
    expect(items.get('PLAYER#kenneth|PLAYOFFVAL#2025#01')).toMatchObject({
      gameId: '',
    });
    await expect(
      loadPlayerPlayoffPicks(
        { send: wrapped } as never,
        'locks',
        2025,
        'kenneth',
      ),
    ).resolves.toEqual([]);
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
    if (command instanceof DeleteCommand) {
      const key = command.input.Key ?? {};
      items.delete(`${key.PK}|${key.SK}`);
      return {};
    }
    if (command instanceof TransactWriteCommand) {
      for (const entry of command.input.TransactItems ?? []) {
        if (entry.ConditionCheck) {
          const key = entry.ConditionCheck.Key ?? {};
          const current = items.get(`${key.PK}|${key.SK}`);
          if (
            entry.ConditionCheck.ConditionExpression?.includes('attribute_exists') &&
            !current
          ) {
            const error = new Error('canceled');
            error.name = 'TransactionCanceledException';
            throw error;
          }
        }
        if (entry.Put?.ConditionExpression?.includes('attribute_not_exists')) {
          const row = entry.Put.Item ?? {};
          if (items.has(`${row.PK}|${row.SK}`)) {
            const error = new Error('canceled');
            error.name = 'TransactionCanceledException';
            throw error;
          }
        }
      }
      for (const entry of command.input.TransactItems ?? []) {
        if (entry.Put?.Item) {
          const row = entry.Put.Item;
          items.set(`${row.PK}|${row.SK}`, { ...row });
        }
      }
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
      if (expression.includes('gameId = :empty')) {
        current.gameId = '';
      }
      if (expression.includes('voided')) {
        current.voided = true;
        delete current.GSI1PK;
        delete current.GSI1SK;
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

function storedPicks(items: Map<string, Record<string, unknown>>): PlayoffPick[] {
  return [...items.values()].flatMap((item) => {
    if (!String(item.SK).startsWith('PLAYOFFPICK') || item.voided === true) {
      return [];
    }
    return [
      {
        playerId: String(item.playerId),
        gameId: String(item.gameId),
        pickedTeam: typeof item.pickedTeam === 'string' ? item.pickedTeam : '',
        confidence: Number(item.confidence),
        submittedAt: String(item.submittedAt ?? ''),
        updatedAt: String(item.updatedAt ?? ''),
        result: item.result as PlayoffPick['result'],
        points: Number(item.points ?? 0),
        burned: item.burned === true,
      },
    ];
  });
}

function storedGames(items: Map<string, Record<string, unknown>>): PlayoffGame[] {
  return [...items.values()].flatMap((item) => {
    if (!String(item.SK).startsWith('GAME#')) {
      return [];
    }
    return [
      {
        id: String(item.id),
        round: item.round as PlayoffGame['round'],
        awayTeam: String(item.awayTeam),
        homeTeam: String(item.homeTeam),
        awayAbbr: String(item.awayAbbr ?? ''),
        homeAbbr: String(item.homeAbbr ?? ''),
        commenceTime: String(item.commenceTime),
        awayScore: typeof item.awayScore === 'number' ? item.awayScore : null,
        homeScore: typeof item.homeScore === 'number' ? item.homeScore : null,
        status: item.status as PlayoffGame['status'],
      },
    ];
  });
}
