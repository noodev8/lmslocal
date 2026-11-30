/*
  How Matchday Party scores, in the room's own words (docs/matchday-party.md §2; the scoring itself
  is pointsFor in lmslocal-server/services/mdParty.js). Shown while people wait - the host's start
  screen, the lobby on every phone and on the TV - and nowhere once the game is under way, so it
  never sits between a player and their coupon (Andreas, 2026-11-29).

  Words follow docs/matchday.md §2: "predict", never "pick", "back" or any betting word.
*/

import { LABEL } from '@/lib/design';

const RULES: { what: string; points: string }[] = [
  { what: 'Your team wins', points: '3 points, plus 1 for every player who predicted the other team' },
  { what: 'A draw', points: '1 point if fewer players predicted your team than the other' },
  { what: 'Your team loses', points: 'Nothing' },
  { what: '★ Your banker', points: 'Double points, on one match a round' },
];

export default function PointsRules({ size = 'phone' }: { size?: 'phone' | 'tv' }) {
  if (size === 'tv') {
    return (
      <div className="flex flex-wrap items-baseline gap-x-[2.5vw] gap-y-2 text-[clamp(1rem,1.6vw,1.5rem)]">
        <span className={`${LABEL} text-[0.8em] text-ink-fade`}>Points</span>
        {RULES.map((r) => (
          <span key={r.what}>
            <strong className="font-display uppercase">{r.what}</strong>{' '}
            <span className="text-ink-fade">{r.points.toLowerCase()}</span>
          </span>
        ))}
      </div>
    );
  }
  return (
    <div>
      <p className={`${LABEL} text-ink-fade`}>How points work</p>
      <dl className="mt-3 space-y-2.5">
        {RULES.map((r) => (
          <div key={r.what}>
            <dt className="font-display text-lg uppercase leading-tight">{r.what}</dt>
            <dd className="text-[15px] text-ink-fade">{r.points}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[14px] text-ink-fade">
        The braver the prediction, the more it pays: the only one of six to predict the winner scores 8.
      </p>
      {/* How to read a team's card (2026-11-30): everything on it is what the match is played with. */}
      <p className={`${LABEL} mt-6 text-ink-fade`}>Reading a team</p>
      <p className="mt-2 text-[15px] text-ink-fade">
        <strong className="text-ink">Attack</strong> and <strong className="text-ink">defence</strong> are out of five.{' '}
        <strong className="text-ink">Form</strong> is their last five results, the latest on the right: a team on a winning
        run plays better, one on a losing run worse. The home team gets a little help.
      </p>
    </div>
  );
}
