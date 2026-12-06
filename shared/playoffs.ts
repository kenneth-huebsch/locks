import { gradeStraightUp } from './grading.js';
import type {
  ErrorCode,
  PlayoffGame,
  PlayoffOpponentPick,
  PlayoffPick,
  PlayoffPoolStatus,
  PlayoffRound,
  PlayoffStanding,
} from './types.js';

export const PLAYOFF_GAME_COUNT = 13;
export const PLAYOFF_VALUE_MIN = 1;
export const PLAYOFF_VALUE_MAX = 13;

export const PLAYOFF_ROUNDS = [
  'wild_card',
  'divisional',
  'conference',
  'super_bowl',
] as const satisfies readonly PlayoffRound[];

export const PLAYOFF_ROUND_LABELS: Record<PlayoffRound, string> = {
  wild_card: 'Wild Card',
  divisional: 'Divisional',
  conference: 'Conference Championships',
  super_bowl: 'Super Bowl',
};

export const EXPECTED_GAMES_BY_ROUND: Record<PlayoffRound, number> = {
  wild_card: 6,
  divisional: 4,
  conference: 2,
  super_bowl: 1,
};

export const PLAYOFF_CONFIDENCE_VALUES: readonly number[] = Array.from(
  { length: PLAYOFF_VALUE_MAX },
  (_, index) => index + 1,
);

export interface PostseasonEventInput {
  id: string;
  week: number;
  headline: string;
  awayTeam: string;
  homeTeam: string;
  awayAbbr: string;
  homeAbbr: string;
  commenceTime: string;
  awayScore: number | null;
  homeScore: number | null;
  status: PlayoffGame['status'];
}

export interface PlannedBurn {
  gameId: string;
  confidence: number;
}

export function isPlayoffValue(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= PLAYOFF_VALUE_MIN &&
    value <= PLAYOFF_VALUE_MAX
  );
}

/**
 * ESPN's postseason week index is not stable: the Super Bowl is week 5 when
 * the Pro Bowl sits in week 4, and week 4 when the Pro Bowl is absent.
 * Competition-note headlines are the reliable round label.
 */
export function roundForPostseasonEvent(
  week: number,
  headline: string,
): PlayoffRound | null {
  const label = headline.toLowerCase();
  if (label.includes('pro bowl')) {
    return null;
  }
  if (label.includes('super bowl')) {
    return 'super_bowl';
  }
  if (label.includes('wild card')) {
    return 'wild_card';
  }
  if (label.includes('divisional')) {
    return 'divisional';
  }
  if (label.includes('championship')) {
    return 'conference';
  }

  switch (week) {
    case 1:
      return 'wild_card';
    case 2:
      return 'divisional';
    case 3:
      return 'conference';
    case 4:
    case 5:
      return 'super_bowl';
    default:
      return null;
  }
}

export function playoffGamesFromEvents(
  events: readonly PostseasonEventInput[],
): PlayoffGame[] {
  const byId = new Map<string, PlayoffGame>();
  for (const event of events) {
    const round = roundForPostseasonEvent(event.week, event.headline);
    if (!round || byId.has(event.id)) {
      continue;
    }
    byId.set(event.id, {
      id: event.id,
      round,
      awayTeam: event.awayTeam,
      homeTeam: event.homeTeam,
      awayAbbr: event.awayAbbr,
      homeAbbr: event.homeAbbr,
      commenceTime: event.commenceTime,
      awayScore: event.awayScore,
      homeScore: event.homeScore,
      status: event.status,
    });
  }

  const selected: PlayoffGame[] = [];
  for (const round of PLAYOFF_ROUNDS) {
    const inRound = [...byId.values()]
      .filter((game) => game.round === round)
      .sort(compareGames);
    selected.push(...inRound.slice(0, EXPECTED_GAMES_BY_ROUND[round]));
  }
  return selected.sort(compareGames);
}

function compareGames(
  left: { id: string; commenceTime: string },
  right: { id: string; commenceTime: string },
): number {
  const byTime = Date.parse(left.commenceTime) - Date.parse(right.commenceTime);
  if (byTime !== 0) {
    return byTime;
  }
  if (left.id < right.id) {
    return -1;
  }
  if (left.id > right.id) {
    return 1;
  }
  return 0;
}

