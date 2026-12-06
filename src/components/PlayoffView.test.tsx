// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PlayoffResponse } from '../../shared/types';
import { JACK_SUB, KENNY_SUB } from '../lib/players';
import { PlayoffView } from './PlayoffView';

const NOW = new Date('2027-01-15T18:00:00.000Z');

function playoff(overrides: Partial<PlayoffResponse> = {}): PlayoffResponse {
  return {
    season: 2026,
    status: 'open',
    now: '2027-01-15T18:00:00.000Z',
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
    opponentsPicked: [],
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

  it('hides another player’s pick until kickoff and shows it after', () => {
    const { rerender } = render(
      <PlayoffView
        now={NOW}
        onSubmit={vi.fn()}
        playoff={playoff({
          opponentsPicked: [{ playerId: JACK_SUB, gameId: 'sun' }],
          picks: [],
        })}
        userSub={KENNY_SUB}
      />,
    );

    expect(screen.getByText('Jack has picked')).toBeInTheDocument();
    expect(screen.queryByText(/Chiefs/)).not.toBeInTheDocument();
    expect(screen.queryByText(/· 13/)).not.toBeInTheDocument();

    rerender(
      <PlayoffView
        now={new Date('2027-01-17T20:00:00.000Z')}
        onSubmit={vi.fn()}
        playoff={playoff({
          games: [
            {
              id: 'sun',
              round: 'wild_card',
              awayTeam: 'Kansas City Chiefs',
              homeTeam: 'Buffalo Bills',
              awayAbbr: 'KC',
              homeAbbr: 'BUF',
              commenceTime: '2027-01-17T18:00:00.000Z',
              awayScore: null,
              homeScore: null,
              status: 'in_progress',
            },
          ],
          opponentsPicked: [],
          picks: [
            {
              playerId: JACK_SUB,
              gameId: 'sun',
              pickedTeam: 'Kansas City Chiefs',
              confidence: 13,
              submittedAt: '2027-01-15T12:00:00.000Z',
              updatedAt: '2027-01-15T12:00:00.000Z',
              result: 'pending',
              points: 0,
              burned: false,
            },
          ],
        })}
        userSub={KENNY_SUB}
      />,
    );

    expect(screen.getByText(/Jack: Kansas City Chiefs · 13/)).toBeInTheDocument();
    expect(screen.queryByText('Jack has picked')).not.toBeInTheDocument();
  });

  it('enables pick and confidence controls when the preview clock is before kickoff', async () => {
    const user = userEvent.setup();
    render(
      <PlayoffView
        onSubmit={vi.fn()}
        playoff={playoff({
          now: '2026-01-09T18:00:00.000Z',
          games: [
            {
              id: 'wc',
              round: 'wild_card',
              awayTeam: 'Buffalo Bills',
              homeTeam: 'Jacksonville Jaguars',
              awayAbbr: 'BUF',
              homeAbbr: 'JAX',
              commenceTime: '2026-01-11T18:00:00.000Z',
              awayScore: 27,
              homeScore: 24,
              status: 'final',
            },
          ],
        })}
        preview
        userSub={KENNY_SUB}
      />,
    );

    const away = screen.getByRole('button', { name: 'BUF' });
    const home = screen.getByRole('button', { name: 'JAX' });
    const confidence = screen.getByLabelText('Confidence for BUF at JAX');
    const save = screen.getByRole('button', { name: 'Save pick' });
    expect(away).toBeEnabled();
    expect(home).toBeEnabled();
    expect(confidence).toBeEnabled();
    expect(save).toBeDisabled();

    await user.click(away);
    await user.selectOptions(confidence, '8');

    expect(save).toBeEnabled();
    expect(screen.queryByText(/no pick before kickoff/i)).not.toBeInTheDocument();
  });
});
