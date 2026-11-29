'use client';

/*
  Matchday Party's seats (docs/matchday-party.md §2, §5): a game is six seats, and the screens show
  them as six seats rather than saying so (Andreas, 2026-11-29: "clarity mainly in the form of a
  visual display rather than a text explanation").

  - SeatBoard: the six seats, on the TV, the host's phone and every phone that is joining or has
    joined. A person's seat has their name; an empty seat is a dashed outline; once the game has
    started, a seat nobody took holds a computer player, marked as one. A stamp goes across the
    board when it is full or the game has kicked off, so someone who scans too late sees it at once.
    On a phone it is one seat per row and no You/Host chip (2026-11-29): they cut names short on an
    iPhone. Your seat has the coloured border; the line under the board names the host.
  - SeatStrip: what Start will do, for the host - one mark per seat, a person for each person in,
    a computer for each seat still empty.
  - CpuMark / PlayerName: the computer player's mark, on every screen that names a player
    (2026-11-29; before, nothing marked them). The room watched the empty seats become computers,
    and a computer "Nan" beside the real one would only confuse.
*/

import { useState } from 'react';
import { LABEL } from '@/lib/design';

type SeatPlayer = { id: number; name: string; is_host: boolean; is_bot: boolean };

/** A small robot head: a computer player. Sized to the text around it. */
export function CpuMark({ className = '', size = 'h-[0.85em] w-[0.85em]', title = 'Computer player' }: { className?: string; size?: string; title?: string }) {
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label={title} className={`inline-block shrink-0 ${size} ${className}`}
      fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <title>{title}</title>
      <path d="M12 2.5v3" />
      <rect x="3.5" y="5.5" width="17" height="14" rx="2.5" />
      <circle cx="9" cy="11.5" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="15" cy="11.5" r="1.4" fill="currentColor" stroke="none" />
      <path d="M9 15.5h6" />
    </svg>
  );
}

