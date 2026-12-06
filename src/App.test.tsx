// @vitest-environment jsdom

import { emptySurvivorWeekState } from './lib/survivorState';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App, type AppAuth } from './App';
import type {
  CurrentWeekResponse,
  StandingsResponse,
  WeekSummary,
} from '../shared/types';
import { ERIC_SUB, JACK_SUB, KENNY_SUB } from './lib/players';

const weekSummaries: WeekSummary[] = [
  { season: 2026, week: 3, isCurrent: true },
  { season: 2026, week: 2, isCurrent: false },
  { season: 2026, week: 1, isCurrent: false },
];

const currentWeek: CurrentWeekResponse = {
  week: {
    season: 2026,
    week: 3,
    status: 'open',
    seasonWeek: '2026#W03',
  },
  games: [
    {
      id: 'w3-g1',
      awayTeam: 'Green Bay Packers',
      homeTeam: 'Chicago Bears',
      awayAbbr: 'GB',
      homeAbbr: 'CHI',
      commenceTime: '2099-09-24T17:00:00.000Z',
      awaySpread: -2.5,
      homeSpread: 2.5,
      awayScore: null,
      homeScore: null,
      status: 'scheduled',
      bookmaker: 'draftkings',
      oddsUpdatedAt: '2099-09-23T12:00:00.000Z',
    },
  ],
  picks: [],
  remainingPicks: 2,
  survivor: emptySurvivorWeekState(),
  oddsUpdatedAt: '2099-09-23T12:00:00.000Z',
};

const pastWeek: CurrentWeekResponse = {
  week: {
    season: 2026,
    week: 1,
    status: 'complete',
    seasonWeek: '2026#W01',
  },
  games: [
    {
      id: 'w1-g1',
      awayTeam: 'Dallas Cowboys',
      homeTeam: 'Philadelphia Eagles',
      awayAbbr: 'DAL',
      homeAbbr: 'PHI',
      commenceTime: '2026-09-10T17:00:00.000Z',
      awaySpread: -3.5,
      homeSpread: 3.5,
      awayScore: 20,
      homeScore: 24,
      status: 'final',
      bookmaker: 'draftkings',
      oddsUpdatedAt: '2026-09-09T12:00:00.000Z',
    },
  ],
  picks: [
    {
      playerId: KENNY_SUB,
      gameId: 'w1-g1',
      seasonWeek: '2026#W01',
      pickedTeam: 'Dallas Cowboys',
      spreadAtPick: -3.5,
      submittedAt: '2026-09-09T18:00:00.000Z',
      result: 'win',
    },
    {
      playerId: JACK_SUB,
      gameId: 'w1-g1',
      seasonWeek: '2026#W01',
      pickedTeam: 'Philadelphia Eagles',
      spreadAtPick: 3.5,
      submittedAt: '2026-09-09T19:00:00.000Z',
      result: 'loss',
    },
  ],
  remainingPicks: 0,
  survivor: emptySurvivorWeekState(),
  oddsUpdatedAt: '2026-09-09T12:00:00.000Z',
};

const standings: StandingsResponse = {
  season: 2026,
  currentWeek: 3,
  regularSeasonComplete: false,
  seasonWinners: [],
  playoffStatus: 'pending',
  playoffLeaders: [],
  players: [
    {
      playerId: KENNY_SUB,
      survivorStatus: 'alive',
      season: { wins: 1, losses: 3, pushes: 0 },
      weeks: [
        {
          season: 2026,
          week: 1,
          seasonWeek: '2026#W01',
          isCurrent: false,
          record: { wins: 1, losses: 0, pushes: 0 },
        },
        {
          season: 2026,
          week: 2,
          seasonWeek: '2026#W02',
          isCurrent: false,
          record: { wins: 0, losses: 3, pushes: 0 },
        },
        {
          season: 2026,
          week: 3,
          seasonWeek: '2026#W03',
          isCurrent: true,
          record: { wins: 0, losses: 0, pushes: 0 },
        },
      ],
    },
    {
      playerId: JACK_SUB,
      survivorStatus: 'alive',
      season: { wins: 0, losses: 4, pushes: 0 },
      weeks: [
        {
          season: 2026,
          week: 1,
          seasonWeek: '2026#W01',
          isCurrent: false,
          record: { wins: 0, losses: 1, pushes: 0 },
        },
        {
          season: 2026,
          week: 2,
          seasonWeek: '2026#W02',
          isCurrent: false,
          record: { wins: 0, losses: 3, pushes: 0 },
        },
        {
          season: 2026,
          week: 3,
          seasonWeek: '2026#W03',
          isCurrent: true,
          record: { wins: 0, losses: 0, pushes: 0 },
        },
      ],
    },
    {
      playerId: ERIC_SUB,
      survivorStatus: 'alive',
      season: { wins: 0, losses: 6, pushes: 0 },
      weeks: [
        {
          season: 2026,
          week: 1,
          seasonWeek: '2026#W01',
          isCurrent: false,
          record: { wins: 0, losses: 3, pushes: 0 },
        },
        {
          season: 2026,
          week: 2,
          seasonWeek: '2026#W02',
          isCurrent: false,
          record: { wins: 0, losses: 3, pushes: 0 },
        },
        {
          season: 2026,
          week: 3,
          seasonWeek: '2026#W03',
          isCurrent: true,
          record: { wins: 0, losses: 0, pushes: 0 },
        },
      ],
    },
  ],
};

