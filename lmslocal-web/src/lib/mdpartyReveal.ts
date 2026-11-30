'use client';

/*
  The Matchday Party reveal's clock, shared by every screen (docs/matchday-party.md §6).

  ONE MATCH AT A TIME (2026-11-24). All ten playing out at once was a wall of numbers: nobody could
  follow ten scores in fifty seconds or tell whom to watch. So the round is revealed match by match,
  each in three parts - who predicted each side, the ninety minutes, full time - like a results show
  reading the scores out. The rules and the coupon are unchanged.

  ONE CLOCK FOR THE WHOLE ROOM. Every screen works out where the reveal is from the moment the server
  locked the round (round.locked_at) against the server's clock (server_now), never from when it
  loaded. The TV and every phone show the same match and the same goal at the same moment, and a
  refreshed screen comes back at the right point.

  HALF TIME IS A PAUSE (2026-11-25): the clock holds at 45' for a moment with the score up, a beat of
  tension in every match. And the PLAYERS' LEAGUE moves after every match (liveStandings), so everyone
  can see where they stand all the way through the round rather than adding up their own points.
*/

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PartyFixture } from '@/lib/api';

/*
  ONE MATCH AT A TIME, PREDICTED AS WELL AS PLAYED (2026-11-30). Each match is predicted on its own and
  kicks off on its own (fixture.locked_at); on screen it runs countdown, intro, two halves with a pause,
  full time. When it has run, the next match takes predictions. The server mirrors REVEAL_MS
  (services/mdParty.js) to know when the next match opens, so the two must agree.
*/
export const PREROLL_MS = 3000;   // "Kick-off in 3", every match (4 s once a round until 2026-11-30)
// Slowed by about a third on 2026-11-25 (15 s a match to 19.5 s): at the old pace it felt frantic,
// goals landing on top of each other.
export const INTRO_MS = 4500;     // the fixture and who predicted each side (3 s until 2026-11-25)
export const HALF_MS = 5500;      // each half of forty-five minutes
export const HALFTIME_MS = 2000;  // the pause at half time
export const RESULT_MS = 5500;    // full time and the league moving; lengthened from 3.5 s (2026-11-25)
export const MATCH_MS = INTRO_MS + HALF_MS + HALFTIME_MS + HALF_MS + RESULT_MS;
/** One match on screen, from its kick-off to the end of its full time. */
export const REVEAL_MS = PREROLL_MS + MATCH_MS;

/** 'choosing': the match is taking predictions. 'done': the round's last match has finished. */
export type RevealPhase = 'choosing' | 'countdown' | 'intro' | 'play' | 'halftime' | 'result' | 'done';

export type RevealPosition = {
  phase: RevealPhase;
  /** The match on screen, 0-based. The last match once done. */
  index: number;
  /** 0 to 90 within the match; 90 from its result onwards. */
  minute: number;
  /** Seconds to kick-off, during the countdown. */
  countdown: number;
  /** Milliseconds since this match kicked off, for anything timed off the clock. */
  elapsed: number;
  /** How many of the round's matches have reached full time. */
  revealed: number;
};

/** Where one match is, `elapsed` ms after it kicked off. */
function matchPhase(elapsed: number): Pick<RevealPosition, 'phase' | 'minute' | 'countdown'> {
  if (elapsed < PREROLL_MS) return { phase: 'countdown', minute: 0, countdown: Math.ceil((PREROLL_MS - elapsed) / 1000) };
  let t = elapsed - PREROLL_MS;
  if (t < INTRO_MS) return { phase: 'intro', minute: 0, countdown: 0 };
  t -= INTRO_MS;
  if (t < HALF_MS) return { phase: 'play', minute: Math.min(45, Math.floor((t / HALF_MS) * 45) + 1), countdown: 0 };
  t -= HALF_MS;
  if (t < HALFTIME_MS) return { phase: 'halftime', minute: 45, countdown: 0 };
  t -= HALFTIME_MS;
  if (t < HALF_MS) return { phase: 'play', minute: Math.min(90, 46 + Math.floor((t / HALF_MS) * 45)), countdown: 0 };
  return { phase: 'result', minute: 90, countdown: 0 };
}

/**
 * Where the round is at `now` (ms, on the server's clock): the first match still on screen - taking
 * predictions, or playing - or 'done' once the last has run.
 */
export function roundPositionAt(fixtures: { locked_at: string | null }[], now: number): RevealPosition {
  for (let index = 0; index < fixtures.length; index++) {
    const lockedAt = fixtures[index].locked_at;
    if (!lockedAt) return { phase: 'choosing', index, minute: 0, countdown: 0, elapsed: 0, revealed: index };
    const elapsed = now - Date.parse(lockedAt);
    if (elapsed < REVEAL_MS) {
      const p = matchPhase(elapsed);
      return { ...p, index, elapsed, revealed: index + (p.phase === 'result' ? 1 : 0) };
    }
  }
  return { phase: 'done', index: Math.max(0, fixtures.length - 1), minute: 90, countdown: 0, elapsed: REVEAL_MS, revealed: fixtures.length };
}

