import { describe, expect, it } from 'vitest';
import {
  applyMissedBurns,
  confidenceChoices,
  confidenceTaken,
  gradePlayoffPick,
  gamesInVisibleRounds,
  isPlayoffGameLocked,
  isPlayoffResultAvailable,
  isPlayoffRoundComplete,
  visiblePlayoffRounds,
  PLAYOFF_EXPECTED_DURATION_MS,
  planMissedBurns,
  playoffBoardForViewer,
  playoffGamesFromEvents,
  playoffLeaderIds,
  playoffStandings,
  remainingConfidenceValues,
  roundForPostseasonEvent,
  validatePlayoffSubmission,
  type PostseasonEventInput,
} from './playoffs.js';
import type { PlayoffGame, PlayoffPick } from './types.js';

const NOW = new Date('2027-01-16T18:00:00.000Z');

function game(
  id: string,
  commenceTime: string,
  overrides: Partial<PlayoffGame> = {},
): PlayoffGame {
  return {
    id,
    round: 'wild_card',
    awayTeam: 'Buffalo Bills',
    homeTeam: 'Jacksonville Jaguars',
    awayAbbr: 'BUF',
    homeAbbr: 'JAX',
    commenceTime,
    awayScore: null,
    homeScore: null,
    status: 'scheduled',
    ...overrides,
  };
}

function pick(
  gameId: string,
  confidence: number,
  overrides: Partial<PlayoffPick> = {},
): PlayoffPick {
  return {
    playerId: 'kenny',
    gameId,
    pickedTeam: 'Buffalo Bills',
    confidence,
    submittedAt: '2027-01-10T12:00:00.000Z',
    updatedAt: '2027-01-10T12:00:00.000Z',
    result: 'pending',
    points: 0,
    burned: false,
    ...overrides,
  };
}

describe('roundForPostseasonEvent', () => {
  it('reads the round from the ESPN headline, including both Super Bowl week numbers', () => {
    expect(roundForPostseasonEvent(1, 'AFC Wild Card Playoffs')).toBe('wild_card');
    expect(roundForPostseasonEvent(2, 'NFC Divisional Playoffs')).toBe('divisional');
    expect(roundForPostseasonEvent(3, 'AFC Championship')).toBe('conference');
    expect(roundForPostseasonEvent(4, 'Super Bowl LXI')).toBe('super_bowl');
    expect(roundForPostseasonEvent(5, 'Super Bowl LX')).toBe('super_bowl');
    expect(roundForPostseasonEvent(4, 'Pro Bowl Games')).toBeNull();
  });
});

describe('playoffGamesFromEvents', () => {
  it('keeps one real game per slot and drops a Pro Bowl headline', () => {
    const events: PostseasonEventInput[] = [
      event('sb', 4, 'Super Bowl LXI', '2027-02-14T23:30:00.000Z'),
      event('pb', 4, 'Pro Bowl Games', '2027-02-07T01:00:00.000Z'),
      ...Array.from({ length: 7 }, (_, index) =>
        event(
          `wc-${index}`,
          1,
          'Wild Card Playoffs',
          `2027-01-16T${String(18 + index).padStart(2, '0')}:00:00.000Z`,
        ),
      ),
    ];

    const games = playoffGamesFromEvents(events);
    const wildCard = games.filter((entry) => entry.round === 'wild_card');
    expect(wildCard).toHaveLength(6);
    expect(wildCard.some((entry) => entry.id === 'wc-6')).toBe(false);
    expect(games.find((entry) => entry.round === 'super_bowl')?.id).toBe('sb');
    expect(games.some((entry) => entry.id === 'pb')).toBe(false);
  });

  it('orders games that share a kickoff by ESPN event id', () => {
    const kickoff = '2027-01-16T21:30:00.000Z';
    const games = playoffGamesFromEvents([
      event('espn-20', 1, 'Wild Card Playoffs', kickoff),
      event('espn-3', 1, 'Wild Card Playoffs', kickoff),
    ]);

    expect(games.map((game) => game.id)).toEqual(['espn-20', 'espn-3']);
  });
});

