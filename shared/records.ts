import { parseSeasonWeekToken, seasonWeekToken } from './dynamo.js';
import type {
  Pick,
  PlayerStandings,
  SeasonWinner,
  StandingsResponse,
  WinLossTie,
} from './types.js';

export const REGULAR_SEASON_WEEK_COUNT = 18;

const EMPTY_PLAYOFF_FIELDS = {
  regularSeasonComplete: false,
  seasonWinners: [] as SeasonWinner[],
  playoffStatus: 'pending' as const,
  playoffLeaders: [] as StandingsResponse['playoffLeaders'],
};

export function computePlayerRecord(picks: Pick[]): WinLossTie {
  const record: WinLossTie = { wins: 0, losses: 0, pushes: 0 };

  for (const pick of picks) {
    switch (pick.result) {
      case 'win':
        record.wins += 1;
        break;
      case 'loss':
        record.losses += 1;
        break;
      case 'push':
        record.pushes += 1;
        break;
      case 'pending':
        break;
    }
  }

  return record;
}

export function formatPlayerRecord(record: WinLossTie): string {
  return `${record.wins}-${record.losses}-${record.pushes}`;
}

export function recordsThroughWeek(
  standings: StandingsResponse,
  throughWeek: number,
): Record<string, string> {
  const records: Record<string, string> = {};

  for (const player of standings.players) {
    const record = player.weeks
      .filter((week) => week.week <= throughWeek)
      .reduce<WinLossTie>(
        (total, week) => ({
          wins: total.wins + week.record.wins,
          losses: total.losses + week.record.losses,
          pushes: total.pushes + week.record.pushes,
        }),
        { wins: 0, losses: 0, pushes: 0 },
      );
    records[player.playerId] = formatPlayerRecord(record);
  }

  return records;
}

export function recordsForWeek(
  standings: StandingsResponse,
  weekNumber: number,
): Record<string, string> {
  const records: Record<string, string> = {};

  for (const player of standings.players) {
    const week = player.weeks.find((entry) => entry.week === weekNumber);
    if (week) {
      records[player.playerId] = formatPlayerRecord(week.record);
    }
  }

  return records;
}

export function computePlayerRecordsById(picks: Pick[]): Record<string, string> {
  const picksByPlayer = new Map<string, Pick[]>();

  for (const pick of picks) {
    const playerPicks = picksByPlayer.get(pick.playerId) ?? [];
    playerPicks.push(pick);
    picksByPlayer.set(pick.playerId, playerPicks);
  }

  const records: Record<string, string> = {};
  for (const [playerId, playerPicks] of picksByPlayer) {
    records[playerId] = formatPlayerRecord(computePlayerRecord(playerPicks));
  }

  return records;
}

export function isRegularSeasonComplete(
  currentWeek: number,
  currentWeekGames: readonly { status: string }[],
): boolean {
  return (
    currentWeek === REGULAR_SEASON_WEEK_COUNT &&
    currentWeekGames.length > 0 &&
    currentWeekGames.every((game) => game.status === 'final')
  );
}

/**
 * Best regular-season record: more wins, then fewer losses.
 * Equal wins and losses are co-leaders. Pushes do not break that tie.
 */
export function crownSeasonWinners(
  players: readonly { playerId: string; season: WinLossTie }[],
): SeasonWinner[] {
  const first = players[0];
  if (!first) {
    return [];
  }

  let best = first.season;
  for (const player of players) {
    if (isBetterRegularSeasonRecord(player.season, best)) {
      best = player.season;
    }
  }

  return players
    .filter((player) => recordsAreTied(player.season, best))
    .map((player) => ({
      playerId: player.playerId,
      record: player.season,
    }));
}

function isBetterRegularSeasonRecord(
  candidate: WinLossTie,
  incumbent: WinLossTie,
): boolean {
  if (candidate.wins !== incumbent.wins) {
    return candidate.wins > incumbent.wins;
  }
  return candidate.losses < incumbent.losses;
}

function recordsAreTied(left: WinLossTie, right: WinLossTie): boolean {
  return left.wins === right.wins && left.losses === right.losses;
}

export function computeStandingsFromPicks(
  picks: Pick[],
  season: number,
  currentWeek: number,
  rosterPlayerIds?: readonly string[],
  options?: { applyMissedPicksToCurrentWeek?: boolean },
): StandingsResponse {
  const picksByPlayer = new Map<string, Pick[]>();
  for (const pick of picks) {
    const playerPicks = picksByPlayer.get(pick.playerId) ?? [];
    playerPicks.push(pick);
    picksByPlayer.set(pick.playerId, playerPicks);
  }

  const playerIds = rosterPlayerIds
    ? [...rosterPlayerIds]
    : [...picksByPlayer.keys()].sort();
  const players: PlayerStandings[] = playerIds.map((playerId) => {
    const playerPicks = picksByPlayer.get(playerId) ?? [];
    const picksByWeek = new Map<string, Pick[]>();
    for (const pick of playerPicks) {
      const weekPicks = picksByWeek.get(pick.seasonWeek) ?? [];
      weekPicks.push(pick);
      picksByWeek.set(pick.seasonWeek, weekPicks);
    }

    const weeks = Array.from({ length: currentWeek }, (_, index) => {
      const week = index + 1;
      const token = seasonWeekToken(season, week);
      const { season: weekSeason, week: weekNumber } = parseSeasonWeekToken(token);
      const weekPicks = picksByWeek.get(token) ?? [];
      const chargeMissedWeek =
        (week < currentWeek || options?.applyMissedPicksToCurrentWeek === true) &&
        weekPicks.length === 0;
      const record = chargeMissedWeek
        ? { wins: 0, losses: 3, pushes: 0 }
        : computePlayerRecord(weekPicks);
      return {
        season: weekSeason,
        week: weekNumber,
        seasonWeek: token,
        isCurrent: week === currentWeek,
        record,
      };
    });

    const seasonRecord = weeks.reduce<WinLossTie>(
      (total, week) => ({
        wins: total.wins + week.record.wins,
        losses: total.losses + week.record.losses,
        pushes: total.pushes + week.record.pushes,
      }),
      { wins: 0, losses: 0, pushes: 0 },
    );

    return {
      playerId,
      season: seasonRecord,
      weeks,
      survivorStatus: null,
    };
  });

  return {
    season,
    currentWeek,
    players,
    ...EMPTY_PLAYOFF_FIELDS,
  };
}
