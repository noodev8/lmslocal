'use client';

/*
  How a team is read, and how a match is predicted (docs/matchday-party.md §2, §5; 2026-11-30).

  A TEAM is its shirt and name, and three things, all of them exactly what the engine plays with:
  ATTACK and DEFENCE out of five (its character, the same every game) and FORM, its last five (a
  team on a winning run plays better, one on a losing run worse). Home is said once. Nothing else:
  no numbers, no ratings, nothing that reads as a price (§8).

  - TeamFace: one team, as above.
  - MatchPreview: both teams of the match on screen, read-only - the TV while the room predicts, and
    a phone once its prediction is in.
  - PickCard: the phone's card for predicting the match on screen. Tapping a team sends it (sent is
    final, §2). The banker is a switch set before the tap, once a round; on the round's last match an
    unused banker is on it already.

  Words follow docs/matchday.md §2: "predict", never "pick", "back" or any betting word.
*/

import type { PartyTeamView } from '@/lib/api';
import { LABEL, EYEBROW, HEADING } from '@/lib/design';
import Shirt from './Shirt';

type Size = 'phone' | 'tv';

function Dots({ n, size }: { n: number; size: Size }) {
  const dot = size === 'tv' ? 'h-[1.4vw] w-[1.4vw] max-h-6 max-w-6' : 'h-3 w-3';
  return (
    <span className="flex gap-1" role="img" aria-label={`${n} out of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`${dot} rounded-full ${i <= n ? 'bg-ink' : 'border border-ink/30'}`} />
      ))}
    </span>
  );
}

export function FormChips({ form, size = 'phone' }: { form: ('W' | 'D' | 'L')[]; size?: Size }) {
  const chip = size === 'tv' ? 'h-[2vw] w-[2vw] max-h-9 max-w-9 text-[clamp(0.7rem,1.1vw,1.1rem)]' : 'h-5 w-5 text-[11px]';
  if (form.length === 0) return <span className="text-[13px] text-ink-fade">No games yet</span>;
  return (
    <span className="flex gap-0.5" aria-label={`Last five: ${form.join(' ')}`}>
      {form.map((f, i) => (
        <span
          key={i}
          className={`inline-flex ${chip} items-center justify-center font-data ${
            f === 'W' ? 'bg-moss text-stock-lit' : f === 'L' ? 'border border-overprint text-overprint' : 'border border-ink/40 text-ink-fade'
          }`}
        >
          {f}
        </span>
      ))}
    </span>
  );
}

export function TeamFace({ team, home, size = 'phone' }: { team: PartyTeamView; home: boolean; size?: Size }) {
  const tv = size === 'tv';
  return (
    <div className={`flex items-center ${tv ? 'gap-[1.5vw]' : 'gap-3'}`}>
      <Shirt shirt={team.shirt} className={tv ? 'h-[7vw] w-[7vw] max-h-32 max-w-32 shrink-0' : 'h-14 w-14 shrink-0'} />
      <div className="min-w-0 flex-1 text-left">
        <div className="flex items-baseline justify-between gap-2">
          <span className={`truncate font-display uppercase leading-none ${tv ? 'text-[clamp(1.8rem,3.6vw,3.6rem)]' : 'text-2xl'}`}>{team.name}</span>
          {home && <span className={`${LABEL} shrink-0 text-ink-fade ${tv ? 'text-[clamp(0.8rem,1.2vw,1.2rem)]' : ''}`}>Home</span>}
        </div>
        <div className={`grid grid-cols-[auto_1fr] items-center ${tv ? 'mt-[1.2vh] gap-x-[1vw] gap-y-[0.8vh]' : 'mt-2 gap-x-3 gap-y-1.5'}`}>
          <span className={`${LABEL} text-ink-fade ${tv ? 'text-[clamp(0.75rem,1.1vw,1.1rem)]' : 'text-[11px]'}`}>Attack</span>
          <Dots n={team.attack} size={size} />
          <span className={`${LABEL} text-ink-fade ${tv ? 'text-[clamp(0.75rem,1.1vw,1.1rem)]' : 'text-[11px]'}`}>Defence</span>
          <Dots n={team.defence} size={size} />
          <span className={`${LABEL} text-ink-fade ${tv ? 'text-[clamp(0.75rem,1.1vw,1.1rem)]' : 'text-[11px]'}`}>Form</span>
          <FormChips form={team.form} size={size} />
        </div>
      </div>
    </div>
  );
}

/** Both teams of the match on screen, read-only. `waitingFor`: who is still to predict it. */
export function MatchPreview({
  home, away, size = 'phone', label, waitingFor, mine,
}: {
  home: PartyTeamView; away: PartyTeamView; size?: Size; label: string;
  waitingFor: string[];
  /** This phone's prediction for it, once sent. */
  mine?: { teamName: string; banker: boolean } | null;
}) {
  const tv = size === 'tv';
  return (
    <section className={`border border-ink/30 bg-stock-lit shadow-[4px_4px_0_0_rgba(28,38,32,0.16)] ${tv ? 'px-[2.5vw] py-[3vh]' : 'p-4'}`}>
      <p className={`${LABEL} text-ink-fade ${tv ? 'text-[clamp(0.9rem,1.4vw,1.3rem)]' : ''}`}>{label}</p>
      <div className={`divide-y divide-ink/20 ${tv ? 'mt-[2vh]' : 'mt-3'}`}>
        <div className={tv ? 'pb-[2.5vh]' : 'pb-3'}><TeamFace team={home} home size={size} /></div>
        <div className={tv ? 'pt-[2.5vh]' : 'pt-3'}><TeamFace team={away} home={false} size={size} /></div>
      </div>
      {mine && (
        <p className={`mt-4 ${tv ? 'text-[clamp(1rem,1.6vw,1.5rem)]' : 'text-[15px]'}`}>
          You predicted <strong>{mine.teamName}</strong>{mine.banker && <span className="text-overprint"> &#9733; banker</span>}
        </p>
      )}
      <p className={`mt-4 flex items-center gap-2.5 text-ink-fade ${tv ? 'text-[clamp(1rem,1.7vw,1.6rem)]' : 'text-[15px]'}`}>
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-ink-fade motion-reduce:animate-none" aria-hidden="true" />
        {waitingFor.length > 0
          ? <span>Waiting for <strong className="text-ink">{waitingFor.join(', ')}</strong></span>
          : <span>Everyone&apos;s in</span>}
      </p>
    </section>
  );
}

/**
 * The phone's card for the match on screen. `banker`: 'off' / 'on' for the switch, 'forced' when an
 * unused banker falls on this, the round's last match, or 'used' with the team it went on.
 */
export function PickCard({
  home, away, label, busy, banker, onBanker, onPick,
}: {
  home: PartyTeamView; away: PartyTeamView; label: string; busy: boolean;
  banker: { state: 'off' | 'on' | 'forced' } | { state: 'used'; on: string };
  onBanker: () => void;
  onPick: (teamId: number) => void;
}) {
  const button = 'block w-full border border-ink/30 bg-stock-lit p-4 transition-colors hover:border-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink disabled:cursor-wait disabled:opacity-60';
  return (
    <section>
      <p className={EYEBROW}>{label}</p>
      <h2 className={`${HEADING} mt-1 text-3xl`}>Who wins?</h2>
      <div className="mt-4 space-y-2">
        <button type="button" disabled={busy} onClick={() => onPick(home.id)} className={button} aria-label={`${home.name} to win`}>
          <TeamFace team={home} home />
        </button>
        <p className={`${LABEL} text-center text-ink-fade`}>v</p>
        <button type="button" disabled={busy} onClick={() => onPick(away.id)} className={button} aria-label={`${away.name} to win`}>
          <TeamFace team={away} home={false} />
        </button>
      </div>
      <div className="mt-4">
        {banker.state === 'used' ? (
          <p className="text-center text-[14px] text-ink-fade">&#9733; Banker used this round, on {banker.on}</p>
        ) : banker.state === 'forced' ? (
          <p className="border-2 border-overprint px-3 py-2.5 text-center font-display text-lg uppercase text-overprint">&#9733; Your banker is on this match</p>
        ) : (
          <button
            type="button"
            onClick={onBanker}
            aria-pressed={banker.state === 'on'}
            className={`block w-full border-2 px-3 py-2.5 text-center font-display text-lg uppercase transition-colors ${
              banker.state === 'on' ? 'border-overprint bg-overprint text-stock-lit' : 'border-ink/25 text-ink-fade hover:border-ink hover:text-ink'
            }`}
          >
            {banker.state === 'on' ? '★ Banker on · double points' : '☆ Banker on this match?'}
          </button>
        )}
        {banker.state === 'off' && <p className="mt-1.5 text-center text-[13px] text-ink-fade">Once a round. Not used, it goes on the last match.</p>}
      </div>
    </section>
  );
}