describe('confidence values', () => {
  it('treats each value as used once across the postseason', () => {
    const picks = [pick('g1', 13), pick('g2', 1)];
    expect(confidenceTaken(picks, 'g3', 13)).toBe(true);
    expect(confidenceTaken(picks, 'g1', 13)).toBe(false);
    expect(remainingConfidenceValues(picks)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(confidenceChoices(picks, 'g1')).toContain(13);
    expect(confidenceChoices(picks, 'g1')).not.toContain(1);
  });

  it('rejects a second use of a value and allows editing the same game', () => {
    const open = game('g1', '2027-01-17T18:00:00.000Z');
    const picks = [pick('g1', 8), pick('g2', 4)];

    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: open,
        existingPicks: picks,
        gameId: 'g1',
        pickedTeam: 'Jacksonville Jaguars',
        confidence: 8,
        now: NOW,
      }),
    ).toBeNull();

    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: open,
        existingPicks: picks,
        gameId: 'g1',
        pickedTeam: 'Buffalo Bills',
        confidence: 4,
        now: NOW,
      }),
    ).toBe('CONFIDENCE_TAKEN');

    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: open,
        existingPicks: picks,
        gameId: 'g1',
        pickedTeam: 'Buffalo Bills',
        confidence: 2.5,
        now: NOW,
      }),
    ).toBe('INVALID_CONFIDENCE');
  });
});

describe('edit-until-kickoff locking', () => {
  it('allows a change before kickoff and locks at kickoff', () => {
    const slate = game('g1', '2027-01-16T21:00:00.000Z');
    expect(
      isPlayoffGameLocked(slate, new Date('2027-01-16T20:59:59.000Z')),
    ).toBe(false);
    expect(isPlayoffGameLocked(slate, new Date('2027-01-16T21:00:00.000Z'))).toBe(
      true,
    );

    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: slate,
        existingPicks: [pick('g1', 10)],
        gameId: 'g1',
        pickedTeam: 'Jacksonville Jaguars',
        confidence: 9,
        now: new Date('2027-01-16T20:00:00.000Z'),
      }),
    ).toBeNull();

    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: slate,
        existingPicks: [pick('g1', 10)],
        gameId: 'g1',
        pickedTeam: 'Jacksonville Jaguars',
        confidence: 9,
        now: new Date('2027-01-16T21:00:00.000Z'),
      }),
    ).toBe('GAME_STARTED');
  });

  it('waits four hours after kickoff before a final can be applied', () => {
    const kickoff = '2026-01-11T18:00:00.000Z';
    const start = Date.parse(kickoff);
    expect(
      isPlayoffResultAvailable(kickoff, new Date(start + PLAYOFF_EXPECTED_DURATION_MS - 1)),
    ).toBe(false);
    expect(
      isPlayoffResultAvailable(kickoff, new Date(start + PLAYOFF_EXPECTED_DURATION_MS)),
    ).toBe(true);
  });

  it('keeps a finished game editable until the clock reaches its kickoff', () => {
    const finished = game('g1', '2027-01-16T21:00:00.000Z', {
      status: 'final',
      awayScore: 24,
      homeScore: 17,
    });
    const before = new Date('2027-01-16T20:00:00.000Z');
    expect(isPlayoffGameLocked(finished, before)).toBe(false);
    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: finished,
        existingPicks: [],
        gameId: 'g1',
        pickedTeam: 'Buffalo Bills',
        confidence: 7,
        now: before,
      }),
    ).toBeNull();
  });
});

