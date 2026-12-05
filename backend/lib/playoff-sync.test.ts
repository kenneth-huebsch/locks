import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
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
});
