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
    final, §2); tapping the star beside it sends it as the round's banker. On the round's last match an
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

/*
  The last five, oldest on the left and the latest on the right, as time reads (2026-11-30: which end
  was the latest could not be told). The latest is a size up and at full strength; the older ones fade
  with age, so the most recent result stands out without a word.
*/
const FADE = [1, 0.75, 0.6, 0.45, 0.35];

export function FormChips({ form, size = 'phone' }: { form: ('W' | 'D' | 'L')[]; size?: Size }) {
  const chip = size === 'tv' ? 'h-[2vw] w-[2vw] max-h-9 max-w-9 text-[clamp(0.7rem,1.1vw,1.1rem)]' : 'h-5 w-5 text-[11px]';
  const latestChip = size === 'tv' ? 'h-[2.5vw] w-[2.5vw] max-h-11 max-w-11 text-[clamp(0.85rem,1.4vw,1.35rem)]' : 'h-6 w-6 text-[13px]';
  if (form.length === 0) return <span className="text-[13px] text-ink-fade">No games yet</span>;
  return (
    <span className="flex items-end gap-0.5" aria-label={`Last five, latest last: ${form.join(' ')}`}>
      {form.map((f, i) => {
        const age = form.length - 1 - i;
        return (
          <span
            key={i}
            style={{ opacity: FADE[age] ?? FADE[FADE.length - 1] }}
            className={`inline-flex ${age === 0 ? latestChip : chip} items-center justify-center font-data ${
              f === 'W' ? 'bg-moss text-stock-lit' : f === 'L' ? 'border border-overprint text-overprint' : 'border border-ink/40 text-ink-fade'
            }`}
          >
            {f}
          </span>
        );
      })}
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
 * The phone's card for the match on screen. Each team is two buttons side by side: the team, and its
 * star. Tap the team to predict it; tap its star to predict it as this round's banker. One tap either
 * way (2026-11-30: a separate banker switch left players unsure whether it came before or after the
 * team, and they learnt by losing it). `banker`: 'open' while unused, 'forced' on the round's last
 * match when unused - both stars already lit, either tap banks it - or 'used', the stars gone and the
 * team it went on shown small.
 */
export function PickCard({
  home, away, label, busy, banker, onPick,
}: {
  home: PartyTeamView; away: PartyTeamView; label: string; busy: boolean;
  banker: { state: 'open' | 'forced' } | { state: 'used'; on: string };
  onPick: (teamId: number, banker: boolean) => void;
}) {
  const forced = banker.state === 'forced';
  const row = (team: PartyTeamView, isHome: boolean) => (
    <div className={`flex bg-stock-lit ${forced ? 'border-2 border-overprint' : 'border border-ink/30'}`}>
      <button
        type="button"
        disabled={busy}
        onClick={() => onPick(team.id, forced)}
        aria-label={forced ? `${team.name} to win, as your banker` : `${team.name} to win`}
        className="block min-w-0 flex-1 p-4 transition-colors hover:bg-stock focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink disabled:cursor-wait disabled:opacity-60"
      >
        <TeamFace team={team} home={isHome} />
      </button>
      {banker.state !== 'used' && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onPick(team.id, true)}
          aria-label={`${team.name} to win, as your banker: double points`}
          className={`flex w-16 shrink-0 items-center justify-center text-4xl leading-none transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink disabled:cursor-wait disabled:opacity-60 ${
            forced ? 'bg-overprint text-stock-lit' : 'border-l border-ink/20 text-overprint hover:bg-overprint hover:text-stock-lit'
          }`}
        >
          {forced ? '★' : '☆'}
        </button>
      )}
    </div>
  );
  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <p className={EYEBROW}>{label}</p>
        {banker.state === 'used' && <span className="truncate text-[13px] text-ink-fade">&#9733; {banker.on}</span>}
      </div>
      <h2 className={`${HEADING} mt-1 text-3xl`}>Who wins?</h2>
      <div className="mt-4 space-y-2">
        {row(home, true)}
        <p className={`${LABEL} text-center text-ink-fade`}>v</p>
        {row(away, false)}
      </div>
    </section>
  );
}
