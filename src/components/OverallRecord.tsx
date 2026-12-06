import type {
  StandingsResponse,
  SurvivorPlayerStatus,
} from '../../shared/types';
import { formatPlayerRecord } from '../lib/records';
import { LEAGUE_ROSTER } from '../lib/players';

function displayName(playerId: string, standings: StandingsResponse): string {
  return (
    standings.players.find((player) => player.playerId === playerId)?.displayName ??
    LEAGUE_ROSTER.find((player) => player.sub === playerId)?.displayName ??
    'Player'
  );
}

function joinedNames(ids: readonly string[], standings: StandingsResponse): string {
  const names = ids.map((playerId) => displayName(playerId, standings));
  if (names.length <= 1) {
    return names[0] ?? 'Player';
  }
  if (names.length === 2) {
    return `${names[0]} and ${names[1]}`;
  }
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

export interface OverallRecordProps {
  standings: StandingsResponse;
}

function survivorLabel(
  status: SurvivorPlayerStatus | null | undefined,
): string | null {
  if (status === 'alive' || status === 'winner') {
    return '🔥 Alive';
  }
  if (status === 'eliminated') {
    return '☠️ Dead';
  }
  return null;
}

interface SideContest {
  label: string;
  amount: number;
  winners: readonly string[];
}

const SIDE_CONTESTS: readonly SideContest[] = [
  { label: 'Locks', amount: 250, winners: [] },
  { label: 'Survivor', amount: 75, winners: ['Kenny'] },
  { label: 'Playoff Confidence Picks', amount: 75, winners: [] },
  { label: 'Thanksgiving DraftKings', amount: 20, winners: ['Kenny'] },
];

function formatContestPurse(contest: SideContest): string {
  const amount = `$${contest.amount}`;
  if (contest.winners.length === 0) {
    return amount;
  }
  return `${amount} (${contest.winners.join(', ')})`;
}

function contestWinners(
  contest: SideContest,
  standings: StandingsResponse,
): readonly string[] {
  if (contest.label === 'Locks' && standings.regularSeasonComplete) {
    return standings.seasonWinners.map((winner) =>
      displayName(winner.playerId, standings),
    );
  }
  if (
    contest.label === 'Playoff Confidence Picks' &&
    standings.playoffStatus === 'complete'
  ) {
    return standings.playoffLeaders.map((leader) =>
      displayName(leader.playerId, standings),
    );
  }
  return contest.winners;
}

export function OverallRecord({ standings }: OverallRecordProps) {
  const standingsByPlayer = new Map(
    standings.players.map((player) => [player.playerId, player]),
  );
  const previewCards = standings.players.some((player) => player.displayName)
    ? standings.players.map((player) => ({
        sub: player.playerId,
        displayName: player.displayName ?? 'Player',
        portraitUrl: LEAGUE_ROSTER.find((entry) => entry.sub === player.playerId)
          ?.portraitUrl,
      }))
    : null;
  const cards = previewCards ?? LEAGUE_ROSTER;
  const winnerIds = new Set(
    standings.regularSeasonComplete
      ? standings.seasonWinners.map((winner) => winner.playerId)
      : [],
  );
  const winnerRecord = standings.seasonWinners[0]?.record;

  return (
    <section>
      <p className="text-sm font-semibold uppercase tracking-[0.16em] text-blue-700">
        {standings.season} season
      </p>
      <h2 className="mt-1 text-3xl font-black text-blue-950 md:text-4xl">
        Standings
      </h2>
      {standings.regularSeasonComplete && winnerRecord ? (
        <p
          className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-lg font-black text-amber-950"
          role="status"
        >
          {winnerIds.size > 1 ? 'Season co-leaders' : 'Season winner'}:{' '}
          {joinedNames([...winnerIds], standings)} ({formatPlayerRecord(winnerRecord)})
        </p>
      ) : null}

      <ul className="mt-8 grid gap-4 sm:grid-cols-3">
        {cards.map((player) => {
          const entry = standingsByPlayer.get(player.sub);
          const record = entry?.season ?? {
            wins: 0,
            losses: 0,
            pushes: 0,
          };
          const survivor = survivorLabel(entry?.survivorStatus);
          const isWinner = winnerIds.has(player.sub);

          return (
            <li
              className={`overflow-hidden rounded-lg border bg-white shadow-sm ${
                isWinner
                  ? 'border-amber-400 ring-2 ring-amber-300'
                  : 'border-slate-200'
              }`}
              key={player.sub}
            >
              {player.portraitUrl ? (
                <img
                  alt={player.displayName}
                  className="aspect-square w-full object-cover"
                  src={player.portraitUrl}
                />
              ) : (
                <div className="grid aspect-square w-full place-items-center bg-blue-950 text-4xl font-black text-white">
                  {player.displayName.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="px-4 py-3 text-center">
                <h3 className="font-bold text-blue-950">{player.displayName}</h3>
                {isWinner ? (
                  <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">
                    {winnerIds.size > 1 ? 'Co-leader' : 'Season winner'}
                  </p>
                ) : null}
                {survivor ? (
                  <p
                    className={`mt-1 text-sm font-semibold ${
                      survivor.includes('Alive')
                        ? 'text-red-700'
                        : 'text-slate-600'
                    }`}
                    aria-label={`${player.displayName} survivor status`}
                  >
                    {survivor}
                  </p>
                ) : null}
                <p
                  className="mt-1 text-2xl font-black tabular-nums text-slate-800"
                  aria-label={`${player.displayName} overall record`}
                >
                  {formatPlayerRecord(record)}
                </p>
                <p className="mt-1 text-xs uppercase tracking-wide text-slate-500">
                  W-L-P
                </p>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-6 text-left text-sm text-slate-700">
        {SIDE_CONTESTS.map((contest) => (
          <p key={contest.label}>
            <span className="font-bold">{contest.label}:</span>{' '}
            {formatContestPurse({
              ...contest,
              winners: contestWinners(contest, standings),
            })}
          </p>
        ))}
      </div>
    </section>
  );
}