const unauthenticatedAuth: AppAuth = {
  isAuthenticated: false,
  isLoading: false,
  signinRedirect: vi.fn(),
  signinSilent: vi.fn(),
  logout: vi.fn(),
};

function renderApp(
  loadWeek = vi.fn().mockResolvedValue(currentWeek),
  listWeeksFn = vi.fn().mockResolvedValue(weekSummaries),
  loadStandings = vi.fn().mockResolvedValue(standings),
) {
  return render(
    <App
      auth={{
        ...unauthenticatedAuth,
        isAuthenticated: true,
        accessToken: 'access-token',
        userSub: KENNY_SUB,
      }}
      listWeeks={listWeeksFn}
      loadStandings={loadStandings}
      loadPushVapidKey={vi.fn()}
      savePushSubscription={vi.fn()}
      loadWeek={loadWeek}
    />,
  );
}

describe('App', () => {
  it('redirects to Cognito login when unauthenticated with no refresh token', () => {
    render(
      <App
        auth={unauthenticatedAuth}
        listWeeks={vi.fn()}
        loadStandings={vi.fn()}
        loadPushVapidKey={vi.fn()}
        savePushSubscription={vi.fn()}
        loadWeek={vi.fn()}
      />,
    );

    expect(unauthenticatedAuth.signinRedirect).toHaveBeenCalledOnce();
    expect(unauthenticatedAuth.signinSilent).not.toHaveBeenCalled();
    expect(screen.getByText(/redirecting to sign in/i)).toBeInTheDocument();
  });

  it('tries silent renew before Cognito when a refresh token is stored', async () => {
    const signinSilent = vi.fn().mockResolvedValue(undefined);
    const signinRedirect = vi.fn();

    render(
      <App
        auth={{
          ...unauthenticatedAuth,
          hasRefreshToken: true,
          signinSilent,
          signinRedirect,
        }}
        listWeeks={vi.fn()}
        loadStandings={vi.fn()}
        loadPushVapidKey={vi.fn()}
        savePushSubscription={vi.fn()}
        loadWeek={vi.fn()}
      />,
    );

    expect(signinSilent).toHaveBeenCalledOnce();
    expect(signinRedirect).not.toHaveBeenCalled();
  });

  it('falls back to Cognito when silent renew fails', async () => {
    const signinSilent = vi.fn().mockRejectedValue(new Error('renew failed'));
    const signinRedirect = vi.fn();

    render(
      <App
        auth={{
          ...unauthenticatedAuth,
          hasRefreshToken: true,
          signinSilent,
          signinRedirect,
        }}
        listWeeks={vi.fn()}
        loadStandings={vi.fn()}
        loadPushVapidKey={vi.fn()}
        savePushSubscription={vi.fn()}
        loadWeek={vi.fn()}
      />,
    );

    expect(signinSilent).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(signinRedirect).toHaveBeenCalledOnce();
    });
  });

  it('shows Weeks/Standings nav and current-week pick entry by default', async () => {
    renderApp();

    expect(await screen.findByRole('button', { name: /^weeks$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^playoffs$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^standings$/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^select week$/i)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /week 3 \(current\)/i })).toBeInTheDocument();
    expect(await screen.findByText('Green Bay Packers (GB)')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: /^week 3$/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/2 locks remaining/i)).toBeInTheDocument();
    expect(screen.getByText(/lines last updated/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /picks board/i }),
    ).not.toBeInTheDocument();
  });

  it('shows the past-week board title when a past week is selected', async () => {
    const user = userEvent.setup();
    const loadWeek = vi.fn().mockImplementation(
      (_token: string, _season: number, week: number) =>
        Promise.resolve(week === 1 ? pastWeek : currentWeek),
    );

    renderApp(loadWeek);

    await screen.findByText('Green Bay Packers (GB)');
    await user.selectOptions(screen.getByLabelText(/^select week$/i), '2026-1');

    expect(await screen.findByRole('heading', { level: 2, name: /^week 1$/i })).toBeInTheDocument();
    expect(screen.getByText('DAL 20 @ PHI 24')).toBeInTheDocument();
    expect(screen.getAllByText('Kenny').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Jack').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('No pick')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /picks board/i }),
    ).not.toBeInTheDocument();
  });

  it('shows weekly player records on a past week board', async () => {
    const user = userEvent.setup();
    const loadWeek = vi.fn().mockImplementation(
      (_token: string, _season: number, week: number) =>
        Promise.resolve(week === 1 ? pastWeek : currentWeek),
    );

    renderApp(loadWeek);

    await screen.findByText('Green Bay Packers (GB)');
    await user.selectOptions(screen.getByLabelText(/^select week$/i), '2026-1');

    expect(await screen.findByLabelText(/weekly records/i)).toBeInTheDocument();
    expect(screen.getByText('1-0-0')).toBeInTheDocument();
    expect(screen.getByText('0-1-0')).toBeInTheDocument();
    expect(screen.getByText('0-3-0')).toBeInTheDocument();
    expect(screen.queryByText('No pick')).not.toBeInTheDocument();
  });

  it('navigates to the current week when Locks is clicked from a past week', async () => {
    const user = userEvent.setup();
    const loadWeek = vi.fn().mockImplementation(
      (_token: string, _season: number, week: number) =>
        Promise.resolve(week === 1 ? pastWeek : currentWeek),
    );

    renderApp(loadWeek);

    await screen.findByText('Green Bay Packers (GB)');
    await user.selectOptions(screen.getByLabelText(/^select week$/i), '2026-1');
    await screen.findByRole('heading', { level: 2, name: /^week 1$/i });

    await user.click(screen.getByRole('button', { name: /^locks$/i }));

    expect(await screen.findByRole('heading', { level: 2, name: /^week 3$/i })).toBeInTheDocument();
    expect(screen.getByText(/2 locks remaining/i)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /^select week$/i })).toHaveValue('2026-3');
  });

  it('shows loading instead of stale week data while a new week loads', async () => {
    const user = userEvent.setup();
    let resolvePastWeek: (value: CurrentWeekResponse) => void = () => {};
    const pastWeekPromise = new Promise<CurrentWeekResponse>((resolve) => {
      resolvePastWeek = resolve;
    });
    const loadWeek = vi.fn().mockImplementation(
      (_token: string, _season: number, week: number) =>
        week === 1 ? pastWeekPromise : Promise.resolve(currentWeek),
    );

    renderApp(loadWeek);

    await screen.findByText('Green Bay Packers (GB)');
    await user.selectOptions(screen.getByLabelText(/^select week$/i), '2026-1');

    expect(screen.getByText(/loading this week/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: /^week 1$/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Green Bay Packers (GB)')).not.toBeInTheDocument();

    resolvePastWeek(pastWeek);

    expect(await screen.findByRole('heading', { level: 2, name: /^week 1$/i })).toBeInTheDocument();
    expect(screen.getByText('DAL 20 @ PHI 24')).toBeInTheDocument();
  });

  it('opens standings from the header and returns via Weeks', async () => {
    const user = userEvent.setup();

    renderApp();
    await screen.findByText('Green Bay Packers (GB)');
    await user.click(screen.getByRole('button', { name: /^standings$/i }));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: /^standings$/i,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^select week$/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/kenny overall record/i)).toHaveTextContent(
      '1-3-0',
    );
    expect(screen.getByLabelText(/eric overall record/i)).toHaveTextContent(
      '0-6-0',
    );

    await user.click(screen.getByRole('button', { name: /^weeks$/i }));

    expect(await screen.findByLabelText(/^select week$/i)).toBeInTheDocument();
    expect(await screen.findByText('Green Bay Packers (GB)')).toBeInTheDocument();
  });

  it('clears stale week data when loading the selected week fails', async () => {
    const user = userEvent.setup();
    const loadWeek = vi
      .fn()
      .mockResolvedValueOnce(currentWeek)
      .mockRejectedValueOnce(new Error('Week unavailable'));

    renderApp(loadWeek);

    await screen.findByText('Green Bay Packers (GB)');
    await user.selectOptions(screen.getByLabelText(/^select week$/i), '2026-1');

    expect(await screen.findByText(/week unavailable/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 2, name: /^week 1$/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Green Bay Packers (GB)')).not.toBeInTheDocument();
  });

  it('clears the local session and starts Cognito logout', async () => {
    const user = userEvent.setup();
    const logout = vi.fn();

    render(
      <App
        auth={{
          ...unauthenticatedAuth,
          isAuthenticated: true,
          accessToken: 'access-token',
          userSub: KENNY_SUB,
          logout,
        }}
        listWeeks={vi.fn().mockResolvedValue(weekSummaries)}
        loadStandings={vi.fn().mockResolvedValue(standings)}
        loadPushVapidKey={vi.fn()}
        savePushSubscription={vi.fn()}
        loadWeek={vi.fn().mockResolvedValue({
          ...currentWeek,
          games: [],
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /sign out/i }));

    expect(logout).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('button', { name: 'Reset my picks' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Build /)).not.toBeInTheDocument();
  });

  it('opens an editable playoff board from Before Wild Card without grading', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'POST' && String(url).includes('/preview/grade')) {
        return new Response(JSON.stringify({ result: { status: 'open' } }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          now: '2026-01-09T18:00:00.000Z',
          usingRealTime: false,
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const loadPlayoffs = vi.fn().mockResolvedValue({
      season: 2025,
      status: 'open',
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
      picks: [],
      opponentsPicked: [],
      standings: [
        {
          playerId: KENNY_SUB,
          points: 0,
          remainingValues: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
        },
      ],
    });

    render(
      <App
        auth={{
          ...unauthenticatedAuth,
          isAuthenticated: true,
          accessToken: 'access-token',
          userSub: KENNY_SUB,
        }}
        listWeeks={vi.fn().mockResolvedValue(weekSummaries)}
        loadPlayoffs={loadPlayoffs}
        loadPushVapidKey={vi.fn()}
        loadStandings={vi.fn().mockResolvedValue(standings)}
        loadWeek={vi.fn().mockResolvedValue(currentWeek)}
        savePushSubscription={vi.fn()}
        stage="preview"
        buildSha="56b9298"
      />,
    );

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Preview time is 2026-01-09T18:00:00.000Z.',
    );
    expect(screen.getByText('Build 56b9298')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Before Wild Card' }));

    expect(await screen.findByRole('button', { name: 'BUF' })).toBeEnabled();
    expect(screen.getByLabelText('Confidence for BUF at JAX')).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preview time is 2026-01-09T18:00:00.000Z.',
    );
    await user.click(screen.getByRole('button', { name: 'Grade now' }));
    await waitFor(() => {
      const calls = fetchMock.mock.calls;
      const gradeAt = calls.findIndex(
        ([url, init]) =>
          String(url).includes('/preview/grade') &&
          (init as RequestInit | undefined)?.method === 'POST',
      );
      expect(gradeAt).toBeGreaterThanOrEqual(0);
      expect(
        calls.slice(gradeAt + 1).some(([url, init]) => {
          const method = (init as RequestInit | undefined)?.method ?? 'GET';
          return String(url).includes('/preview/clock') && method === 'GET';
        }),
      ).toBe(true);
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preview time is 2026-01-09T18:00:00.000Z.',
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('uses real time');
    await user.click(screen.getByRole('button', { name: 'Reset my picks' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/preview/picks/reset',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    expect(loadPlayoffs).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
