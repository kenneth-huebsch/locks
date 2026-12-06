import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CurrentWeekResponse,
  PlayoffResponse,
  StandingsResponse,
  SubmitPlayoffPickRequest,
  WeekSummary,
} from '../shared/types';
import { OverallRecord } from './components/OverallRecord';
import { NotificationPrompt } from './components/NotificationPrompt';
import { PlayoffView } from './components/PlayoffView';
import { PreviewClock } from './components/PreviewClock';
import { PicksBoard } from './components/PicksBoard';
import { WeekView } from './components/WeekView';
import { submitPlayoffPick } from './api';
import { recordsForWeek } from './lib/records';

export interface AppAuth {
  isAuthenticated: boolean;
  isLoading: boolean;
  error?: Error;
  accessToken?: string;
  userSub?: string;
  /** True when localStorage still has a Cognito refresh token. */
  hasRefreshToken?: boolean;
  signinRedirect: () => void | Promise<void>;
  signinSilent?: () => void | Promise<unknown>;
  logout: () => void | Promise<void>;
}

interface AppProps {
  stage?: 'preview';
  buildSha?: string;
  auth: AppAuth;
  listWeeks: (accessToken: string) => Promise<WeekSummary[]>;
  loadWeek: (
    accessToken: string,
    season: number,
    week: number,
    userSub?: string,
  ) => Promise<CurrentWeekResponse>;
  loadStandings: (accessToken: string) => Promise<StandingsResponse>;
  loadPlayoffs?: (accessToken: string) => Promise<PlayoffResponse>;
  loadPushVapidKey: (accessToken: string) => Promise<string>;
  savePushSubscription: (
    accessToken: string,
    subscription: {
      endpoint: string;
      expirationTime?: number | null;
      keys: { p256dh: string; auth: string };
    },
  ) => Promise<void>;
}

const REFRESH_INTERVAL_MS = 30_000;
type AppView = 'week' | 'overall' | 'playoffs';

const PENDING_PLAYOFFS: PlayoffResponse = {
  season: 0,
  status: 'pending',
  now: '2026-01-09T18:00:00.000Z',
  games: [],
  picks: [],
  opponentsPicked: [],
  standings: [],
};

async function defaultLoadPlayoffs(): Promise<PlayoffResponse> {
  return PENDING_PLAYOFFS;
}

function weekKey(season: number, week: number): string {
  return `${season}-${week}`;
}

function weekOptionLabel(summary: WeekSummary): string {
  return summary.isCurrent
    ? `Week ${summary.week} (current)`
    : `Week ${summary.week}`;
}

function weekDataMatchesSelection(
  weekData: CurrentWeekResponse | undefined,
  selectedWeek: WeekSummary | undefined,
): boolean {
  if (!weekData || !selectedWeek) {
    return false;
  }

  return (
    weekData.week.season === selectedWeek.season &&
    weekData.week.week === selectedWeek.week
  );
}

