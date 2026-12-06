import { useEffect, useMemo, useState } from 'react';
import {
  PLAYOFF_CONFIDENCE_VALUES,
  PLAYOFF_ROUND_LABELS,
  confidenceChoices,
  isPlayoffResultAvailable,
  playoffLeaderIds,
  visiblePlayoffRounds,
} from '../../shared/playoffs';
import type {
  PlayoffGame,
  PlayoffPick,
  PlayoffResponse,
  SeasonWinner,
  SubmitPlayoffPickRequest,
} from '../../shared/types';
import { LEAGUE_ROSTER } from '../lib/players';
import { formatKickoffTime, hasGameStarted } from '../lib/time';
import { formatPlayerRecord } from '../lib/records';

export interface PlayoffViewProps {
  playoff: PlayoffResponse;
  userSub: string;
  seasonWinners?: SeasonWinner[];
  onSubmit: (input: SubmitPlayoffPickRequest) => Promise<void>;
  now?: Date;
  preview?: boolean;
}

function playerName(
  playerId: string,
  standings: readonly { playerId: string; displayName?: string }[] = [],
): string {
  return (
    standings.find((row) => row.playerId === playerId)?.displayName ??
    LEAGUE_ROSTER.find((player) => player.sub === playerId)?.displayName ??
    'Player'
  );
}

