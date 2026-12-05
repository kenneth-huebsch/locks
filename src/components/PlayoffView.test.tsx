// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PlayoffResponse } from '../../shared/types';
import { KENNY_SUB } from '../lib/players';
import { PlayoffView } from './PlayoffView';

const NOW = new Date('2027-01-15T18:00:00.000Z');

function playoff(overrides: Partial<PlayoffResponse> = {}): PlayoffResponse {
  return {
    season: 2026,
    status: 'open',
    games: [
      {
        id: 'sun',
        round: 'wild_card',
        awayTeam: 'Buffalo Bills',
        homeTeam: 'Jacksonville Jaguars',
        awayAbbr: 'BUF',
        homeAbbr: 'JAX',
        commenceTime: '2027-01-17T18:00:00.000Z',
        awayScore: null,
        homeScore: null,
        status: 'scheduled',
      },
    ],
    picks: [],
    standings: [
      {
        playerId: KENNY_SUB,
        points: 0,
        remainingValues: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
      },
    ],
    ...overrides,
  };
}

describe('PlayoffView', () => {
  it('explains that the pool waits for the end of the regular season', () => {
    render(
      <PlayoffView
        onSubmit={vi.fn()}
        playoff={playoff({ status: 'pending', games: [] })}
        userSub={KENNY_SUB}
      />,
    );

    expect(screen.getByRole('heading', { name: /^playoffs$/i })).toBeInTheDocument();
    expect(screen.getByText(/once every week 18 game is final/i)).toBeInTheDocument();
  });

  it('shows unused values and submits a straight-up confidence pick', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <PlayoffView
        now={NOW}
        onSubmit={onSubmit}
        playoff={playoff()}
        userSub={KENNY_SUB}
      />,
    );

    expect(screen.getByLabelText('Value 13 still open')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'BUF' }));
    await user.selectOptions(
      screen.getByLabelText('Confidence for BUF at JAX'),
      '13',
    );
    await user.click(screen.getByRole('button', { name: 'Save pick' }));

    expect(onSubmit).toHaveBeenCalledWith({
      gameId: 'sun',
      pickedTeam: 'Buffalo Bills',
      confidence: 13,
    });
  });

  it('shows a burned miss and strikes that value', () => {
    render(
      <PlayoffView
        now={new Date('2027-01-17T20:00:00.000Z')}
        onSubmit={vi.fn()}
        playoff={playoff({
          games: [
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
          picks: [
            {
              playerId: KENNY_SUB,
              gameId: 'sat',
              pickedTeam: '',
              confidence: 1,
              submittedAt: '2027-01-16T18:00:00.000Z',
              updatedAt: '2027-01-16T18:00:00.000Z',
              result: 'miss',
              points: 0,
              burned: true,
            },
          ],
        })}
        userSub={KENNY_SUB}
      />,
    );

    expect(screen.getByText('Missed — burned 1 for 0')).toBeInTheDocument();
    expect(screen.getByLabelText('Value 1 used')).toHaveClass('line-through');
    expect(screen.queryByRole('button', { name: 'Save pick' })).not.toBeInTheDocument();
  });
});