export function App({
  stage,
  buildSha,
  auth,
  listWeeks,
  loadWeek,
  loadStandings,
  loadPlayoffs = defaultLoadPlayoffs,
  loadPushVapidKey,
  savePushSubscription,
}: AppProps) {
  const [weekSummaries, setWeekSummaries] = useState<WeekSummary[]>([]);
  const [selectedWeek, setSelectedWeek] = useState<WeekSummary>();
  const [weekData, setWeekData] = useState<CurrentWeekResponse>();
  const [standings, setStandings] = useState<StandingsResponse>();
  const [playoff, setPlayoff] = useState<PlayoffResponse>();
  const [view, setView] = useState<AppView>('week');
  const [loadError, setLoadError] = useState<string>();
  const refreshRenewAttempted = useRef(false);

  const refreshSelectedWeek = useCallback(async (): Promise<void> => {
    if (!auth.accessToken || !selectedWeek || view !== 'week') {
      return;
    }

    try {
      const response = await loadWeek(
        auth.accessToken,
        selectedWeek.season,
        selectedWeek.week,
        auth.userSub,
      );
      setWeekData(response);
      setLoadError(undefined);
    } catch (error: unknown) {
      setWeekData(undefined);
      setLoadError(
        error instanceof Error ? error.message : 'Unable to load week data',
      );
    }
  }, [auth.accessToken, auth.userSub, loadWeek, selectedWeek, view]);

  useEffect(() => {
    if (auth.isLoading || auth.isAuthenticated) {
      return;
    }

    if (
      auth.hasRefreshToken &&
      auth.signinSilent &&
      !refreshRenewAttempted.current
    ) {
      refreshRenewAttempted.current = true;
      void Promise.resolve(auth.signinSilent()).catch(() => {
        void auth.signinRedirect();
      });
      return;
    }

    void auth.signinRedirect();
  }, [
    auth.hasRefreshToken,
    auth.isAuthenticated,
    auth.isLoading,
    auth.signinRedirect,
    auth.signinSilent,
  ]);

  useEffect(() => {
    if (!auth.isAuthenticated || !auth.accessToken) {
      return;
    }

    let active = true;

    void listWeeks(auth.accessToken)
      .then((summaries) => {
        if (!active) {
          return;
        }

        setWeekSummaries(summaries);
        const current =
          summaries.find((summary) => summary.isCurrent) ?? summaries[0];
        setSelectedWeek(current);
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(
            error instanceof Error
              ? error.message
              : 'Unable to load available weeks',
          );
        }
      });

    return () => {
      active = false;
    };
  }, [auth.accessToken, auth.isAuthenticated, listWeeks]);

  useEffect(() => {
    if (
      !auth.isAuthenticated ||
      !auth.accessToken ||
      !selectedWeek ||
      view !== 'week'
    ) {
      return;
    }

    let active = true;

    void loadWeek(
      auth.accessToken,
      selectedWeek.season,
      selectedWeek.week,
      auth.userSub,
    )
      .then((response) => {
        if (active) {
          setWeekData(response);
          setLoadError(undefined);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setWeekData(undefined);
          setLoadError(
            error instanceof Error ? error.message : 'Unable to load week data',
          );
        }
      });

    function handleFocus() {
      void refreshSelectedWeek();
    }

    window.addEventListener('focus', handleFocus);
    const intervalId = window.setInterval(() => {
      void refreshSelectedWeek();
    }, REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      window.removeEventListener('focus', handleFocus);
      window.clearInterval(intervalId);
    };
  }, [
    auth.accessToken,
    auth.isAuthenticated,
    auth.userSub,
    loadWeek,
    refreshSelectedWeek,
    selectedWeek,
    view,
  ]);

  const refreshPlayoffs = useCallback(async (): Promise<void> => {
    if (!auth.accessToken || view !== 'playoffs') {
      return;
    }

    try {
      const response = await loadPlayoffs(auth.accessToken);
      setPlayoff(response);
      setLoadError(undefined);
    } catch (error: unknown) {
      setPlayoff(undefined);
      setLoadError(
        error instanceof Error ? error.message : 'Unable to load playoffs',
      );
    }
  }, [auth.accessToken, loadPlayoffs, view]);

  useEffect(() => {
    if (!auth.isAuthenticated || !auth.accessToken || view !== 'playoffs') {
      return;
    }

    let active = true;
    void loadPlayoffs(auth.accessToken)
      .then((response) => {
        if (active) {
          setPlayoff(response);
          setLoadError(undefined);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setPlayoff(undefined);
          setLoadError(
            error instanceof Error ? error.message : 'Unable to load playoffs',
          );
        }
      });

    function handleFocus() {
      void refreshPlayoffs();
    }

    window.addEventListener('focus', handleFocus);
    const intervalId = window.setInterval(() => {
      void refreshPlayoffs();
    }, REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      window.removeEventListener('focus', handleFocus);
      window.clearInterval(intervalId);
    };
  }, [
    auth.accessToken,
    auth.isAuthenticated,
    loadPlayoffs,
    refreshPlayoffs,
    view,
  ]);

  const showingCurrentWeek = selectedWeek?.isCurrent ?? false;
  const needsStandings =
    view === 'overall' || view === 'playoffs' || !showingCurrentWeek;
  useEffect(() => {
    if (
      !auth.isAuthenticated ||
      !auth.accessToken ||
      !selectedWeek ||
      !needsStandings
    ) {
      setStandings(undefined);
      return;
    }

    let active = true;
    setStandings(undefined);
    void loadStandings(auth.accessToken)
      .then((response) => {
        if (active) {
          setStandings(response);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(
            error instanceof Error
              ? error.message
              : 'Unable to load standings',
          );
        }
      });

    return () => {
      active = false;
    };
  }, [
    auth.accessToken,
    auth.isAuthenticated,
    loadStandings,
    needsStandings,
    selectedWeek,
  ]);

  const playerRecords = useMemo(() => {
    if (
      !selectedWeek ||
      showingCurrentWeek ||
      !standings ||
      standings.season !== selectedWeek.season
    ) {
      return undefined;
    }

    return recordsForWeek(standings, selectedWeek.week);
  }, [selectedWeek, showingCurrentWeek, standings]);

  if (auth.isLoading) {
    return <StatusPage message="Checking your session…" />;
  }

  if (auth.error) {
    return <StatusPage message={`Sign-in failed: ${auth.error.message}`} />;
  }

  if (!auth.isAuthenticated) {
    return <StatusPage message="Redirecting to sign in…" />;
  }

  const weekDataReady = weekDataMatchesSelection(weekData, selectedWeek);
  const readyWeekData = weekDataReady ? weekData : undefined;
  const currentWeekSummary = weekSummaries.find((summary) => summary.isCurrent);

  function handleLocksClick(): void {
    if (!currentWeekSummary) {
      return;
    }

    setView('week');
    if (
      selectedWeek?.season === currentWeekSummary.season &&
      selectedWeek?.week === currentWeekSummary.week
    ) {
      if (view === 'week') {
        void refreshSelectedWeek();
      }
      return;
    }

    setSelectedWeek(currentWeekSummary);
    setWeekData(undefined);
    setLoadError(undefined);
  }

  function handleWeeksNavClick(): void {
    setView('week');
    setLoadError(undefined);
    if (!selectedWeek && currentWeekSummary) {
      setSelectedWeek(currentWeekSummary);
      setWeekData(undefined);
    }
  }

  function handleStandingsNavClick(): void {
    setView('overall');
    setLoadError(undefined);
  }

  function handlePlayoffsNavClick(): void {
    setView('playoffs');
    setLoadError(undefined);
  }

  async function handlePlayoffSubmit(
    input: SubmitPlayoffPickRequest,
  ): Promise<void> {
    if (!auth.accessToken) {
      return;
    }
    await submitPlayoffPick(auth.accessToken, input);
    await refreshPlayoffs();
  }

  function handleWeekSelectChange(value: string): void {
    const [season, week] = value.split('-').map(Number);
    const summary = weekSummaries.find(
      (item) => item.season === season && item.week === week,
    );
    if (summary) {
      setSelectedWeek(summary);
      setWeekData(undefined);
      setLoadError(undefined);
    }
  }

  const navLinkClass = (active: boolean): string =>
    `shrink-0 whitespace-nowrap text-xs font-semibold sm:text-sm ${
      active
        ? 'rounded bg-white px-2 py-1 text-blue-950 sm:px-3 sm:py-1.5'
        : 'underline underline-offset-4'
    }`;

  return (
    <main className="min-h-screen bg-slate-50">
      <header className="bg-blue-950 pt-safe text-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-4 py-3 md:gap-4 md:px-6 md:py-5">
          <button
            className="shrink-0 text-xl font-black tracking-tight md:text-2xl"
            onClick={handleLocksClick}
            type="button"
          >
            Locks
          </button>
          <div className="flex shrink-0 items-center gap-2 md:gap-4">
            <button
              className={navLinkClass(view === 'week')}
              onClick={handleWeeksNavClick}
              type="button"
            >
              Weeks
            </button>
            <button
              className={navLinkClass(view === 'playoffs')}
              onClick={handlePlayoffsNavClick}
              type="button"
            >
              Playoffs
            </button>
            <button
              className={navLinkClass(view === 'overall')}
              onClick={handleStandingsNavClick}
              type="button"
            >
              Standings
            </button>
            <button
              className="shrink-0 whitespace-nowrap text-xs font-semibold underline underline-offset-4 sm:text-sm"
              onClick={() => void auth.logout()}
              type="button"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <section className="mx-auto max-w-4xl px-6 py-10">
        {loadError ? (
          <p className="mb-8 border-l-4 border-red-700 bg-red-50 p-4 text-red-900">
            {loadError}
          </p>
        ) : null}

        {stage === 'preview' && auth.accessToken ? (
          <PreviewClock
            accessToken={auth.accessToken}
            buildSha={buildSha}
            onChanged={async () => {
              setView('playoffs');
              setLoadError(undefined);
              try {
                setPlayoff(await loadPlayoffs(auth.accessToken!));
              } catch (error: unknown) {
                setPlayoff(undefined);
                setLoadError(
                  error instanceof Error
                    ? error.message
                    : 'Unable to load playoffs',
                );
              }
            }}
          />
        ) : null}

        {auth.accessToken ? (
          <div className="mb-6">
            <NotificationPrompt
              accessToken={auth.accessToken}
              loadVapidKey={loadPushVapidKey}
              saveSubscription={savePushSubscription}
            />
          </div>
        ) : null}

        {view === 'playoffs' ? (
          playoff ? (
            <PlayoffView
              onSubmit={handlePlayoffSubmit}
              playoff={playoff}
              preview={stage === 'preview'}
              seasonWinners={
                standings?.regularSeasonComplete ? standings.seasonWinners : []
              }
              userSub={auth.userSub ?? ''}
            />
          ) : (
            <p className="text-slate-600">Loading playoffs…</p>
          )
        ) : view === 'overall' ? (
          standings ? (
            <OverallRecord standings={standings} />
          ) : (
            <p className="text-slate-600">Loading standings…</p>
          )
        ) : (
          <div className="space-y-6">
            {weekSummaries.length > 0 ? (
              <div className="flex items-center">
                <label className="sr-only" htmlFor="weeks-select">
                  Select week
                </label>
                <select
                  aria-label="Select week"
                  className="max-w-[9.5rem] truncate rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-blue-950 sm:max-w-none sm:px-3 sm:py-1.5 sm:text-sm"
                  id="weeks-select"
                  onChange={(event) => handleWeekSelectChange(event.target.value)}
                  value={
                    selectedWeek
                      ? weekKey(selectedWeek.season, selectedWeek.week)
                      : ''
                  }
                >
                  {weekSummaries.map((summary) => (
                    <option
                      key={weekKey(summary.season, summary.week)}
                      value={weekKey(summary.season, summary.week)}
                    >
                      {weekOptionLabel(summary)}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {!readyWeekData || !selectedWeek ? (
              <p className="text-slate-600">Loading this week’s games…</p>
            ) : showingCurrentWeek && auth.userSub ? (
              <WeekView
                accessToken={auth.accessToken ?? ''}
                currentWeek={readyWeekData}
                onRefresh={refreshSelectedWeek}
                userSub={auth.userSub}
              />
            ) : !showingCurrentWeek && auth.userSub ? (
              <PicksBoard
                games={readyWeekData.games}
                picks={readyWeekData.picks ?? []}
                playerRecords={playerRecords}
                userSub={auth.userSub}
                weekNumber={selectedWeek.week}
              />
            ) : (
              <p className="text-slate-600">Loading player session…</p>
            )}
          </div>
        )}
      </section>
    </main>
  );
}

function StatusPage({ message }: { message: string }) {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-6">
      <p className="text-slate-700">{message}</p>
    </main>
  );
}
