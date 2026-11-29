'use client';

/*
  Matchday Party — the phone screen (docs/matchday-party.md §3).

  ONE SCREEN FOR EVERY PLAYER, host included, and the same game whatever the number of players: the
  real engine and routes, six seats in a room. Playing alone is simply a room with only
  the host in it - there is no solo mode (Andreas, 2026-11-24).

  - The HOST creates the game (signed in; preview hosts only) and gets the controls.
  - EVERYONE ELSE joins with the room code and a name, no account. /mdparty?code=ABCDE (the QR code
    and the invite link) fills the code in.

  JOINING IS SEEN, NOT READ (2026-11-29, §5). A phone with a code shows the game's six seats before
  anyone types - who is in, which seats are free - and then asks only for a name. A full game, or one
  that has kicked off, shows the same seats with a stamp across them and asks for nothing. The host's
  lobby is the same seats, the QR code and an invite link, and Start drawn as what it will do: the
  people in, and a computer for each seat still empty. No computer player exists until Start.

  Each device keeps its room code and player token in localStorage (mdparty_session), so a refresh
  carries on the same game. The page polls the room's state every two seconds with the version it
  already has, so an idle poll is one cheap read.

  Still to come (phases 3-4): the TV view with the vidiprinter and sound, and the finished design.
  Words follow docs/matchday.md §2: "predict" and "prediction", never "pick" or any betting word.
*/

import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { partyApi, type PartyState, type PartyFixture, type PartyPlayersRow } from '@/lib/api';
import CardStrip, { type StripFixture, type TapOutcome } from '@/components/coupon/CardStrip';
import TvReveal from '@/components/mdparty/TvReveal';
import { Confetti } from '@/components/mdparty/Celebration';
import { clockOffset, ordinal, useRevealPosition } from '@/lib/mdpartyReveal';
import { outcomeWord, signedPoints } from '@/lib/games';
import { LABEL, EYEBROW, HEADING, PANEL, BTN_PRIMARY, BTN_OUTLINE } from '@/lib/design';
import { PlayerName, SeatBoard, SeatStrip, type SeatStamp } from '@/components/mdparty/Seats';
import PointsRules from '@/components/mdparty/PointsRules';

const SESSION_KEY = 'mdparty_session';
type Session = { code: string; player_token: string };

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

// This browser's coupon not yet sent, for one game and round (2026-11-29). Cleared when it is sent;
// a draft for another game or round is ignored and overwritten.
const DRAFT_KEY = 'mdparty_draft';
type Draft = { code: string; round: number; coupon: Record<number, number>; banker: number | null };

function loadDraft(code: string | undefined, round: number): Draft | null {
  if (!code) return null;
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null') as Draft | null;
    return d && d.code === code && d.round === round ? d : null;
  } catch {
    return null;
  }
}

/*
  A party fixture as a card in the shared strip (components/coupon/CardStrip.tsx, the same cards as
  Matchday). Team ids are the keys. `chosen` comes from this phone's coupon while the round is open,
  and from the predictions the server holds once it has locked.
*/
function toStripFixture(f: PartyFixture, chosen: number | undefined, banker = false): StripFixture {
  const winner = !f.result || f.result.home_goals === f.result.away_goals
    ? null
    : f.result.home_goals > f.result.away_goals ? f.home : f.away;
  const score = f.result ? `${f.result.home_goals}–${f.result.away_goals}` : '';
  const resultKey = !f.result ? null : winner ? String(winner.id) : 'DRAW';
  const chosenKey = chosen === undefined ? null : String(chosen);
  const points = !f.result || chosenKey === null ? null : resultKey === 'DRAW' ? 1 : resultKey === chosenKey ? 3 : 0;
  return {
    id: f.id,
    home: { key: String(f.home.id), name: f.home.name, form: f.home.form },
    away: { key: String(f.away.id), name: f.away.name, form: f.away.form },
    chosen: chosenKey,
    banker,
    resultText: f.result ? (winner ? `${winner.name} won ${score}` : `Draw ${score}`) : null,
    outcome: points === null ? null : { word: outcomeWord(chosenKey, resultKey), points: signedPoints(points) },
  };
}