/**
 * A round is complete when every scheduled game in it is final and the clock
 * is at least four hours past each kickoff. The next round stays hidden until
 * that is true. A short slate does not count: Wild Card needs 6 games,
 * Divisional 4, Conference 2, and the Super Bowl 1.
 */
export function isPlayoffRoundComplete(
  games: readonly Pick<PlayoffGame, 'round' | 'status' | 'commenceTime'>[],
  round: PlayoffRound,
  now: Date,
): boolean {
  const inRound = games.filter((game) => game.round === round);
  if (inRound.length < EXPECTED_GAMES_BY_ROUND[round]) {
    return false;
  }
  return inRound.every(
    (game) =>
      game.status === 'final' && isPlayoffResultAvailable(game.commenceTime, now),
  );
}

/**
 * Rounds the clock has unlocked, newest first. Wild Card is always first in
 * line. Each later round appears only after the previous one is complete.
 */
export function visiblePlayoffRounds(
  games: readonly Pick<PlayoffGame, 'round' | 'status' | 'commenceTime'>[],
  now: Date,
): PlayoffRound[] {
  const visible: PlayoffRound[] = [];
  for (const round of PLAYOFF_ROUNDS) {
    visible.push(round);
    if (!isPlayoffRoundComplete(games, round, now)) {
      break;
    }
  }
  return visible.reverse();
}

export function isPlayoffRoundVisible(
  games: readonly Pick<PlayoffGame, 'round' | 'status' | 'commenceTime'>[],
  round: PlayoffRound,
  now: Date,
): boolean {
  return visiblePlayoffRounds(games, now).includes(round);
}

export function gamesInVisibleRounds<
  T extends Pick<PlayoffGame, 'round' | 'status' | 'commenceTime'>,
>(games: readonly T[], now: Date): T[] {
  const visible = new Set(visiblePlayoffRounds(games, now));
  return games.filter((game) => visible.has(game.round));
}

/** A televised NFL game is treated as over four hours after kickoff. */
export const PLAYOFF_EXPECTED_DURATION_MS = 4 * 60 * 60 * 1000;

/** ESPN may already know the score. Preview grading waits until this time. */
export function isPlayoffResultAvailable(
  commenceTime: string,
  now: Date,
): boolean {
  const kickoff = Date.parse(commenceTime);
  if (!Number.isFinite(kickoff)) {
    return false;
  }
  return kickoff + PLAYOFF_EXPECTED_DURATION_MS <= now.getTime();
}

export function isPlayoffGameLocked(
  game: Pick<PlayoffGame, 'commenceTime' | 'status'>,
  now: Date,
): boolean {
  // Kickoff time is the lock. A preview clock can sit before a game ESPN
  // has already finished, and that game must stay editable until the clock
  // reaches its kickoff.
  const kickoff = Date.parse(game.commenceTime);
  return Number.isFinite(kickoff) && kickoff <= now.getTime();
}

export function confidenceTaken(
  picks: readonly Pick<PlayoffPick, 'gameId' | 'confidence'>[],
  gameId: string,
  confidence: number,
): boolean {
  return picks.some(
    (pick) =>
      pick.gameId !== gameId &&
      pick.confidence === confidence &&
      isPlayoffValue(pick.confidence),
  );
}

export function remainingConfidenceValues(
  picks: readonly Pick<PlayoffPick, 'confidence'>[],
): number[] {
  const used = new Set(
    picks.map((pick) => pick.confidence).filter(isPlayoffValue),
  );
  return PLAYOFF_CONFIDENCE_VALUES.filter((value) => !used.has(value));
}

/** Values the player may assign to this game, including the one already on it. */
export function confidenceChoices(
  picks: readonly Pick<PlayoffPick, 'gameId' | 'confidence'>[],
  gameId: string,
): number[] {
  const usedElsewhere = new Set(
    picks
      .filter((pick) => pick.gameId !== gameId)
      .map((pick) => pick.confidence)
      .filter(isPlayoffValue),
  );
  return PLAYOFF_CONFIDENCE_VALUES.filter((value) => !usedElsewhere.has(value));
}

/**
 * Reject a create or edit. A pick that already exists may change team and
 * value until the game locks. Uniqueness is across the whole postseason.
 */
