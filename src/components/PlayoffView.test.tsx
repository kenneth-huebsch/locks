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
    expect(screen.getByText(/four hours past kickoff/i)).toBeInTheDocument();
    expect(screen.getByText(/burns for 0 right then/i)).toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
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

  it('keeps Update pick disabled until the team or value differs from the saved pick', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <PlayoffView
        now={NOW}
        onSubmit={onSubmit}
        playoff={playoff({
          picks: [
            {
              playerId: KENNY_SUB,
              gameId: 'sun',
              pickedTeam: 'Buffalo Bills',
              confidence: 13,
              submittedAt: '2027-01-10T12:00:00.000Z',
              updatedAt: '2027-01-10T12:00:00.000Z',
              result: 'pending',
              points: 0,
              burned: false,
            },
          ],
        })}
        userSub={KENNY_SUB}
      />,
    );

    const update = screen.getByRole('button', { name: 'Update pick' });
    expect(update).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'JAX' }));
    expect(update).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('button', { name: 'BUF' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(update).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText('Confidence for BUF at JAX'),
      '12',
    );
    expect(update).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Confidence for BUF at JAX')).toHaveValue('13');
    expect(update).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows the newest unlocked round on top and hides rounds that are not open yet', () => {
    const wildCard = Array.from({ length: 6 }, (_, index) => ({
      id: `wc-${index}`,
      round: 'wild_card' as const,
      awayTeam: 'Buffalo Bills',
      homeTeam: 'Jacksonville Jaguars',
      awayAbbr: 'BUF',
      homeAbbr: 'JAX',
      commenceTime: '2027-01-16T18:00:00.000Z',
      awayScore: 24,
      homeScore: 17,
      status: 'final' as const,
    }));
    render(
      <PlayoffView
        now={new Date('2027-01-16T22:00:00.000Z')}
        onSubmit={vi.fn()}
        playoff={playoff({
          games: [
            ...wildCard,
            {
              id: 'div',
              round: 'divisional',
              awayTeam: 'Kansas City Chiefs',
              homeTeam: 'Buffalo Bills',
              awayAbbr: 'KC',
              homeAbbr: 'BUF',
              commenceTime: '2027-01-23T18:00:00.000Z',
              awayScore: null,
              homeScore: null,
              status: 'scheduled',
            },
            {
              id: 'sb',
              round: 'super_bowl',
              awayTeam: 'Philadelphia Eagles',
              homeTeam: 'Kansas City Chiefs',
              awayAbbr: 'PHI',
              homeAbbr: 'KC',
              commenceTime: '2027-02-14T23:30:00.000Z',
              awayScore: null,
              homeScore: null,
              status: 'scheduled',
            },
          ],
        })}
        userSub={KENNY_SUB}
      />,
    );

    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings.indexOf('Divisional')).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf('Divisional')).toBeLessThan(headings.indexOf('Wild Card'));
    expect(screen.queryByRole('heading', { name: 'Super Bowl' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Conference Championships' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('KC at BUF')).toBeInTheDocument();
  });

  it('colors a scored pick green, red, or burned, including another player', () => {
    const game = {
      id: 'sun',
      round: 'wild_card' as const,
      awayTeam: 'Buffalo Bills',
      homeTeam: 'Jacksonville Jaguars',
      awayAbbr: 'BUF',
      homeAbbr: 'JAX',
      commenceTime: '2027-01-16T18:00:00.000Z',
      awayScore: 24,
      homeScore: 17,
      status: 'final' as const,
    };
    const scoredAt = new Date('2027-01-16T22:00:00.000Z');
    const { rerender } = render(
      <PlayoffView
        now={scoredAt}
        onSubmit={vi.fn()}
        playoff={playoff({
          games: [game],
          picks: [
            {
              playerId: KENNY_SUB,
              gameId: 'sun',
              pickedTeam: 'Buffalo Bills',
              confidence: 13,
              submittedAt: '2027-01-10T12:00:00.000Z',
              updatedAt: '2027-01-16T22:00:00.000Z',
              result: 'win',
              points: 13,
              burned: false,
            },
            {
              playerId: JACK_SUB,
              gameId: 'sun',
              pickedTeam: 'Jacksonville Jaguars',
              confidence: 8,
              submittedAt: '2027-01-10T12:00:00.000Z',
              updatedAt: '2027-01-16T22:00:00.000Z',
              result: 'loss',
              points: 0,
              burned: false,
            },
          ],
        })}
        userSub={KENNY_SUB}
      />,
    );

    const mine = screen.getByText('Kenny · BUF · 13');
    expect(mine).toHaveClass(
      'rounded',
      'border',
      'border-green-950',
      'bg-green-100',
      'text-green-950',
      'font-semibold',
    );
    expect(mine).toHaveAccessibleName('Kenny · BUF · 13. Correct');
    const jack = screen.getByText('Jack · JAX · 8');
    expect(jack).toHaveClass(
      'rounded',
      'border',
      'border-red-950',
      'bg-red-100',
      'text-red-950',
      'font-semibold',
    );
    expect(jack).toHaveAccessibleName('Jack · JAX · 8. Incorrect');
    expect(screen.queryByText('Correct')).not.toBeInTheDocument();
    expect(screen.queryByText('Incorrect')).not.toBeInTheDocument();
    expect(screen.queryByText(/pts/)).not.toBeInTheDocument();

    rerender(
      <PlayoffView
        now={scoredAt}
        onSubmit={vi.fn()}
        playoff={playoff({
          games: [game],
          picks: [
            {
              playerId: KENNY_SUB,
              gameId: 'sun',
              pickedTeam: '',
              confidence: 1,
              submittedAt: '2027-01-16T18:00:00.000Z',
              updatedAt: '2027-01-16T22:00:00.000Z',
              result: 'miss',
              points: 0,
              burned: true,
            },
          ],
        })}
        userSub={KENNY_SUB}
      />,
    );

    const burned = screen.getByText('Kenny · Missed · 1');
    expect(burned).toHaveClass(
      'rounded',
      'border',
      'border-red-950',
      'bg-red-100',
      'text-red-950',
      'font-semibold',
    );
    expect(burned.className).toBe(jack.className);
    expect(burned).not.toHaveClass('border-dashed');
    expect(burned).toHaveAccessibleName('Kenny · Missed · 1. Burned');
    expect(screen.queryByText('Burned')).not.toBeInTheDocument();
  });
});