function League({ table, meId, final, bots }: { table: PartyPlayersRow[]; meId: number | undefined; final: boolean; bots: Set<number> }) {
  return (
    <div className="mt-8">
      <h2 className={`${HEADING} text-3xl`}>{final ? 'Final table' : 'The league'}</h2>
      <table className="mt-4 w-full text-left text-[16px]">
        <thead>
          <tr className={`${LABEL} text-ink-fade`}>
            <th className="py-2">#</th><th>Player</th><th className="text-right">Round</th><th className="text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {table.map((p) => (
            <tr key={p.player_id} className={`border-t border-ink/20 ${p.player_id === meId ? 'font-semibold' : ''}`}>
              <td className="py-2 font-data">{p.position}</td>
              <td><PlayerName name={p.name} bot={bots.has(p.player_id)} /></td>
              <td className="text-right font-data text-moss">{p.round_points < 0 ? `\u2212${-p.round_points}` : `+${p.round_points}`}</td>
              <td className="text-right font-data text-lg">{p.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function PartyPage() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [state, setState] = useState<PartyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rounds, setRounds] = useState(2);
  const [coupon, setCoupon] = useState<Record<number, number>>({});
  // This round's banker on this phone: one of the coupon's own predictions, or none (§2).
  const [banker, setBanker] = useState<number | null>(null);
  // The coupon is two steps: the cards, then the banker on a screen of its own (2026-11-25). A banker
  // button on each card went by too fast - the cards move on after a tap - and choosing a banker
  // means comparing the predictions, which one card at a time cannot show.
  const [step, setStep] = useState<'cards' | 'banker'>('cards');
  // The pause between the last tap and the banker screen: the Next button is not shown in it, or it
  // flashes up and is gone (2026-11-29).
  const [advancing, setAdvancing] = useState(false);
  const [couponRound, setCouponRound] = useState(0);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joinName, setJoinName] = useState('');
  // The game a phone is about to join, looked up by its code before anyone types a name, so the
  // seats are on screen first (2026-11-29). Polled, so a seat filling elsewhere shows here too.
  const [lookCode, setLookCode] = useState<string | null>(null);
  const [look, setLook] = useState<PartyState | null>(null);
  const [lookMissing, setLookMissing] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const versionRef = useRef<number | undefined>(undefined);
  // This device's clock against the server's, so the reveal runs on the room's one clock (§6).
  const [offsetMs, setOffsetMs] = useState(0);

  // Arriving from the create wizard (/mdparty?new=1): the host means to start a game, so this opens
  // on the start screen rather than resuming. A game of theirs still in play is offered as a Resume
  // link, not entered - one game at a time, and creating a new one ends it (create-mdparty-room).
  const [startingNew, setStartingNew] = useState(false);
  // `session` is null when the game was found by the host's account, not this browser (2026-11-29):
  // resuming it then asks for a new seat key (resume-mdparty-game).
  const [resumable, setResumable] = useState<{ code: string; round: number; of: number; session: Session | null } | null>(null);
  // Said on the start screen after the host ended a game, so ending is seen to have worked.
  const [notice, setNotice] = useState<string | null>(null);

  const forgetSession = useCallback(() => {
    localStorage.removeItem(SESSION_KEY);
    versionRef.current = undefined;
    setState(null);
    setSession(null);
  }, []);

  // Players need no account, so there is no sign-in gate here; only creating a game asks for one.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromLink = params.get('code');
    if (fromLink) {
      setJoinCode(fromLink.toUpperCase());
      setLookCode(fromLink.trim().toUpperCase());
    }
    const saved = loadSession();
    if (params.get('new') !== null) {
      setStartingNew(true);
      // Starting a new game ends the host's other one (create-mdparty-room), so a game in play is
      // always said here first - found by account when this browser does not hold it (2026-11-29).
      const byAccount = () => {
        if (!localStorage.getItem('jwt_token')) return;
        partyApi.mine()
          .then((res) => {
            const g = res.data.return_code === 'SUCCESS' ? res.data.game : null;
            if (g) setResumable({ code: g.code, round: g.current_round, of: g.rounds_total, session: null });
          })
          .catch(() => {});
      };
      if (!saved) { byAccount(); return; }
      // Only a game still in play is worth resuming.
      partyApi.state(saved.code, saved.player_token)
        .then((res) => {
          const r = res.data.return_code === 'SUCCESS' ? res.data.room : null;
          if (r && r.state !== 'finished' && res.data.me) {
            setResumable({ code: r.code, round: r.current_round, of: r.rounds_total, session: saved });
            return;
          }
          localStorage.removeItem(SESSION_KEY);
          byAccount();
        })
        .catch(byAccount);
      return;
    }
    // A link to a different game (a new QR scanned) wins over the one this phone remembers.
    if (saved && fromLink && saved.code !== fromLink.trim().toUpperCase()) return;
    setSession(saved);
  }, []);

  /*
    dropIfFinished: a finished game is not reopened. Set when the page first loads a remembered game
    (coming back to /mdparty later starts afresh) - not on the live poll, so the final table of a
    game that has just finished stays on screen until the player leaves or presses New game.
  */
  const refresh = useCallback(async (s: Session, force = false, dropIfFinished = false) => {
    try {
      const res = await partyApi.state(s.code, s.player_token, force ? undefined : versionRef.current);
      const data = res.data;
      if (data.return_code === 'PARTY_NOT_FOUND' || (dropIfFinished && data.room?.state === 'finished')) {
        forgetSession();
        return;
      }
      if (data.return_code !== 'SUCCESS' || data.unchanged) return;
      // Taken out of the game by the host: this phone holds no seat any more, so it is back at the
      // game's seats, as anyone arriving with the code would be.
      if (data.token_valid === false) {
        forgetSession();
        setJoinCode(s.code);
        setLookCode(s.code);
        return;
      }
      versionRef.current = data.room?.version;
      const offset = clockOffset(data.server_now);
      if (offset !== null) setOffsetMs(offset);
      setState(data);
    } catch {
      // A missed poll is retried two seconds later; nothing to tell anyone.
    }
  }, [forgetSession]);

  useEffect(() => {
    if (!session) return;
    refresh(session, true, true);
    const id = setInterval(() => refresh(session), 2000);
    return () => clearInterval(id);
  }, [session, refresh]);

  // The game behind a code, for a phone that has not joined it yet.
  const lookUp = useCallback(async (c: string) => {
    try {
      const res = await partyApi.state(c);
      if (res.data.return_code === 'PARTY_NOT_FOUND') { setLookMissing(true); setLook(null); return; }
      if (res.data.return_code !== 'SUCCESS' || res.data.unchanged) return;
      setLookMissing(false);
      setLook(res.data);
    } catch {
      // Retried on the next poll.
    }
  }, []);

  useEffect(() => {
    if (session || startingNew || !lookCode) return;
    setLook(null);
    setLookMissing(false);
    lookUp(lookCode);
    const id = setInterval(() => lookUp(lookCode), 2000);
    return () => clearInterval(id);
  }, [session, startingNew, lookCode, lookUp]);

  const otherCode = () => {
    setLookCode(null);
    setLook(null);
    setLookMissing(false);
    setJoinCode('');
    setNameError(null);
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  };

  // A fresh coupon for each round, seeded from this browser's unsent taps for this round if it has
  // any, else from anything already sent.
  useEffect(() => {
    const round = state?.round;
    if (!round || round.number === couponRound) return;
    const draft = loadDraft(state?.room?.code, round.number);
    const seeded: Record<number, number> = {};
    for (const [fixtureId, teamId] of Object.entries(draft?.coupon ?? round.my_predictions)) seeded[Number(fixtureId)] = Number(teamId);
    setCoupon(seeded);
    setBanker(draft ? draft.banker : round.my_banker ?? null);
    setStep('cards');
    setCouponRound(round.number);
  }, [state?.round, state?.room?.code, couponRound]);

  // Taps are kept in the browser as they are made (2026-11-29): the server only has the coupon once
  // the banker sends it, so a refresh or a trip to the dashboard mid-coupon used to lose them.
  useEffect(() => {
    const code = state?.room?.code;
    if (!code || !couponRound || state?.round?.number !== couponRound || state?.room?.state !== 'open') return;
    if (Object.keys(coupon).length === 0) { localStorage.removeItem(DRAFT_KEY); return; }
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ code, round: couponRound, coupon, banker } satisfies Draft));
  }, [coupon, banker, couponRound, state?.room?.code, state?.room?.state, state?.round?.number]);

  const act = async (fn: () => Promise<{ data: { return_code: string; message?: string } }>) => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fn();
      if (res.data.return_code !== 'SUCCESS') setError(res.data.message || res.data.return_code);
      await refresh(session, true);
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const startSession = (s: Session) => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    versionRef.current = undefined;
    setCouponRound(0);
    setResumable(null);
    setNotice(null);
    setSession(s);
    // Drop ?new=1 (and ?code=) once in a game, so a refresh resumes it rather than reopening the
    // start screen with a Resume link (2026-11-27).
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  };

  // Back into the game in progress: this browser's own seat key, or a new one for the host's seat
  // when the game was found by account (signing out any other browser holding it).
  const resumeGame = async () => {
    if (!resumable) return;
    if (resumable.session) { startSession(resumable.session); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await partyApi.resume(resumable.code);
      if (res.data.return_code === 'SUCCESS' && res.data.code && res.data.player_token) {
        startSession({ code: res.data.code, player_token: res.data.player_token });
      } else {
        setResumable(null);
        setError(res.data.message || res.data.return_code);
      }
    } catch {
      setError('Could not get back into the game. Try again.');
    }
    setBusy(false);
  };

  // Ending is final: the game is forgotten on this device and the host is back at the start.
  const endGame = async () => {
    if (!session || !state?.room) return;
    setBusy(true);
    setError(null);
    try {
      const res = await partyApi.end(state.room.code);
      if (res.data.return_code === 'SUCCESS' || res.data.return_code === 'INVALID_STATE') {
        forgetSession();
        setConfirmEnd(false);
        setStartingNew(true);
        setNotice('Game ended.');
      } else {
        setError(res.data.message || res.data.return_code);
      }
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const joinGame = async () => {
    if (!lookCode) return;
    setBusy(true);
    setError(null);
    setNameError(null);
    try {
      const res = await partyApi.join(lookCode, joinName);
      const rc = res.data.return_code;
      if (rc === 'SUCCESS' && res.data.player_token) {
        setLookCode(null);
        setLook(null);
        startSession({ code: lookCode, player_token: res.data.player_token });
      } else if (rc === 'ROOM_FULL' || rc === 'GAME_ALREADY_STARTED' || rc === 'PARTY_NOT_FOUND') {
        // The last seat went, or the game kicked off, while this phone was typing: the seats say so.
        await lookUp(lookCode);
      } else if (rc === 'NAME_TAKEN' || rc === 'INVALID_NAME') {
        setNameError(res.data.message || rc);
      } else {
        setError(res.data.message || rc);
      }
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const createGame = async () => {
    // The host is a signed-in user (§3); a player never needs to be.
    if (!localStorage.getItem('jwt_token')) {
      router.push('/login');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await partyApi.create(rounds);
      if (res.data.return_code === 'SUCCESS' && res.data.code && res.data.player_token) {
        startSession({ code: res.data.code, player_token: res.data.player_token });
      } else {
        setError(res.data.message || res.data.return_code);
      }
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const newGame = () => {
    forgetSession();
    setConfirmEnd(false);
    setStartingNew(true);
  };

  const room = state?.room;
  const me = state?.me;
  const isHost = me?.is_host === true;
  const round = state?.round;
  const submitted = state?.players?.find((p) => p.id === me?.player_id)?.submitted === true;
  const stillToSend = (state?.players ?? []).filter((p) => !p.submitted).map((p) => p.name);
  const everyoneSent = (state?.players?.length ?? 0) > 0 && stillToSend.length === 0;
  const lastRound = (room?.current_round ?? 0) >= (room?.rounds_total ?? 0);
  const seats = room?.seats ?? 6;
  const bots = new Set((state?.players ?? []).filter((p) => p.is_bot).map((p) => p.id));
  const hostName = state?.players?.find((p) => p.is_host)?.name ?? 'the host';
  const lobbyFull = room?.state === 'lobby' && (state?.players?.length ?? 0) >= seats;

  // The invite for someone not in the room: the phone's own share sheet (WhatsApp, Messages), or the
  // link copied where there is none. The same link as the QR code.
  const sendInvite = async () => {
    if (!room) return;
    const url = `${window.location.origin}/mdparty?code=${room.code}`;
    if (navigator.share) {
      try { await navigator.share({ title: 'Matchday Party', text: 'Join my Matchday Party game', url }); } catch { /* closed */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError(`Copy this link: ${url}`);
    }
  };
  // The join QR on the host's own phone too (2026-11-29), so a game without a TV needs no typing:
  // the others scan it off the host's screen. Same link and look as the TV's (mdparty/tv).
  const [joinQr, setJoinQr] = useState<string | null>(null);
  const lobbyCode = isHost && room?.state === 'lobby' ? room.code : null;
  useEffect(() => {
    if (!lobbyCode) { setJoinQr(null); return; }
    QRCode.toDataURL(`${window.location.origin}/mdparty?code=${lobbyCode}`, { margin: 1, width: 320, color: { dark: '#1c2620', light: '#00000000' } })
      .then(setJoinQr)
      .catch(() => setJoinQr(null));
  }, [lobbyCode]);
  // Tapping a banker sends the coupon (2026-11-27): it is the last decision, so a Send button after
  // it was a press for nothing. Every coupon has a banker; there is no "no banker" choice.
  const sendCoupon = async (bankerId: number) => {
    if (!room || !round || !session) return;
    setBanker(bankerId);
    await act(async () => {
      const res = await partyApi.setPredictions(room.code, session.player_token, round.number,
        Object.entries(coupon).map(([fixture_id, team_id]) => ({ fixture_id: Number(fixture_id), team_id })),
        bankerId);
      // Sent, so the server holds it now; a draft kept would only shadow it.
      if (res.data.return_code === 'SUCCESS') localStorage.removeItem(DRAFT_KEY);
      return res;
    });
    setStep('cards');
  };

  // The team this phone's banker is on, for the "Sent" line.
  const bankerFixture = banker === null ? undefined : state?.round?.fixtures.find((f) => f.id === banker);
  const bankerName = !bankerFixture || coupon[bankerFixture.id] === undefined
    ? null
    : coupon[bankerFixture.id] === bankerFixture.home.id ? bankerFixture.home.name : bankerFixture.away.name;
  // Whether the reveal has run its course, so the host's button can wait quietly until it has.
  const revealDone = useRevealPosition(round?.locked_at, offsetMs, round?.fixtures.length ?? 10, room?.state !== 'revealing', 500).phase === 'done';

  return (
    <div className="min-h-screen bg-stock font-body text-ink">
      <header className="border-b border-ink/30">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <Link href="/dashboard" className={`${LABEL} text-ink-fade hover:text-ink`}>
            &larr; Dashboard
          </Link>
          <span className={`${LABEL} text-overprint`}>Matchday Party &middot; preview</span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        {error && <p className="mb-6 border border-overprint p-3 text-[15px]">{error}</p>}
        {!session && notice && <p className="mb-6 border-l-2 border-ink/40 bg-stock-lit px-4 py-3 text-[16px]">{notice}</p>}

        {/* A game of the host's still in play, when they came to start a new one. */}
        {!session && resumable && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-ink/30 bg-stock-lit px-4 py-3">
            <p className="text-[16px]">
              You have game <span className="font-data">{resumable.code}</span> in progress
              {resumable.round > 0 && <> (round {resumable.round} of {resumable.of})</>}. Starting a new one ends it.
            </p>
            <button type="button" onClick={resumeGame} disabled={busy} className={`${LABEL} text-ink underline decoration-dotted underline-offset-4 hover:text-overprint disabled:opacity-50`}>
              Back to the game &rarr;
            </button>
          </div>
        )}

        {/* ------------------------------------------------------------ join */}
        {/* No code yet: one box, and the fifth letter looks the game up - no button to press. */}
        {!session && !startingNew && !lookCode && (
          <section className={`${PANEL} mb-8 p-6 sm:p-8`}>
            <p className={`${EYEBROW} text-overprint`}>Joining a game?</p>
            <h1 className={`${HEADING} mt-3 text-4xl`}>Type the game code</h1>
            <input
              value={joinCode}
              onChange={(e) => {
                const v = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5);
                setJoinCode(v);
                if (v.length === 5) setLookCode(v);
              }}
              placeholder="ABCDE"
              maxLength={5}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-label="Game code"
              className="mt-6 w-full max-w-xs rounded-sm border border-ink/40 bg-stock px-4 py-4 text-center font-data text-4xl uppercase tracking-[0.3em] placeholder:text-ink/20 focus:border-ink focus:outline-none"
            />
          </section>
        )}

        {/* A code: the game's seats first, then a name. Full or kicked off, the seats carry a stamp
            and nothing is asked for (2026-11-29). */}
        {!session && !startingNew && lookCode && (
          <section className={`${PANEL} p-5 sm:p-8`}>
            <div className="flex items-baseline justify-between gap-3">
              <p className={`${LABEL} text-ink-fade`}>Matchday Party &middot; <span className="font-data text-ink">{lookCode}</span></p>
              <button type="button" onClick={otherCode} className={`${LABEL} text-ink-fade underline decoration-dotted underline-offset-4 hover:text-ink`}>
                Other code
              </button>
            </div>
            {lookMissing ? (
              <div className="py-6 text-center">
                <p className="font-data text-5xl tracking-[0.2em] text-ink-fade line-through decoration-overprint decoration-4">{lookCode}</p>
                <p className="mt-4 text-[17px]">No game with this code.</p>
                <button type="button" onClick={otherCode} className={`${BTN_PRIMARY} mt-6 px-6 py-3 text-xl`}>
                  Type it again
                </button>
              </div>
            ) : !look?.room ? (
              <p className="py-12 text-center text-ink-fade">Finding the game&hellip;</p>
            ) : (() => {
              const lr = look.room;
              const lp = look.players ?? [];
              const n = lr.seats ?? 6;
              const stamp: SeatStamp = lr.state === 'finished' ? 'finished' : lr.state !== 'lobby' ? 'started' : lp.length >= n ? 'full' : null;
              return (
                <>
                  {stamp === null ? (
                    <form onSubmit={(e) => { e.preventDefault(); if (joinName.trim()) joinGame(); }} className="mt-5">
                      <label htmlFor="mdparty-name" className={`${LABEL} text-ink-fade`}>Your name</label>
                      <input
                        id="mdparty-name"
                        value={joinName}
                        onChange={(e) => { setJoinName(e.target.value); setNameError(null); }}
                        maxLength={20}
                        autoComplete="given-name"
                        enterKeyHint="go"
                        className="mt-2 w-full rounded-sm border border-ink/40 bg-stock px-4 py-3.5 font-data text-2xl focus:border-ink focus:outline-none"
                      />
                      {nameError && <p className="mt-2 border-l-2 border-overprint pl-3 text-[15px]">{nameError}</p>}
                      <button type="submit" disabled={busy || !joinName.trim()} className={`${BTN_PRIMARY} mt-4 block w-full px-7 py-3.5 text-2xl disabled:opacity-40`}>
                        Join
                      </button>
                    </form>
                  ) : (
                    <p className="mt-6 text-center text-[17px]">
                      {stamp === 'full' ? `All ${n} seats are taken.` : stamp === 'started' ? 'This game has already kicked off.' : 'This game has finished.'}
                    </p>
                  )}
                  {/* Under the name box (2026-11-29): on a phone the box is what the player came to fill in. */}
                  <div className={stamp === null ? 'mt-8' : 'mt-5'}>
                    <SeatBoard players={lp} seats={n} stamp={stamp} nextIsYou />
                  </div>
                </>
              );
            })()}
          </section>
        )}

        {/* ------------------------------------------------------------ setup */}
        {/* Only for a host who came to start one (Create competition, ?new=1, or after ending a game).
            A player at the code box saw it too and was sent to sign in (2026-11-29). */}
        {!session && startingNew && (
          <section className={`${PANEL} p-6 sm:p-8`}>
            <p className={`${EYEBROW} text-overprint`}>Hosting?</p>
            <h2 className={`${HEADING} mt-3 text-4xl`}>Start a Matchday Party</h2>
            <p className="mt-5 max-w-lg text-[17px] leading-relaxed">
              Predict the winner of six made-up Premier League matches a round. Points go on a
              table. Most points after the last round wins.
            </p>
            <p className="mt-3 max-w-lg text-[17px] leading-relaxed">
              Your players don&apos;t need an LMSLocal account and don&apos;t register: they join
              with the room code and a name.
            </p>
            <div className="mt-6 max-w-lg border-l-2 border-ink/30 pl-4">
              <PointsRules />
            </div>
            <p className={`${LABEL} mt-8 text-ink-fade`}>How many rounds?</p>
            <div className="mt-3 flex gap-3" role="radiogroup" aria-label="How many rounds">
              {[2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={rounds === n}
                  onClick={() => setRounds(n)}
                  className={`h-14 w-16 border font-display text-2xl ${rounds === n ? 'border-ink bg-ink text-stock-lit' : 'border-ink/30 hover:border-ink'}`}
                >
                  {n}
                </button>
              ))}
            </div>
            <button type="button" onClick={createGame} disabled={busy} className={`${BTN_PRIMARY} mt-8 px-7 py-3.5 text-2xl disabled:opacity-50`}>
              Create the game
            </button>
          </section>
        )}

        {session && !room && <p className="text-ink-fade">Loading the game&hellip;</p>}

        {room && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <p className={`${LABEL} text-ink-fade`}>
                  Game <span className="font-data text-ink">{room.code}</span>
                  {room.current_round > 0 && <> &middot; round {room.current_round} of {room.rounds_total}</>}
                </p>
              </div>
              {/* The host's controls, on every stage of the game: the TV can be opened at any point,
                  so its link is never only in the lobby (2026-11-25). */}
              {isHost && room.state !== 'finished' && (
                <span className="flex items-center gap-5">
                <a href={`/mdparty/tv?code=${room.code}`} target="_blank" rel="noopener noreferrer" className={`${LABEL} text-ink underline decoration-dotted underline-offset-4 hover:text-overprint`}>
                  Open TV screen &#8599;
                </a>
                {confirmEnd ? (
                  <span className="flex items-center gap-3">
                    <button type="button" onClick={endGame} disabled={busy} className={`${LABEL} text-overprint underline`}>
                      End the game
                    </button>
                    <button type="button" onClick={() => setConfirmEnd(false)} className={`${LABEL} text-ink-fade underline`}>
                      Keep playing
                    </button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirmEnd(true)} className={`${LABEL} text-ink-fade underline hover:text-ink`}>
                    End game
                  </button>
                )}
                </span>
              )}
            </div>

            {/* ------------------------------------------------------------ the end */}
            {/* First on the screen when the game is over: the winner gets "You won!" and confetti;
                everyone else where they finished and who won. No celebration for a game the host
                ended early - it was stopped, not won (2026-11-25). */}
            {room.state === 'finished' && (() => {
              const table = state?.players_table ?? [];
              const winners = table.filter((p) => p.position === 1);
              const mine = table.find((p) => p.player_id === me?.player_id);
              const iWon = !room.ended_early && mine?.position === 1;
              return (
                <section className={`${PANEL} relative mt-6 p-6 text-center sm:p-8`}>
                  {iWon && <Confetti pieces={60} />}
                  {room.ended_early ? (
                    <p className={`${HEADING} text-4xl`}>Game over</p>
                  ) : iWon ? (
                    <>
                      <p className="font-display text-lg uppercase tracking-[0.3em] text-overprint">{winners.length > 1 ? 'Joint champions' : 'Champion'}</p>
                      <p className="mt-1 font-display text-6xl uppercase leading-none">You won!</p>
                    </>
                  ) : (
                    <>
                      <p className={`${LABEL} text-ink-fade`}>You finished</p>
                      <p className="mt-1 font-display text-6xl uppercase leading-none">{mine ? `${ordinal(mine.position)}` : 'Full time'}</p>
                      {mine && table.length > 1 && <p className="mt-1 text-[16px] text-ink-fade">of {table.length}</p>}
                    </>
                  )}
                  {winners.length > 0 && (
                    <p className="mt-5 text-[17px]">
                      {room.ended_early ? 'Leading when it ended: ' : iWon ? '' : 'Winner: '}
                      {!iWon && <strong>{winners.map((w, i) => <span key={w.player_id}>{i > 0 ? ' & ' : ''}<PlayerName name={w.name} bot={bots.has(w.player_id)} /></span>)}</strong>}
                      {iWon && 'With '}
                      {winners[0].points} points.
                    </p>
                  )}
                  {/* A player is only ever a player (2026-11-29): New game sent them to sign in to host.
                      They get the code box instead, for the host's next game. */}
                  {isHost ? (
                    <button type="button" onClick={newGame} className={`${BTN_PRIMARY} mt-6 px-6 py-3 text-xl`}>
                      New game
                    </button>
                  ) : (
                    <button type="button" onClick={() => { forgetSession(); setConfirmEnd(false); setStartingNew(false); setLookCode(''); setJoinCode(''); }} className={`${BTN_PRIMARY} mt-6 px-6 py-3 text-xl`}>
                      Join another game
                    </button>
                  )}
                </section>
              );
            })()}

            {/* ------------------------------------------------------------ lobby */}
            {/* The seats are the lobby (2026-11-29): who is in, and what is still free. The host
                also gets the QR code and an invite link while a seat is free, and Start drawn as
                what it will do. Computer players are seated by Start and not before. */}
            {room.state === 'lobby' && (
              <section className="mt-6 space-y-6">
                <div className={`${PANEL} p-5 sm:p-6`}>
                  <SeatBoard
                    players={state?.players ?? []}
                    seats={seats}
                    meId={me?.player_id}
                    stamp={lobbyFull ? 'full' : null}
                    onRemove={isHost ? (id) => act(() => partyApi.remove(room.code, id)) : undefined}
                  />
                  {!isHost && (
                    <p className="mt-5 flex items-center justify-center gap-2.5 text-[16px] text-ink-fade">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-ink-fade motion-reduce:animate-none" aria-hidden="true" />
                      <span>Waiting for <strong className="text-ink">{hostName}</strong> to start</span>
                    </p>
                  )}
                </div>

                {isHost && !lobbyFull && (
                  <div className={`${PANEL} flex items-center gap-5 p-5 sm:p-6`}>
                    {joinQr && (
                      // eslint-disable-next-line @next/next/no-img-element -- a generated data URL, nothing to optimise
                      <img src={joinQr} alt={`QR code to join game ${room.code}`} className="h-36 w-36 shrink-0 sm:h-44 sm:w-44" />
                    )}
                    <div className="min-w-0">
                      <p className={`${LABEL} text-ink-fade`}>Scan to join</p>
                      <p className="mt-1 font-data text-4xl tracking-[0.15em]">{room.code}</p>
                      <button type="button" onClick={sendInvite} className={`${BTN_OUTLINE} mt-4`}>
                        {copied ? 'Link copied' : 'Send invite link'}
                      </button>
                    </div>
                  </div>
                )}

                {isHost && (
                  <div className="pt-2 text-center">
                    <SeatStrip people={state?.players?.length ?? 1} seats={seats} />
                    <button type="button" onClick={() => act(() => partyApi.start(room.code))} disabled={busy} className={`${BTN_PRIMARY} mt-4 block w-full px-7 py-3.5 text-2xl disabled:opacity-50`}>
                      Start the game
                    </button>
                    {/* How to get the TV screen up, folded away until asked for (2026-11-29): hosts
                        asked whether the TV needs anything special. It is a web page. */}
                    <details className="mt-5 text-left text-[15px]">
                      <summary className="cursor-pointer text-center text-[14px] text-ink-fade underline decoration-dotted underline-offset-4 hover:text-ink">
                        Showing it on a TV
                      </summary>
                      <div className="mt-3 border-l-2 border-ink/30 pl-4">
                        <p className="text-ink-fade">
                          The TV screen is a web page everyone can watch: who is in, who has sent, and the
                          matches and league as they play. You keep playing on your phone.
                        </p>
                        <ul className="mt-3 space-y-2">
                          <li><strong>Laptop on the TV (HDMI):</strong>{' '}
                            <a href={`/mdparty/tv?code=${room.code}`} target="_blank" rel="noopener noreferrer" className="underline decoration-dotted underline-offset-4 hover:text-overprint">open the TV screen</a>
                            {' '}and make it full screen.</li>
                          <li><strong>Smart TV:</strong> in its web browser, go to <span className="font-data">lmslocal.co.uk/mdparty/tv</span> and type <span className="font-data">{room.code}</span>.</li>
                          <li><strong>Casting:</strong> open the TV screen in Chrome and choose Cast.</li>
                        </ul>
                        <p className="mt-3 text-ink-fade">No TV? Not needed: every phone shows the matches.</p>
                      </div>
                    </details>
                  </div>
                )}
                {/* The rules while everyone waits for the seats to fill; not shown once the game is on. */}
                <div className={`${PANEL} p-5 sm:p-6`}>
                  <PointsRules />
                </div>
              </section>
            )}

            {/* ------------------------------------------------------------ coupon */}
            {/* The same cards as Matchday. A tap only changes this phone's coupon; Done sends it,
                and the round locks once everyone's is in (or the host locks it). */}
            {room.state === 'open' && round && (
              <section className="mx-auto mt-6 max-w-xl">
                {/* The host, once their own coupon is sent, sees only who is still to send and then
                    Kick off (2026-11-27). No cards to change. Kicking off without a player who has
                    not sent is a quiet link under their name, not the main action. */}
                {isHost && submitted && (
                  <div className="border border-ink bg-stock-lit p-6 text-center">
                    <p className={EYEBROW}>Round {round.number}</p>
                    {everyoneSent ? (
                      <>
                        <p className={`${HEADING} mt-2 text-3xl`}>Everyone&apos;s in</p>
                        <button type="button" onClick={() => act(() => partyApi.lock(room.code))} disabled={busy} className={`${BTN_PRIMARY} mt-5 block w-full px-7 py-3.5 text-2xl disabled:opacity-50`}>
                          Kick off
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="mt-2 text-[16px] text-ink-fade">Waiting for <strong className="text-ink">{stillToSend.join(', ')}</strong></p>
                        {/* A way past a player who never sends (2026-11-27). Their name is on the
                            TV and every phone, so the room knows who it is going without; they
                            score nothing this round. */}
                        <button type="button" onClick={() => act(() => partyApi.lock(room.code))} disabled={busy} className={`${LABEL} mt-5 text-ink-fade underline decoration-dotted underline-offset-4 hover:text-ink disabled:opacity-50`}>
                          Kick off without them
                        </button>
                      </>
                    )}
                  </div>
                )}
                {/* Sent is final (2026-11-29): a player who has sent waits here; no changing, so a
                    kick-off can never land mid-edit. */}
                {!isHost && submitted && (
                  <div className="border border-ink bg-stock-lit p-6 text-center">
                    <p className={EYEBROW}>Round {round.number}</p>
                    <p className={`${HEADING} mt-2 text-3xl`}>Sent</p>
                    {bankerName && <p className="mt-2 text-[16px]">Banker &#9733; <strong>{bankerName}</strong></p>}
                    <p className="mt-4 flex items-center justify-center gap-2.5 text-[16px] text-ink-fade">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-ink-fade motion-reduce:animate-none" aria-hidden="true" />
                      <span>{stillToSend.length > 0 ? <>Waiting for <strong className="text-ink">{stillToSend.join(', ')}</strong></> : 'Waiting for the host to kick off'}</span>
                    </p>
                  </div>
                )}
                {!submitted && (<>
                {step === 'cards' && (<>
                <p className={EYEBROW}>Round {round.number}</p>
                <h2 className={`${HEADING} mt-1 text-3xl`}>Your predictions</h2>
                </>)}
                {step === 'cards' && <p className="mb-4 mt-3 text-[15px] text-ink-fade">
                  Tap the team you think will win.
                </p>}
                {step === 'cards' && (
                <CardStrip
                  fixtures={round.fixtures.map((f) => toStripFixture(f, coupon[f.id], banker === f.id))}
                  editable
                  placementKey={round.number}
                  onTap={(index, teamKey): TapOutcome => {
                    const fixtureId = round.fixtures[index].id;
                    const teamId = Number(teamKey);
                    const takingBack = coupon[fixtureId] === teamId;
                    setCoupon((c) => {
                      const next = { ...c };
                      if (takingBack) delete next[fixtureId];
                      else next[fixtureId] = teamId;
                      return next;
                    });
                    // A banker on a match taken back goes with it: there is nothing left to bank.
                    if (takingBack && banker === fixtureId) setBanker(null);
                    // The tap that completes the coupon goes straight to the banker (2026-11-27):
                    // stopping on a "Next" button was a press for nothing. A short pause lets the
                    // last card's pick register on screen first.
                    const wasComplete = round.fixtures.every((f) => coupon[f.id] !== undefined);
                    const nowComplete = !takingBack && round.fixtures.every((f) => f.id === fixtureId || coupon[f.id] !== undefined);
                    if (nowComplete && !wasComplete) {
                      setAdvancing(true);
                      setTimeout(() => { setAdvancing(false); setStep('banker'); window.scrollTo({ top: 0 }); }, 450);
                    }
                    return takingBack ? 'cleared' : 'chosen';
                  }}
                  requireAll
                  done={advancing ? undefined : {
                    // Every match is picked (§2), then the banker.
                    label: 'Next: your banker',
                    busy,
                    onClick: () => {
                      setStep('banker');
                      window.scrollTo({ top: 0 });
                    },
                  }}
                />
                )}

                {/* The banker: one decision, with every prediction in view. Pared down on 2026-11-27:
                    a heading, one line of rule, the picks, Send. */}
                {step === 'banker' && (
                  <div>
                    <h2 className={`${HEADING} text-3xl`}>&#9733; Pick your banker</h2>
                    <p className="mt-1 text-[15px] text-ink-fade">Its points count double. Tap one to send.</p>
                    <ul className="mt-4 space-y-2" role="radiogroup" aria-label="Your banker">
                      {round.fixtures.filter((f) => coupon[f.id] !== undefined).map((f) => {
                        const team = coupon[f.id] === f.home.id ? f.home : f.away;
                        const chosen = banker === f.id;
                        return (
                          <li key={f.id}>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={chosen}
                              disabled={busy}
                              onClick={() => sendCoupon(f.id)}
                              className={`flex w-full items-center gap-2 border px-3 py-2.5 transition-colors ${
                                chosen ? 'border-overprint bg-overprint text-stock-lit' : 'border-ink/25 bg-stock-lit hover:border-ink'
                              }`}
                            >
                              {/* The fixture as it is played, home first, the predicted team solid and the
                                  other faded (2026-11-29): home and away seen, not read. */}
                              {[f.home, f.away].map((t, i) => (
                                <span key={t.id} className={`flex min-w-0 flex-1 items-center gap-2 ${i === 0 ? 'justify-end' : ''}`}>
                                  {i === 1 && <span className={`shrink-0 text-[13px] ${chosen ? 'text-stock-lit/70' : 'text-ink-fade'}`}>v</span>}
                                  <span className={`truncate font-display text-xl uppercase ${
                                    t.id === team.id ? '' : chosen ? 'text-stock-lit/45' : 'text-ink/30'
                                  } ${i === 0 ? 'text-right' : ''}`}>{t.name}</span>
                                </span>
                              ))}
                              <span className={`w-9 shrink-0 text-right text-[13px] ${chosen ? '' : 'text-transparent'}`} aria-hidden={!chosen}>&#9733;&times;2</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    <button type="button" onClick={() => setStep('cards')} className={`${LABEL} mt-4 block w-full text-center text-ink-fade hover:text-ink`}>
                      &larr; Change picks
                    </button>
                  </div>
                )}
                </>)}
              </section>
            )}

            {/* ------------------------------------------------------------ reveal */}
            {/* On the phone, one match at a time: this player's team in it, the score, their running
                total (§6). The room watches the match itself on the TV (/mdparty/tv). The host's
                button moves every screen on once every result is in; there is no skip. */}
            {room.state === 'revealing' && round && round.locked && (
              <section className="mx-auto mt-6 max-w-xl">
                <p className={EYEBROW}>Round {round.number}</p>
                <div className="mt-4">
                  <TvReveal
                    key={round.number}
                    fixtures={round.fixtures}
                    crowd={round.crowd}
                    players={state?.players ?? []}
                    table={state?.players_table ?? []}
                    lockedAt={round.locked_at}
                    offsetMs={offsetMs}
                    onPhone
                  />
                </div>
                {/* Once the results are in, the league is here too - nobody has to be watching the TV -
                    and the host's one button starts the next round, or shows the champion after the
                    last. No tables step in between (2026-11-25): it was a press for nothing. */}
                {/* No skip during the reveal (2026-11-27): every round plays through. */}
                {isHost ? (
                  revealDone ? (
                    <button type="button" onClick={() => act(() => lastRound ? partyApi.showTable(room.code) : partyApi.nextRound(room.code))} disabled={busy} className={`${BTN_PRIMARY} mt-8 block w-full px-7 py-3.5 text-2xl disabled:opacity-50`}>
                      {lastRound ? 'Show the champion' : 'Next round'}
                    </button>
                  ) : null
                ) : revealDone ? (
                  <p className="mt-8 text-center text-[16px] text-ink-fade">
                    {lastRound ? 'Waiting for the host to show the champion.' : 'Waiting for the host to start the next round.'}
                  </p>
                ) : null}
              </section>
            )}

            {/* No results cards after the reveal: nobody looks back at them, only at the tables
                (2026-11-25). */}

            {/* ------------------------------------------------------------ tables */}
            {/* The players' league only; the teams' league is gone from every screen (2026-11-25).
                A room reaches 'table' only from an older flow now: the host goes from the reveal
                straight to the next round. */}
            {(room.state === 'table' || room.state === 'finished') && (
              <section className="mx-auto max-w-xl">
                <League table={state?.players_table ?? []} meId={me?.player_id} final={room.state === 'finished'} bots={bots} />
              </section>
            )}

            {!isHost && room.state === 'table' && (
              <p className="mt-10 text-[16px] text-ink-fade">Waiting for the host to start the next round.</p>
            )}
            {isHost && room.state === 'table' && (
              <button type="button" onClick={() => act(() => partyApi.nextRound(room.code))} disabled={busy} className={`${BTN_PRIMARY} mt-10 px-7 py-3.5 text-2xl disabled:opacity-50`}>
                {room.current_round < room.rounds_total ? `Round ${room.current_round + 1}` : 'Finish the game'}
              </button>
            )}

          </>
        )}
      </main>
    </div>
  );
}
