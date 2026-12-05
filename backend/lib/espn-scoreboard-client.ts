import { getTeamByName } from '../../shared/teams.js';
import type { PostseasonEventInput } from '../../shared/playoffs.js';

const ESPN_SCOREBOARD_URL =
  'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';

const POSTSEASON_WEEKS = [1, 2, 3, 4, 5] as const;

export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface HttpClient {
  get(url: string): Promise<HttpResponse>;
}

export interface EspnFinalScore {
  awayTeam: string;
  homeTeam: string;
  awayScore: number;
  homeScore: number;
}

export interface EspnScoreboardClient {
  fetchFinalScores(date: string): Promise<EspnFinalScore[]>;
}

export interface EspnScoreboardClientConfig {
  httpClient: HttpClient;
}

export class EspnScoreboardResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EspnScoreboardResponseError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCompleted(status: unknown): boolean {
  if (!isRecord(status) || !isRecord(status.type)) {
    return false;
  }
  return status.type.completed === true;
}

function parseScore(value: unknown): number | null {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    (typeof value === 'string' && value.trim().length === 0)
  ) {
    return null;
  }
  const score = Number(value);
  return Number.isFinite(score) ? score : null;
}

function parseCompetitor(
  value: unknown,
): { homeAway: string; team: string; score: number } | null {
  if (
    !isRecord(value) ||
    typeof value.homeAway !== 'string' ||
    !isRecord(value.team) ||
    typeof value.team.displayName !== 'string'
  ) {
    return null;
  }
  const score = parseScore(value.score);
  if (score === null) {
    return null;
  }
  return {
    homeAway: value.homeAway,
    team: value.team.displayName,
    score,
  };
}

function parseFinalScore(event: unknown): EspnFinalScore | null {
  if (!isRecord(event) || !Array.isArray(event.competitions)) {
    return null;
  }
  const competition = event.competitions.find(isRecord);
  if (
    !competition ||
    (!isCompleted(competition.status) && !isCompleted(event.status)) ||
    !Array.isArray(competition.competitors)
  ) {
    return null;
  }

  const competitors = competition.competitors
    .map(parseCompetitor)
    .filter((value) => value !== null);
  const away = competitors.find((competitor) => competitor.homeAway === 'away');
  const home = competitors.find((competitor) => competitor.homeAway === 'home');
  if (!away || !home) {
    return null;
  }

  return {
    awayTeam: away.team,
    homeTeam: home.team,
    awayScore: away.score,
    homeScore: home.score,
  };
}

export function createEspnScoreboardClient(
  config: EspnScoreboardClientConfig,
): EspnScoreboardClient {
  return {
    async fetchFinalScores(date) {
      const url = new URL(ESPN_SCOREBOARD_URL);
      url.searchParams.set('dates', date);
      const response = await config.httpClient.get(url.toString());
      if (!response.ok) {
        throw new EspnScoreboardResponseError(
          `ESPN scoreboard request failed with status ${response.status}`,
        );
      }

      const payload = await response.json();
      if (!isRecord(payload) || !Array.isArray(payload.events)) {
        throw new EspnScoreboardResponseError(
          'ESPN scoreboard response does not contain an events array',
        );
      }

      return payload.events
        .map(parseFinalScore)
        .filter((score) => score !== null);
    },
  };
}

export function parsePostseasonScoreboard(
  season: number,
  week: number,
  payload: unknown,
): PostseasonEventInput[] {
  if (!isRecord(payload) || !Array.isArray(payload.events)) {
    throw new EspnScoreboardResponseError(
      'ESPN scoreboard response does not contain an events array',
    );
  }

  return payload.events.flatMap((event) => {
    const parsed = parsePostseasonEvent(season, week, event);
    return parsed ? [parsed] : [];
  });
}