export function validatePlayoffSubmission(input: {
  status: PlayoffPoolStatus;
  game: PlayoffGame | undefined;
  /** Full stored slate. A round that is not visible yet cannot be picked. */
  slate?: readonly PlayoffGame[];
  existingPicks: readonly PlayoffPick[];
  gameId: string;
  pickedTeam: string;
  confidence: number;
  now: Date;
}): ErrorCode | null {
  if (input.status !== 'open') {
    return 'PLAYOFFS_NOT_OPEN';
  }
  if (!isPlayoffValue(input.confidence)) {
    return 'INVALID_CONFIDENCE';
  }
  if (!input.game || input.game.id !== input.gameId) {
    return 'GAME_NOT_FOUND';
  }
  if (
    input.slate &&
    !isPlayoffRoundVisible(input.slate, input.game.round, input.now)
  ) {
    return 'GAME_NOT_FOUND';
  }
  if (isPlayoffGameLocked(input.game, input.now)) {
    return 'GAME_STARTED';
  }
  if (
    input.pickedTeam !== input.game.awayTeam &&
    input.pickedTeam !== input.game.homeTeam
  ) {
    return 'INVALID_TEAM';
  }

  const existing = input.existingPicks.find((pick) => pick.gameId === input.gameId);
  if (existing?.burned || (existing && existing.result !== 'pending')) {
    return 'GAME_STARTED';
  }
  if (confidenceTaken(input.existingPicks, input.gameId, input.confidence)) {
    return 'CONFIDENCE_TAKEN';
  }
  return null;
}

/**
 * Missed games, in kickoff order, each consume the lowest value that is
 * still unused after earlier misses and real picks.
 */
export function planMissedBurns(
  games: readonly Pick<PlayoffGame, 'id' | 'round' | 'commenceTime' | 'status'>[],
  picks: readonly Pick<PlayoffPick, 'gameId' | 'confidence'>[],
  now: Date,
): PlannedBurn[] {
  const nowMs = now.getTime();
  const visibleIds = new Set(
    gamesInVisibleRounds(games, now).map((game) => game.id),
  );
  const ordered = [...games]
    .filter((game) => Number.isFinite(Date.parse(game.commenceTime)))
    .sort(compareGames);
  const countedPicks = picks.filter((pick) => visibleIds.has(pick.gameId));
  const pickedGames = new Set(countedPicks.map((pick) => pick.gameId));
  const used = new Set(
    countedPicks.map((pick) => pick.confidence).filter(isPlayoffValue),
  );
  const burns: PlannedBurn[] = [];

  for (const game of ordered) {
    const kickoff = Date.parse(game.commenceTime);
    if (kickoff > nowMs) {
      break;
    }
    if (!visibleIds.has(game.id)) {
      continue;
    }
    if (pickedGames.has(game.id)) {
      continue;
    }
    const lowest = PLAYOFF_CONFIDENCE_VALUES.find((value) => !used.has(value));
    if (lowest === undefined) {
      continue;
    }
    used.add(lowest);
    burns.push({ gameId: game.id, confidence: lowest });
  }

  return burns;
}

export function missedBurnPick(
  playerId: string,
  burn: PlannedBurn,
  nowIso: string,
): PlayoffPick {
  return {
    playerId,
    gameId: burn.gameId,
    pickedTeam: '',
    confidence: burn.confidence,
    submittedAt: nowIso,
    updatedAt: nowIso,
    result: 'miss',
    points: 0,
    burned: true,
  };
}

export function applyMissedBurns(
  playerIds: readonly string[],
  games: readonly PlayoffGame[],
  picks: readonly PlayoffPick[],
  now: Date,
): PlayoffPick[] {
  const nowIso = now.toISOString();
  const extras: PlayoffPick[] = [];
  for (const playerId of playerIds) {
    const mine = picks.filter((pick) => pick.playerId === playerId);
    for (const burn of planMissedBurns(games, mine, now)) {
      extras.push(missedBurnPick(playerId, burn, nowIso));
    }
  }
  return [...picks, ...extras];
}