describe('playoff scoring', () => {
  const finalGame = game('g1', '2027-01-16T18:00:00.000Z', {
    status: 'final',
    awayScore: 27,
    homeScore: 20,
  });

  it('awards the confidence value for a correct straight-up pick and zero for a miss', () => {
    expect(
      gradePlayoffPick(pick('g1', 11, { pickedTeam: 'Buffalo Bills' }), finalGame),
    ).toEqual({ result: 'win', points: 11 });
    expect(
      gradePlayoffPick(
        pick('g1', 11, { pickedTeam: 'Jacksonville Jaguars' }),
        finalGame,
      ),
    ).toEqual({ result: 'loss', points: 0 });
    expect(
      gradePlayoffPick(pick('g1', 3, { burned: true, pickedTeam: '' }), finalGame),
    ).toEqual({ result: 'miss', points: 0 });
  });

  it('ranks by total points and keeps every player tied for the lead', () => {
    const standings = playoffStandings(
      ['kenny', 'jack', 'eric'],
      [
        pick('g1', 10, { playerId: 'kenny', result: 'win', points: 10 }),
        pick('g2', 8, { playerId: 'jack', result: 'win', points: 8 }),
        pick('g1', 10, { playerId: 'eric', result: 'win', points: 10 }),
      ],
    );
    expect(standings.map((row) => [row.playerId, row.points])).toEqual([
      ['kenny', 10],
      ['eric', 10],
      ['jack', 8],
    ]);
    expect(playoffLeaderIds(standings)).toEqual(['kenny', 'eric']);
  });
});

describe('playoff pick visibility', () => {
  it('hides other players until kickoff without leaking values or points', () => {
    const games = [
      game('open', '2027-01-18T18:00:00.000Z'),
      game('locked', '2027-01-16T18:00:00.000Z', { status: 'final' }),
    ];
    const picks = [
      pick('open', 13, { playerId: 'jack', points: 13, result: 'win' }),
      pick('locked', 4, {
        playerId: 'jack',
        points: 4,
        result: 'win',
        pickedTeam: 'Buffalo Bills',
      }),
      pick('open', 8, { playerId: 'kenny' }),
    ];

    const board = playoffBoardForViewer(
      'kenny',
      ['kenny', 'jack'],
      games,
      picks,
      NOW,
    );

    expect(board.picks.map((entry) => [entry.playerId, entry.gameId, entry.confidence])).toEqual([
      ['jack', 'locked', 4],
      ['kenny', 'open', 8],
    ]);
    expect(board.opponentsPicked).toEqual([
      { playerId: 'jack', gameId: 'open' },
    ]);
    expect(board.standings).toEqual([
      { playerId: 'jack', points: 4, remainingValues: [] },
      {
        playerId: 'kenny',
        points: 0,
        remainingValues: [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13],
      },
    ]);
    expect(JSON.stringify(board.opponentsPicked)).not.toContain('13');
  });

  it('does not count a burn on an unlocked game as a pick', () => {
    const games = [game('open', '2027-01-18T18:00:00.000Z')];
    const burn = pick('open', 1, {
      playerId: 'kenneth',
      pickedTeam: '',
      burned: true,
      result: 'miss',
    });
    const board = playoffBoardForViewer(
      'viewer',
      ['viewer', 'kenneth'],
      games,
      [burn],
      NOW,
    );

    expect(board.opponentsPicked).toEqual([]);
    expect(board.picks).toEqual([]);
    expect(
      board.standings.find((row) => row.playerId === 'viewer')?.remainingValues,
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(board.standings.every((row) => row.points === 0)).toBe(true);
  });
});

describe('playoff round visibility', () => {
  const kickoff = '2027-01-16T18:00:00.000Z';
  const after = new Date('2027-01-16T22:00:00.000Z');

  function finals(round: PlayoffGame['round'], count: number, start: string) {
    return Array.from({ length: count }, (_, index) =>
      game(`${round}-${index}`, start, {
        round,
        status: 'final',
        awayScore: 24,
        homeScore: 17,
      }),
    );
  }

  it('keeps later rounds hidden until the previous round is final on the clock', () => {
    const wildCard = finals('wild_card', 6, kickoff);
    const divisional = finals('divisional', 4, '2027-01-23T18:00:00.000Z');
    const conference = finals('conference', 2, '2027-01-30T21:00:00.000Z');
    const superBowl = finals('super_bowl', 1, '2027-02-14T23:30:00.000Z');
    const all = [...wildCard, ...divisional, ...conference, ...superBowl];

    expect(visiblePlayoffRounds(all, new Date('2027-01-16T21:00:00.000Z'))).toEqual([
      'wild_card',
    ]);
    expect(isPlayoffRoundComplete(all, 'wild_card', after)).toBe(true);
    expect(visiblePlayoffRounds(all, after).map((round) => round)).toEqual([
      'divisional',
      'wild_card',
    ]);
    expect(
      visiblePlayoffRounds(all, new Date('2027-01-23T22:00:00.000Z')),
    ).toEqual(['conference', 'divisional', 'wild_card']);
    expect(
      visiblePlayoffRounds(all, new Date('2027-01-31T02:00:00.000Z')),
    ).toEqual(['super_bowl', 'conference', 'divisional', 'wild_card']);
    expect(gamesInVisibleRounds(all, after).some((game) => game.round === 'conference')).toBe(
      false,
    );
  });

  it('does not burn or spend a value on a round that is still hidden', () => {
    const wildCard = Array.from({ length: 6 }, (_, index) =>
      game(`wc-${index}`, kickoff, { round: 'wild_card' }),
    );
    const divisional = game('div', '2027-01-17T18:00:00.000Z', {
      round: 'divisional',
      status: 'final',
      awayScore: 21,
      homeScore: 14,
    });
    const now = new Date('2027-01-20T18:00:00.000Z');
    const burns = planMissedBurns([...wildCard, divisional], [pick('div', 13)], now);

    expect(burns.map((burn) => burn.gameId)).toEqual(
      wildCard.map((game) => game.id),
    );
    expect(burns.some((burn) => burn.confidence === 13)).toBe(false);
    const board = playoffBoardForViewer(
      'kenny',
      ['kenny'],
      [...wildCard, divisional],
      [pick('div', 13, { points: 13, result: 'win' })],
      now,
    );
    expect(board.picks).toEqual([]);
    expect(board.standings[0]?.remainingValues).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
    ]);
    expect(board.standings[0]?.points).toBe(0);
    expect(
      validatePlayoffSubmission({
        status: 'open',
        game: divisional,
        slate: [...wildCard, divisional],
        existingPicks: [],
        gameId: 'div',
        pickedTeam: 'Buffalo Bills',
        confidence: 13,
        now,
      }),
    ).toBe('GAME_NOT_FOUND');
  });
});