function namesFor(
  ids: readonly string[],
  standings: readonly { playerId: string; displayName?: string }[] = [],
): string {
  const names = ids.map((id) => playerName(id, standings));
  if (names.length <= 1) {
    return names[0] ?? 'Player';
  }
  if (names.length === 2) {
    return `${names[0]} and ${names[1]}`;
  }
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

export function PlayoffView({
  playoff,
  userSub,
  seasonWinners = [],
  onSubmit,
  now,
  preview = false,
}: PlayoffViewProps) {
  const effectiveNow = now ?? new Date(playoff.now);
  const scheduled = playoff.games.filter((game) => game.status === 'scheduled');
  const clockLocksEveryGame =
    preview &&
    scheduled.length > 0 &&
    scheduled.every((game) => hasGameStarted(game.commenceTime, effectiveNow));
  const myPicks = useMemo(
    () => playoff.picks.filter((pick) => pick.playerId === userSub),
    [playoff.picks, userSub],
  );
  const leaders = playoffLeaderIds(playoff.standings);
  const leaderPoints = playoff.standings.find((row) =>
    leaders.includes(row.playerId),
  )?.points;

  if (playoff.status === 'pending') {
    return (
      <section>
        <p className="text-sm font-semibold uppercase tracking-[0.16em] text-blue-700">
          Postseason
        </p>
        <h2 className="mt-1 text-3xl font-black text-blue-950">Playoffs</h2>
        <p className="mt-6 max-w-xl text-slate-700">
          The confidence pool opens on its own once every Week 18 game is
          final. Same players, no separate signup. You will get one set of
          values, 1 through 13, for the whole postseason.
        </p>
      </section>
    );
  }

  return (
    <section>
      <p className="text-sm font-semibold uppercase tracking-[0.16em] text-blue-700">
        Postseason
      </p>
      <h2 className="mt-1 text-3xl font-black text-blue-950">Playoffs</h2>
      {seasonWinners.length > 0 ? (
        <p className="mt-4 text-sm font-semibold text-amber-900" role="status">
          Regular-season {seasonWinners.length > 1 ? 'co-leaders' : 'winner'}:{' '}
          {namesFor(seasonWinners.map((winner) => winner.playerId), playoff.standings)} (
          {formatPlayerRecord(seasonWinners[0]!.record)})
        </p>
      ) : null}
      <p className="mt-4 max-w-xl text-sm text-slate-700">
        Straight up. Each value from 1 to 13 is used once. A correct pick
        scores that value. Miss kickoff and the lowest unused value burns
        for 0 right then. You can change a pick until that game starts. A
        later round appears only after every game in the previous one is
        final and four hours past kickoff. Other players' picks stay hidden
        until kickoff.
      </p>
      {clockLocksEveryGame ? (
        <p
          className="mt-4 max-w-xl rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          role="status"
        >
          The preview clock is past these kickoffs, so picks are locked.
          Choose Before Wild Card above to open the board. Grade now is not
          required to make picks.
        </p>
      ) : null}

      {playoff.status === 'complete' && leaderPoints !== undefined ? (
        <p
          className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 font-black text-amber-950"
          role="status"
        >
          {leaders.length > 1 ? 'Playoff co-leaders' : 'Playoff winner'}:{' '}
          {namesFor(leaders, playoff.standings)} ({leaderPoints} pts)
        </p>
      ) : null}

      <ol className="mt-6 grid gap-3 sm:grid-cols-3">
        {playoff.standings.map((row) => (
          <li
            className="rounded-lg border border-slate-200 bg-white px-4 py-3"
            key={row.playerId}
          >
            <p className="font-bold text-blue-950">
              {playerName(row.playerId, playoff.standings)}
            </p>
            <p
              className="text-2xl font-black tabular-nums text-slate-800"
              aria-label={`${playerName(row.playerId, playoff.standings)} playoff points`}
            >
              {row.points}
            </p>
            <p className="text-xs uppercase tracking-wide text-slate-500">
              points
            </p>
          </li>
        ))}
      </ol>

      <ConfidenceValues picks={myPicks} />

      {visiblePlayoffRounds(playoff.games, effectiveNow).map((round) => {
          const games = playoff.games.filter((game) => game.round === round);
          return (
            <div className="mt-10" key={round}>
              <h3 className="text-lg font-black text-blue-950">
                {PLAYOFF_ROUND_LABELS[round]}
              </h3>
              {games.length === 0 ? (
                <p className="mt-4 text-slate-700">
                  Matchups show up here as soon as the NFL sets them. Your
                  values 1 through 13 are still open.
                </p>
              ) : (
              <div className="mt-4 space-y-4">
                {games.map((game) => (
                  <PlayoffGameCard
                    choices={confidenceChoices(myPicks, game.id)}
                    game={game}
                    key={game.id}
                    myPick={myPicks.find((pick) => pick.gameId === game.id)}
                    now={effectiveNow}
                    onSubmit={onSubmit}
                    names={playoff.standings}
                    viewerName={playerName(userSub, playoff.standings)}
                    opponentsPicked={playoff.opponentsPicked
                      .filter((pick) => pick.gameId === game.id)
                      .map((pick) => pick.playerId)}
                    otherPicks={playoff.picks.filter(
                      (pick) =>
                        pick.gameId === game.id && pick.playerId !== userSub,
                    )}
                  />
                ))}
              </div>
              )}
            </div>
          );
        })}
    </section>
  );
}

function isGameScored(game: PlayoffGame, now: Date): boolean {
  return (
    game.status === 'final' &&
    game.awayScore !== null &&
    game.homeScore !== null &&
    isPlayoffResultAvailable(game.commenceTime, now)
  );
}

type PickTone = 'correct' | 'incorrect' | 'burned';

function pickTone(pick: PlayoffPick, scored: boolean): PickTone | null {
  if (!scored) {
    return null;
  }
  if (pick.burned || pick.result === 'miss') {
    return 'burned';
  }
  if (pick.result === 'win') {
    return 'correct';
  }
  if (pick.result === 'loss') {
    return 'incorrect';
  }
  return null;
}

const SCORED_LABEL =
  'inline-block rounded border px-2 py-1 text-sm font-semibold';
const CORRECT_LABEL = `${SCORED_LABEL} border-green-950 bg-green-100 text-green-950`;
const INCORRECT_LABEL = `${SCORED_LABEL} border-red-950 bg-red-100 text-red-950`;
const PICK_TONE_CLASS: Record<PickTone, string> = {
  correct: CORRECT_LABEL,
  incorrect: INCORRECT_LABEL,
  burned: INCORRECT_LABEL,
};

const PICK_TONE_LABEL: Record<PickTone, string> = {
  correct: 'Correct',
  incorrect: 'Incorrect',
  burned: 'Burned',
};

function ConfidenceValues({ picks }: { picks: readonly PlayoffPick[] }) {
  const used = new Map(
    picks
      .filter((pick) => pick.confidence >= 1 && pick.confidence <= 13)
      .map((pick) => [pick.confidence, pick]),
  );

  return (
    <div className="mt-8">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
        Your values
      </h3>
      <ol aria-label="Confidence values" className="mt-2 flex flex-wrap gap-2">
        {PLAYOFF_CONFIDENCE_VALUES.map((value) => {
          const pick = used.get(value);
          const open = !pick;
          return (
            <li
              aria-label={
                open
                  ? `Value ${value} still open`
                  : `Value ${value} used`
              }
              className={`grid h-10 w-10 place-items-center rounded-full text-sm font-black ${
                open
                  ? 'bg-blue-950 text-white'
                  : 'bg-slate-200 text-slate-500 line-through'
              }`}
              key={value}
              title={open ? 'Still open' : 'Used'}
            >
              {value}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function PlayoffGameCard({
  game,
  myPick,
  otherPicks,
  opponentsPicked = [],
  names = [],
  viewerName,
  choices,
  now,
  onSubmit,
}: {
  game: PlayoffGame;
  myPick?: PlayoffPick;
  otherPicks: PlayoffPick[];
  opponentsPicked?: readonly string[];
  names?: readonly { playerId: string; displayName?: string }[];
  viewerName: string;
  choices: number[];
  now: Date;
  onSubmit: (input: SubmitPlayoffPickRequest) => Promise<void>;
}) {
  const started = hasGameStarted(game.commenceTime, now);
  const locked = started || myPick?.burned === true;
  const scored = isGameScored(game, now);
  const savedTeam = myPick && !myPick.burned ? myPick.pickedTeam : '';
  const savedConfidence = myPick && !myPick.burned ? String(myPick.confidence) : '';
  const [team, setTeam] = useState(savedTeam);
  const [confidence, setConfidence] = useState(savedConfidence);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setTeam(myPick && !myPick.burned ? myPick.pickedTeam : '');
    setConfidence(myPick && !myPick.burned ? String(myPick.confidence) : '');
  }, [myPick?.pickedTeam, myPick?.confidence, myPick?.burned]);

  const unchanged =
    savedTeam.length > 0 && team === savedTeam && confidence === savedConfidence;
  const score = scored
    ? `${game.awayAbbr} ${game.awayScore}, ${game.homeAbbr} ${game.homeScore}`
    : null;

  async function save(): Promise<void> {
    const value = Number(confidence);
    if (!team || !Number.isInteger(value)) {
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      await onSubmit({
        gameId: game.id,
        pickedTeam: team,
        confidence: value,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to save pick');
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-bold text-blue-950">
          {game.awayAbbr} at {game.homeAbbr}
        </h4>
        <p className="text-sm text-slate-600">
          {score ?? formatKickoffTime(game.commenceTime)}
        </p>
      </div>
      <p className="mt-1 text-sm text-slate-600">
        {game.awayTeam} at {game.homeTeam}
      </p>

      {locked ? (
        <LockedPick game={game} name={viewerName} pick={myPick} scored={scored} />
      ) : (
        <form
          className="mt-4 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            {[
              [game.awayTeam, game.awayAbbr],
              [game.homeTeam, game.homeAbbr],
            ].map(([name, abbr]) => (
              <button
                aria-pressed={team === name}
                className={`rounded border px-3 py-2 text-sm font-semibold ${
                  team === name
                    ? 'border-blue-950 bg-blue-950 text-white'
                    : 'border-slate-300 bg-white text-blue-950'
                }`}
                key={name}
                onClick={() => setTeam(name ?? '')}
                type="button"
              >
                {abbr}
              </button>
            ))}
          </div>
          <label className="block text-sm font-semibold text-slate-700">
            Confidence
            <select
              aria-label={`Confidence for ${game.awayAbbr} at ${game.homeAbbr}`}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-3 py-2"
              onChange={(event) => setConfidence(event.target.value)}
              value={confidence}
            >
              <option value="">Choose a value</option>
              {choices.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              className="rounded bg-blue-950 px-4 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
              disabled={
                saving || team.length === 0 || confidence.length === 0 || unchanged
              }
              type="submit"
            >
              {myPick && !myPick.burned ? 'Update pick' : 'Save pick'}
            </button>
            {savedTeam.length > 0 && !unchanged ? (
              <button
                className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-blue-950"
                onClick={() => {
                  setTeam(savedTeam);
                  setConfidence(savedConfidence);
                  setError(undefined);
                }}
                type="button"
              >
                Discard
              </button>
            ) : null}
          </div>
          {error ? <p className="text-sm text-red-800">{error}</p> : null}
        </form>
      )}

      {otherPicks.length > 0 || opponentsPicked.length > 0 ? (
        <ul className="mt-4 space-y-1 text-sm text-slate-700">
          {opponentsPicked.map((playerId) => (
            <li key={playerId}>{playerName(playerId, names)} has picked</li>
          ))}
          {otherPicks.map((pick) => {
            const tone = pickTone(pick, scored);
            const name = playerName(pick.playerId, names);
            if (tone) {
              return (
                <li key={pick.playerId}>
                  <ScoredPickLine game={game} name={name} pick={pick} tone={tone} />
                </li>
              );
            }
            return (
              <li key={pick.playerId}>
                {name}:{' '}
                {pick.burned
                  ? `missed, burned ${pick.confidence}`
                  : `${pick.pickedTeam} · ${pick.confidence}`}
              </li>
            );
          })}
        </ul>
      ) : null}
    </article>
  );
}

function teamAbbreviation(game: PlayoffGame, teamName: string): string {
  if (teamName === game.awayTeam && game.awayAbbr.length > 0) {
    return game.awayAbbr;
  }
  if (teamName === game.homeTeam && game.homeAbbr.length > 0) {
    return game.homeAbbr;
  }
  return teamName;
}

function scoredPickText(
  name: string,
  pick: PlayoffPick,
  tone: PickTone,
  game: PlayoffGame,
): string {
  if (tone === 'burned') {
    return `${name} · Missed · ${pick.confidence}`;
  }
  return `${name} · ${teamAbbreviation(game, pick.pickedTeam)} · ${pick.confidence}`;
}

function ScoredPickLine({
  game,
  name,
  pick,
  tone,
}: {
  game: PlayoffGame;
  name: string;
  pick: PlayoffPick;
  tone: PickTone;
}) {
  const visible = scoredPickText(name, pick, tone, game);
  return (
    <span
      aria-label={`${visible}. ${PICK_TONE_LABEL[tone]}`}
      className={PICK_TONE_CLASS[tone]}
    >
      {visible}
    </span>
  );
}

function LockedPick({
  game,
  name,
  pick,
  scored,
}: {
  game: PlayoffGame;
  name: string;
  pick?: PlayoffPick;
  scored: boolean;
}) {
  if (!pick) {
    return <p className="mt-3 text-sm text-slate-600">No pick before kickoff.</p>;
  }
  const tone = pickTone(pick, scored);
  if (tone) {
    return (
      <p className="mt-3">
        <ScoredPickLine game={game} name={name} pick={pick} tone={tone} />
      </p>
    );
  }
  if (pick.burned) {
    return (
      <p className="mt-3 text-sm font-semibold text-slate-700">
        Missed — burned {pick.confidence} for 0
      </p>
    );
  }
  const outcome =
    pick.result === 'win'
      ? `${pick.points} pts`
      : pick.result === 'loss'
        ? '0 pts'
        : 'pending';
  return (
    <p className="mt-3 text-sm font-semibold text-blue-950">
      {pick.pickedTeam} · {pick.confidence} · {outcome}
    </p>
  );
}
