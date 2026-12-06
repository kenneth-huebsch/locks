import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { PlayoffGame } from '../../shared/types.js';
import { persistMissedBurns } from './playoff-store.js';

const PAST_GAME: PlayoffGame = {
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
};

function canceled(reasons: { Code: string }[]): Error {
  const error = new Error('canceled');
  error.name = 'TransactionCanceledException';
  (error as Error & { CancellationReasons: { Code: string }[] }).CancellationReasons =
    reasons;
  return error;
}

describe('persistMissedBurns', () => {
  it('treats a rerun as a skip when the burn pick already exists', async () => {
    const send = vi.fn(async (command) => {
      if (command instanceof TransactWriteCommand) {
        const claim = command.input.TransactItems?.[1]?.Put;
        expect(claim?.ConditionExpression).toContain('gameId = :gameId');
        throw canceled([
          { Code: 'None' },
          { Code: 'None' },
          { Code: 'ConditionalCheckFailed' },
        ]);
      }
      return {};
    });

    const written = await persistMissedBurns({
      dynamoClient: { send } as never,
      tableName: 'locks',
      season: 2026,
      playerId: 'kenny',
      games: [PAST_GAME],
      picks: [],
      now: new Date('2027-01-17T12:00:00.000Z'),
    });

    expect(written).toEqual([]);
    expect(send).toHaveBeenCalledOnce();
  });
});