export async function fetchPostseasonEvents(
  httpClient: HttpClient,
  season: number,
): Promise<PostseasonEventInput[]> {
  const weeks = await Promise.all(
    POSTSEASON_WEEKS.map(async (week) => {
      const url = new URL(ESPN_SCOREBOARD_URL);
      url.searchParams.set('dates', String(season));
      url.searchParams.set('seasontype', '3');
      url.searchParams.set('week', String(week));
      const response = await httpClient.get(url.toString());
      if (!response.ok) {
        throw new EspnScoreboardResponseError(
          `ESPN scoreboard request failed with status ${response.status}`,
        );
      }
      return parsePostseasonScoreboard(season, week, await response.json());
    }),
  );
  return weeks.flat();
}

function parsePostseasonEvent(
  season: number,
  week: number,
  event: unknown,
): PostseasonEventInput | null {
  if (!isRecord(event) || !Array.isArray(event.competitions)) {
    return null;
  }
  if (!isRequestedPostseason(event.season, season)) {
    return null;
  }
  const id =
    typeof event.id === 'string' || typeof event.id === 'number'
      ? String(event.id)
      : null;
  const competition = event.competitions.find(isRecord);
  if (!id || !competition || !Array.isArray(competition.competitors)) {
    return null;
  }

  const competitors = competition.competitors
    .map(parseNamedCompetitor)
    .filter((value) => value !== null);
  const away = competitors.find((competitor) => competitor.homeAway === 'away');
  const home = competitors.find((competitor) => competitor.homeAway === 'home');
  const awayTeam = away ? getTeamByName(away.team) : undefined;
  const homeTeam = home ? getTeamByName(home.team) : undefined;
  if (!away || !home || !awayTeam || !homeTeam) {
    return null;
  }

  const rawCommenceTime =
    typeof competition.date === 'string'
      ? competition.date
      : typeof event.date === 'string'
        ? event.date
        : null;
  const commenceMs = rawCommenceTime ? Date.parse(rawCommenceTime) : Number.NaN;
  if (!rawCommenceTime || !Number.isFinite(commenceMs)) {
    return null;
  }
  // Dynamo kickoff checks compare ISO strings. Normalize so `...Z` and
  // `....000Z` order the same way as Date.parse.
  const commenceTime = new Date(commenceMs).toISOString();

  const status = postseasonStatus(competition.status ?? event.status);
  const awayScore = status === 'final' ? away.score : null;
  const homeScore = status === 'final' ? home.score : null;
  if (status === 'final' && (awayScore === null || homeScore === null)) {
    return null;
  }

  return {
    id,
    week,
    headline: competitionHeadline(competition.notes),
    awayTeam: awayTeam.fullName,
    homeTeam: homeTeam.fullName,
    awayAbbr: awayTeam.abbreviation,
    homeAbbr: homeTeam.abbreviation,
    commenceTime,
    awayScore,
    homeScore,
    status,
  };
}

function isRequestedPostseason(season: unknown, year: number): boolean {
  return (
    isRecord(season) &&
    season.year === year &&
    season.type === 3
  );
}

function competitionHeadline(notes: unknown): string {
  if (!Array.isArray(notes)) {
    return '';
  }
  const note = notes.find(
    (entry) => isRecord(entry) && typeof entry.headline === 'string',
  );
  return isRecord(note) && typeof note.headline === 'string' ? note.headline : '';
}

function postseasonStatus(
  status: unknown,
): PostseasonEventInput['status'] {
  if (!isRecord(status) || !isRecord(status.type)) {
    return 'scheduled';
  }
  // `state: post` also covers postponed and cancelled games. Only a
  // completed final has a score we can grade.
  if (status.type.completed === true) {
    return 'final';
  }
  if (status.type.state === 'in') {
    return 'in_progress';
  }
  return 'scheduled';
}

function parseNamedCompetitor(
  value: unknown,
): { homeAway: string; team: string; score: number | null } | null {
  if (
    !isRecord(value) ||
    typeof value.homeAway !== 'string' ||
    !isRecord(value.team) ||
    typeof value.team.displayName !== 'string'
  ) {
    return null;
  }
  return {
    homeAway: value.homeAway,
    team: value.team.displayName,
    score: parseScore(value.score),
  };
}