/** A person: an outline for an empty seat, solid for a person in the strip. */
export function PersonMark({ className = '', solid = false }: { className?: string; solid?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={`inline-block shrink-0 ${className}`}
      fill={solid ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={solid ? 0 : 1.8} strokeLinecap="round">
      <circle cx="12" cy="8" r="3.8" />
      <path d="M4.5 21c0-4.4 3.4-7.2 7.5-7.2s7.5 2.8 7.5 7.2z" />
    </svg>
  );
}

/** A player's name, with the computer mark after it for a computer player. */
export function PlayerName({ name, bot, className = '' }: { name: string; bot?: boolean; className?: string }) {
  if (!bot) return <span className={className}>{name}</span>;
  return (
    <span className={`inline-flex min-w-0 items-center gap-[0.3em] ${className}`}>
      <span className="truncate">{name}</span>
      <CpuMark className="text-ink-fade" />
    </span>
  );
}

export type SeatStamp = 'full' | 'started' | 'finished' | null;

export function SeatBoard({
  players,
  seats,
  meId,
  size = 'phone',
  stamp = null,
  nextIsYou = false,
  onRemove,
}: {
  players: SeatPlayer[];
  seats: number;
  /** This phone's player: their seat is picked out. */
  meId?: number;
  size?: 'phone' | 'tv';
  stamp?: SeatStamp;
  /** On a phone about to join: the first empty seat is drawn as theirs. */
  nextIsYou?: boolean;
  /** The host's phone in the lobby: a person can be taken out of their seat. */
  onRemove?: (playerId: number) => void;
}) {
  const [confirming, setConfirming] = useState<number | null>(null);
  const tv = size === 'tv';
  const S = tv
    ? { grid: 'grid-cols-3 gap-[1.2vw]', tile: 'h-[13vh] px-[1.4vw] gap-[1vw]', num: 'text-[clamp(1rem,1.5vw,1.5rem)]', name: 'text-[clamp(1.6rem,3.2vw,3.2rem)]', mark: 'h-[6vh] w-[6vh]', chip: 'text-[clamp(0.8rem,1.1vw,1.1rem)]', stamp: 'text-[clamp(3rem,7vw,7rem)] border-[6px] px-[2vw]' }
    : { grid: 'grid-cols-1 gap-1.5', tile: 'h-12 px-3 gap-2.5', num: 'text-[14px]', name: 'text-2xl', mark: 'h-7 w-7', chip: '!text-[10px] !tracking-[0.08em]', stamp: 'text-5xl border-4 px-4' };

  const taken = players.length;
  const firstFree = taken;

  return (
    <div>
      <div className={`flex items-baseline justify-between ${LABEL} text-ink-fade ${tv ? 'text-[clamp(0.8rem,1.2vw,1.2rem)]' : ''}`}>
        <span>Seats</span>
        <span className="font-data normal-case tracking-normal">
          <span className="text-ink">{Math.min(taken, seats)}</span> / {seats}
        </span>
      </div>
      <div className="relative mt-2">
        <ol className={`grid ${S.grid}`}>
          {Array.from({ length: seats }, (_, i) => {
            const p = players[i];
            const num = <span className={`w-[1.2em] shrink-0 font-data ${S.num} text-ink-fade`}>{i + 1}</span>;
            if (!p) {
              const yours = nextIsYou && i === firstFree && !stamp;
              return (
                <li key={`free-${i}`} className={`flex items-center border-2 border-dashed ${S.tile} ${yours ? 'border-overprint' : 'border-ink/25'}`}>
                  {num}
                  <span className="flex flex-1 justify-center">
                    <PersonMark className={`${S.mark} ${yours ? 'text-overprint' : 'text-ink/25'}`} />
                  </span>
                  <span className="sr-only">{yours ? 'Your seat' : 'Free seat'}</span>
                </li>
              );
            }
            if (p.is_bot) {
              return (
                <li key={p.id} className={`flex animate-seat-in items-center border border-ink/30 motion-reduce:animate-none ${S.tile}`}>
                  {num}
                  <CpuMark size={S.mark} className="text-ink-fade" />
                  <span className={`min-w-0 flex-1 truncate font-display ${S.name} uppercase text-ink-fade`}>{p.name}</span>
                </li>
              );
            }
            const me = p.id === meId;
            const removable = onRemove && !p.is_host;
            return (
              <li key={p.id} className={`relative flex animate-seat-in items-center bg-stock-lit motion-reduce:animate-none ${S.tile} ${me ? 'border-2 border-overprint' : 'border border-ink'}`}>
                {num}
                {confirming === p.id ? (
                  <span className="flex flex-1 items-center justify-end gap-2">
                    <button type="button" onClick={() => { setConfirming(null); onRemove?.(p.id); }} className={`${LABEL} bg-ink px-2.5 py-1.5 text-stock-lit`}>
                      Remove
                    </button>
                    <button type="button" onClick={() => setConfirming(null)} className={`${LABEL} px-2 py-1.5 text-ink-fade underline`}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <>
                    <span className={`min-w-0 flex-1 truncate font-display ${S.name} uppercase`}>{p.name}</span>
                    {me && tv && <span className={`${LABEL} ${S.chip} shrink-0 bg-overprint px-1 py-px text-stock-lit`}>You</span>}
                    {p.is_host && !me && tv && <span className={`${LABEL} ${S.chip} shrink-0 border border-ink-fade px-1 py-px text-ink-fade`}>Host</span>}
                    {removable && (
                      <button type="button" onClick={() => setConfirming(p.id)} aria-label={`Remove ${p.name}`} className="-mr-1 shrink-0 px-1.5 text-xl leading-none text-ink-fade hover:text-ink">
                        &times;
                      </button>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ol>
        {stamp && (
          <p
            className={`pointer-events-none absolute left-1/2 top-1/2 animate-stamp-in whitespace-nowrap border-overprint bg-stock-lit/90 font-display uppercase leading-none tracking-[0.06em] text-overprint motion-reduce:animate-none ${S.stamp} py-1`}
            style={{ transform: 'translate(-50%, -50%) rotate(-8deg)' }}
          >
            {stamp === 'full' ? 'Full' : stamp === 'started' ? 'Kicked off' : 'Finished'}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * What pressing Start will do, drawn: a solid person for each person in, a computer for each seat
 * still empty. The host sees who the computer will play for before committing (2026-11-29).
 */
export function SeatStrip({ people, seats }: { people: number; seats: number }) {
  const computers = Math.max(0, seats - people);
  return (
    <div className="flex flex-col items-center">
      <div className="flex items-center gap-1.5" aria-hidden="true">
        {Array.from({ length: Math.min(people, seats) }, (_, i) => <PersonMark key={`p${i}`} solid className="h-8 w-8 text-ink" />)}
        {computers > 0 && <span className="mx-1 font-display text-2xl text-ink-fade">+</span>}
        {Array.from({ length: computers }, (_, i) => <CpuMark key={`c${i}`} size="h-8 w-8" className="text-ink-fade" />)}
      </div>
      <p className="mt-2 text-[15px] text-ink-fade">
        {people} {people === 1 ? 'person' : 'people'}
        {computers > 0 && <> + {computers} computer</>}
      </p>
    </div>
  );
}
