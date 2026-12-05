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
});
