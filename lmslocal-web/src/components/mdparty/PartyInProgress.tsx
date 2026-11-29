'use client';

/*
  "Your Matchday Party game is in progress" - a line at the top of the dashboard (2026-11-25).

  A party is not a competition, so it has no card on the dashboard; without this, the only way back
  into a game in play was through Create competition. It reads the game this device remembers
  (mdparty_session, set by /mdparty) and shows only while that game is live and unfinished. It has one link,
  back to the game; the TV screen is opened from inside the game (2026-11-29).

  The host is also found by account (2026-11-29): a host on a browser that does not hold the game
  (another address, profile or device) saw nothing. "Back to the game" then asks for a new seat key
  (resume-mdparty-game), which signs out any other browser holding the host's seat.
*/

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { partyApi } from '@/lib/api';
import { LABEL } from '@/lib/design';

const SESSION_KEY = 'mdparty_session';

type Game = { code: string; round: number; of: number; held: boolean };

export default function PartyInProgress() {
  const router = useRouter();
  const [game, setGame] = useState<Game | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let saved: { code: string; player_token: string } | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      saved = null;
    }

    // The host's game by account, when this browser holds no live game.
    const byAccount = () => {
      if (!localStorage.getItem('jwt_token')) return;
      partyApi.mine()
        .then((res) => {
          const g = res.data.return_code === 'SUCCESS' ? res.data.game : null;
          if (g) setGame({ code: g.code, round: g.current_round, of: g.rounds_total, held: false });
        })
        .catch(() => {});
    };

    if (!saved) { byAccount(); return; }
    partyApi.state(saved.code, saved.player_token)
      .then((res) => {
        const d = res.data;
        if (d.return_code !== 'SUCCESS' || !d.room || d.room.state === 'finished' || !d.me) { byAccount(); return; }
        setGame({ code: d.room.code, round: d.room.current_round, of: d.room.rounds_total, held: true });
      })
      .catch(byAccount);
  }, []);

  if (!game) return null;

  const resume = async () => {
    setBusy(true);
    try {
      const res = await partyApi.resume(game.code);
      if (res.data.return_code === 'SUCCESS' && res.data.code && res.data.player_token) {
        localStorage.setItem(SESSION_KEY, JSON.stringify({ code: res.data.code, player_token: res.data.player_token }));
        router.push('/mdparty');
        return;
      }
      setGame(null);
    } catch {
      // Left as it is: the line stays and can be tried again.
    }
    setBusy(false);
  };

  const linkClass = `${LABEL} text-ink underline decoration-dotted underline-offset-4 hover:text-overprint`;

  return (
    <div className="mb-8 flex flex-wrap items-center justify-between gap-3 border border-ink/30 bg-stock-lit px-5 py-4">
      <p className="text-[16px]">
        Your Matchday Party game <span className="font-data">{game.code}</span> is in progress
        {game.round > 0 && <> &middot; round {game.round} of {game.of}</>}.
      </p>
      {/* One way back only (2026-11-29): the TV screen is opened from inside the game. */}
      {game.held ? (
        <Link href="/mdparty" className={linkClass}>Back to the game &rarr;</Link>
      ) : (
        <button type="button" onClick={resume} disabled={busy} className={`${linkClass} disabled:opacity-50`}>
          Back to the game &rarr;
        </button>
      )}
    </div>
  );
}
