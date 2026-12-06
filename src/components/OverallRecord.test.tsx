// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import type { StandingsResponse } from '../../shared/types';
import { ERIC_SUB, JACK_SUB, KENNY_SUB } from '../lib/players';
import { OverallRecord } from './OverallRecord';

const standings: StandingsResponse = {
  season: 2026,
  currentWeek: 2,
  regularSeasonComplete: false,
  seasonWinners: [],
  playoffStatus: 'pending',
  playoffLeaders: [],
  players: [
    {
      playerId: KENNY_SUB,
      survivorStatus: 'alive',
      season: { wins: 3, losses: 0, pushes: 0 },
      weeks: [],
    },
    {
      playerId: JACK_SUB,
      survivorStatus: 'alive',
      season: { wins: 1, losses: 2, pushes: 0 },
      weeks: [],
    },
    {
      playerId: ERIC_SUB,
      survivorStatus: 'eliminated',
      season: { wins: 0, losses: 3, pushes: 0 },
      weeks: [],
    },
  ],
};

describe('OverallRecord', () => {
  it('renders each player portrait, overall W-L-P record, and survivor status', () => {
    render(<OverallRecord standings={standings} />);

    expect(
      screen.getByRole('heading', { level: 2, name: /^standings$/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/kenny overall record/i)).toHaveTextContent(
      '3-0-0',
    );
    expect(screen.getByLabelText(/jack overall record/i)).toHaveTextContent(
      '1-2-0',
    );
    expect(screen.getByLabelText(/eric overall record/i)).toHaveTextContent(
      '0-3-0',
    );
    expect(screen.getByRole('img', { name: 'Eric' })).toHaveAttribute(
      'src',
      '/players/eric.jpg',
    );
    expect(screen.getByLabelText(/kenny survivor status/i)).toHaveTextContent(
      '🔥 Alive',
    );
    expect(screen.getByLabelText(/eric survivor status/i)).toHaveTextContent(
      '☠️ Dead',
    );
    expect(screen.getByText('Locks:').closest('p')).toHaveTextContent(
      'Locks: $250',
    );
    expect(screen.getByText('Survivor:').closest('p')).toHaveTextContent(
      'Survivor: $75 (Kenny)',
    );
    expect(
      screen.getByText('Playoff Confidence Picks:').closest('p'),
    ).toHaveTextContent('Playoff Confidence Picks: $75');
    expect(
      screen.getByText('Thanksgiving DraftKings:').closest('p'),
    ).toHaveTextContent('Thanksgiving DraftKings: $20 (Kenny)');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('crowns co-leaders and fills the locks purse when the regular season is complete', () => {
    render(
      <OverallRecord
        standings={{
          ...standings,
          regularSeasonComplete: true,
          seasonWinners: [
            {
              playerId: KENNY_SUB,
              record: { wins: 32, losses: 20, pushes: 2 },
            },
            {
              playerId: JACK_SUB,
              record: { wins: 32, losses: 20, pushes: 2 },
            },
          ],
        }}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Season co-leaders: Kenny and Jack (32-20-2)',
    );
    expect(screen.getAllByText('Co-leader')).toHaveLength(2);
    expect(screen.getByText('Locks:').closest('p')).toHaveTextContent(
      'Locks: $250 (Kenny, Jack)',
    );
  });

  it('uses a standings display name in the banner and payout lines', () => {
    render(
      <OverallRecord
        standings={{
          ...standings,
          regularSeasonComplete: true,
          playoffStatus: 'complete',
          seasonWinners: [
            {
              playerId: 'preview-sub',
              record: { wins: 10, losses: 1, pushes: 0 },
            },
            {
              playerId: KENNY_SUB,
              record: { wins: 10, losses: 1, pushes: 0 },
            },
          ],
          playoffLeaders: [{ playerId: 'preview-sub', points: 50 }],
          players: [
            ...standings.players,
            {
              playerId: 'preview-sub',
              displayName: 'kenneth.huebsch (preview)',
              survivorStatus: null,
              season: { wins: 10, losses: 1, pushes: 0 },
              weeks: [],
            },
          ],
        }}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Season co-leaders: kenneth.huebsch (preview) and Kenny (10-1-0)',
    );
    expect(screen.getByText('Locks:').closest('p')).toHaveTextContent(
      'Locks: $250 (kenneth.huebsch (preview), Kenny)',
    );
    expect(
      screen.getByText('Playoff Confidence Picks:').closest('p'),
    ).toHaveTextContent(
      'Playoff Confidence Picks: $75 (kenneth.huebsch (preview))',
    );
  });
});