export function gradePlayoffPick(
  pick: Pick<PlayoffPick, 'pickedTeam' | 'confidence' | 'burned'>,
  game: Pick<PlayoffGame, 'awayTeam' | 'homeTeam' | 'awayScore' | 'homeScore'>,
): { result: 'win' | 'loss' | 'miss'; points: number } {
  if (pick.burned || pick.pickedTeam.length === 0) {
    return { result: 'miss', points: 0 };
  }
  if (game.awayScore === null || game.homeScore === null) {
    throw new Error('Cannot grade a playoff pick before both scores are final');
  }

  const outcome = gradeStraightUp({
    pickedTeam: pick.pickedTeam,
    awayTeam: game.awayTeam,
    homeTeam: game.homeTeam,
    awayScore: game.awayScore,
    homeScore: game.homeScore,
  });
  if (outcome === 'win') {
    return { result: 'win', points: pick.confidence };
  }
  return { result: 'loss', points: 0 };
}

export function playoffStandings(
  playerIds: readonly string[],
  picks: readonly Pick<PlayoffPick, 'playerId' | 'points' | 'confidence'>[],
): PlayoffStanding[] {
  const rows = playerIds.map((playerId) => {
    const mine = picks.filter((pick) => pick.playerId === playerId);
    const points = mine.reduce((total, pick) => total + pick.points, 0);
    return {
      playerId,
      points,
      remainingValues: remainingConfidenceValues(mine),
    };
  });

  return rows.sort((left, right) => {
    if (left.points !== right.points) {
      return right.points - left.points;
    }
    return playerIds.indexOf(left.playerId) - playerIds.indexOf(right.playerId);
  });
}

export interface PlayoffViewerBoard {
  picks: PlayoffPick[];
  opponentsPicked: PlayoffOpponentPick[];
  standings: PlayoffStanding[];
}

function isRealPlayoffSelection(pick: PlayoffPick): boolean {
  return !pick.burned && pick.pickedTeam.length > 0;
}

/**
 * Hide other players' teams and confidence values until kickoff.
 * Points count only locked games, and only the viewer gets a list of
 * remaining values.
 */
export function playoffBoardForViewer(
  viewerId: string,
  playerIds: readonly string[],
  games: readonly PlayoffGame[],
  picks: readonly PlayoffPick[],
  now: Date,
): PlayoffViewerBoard {
  const shown = gamesInVisibleRounds(games, now);
  const shownIds = new Set(shown.map((game) => game.id));
  const activePicks = picks.filter((pick) => shownIds.has(pick.gameId));
  const locked = new Set(
    shown.filter((game) => isPlayoffGameLocked(game, now)).map((game) => game.id),
  );
  const visible = activePicks.filter((pick) => {
    const counts =
      isRealPlayoffSelection(pick) ||
      (pick.burned && locked.has(pick.gameId));
    if (!counts) {
      return false;
    }
    return pick.playerId === viewerId || locked.has(pick.gameId);
  });
  const opponentsPicked = activePicks
    .filter(
      (pick) =>
        pick.playerId !== viewerId &&
        !locked.has(pick.gameId) &&
        isRealPlayoffSelection(pick),
    )
    .map((pick) => ({ playerId: pick.playerId, gameId: pick.gameId }));

  const standings = playerIds.map((playerId) => {
    const mine = activePicks.filter((pick) => pick.playerId === playerId);
    const points = mine
      .filter((pick) => locked.has(pick.gameId))
      .reduce((total, pick) => total + pick.points, 0);
    const counted = mine.filter(
      (pick) =>
        isRealPlayoffSelection(pick) ||
        (pick.burned && locked.has(pick.gameId)),
    );
    return {
      playerId,
      points,
      remainingValues:
        playerId === viewerId ? remainingConfidenceValues(counted) : [],
    };
  });
  standings.sort((left, right) => {
    if (left.points !== right.points) {
      return right.points - left.points;
    }
    return playerIds.indexOf(left.playerId) - playerIds.indexOf(right.playerId);
  });

  return { picks: visible, opponentsPicked, standings };
}

/** Highest point total. Every player on that total is a co-leader. */
export function playoffLeaderIds(
  standings: readonly Pick<PlayoffStanding, 'playerId' | 'points'>[],
): string[] {
  const first = standings[0];
  if (!first) {
    return [];
  }
  const best = standings.reduce(
    (highest, row) => Math.max(highest, row.points),
    first.points,
  );
  return standings
    .filter((row) => row.points === best)
    .map((row) => row.playerId);
}
