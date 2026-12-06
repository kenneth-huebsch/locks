import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { createPlayoffsHandler, type ApiGatewayJwtEvent } from './playoffs.js';

const NOW = new Date('2027-01-17T18:00:00.000Z');

function event(): ApiGatewayJwtEvent {
  return {
    requestContext: {
      authorizer: { jwt: { claims: { sub: 'kenny' } } },
    },
  };
}

describe('playoffs handler', () => {
  it('shows a burned lowest value for a game that kicked off without a pick', async () => {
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
          return {
            Items: [
              {
                id: 'sat',
                round: 'wild_card',
                awayTeam: 'Buffalo Bills',
                homeTeam: 'Jacksonville Jaguars',
                awayAbbr: 'BUF',
                homeAbbr: 'JAX',
                commenceTime: '2027-01-16T18:00:00.000Z',
                awayScore: null,
                homeScore: null,
                status: 'scheduled',
              },
            ],
          };
        }
        return { Items: [] };
      }
      throw new Error('unexpected command');
    });

    const handler = createPlayoffsHandler({
      dynamoClient: { send } as never,
      tableName: 'locks',
      clock: { now: () => NOW },
      playerIds: ['kenny'],
      logger: { error: vi.fn() },
    });

    const response = await handler(event());
    const body = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(body.status).toBe('open');
    expect(body.now).toBe(NOW.toISOString());
    expect(body.picks).toEqual([
      expect.objectContaining({
        playerId: 'kenny',
        gameId: 'sat',
        confidence: 1,
        burned: true,
        points: 0,
        result: 'miss',
      }),
    ]);
    expect(body.standings[0].remainingValues).not.toContain(1);
    expect(body.standings[0].remainingValues[0]).toBe(2);
  });

  it('hides other players’ pre-kickoff picks, values, and point clues', async () => {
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
          return {
            Items: [
              gameItem('open-game', '2027-01-18T18:00:00.000Z', 'scheduled'),
              gameItem('locked-game', '2027-01-16T18:00:00.000Z', 'final'),
            ],
          };
        }
        return {
          Items: [
            pickItem('jack', 'open-game', 13, 13),
            pickItem('jack', 'locked-game', 4, 4),
            pickItem('kenny', 'locked-game', 2, 0),
            pickItem('kenny', 'open-game', 8, 0),
          ],
        };
      }
      throw new Error('unexpected command');
    });
    const handler = createPlayoffsHandler({
      dynamoClient: { send } as never,
      tableName: 'locks',
      clock: { now: () => NOW },
      playerIds: ['kenny', 'jack'],
      logger: { error: vi.fn() },
    });

    const response = await handler(event());
    const body = JSON.parse(response.body);
    const serialized = response.body;

    expect(body.picks).toEqual([
      expect.objectContaining({
        playerId: 'jack',
        gameId: 'locked-game',
        confidence: 4,
      }),
      expect.objectContaining({
        playerId: 'kenny',
        gameId: 'locked-game',
        confidence: 2,
      }),
      expect.objectContaining({
        playerId: 'kenny',
        gameId: 'open-game',
        confidence: 8,
      }),
    ]);
    expect(body.opponentsPicked).toEqual([
      { playerId: 'jack', gameId: 'open-game' },
    ]);
    expect(body.standings).toEqual([
      expect.objectContaining({
        playerId: 'jack',
        points: 4,
        remainingValues: [],
      }),
      expect.objectContaining({
        playerId: 'kenny',
        points: 0,
        remainingValues: expect.not.arrayContaining([8]),
      }),
    ]);
    expect(serialized).not.toContain('"confidence":13');
    expect(body.standings.find((row: { playerId: string }) => row.playerId === 'jack').points).toBe(4);
  });
});

function gameItem(id: string, commenceTime: string, status: string) {
  return {
    id,
    round: 'wild_card',
    awayTeam: 'Buffalo Bills',
    homeTeam: 'Jacksonville Jaguars',
    awayAbbr: 'BUF',
    homeAbbr: 'JAX',
    commenceTime,
    awayScore: status === 'final' ? 20 : null,
    homeScore: status === 'final' ? 10 : null,
    status,
  };
}

function pickItem(
  playerId: string,
  gameId: string,
  confidence: number,
  points: number,
) {
  return {
    playerId,
    gameId,
    pickedTeam: 'Buffalo Bills',
    confidence,
    submittedAt: '2027-01-10T12:00:00.000Z',
    updatedAt: '2027-01-10T12:00:00.000Z',
    result: points > 0 ? 'win' : 'pending',
    points,
    burned: false,
  };
}