/** Where the round is, ticking. `offsetMs` is clockOffset(server_now). */
export function useRoundPosition(fixtures: { locked_at: string | null }[], offsetMs: number, tickMs = 100): RevealPosition {
  const key = fixtures.map((f) => f.locked_at ?? '-').join('|');
  const compute = useCallback(() => roundPositionAt(fixtures, Date.now() + offsetMs),
    // `key` stands for the fixtures' kick-off times, which is all the position depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, offsetMs]);
  const [position, setPosition] = useState<RevealPosition>(compute);
  useEffect(() => {
    setPosition(compute());
    const id = setInterval(() => setPosition(compute()), tickMs);
    return () => clearInterval(id);
  }, [compute, tickMs]);
  return position;
}

/** The moment (ms after its match kicked off) a goal at `minute` goes in. */
export function goalMoment(minute: number): number {
  const kickOff = PREROLL_MS + INTRO_MS;
  if (minute <= 45) return kickOff + ((minute - 1) / 45) * HALF_MS;
  return kickOff + HALF_MS + HALFTIME_MS + ((minute - 46) / 45) * HALF_MS;
}

/** The difference between the server's clock and this device's, from a state response. */
export function clockOffset(serverNow: string | undefined): number | null {
  if (!serverNow) return null;
  const t = Date.parse(serverNow);
  return Number.isNaN(t) ? null : t - Date.now();
}

/** A fixture's score at a minute. */
export function scoreAt(fixture: PartyFixture, minute: number): { home: number; away: number } {
  const goals = fixture.result?.goals ?? [];
  return {
    home: goals.filter((g) => g.side === 'home' && g.minute <= minute).length,
    away: goals.filter((g) => g.side === 'away' && g.minute <= minute).length,
  };
}

/*
  NO SCORING HERE (2026-11-30). Each match's points come from the server with who predicted it
  (crowd.points, worked out by pointsFor in lmslocal-server/services/mdParty.js, the one rule). The
  screens used to keep a copy of the rule; a website deployed without its server then scored the
  match on screen one way on top of a total scored the other, and the league jumped about.
  For the same reason the league no longer moves on every goal (switched off since 2026-11-25): what a
  match would pay if it ended now is scoring, and only the server scores.
*/
export type Crowd = {
  fixture_id: number;
  home: number[];
  away: number[];
  /** Whose banker this match is. */
  bankers?: number[];
  /** What each player who predicted it scores on it, by player id, banker included. */
  points?: Record<string, number>;
};

export type StandingRow = {
  player_id: number; name: string;
  /** Earlier rounds plus the matches of this round that have reached full time. */
  points: number;
  round_points: number; position: number; move: number;
};

/*
  The players' league as it stands after `revealed` matches of this round: each player's points from
  earlier rounds (their table total less this round's, which the server already counts), plus the
  points of the matches revealed so far. Level on points shares a position. `move` is the places
  gained (+) or lost (-) on the last match revealed, for the arrows.
*/
export function liveStandings(
  table: { player_id: number; name: string; points: number; round_points: number }[],
  fixtures: PartyFixture[],
  crowd: Crowd[] | null,
  revealed: number
): StandingRow[] {
  const rank = (count: number) => {
    const points = new Map(table.map((p) => [p.player_id, p.points - p.round_points]));
    const round = new Map(table.map((p) => [p.player_id, 0]));
    fixtures.slice(0, count).forEach((f) => {
      const c = crowd?.find((x) => x.fixture_id === f.id);
      for (const [id, pts] of Object.entries(c?.points ?? {})) {
        const player = Number(id);
        if (!points.has(player)) continue;
        points.set(player, points.get(player)! + pts);
        round.set(player, round.get(player)! + pts);
      }
    });
    const rows = table
      .map((p) => ({ player_id: p.player_id, name: p.name, points: points.get(p.player_id)!, round_points: round.get(p.player_id)! }))
      .sort((x, y) => y.points - x.points || x.name.localeCompare(y.name));
    let position = 0;
    return rows.map((r, i) => {
      if (i === 0 || rows[i - 1].points !== r.points) position = i + 1;
      return { ...r, position };
    });
  };
  const now = rank(revealed);
  // Arrows compare the last full time against the one before it.
  const before = new Map(rank(Math.max(0, revealed - 1)).map((r) => [r.player_id, r.position]));
  return now.map((r) => ({ ...r, move: revealed === 0 ? 0 : (before.get(r.player_id) ?? 0) - r.position }));
}

/** "1st", "2nd", "3rd", "11th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/*
  The teleprinter's sounds: a soft tick per character and a two-note chime per goal, made on the fly
  with the Web Audio API so there is nothing to download. Played on the TV only (§6). A browser lets
  a page make sound only after a tap on it.
*/
export function useTeleprinterSound(enabled: boolean) {
  const ctx = useRef<AudioContext | null>(null);
  const get = useCallback(() => {
    if (!enabled || typeof window === 'undefined') return null;
    if (!ctx.current) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx.current = new Ctor();
    }
    if (ctx.current.state === 'suspended') ctx.current.resume().catch(() => {});
    return ctx.current;
  }, [enabled]);

  const tick = useCallback(() => {
    const ac = get();
    if (!ac) return;
    const t = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'square';
    osc.frequency.value = 1800 + Math.random() * 400;
    gain.gain.setValueAtTime(0.025, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
    osc.connect(gain).connect(ac.destination);
    osc.start(t);
    osc.stop(t + 0.02);
  }, [get]);

  const chime = useCallback(() => {
    const ac = get();
    if (!ac) return;
    const t = ac.currentTime;
    [880, 1318.5].forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = t + i * 0.12;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.6);
      osc.connect(gain).connect(ac.destination);
      osc.start(start);
      osc.stop(start + 0.65);
    });
  }, [get]);

  useEffect(() => () => { ctx.current?.close().catch(() => {}); }, []);
  return { tick, chime };
}
