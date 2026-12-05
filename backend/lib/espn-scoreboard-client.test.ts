import {
  EspnScoreboardResponseError,
  createEspnScoreboardClient,
  parsePostseasonScoreboard,
  type HttpClient,
  type HttpResponse,
} from './espn-scoreboard-client.js';

function mockResponse(
  overrides: Partial<HttpResponse> & { jsonPayload?: unknown },
): HttpResponse {
  return {
    ok: overrides.ok ?? true,
    status: overrides.status ?? 200,
    json: async () => overrides.jsonPayload,
  };
}

describe('espn-scoreboard-client', () => {
  it('fetches one date and parses completed NFL games by homeAway', async () => {
    const httpClient: HttpClient = {
      get: vi.fn().mockResolvedValue(
        mockResponse({
          jsonPayload: {
            events: [
              {
                status: { type: { completed: true } },
                competitions: [
                  {
                    competitors: [
                      {
                        homeAway: 'home',
                        score: '24',
                        team: { displayName: 'Philadelphia Eagles' },
                      },
                      {
                        homeAway: 'away',
                        score: '17',
                        team: { displayName: 'Dallas Cowboys' },
                      },
                    ],
                  },
                ],
              },
              {
                status: { type: { completed: false } },
                competitions: [
                  {
                    competitors: [
                      {
                        homeAway: 'home',
                        score: '10',
                        team: { displayName: 'Chicago Bears' },
                      },
                      {
                        homeAway: 'away',
                        score: '7',
                        team: { displayName: 'Miami Dolphins' },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        }),
      ),
    };
    const client = createEspnScoreboardClient({ httpClient });

    await expect(client.fetchFinalScores('20260810')).resolves.toEqual([
      {
        awayTeam: 'Dallas Cowboys',
        homeTeam: 'Philadelphia Eagles',
        awayScore: 17,
        homeScore: 24,
      },
    ]);
    expect(httpClient.get).toHaveBeenCalledWith(
      'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=20260810',
    );
  });

  it('skips completed events without both teams and numeric scores', async () => {
    const httpClient: HttpClient = {
      get: vi.fn().mockResolvedValue(
        mockResponse({
          jsonPayload: {
            events: [
              {
                status: { type: { completed: true } },
                competitions: [
                  {
                    competitors: [
                      {
                        homeAway: 'home',
                        score: 'not-final',
                        team: { displayName: 'Philadelphia Eagles' },
                      },
                      {
                        homeAway: 'away',
                        score: '17',
                        team: { displayName: 'Dallas Cowboys' },
                      },
                    ],
                  },
                ],
              },
              {
                status: { type: { completed: true } },
                competitions: [{ competitors: [] }],
              },
            ],
          },
        }),
      ),
    };
    const client = createEspnScoreboardClient({ httpClient });

    await expect(client.fetchFinalScores('20260810')).resolves.toEqual([]);
  });

  it('throws on a non-OK response so Scheduler can retry', async () => {
    const httpClient: HttpClient = {
      get: vi.fn().mockResolvedValue(
        mockResponse({
          ok: false,
          status: 503,
          jsonPayload: {},
        }),
      ),
    };
    const client = createEspnScoreboardClient({ httpClient });

    await expect(client.fetchFinalScores('20260810')).rejects.toThrow(
      'ESPN scoreboard request failed with status 503',
    );
  });

  it('rejects malformed scoreboard payloads', async () => {
    const httpClient: HttpClient = {
      get: vi.fn().mockResolvedValue(
        mockResponse({ jsonPayload: { events: 'invalid' } }),
      ),
    };
    const client = createEspnScoreboardClient({ httpClient });

    await expect(client.fetchFinalScores('20260810')).rejects.toBeInstanceOf(
      EspnScoreboardResponseError,
    );
  });
});

describe('parsePostseasonScoreboard', () => {
  it('keeps real postseason matchups and skips TBD and other seasons', () => {
    const events = parsePostseasonScoreboard(2026, 1, {
      events: [
        {
          id: 401,
          date: '2027-01-16T21:30:00Z',
          season: { year: 2026, type: 3 },
          competitions: [
            {
              date: '2027-01-16T21:30:00Z',
              notes: [{ headline: 'AFC Wild Card Playoffs' }],
              status: { type: { state: 'pre', completed: false } },
              competitors: [
                {
                  homeAway: 'away',
                  score: '0',
                  team: { displayName: 'Buffalo Bills' },
                },
                {
                  homeAway: 'home',
                  score: '0',
                  team: { displayName: 'Jacksonville Jaguars' },
                },
              ],
            },
          ],
        },
        {
          id: 'tbd',
          date: '2027-01-16T18:00:00.000Z',
          season: { year: 2026, type: 3 },
          competitions: [
            {
              notes: [{ headline: 'Wild Card Playoffs' }],
              competitors: [
                { homeAway: 'away', team: { displayName: 'TBD' } },
                { homeAway: 'home', team: { displayName: 'TBD' } },
              ],
            },
          ],
        },
        {
          id: 'other-year',
          season: { year: 2025, type: 3 },
          competitions: [
            {
              competitors: [
                { homeAway: 'away', team: { displayName: 'Buffalo Bills' } },
                { homeAway: 'home', team: { displayName: 'Houston Texans' } },
              ],
            },
          ],
        },
      ],
    });

    expect(events).toEqual([
      expect.objectContaining({
        id: '401',
        week: 1,
        headline: 'AFC Wild Card Playoffs',
        awayTeam: 'Buffalo Bills',
        homeTeam: 'Jacksonville Jaguars',
        awayAbbr: 'BUF',
        homeAbbr: 'JAX',
        commenceTime: '2027-01-16T21:30:00.000Z',
        status: 'scheduled',
        awayScore: null,
        homeScore: null,
      }),
    ]);
  });

  it('does not treat a postponed game as final', () => {
    const events = parsePostseasonScoreboard(2025, 1, {
      events: [
        {
          id: 'postponed',
          season: { year: 2025, type: 3 },
          competitions: [
            {
              date: '2026-01-11T18:00:00Z',
              notes: [{ headline: 'AFC Wild Card Playoffs' }],
              status: {
                type: {
                  completed: false,
                  state: 'post',
                  name: 'STATUS_POSTPONED',
                },
              },
              competitors: [
                {
                  homeAway: 'away',
                  score: '0',
                  team: { displayName: 'Buffalo Bills' },
                },
                {
                  homeAway: 'home',
                  score: '0',
                  team: { displayName: 'Jacksonville Jaguars' },
                },
              ],
            },
          ],
        },
      ],
    });

    expect(events).toEqual([
      expect.objectContaining({
        id: 'postponed',
        status: 'scheduled',
        awayScore: null,
        homeScore: null,
      }),
    ]);
  });
});