describe('missed-game auto burn', () => {
  it('burns the lowest remaining value in kickoff order and leaves future games alone', () => {
    const games = [
      game('sun', '2027-01-17T18:00:00.000Z'),
      game('sat', '2027-01-16T18:00:00.000Z'),
      game('later', '2027-01-23T18:00:00.000Z', { round: 'divisional' }),
    ];
    const picks = [pick('future-high', 13), pick('future-lowish', 4)];

    expect(
      planMissedBurns(games, picks, new Date('2027-01-18T00:00:00.000Z')),
    ).toEqual([
      { gameId: 'sat', confidence: 1 },
      { gameId: 'sun', confidence: 2 },
    ]);
  });

  it('does not burn a game the player already picked, even with a high value', () => {
    const games = [
      game('sat', '2027-01-16T18:00:00.000Z'),
      game('sun', '2027-01-17T21:00:00.000Z'),
    ];
    const burns = planMissedBurns(
      games,
      [pick('sat', 13)],
      new Date('2027-01-18T00:00:00.000Z'),
    );
    expect(burns).toEqual([{ gameId: 'sun', confidence: 1 }]);
  });

  it('materializes a zero-point miss that uses the lowest value still open', () => {
    const games = [game('sat', '2027-01-16T18:00:00.000Z')];
    const merged = applyMissedBurns(
      ['kenny'],
      games,
      [pick('other', 2)],
      NOW,
    );
    expect(merged).toContainEqual(
      expect.objectContaining({
        playerId: 'kenny',
        gameId: 'sat',
        confidence: 1,
        burned: true,
        result: 'miss',
        points: 0,
        pickedTeam: '',
      }),
    );
    expect(remainingConfidenceValues(merged)).not.toContain(1);
    expect(remainingConfidenceValues(merged)).toContain(3);
  });
});

function event(
  id: string,
  week: number,
  headline: string,
  commenceTime: string,
): PostseasonEventInput {
  return {
    id,
    week,
    headline,
    awayTeam: 'Buffalo Bills',
    homeTeam: 'Jacksonville Jaguars',
    awayAbbr: 'BUF',
    homeAbbr: 'JAX',
    commenceTime,
    awayScore: null,
    homeScore: null,
    status: 'scheduled',
  };
}
