'use client';

/*
The Promote page for a Matchday competition (docs/matchday.md §8.4). /game/[id]/promote branches
here once, at the top; the LMS page beside it is worded and counted for picks, lives and
eliminations, and is left exactly as it was.

The messages come first because they are what an organiser actually uses: open the page, copy
this week's message, paste it into the group chat. They are written by lib/matchdayMessages.ts
from get-matchday-promote-data, and only the ones true right now are offered - an invitation
while joining is open, the reminder while a round is open, results once a round has any, the
final table when the game is over. The join QR and the two images follow, on the same terms.
*/

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import QRCode from 'qrcode';
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  ClipboardDocumentIcon,
  PhotoIcon,
} from '@heroicons/react/24/outline';
import { matchdayApi, type MatchdayPromoteData } from '@/lib/api';
import { matchdayMessages, type MatchdayMessage } from '@/lib/matchdayMessages';
import { formatLockTime } from '@/lib/templates';
import { useToast, ToastContainer } from '@/components/Toast';
import { LABEL, EYEBROW, HEADING, PANEL, BTN_OUTLINE, BTN_DARK } from '@/lib/design';

export default function MatchdayPromote({ competitionId }: { competitionId: string }) {
  const [data, setData] = useState<MatchdayPromoteData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<MatchdayMessage | null>(null);
  const [edited, setEdited] = useState('');
  const [copied, setCopied] = useState(false);

  const [joinQrUrl, setJoinQrUrl] = useState('');
  const [inviteImageUrl, setInviteImageUrl] = useState<string | null>(null);
  const [matchesImageUrl, setMatchesImageUrl] = useState<string | null>(null);
  const [generating, setGenerating] = useState<'invite' | 'matches' | null>(null);

  const { toasts, showToast, removeToast } = useToast();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await matchdayApi.getPromoteData(Number(competitionId));
        if (cancelled) return;
        if (res.data.return_code !== 'SUCCESS') {
          setError(res.data.message || 'The promote tools could not be loaded.');
          return;
        }
        setData(res.data);
        setError(null);
        // 'H' error correction: this gets printed, screenshotted and photographed off a screen.
        QRCode.toDataURL(res.data.competition.join_url, {
          width: 600, margin: 2, errorCorrectionLevel: 'H', color: { dark: '#000000', light: '#FFFFFF' },
        })
          .then(url => { if (!cancelled) setJoinQrUrl(url); })
          // The link is printed beside it, so a missing QR costs a convenience, not the share.
          .catch(qrError => console.error('Error generating join QR code:', qrError));
      } catch {
        if (!cancelled) setError('The promote tools could not be loaded. Check your connection and try again.');
      }
    })();
    return () => { cancelled = true; };
  }, [competitionId]);

  const messages = useMemo(() => (data ? matchdayMessages(data) : []), [data]);

  // Open on the first message that is true now, so the page shows something to send at once.
  useEffect(() => {
    if (!selected && messages.length > 0) {
      setSelected(messages[0]);
      setEdited(messages[0].content);
    }
  }, [messages, selected]);

  const choose = (message: MatchdayMessage) => {
    setSelected(message);
    setEdited(message.content);
    setCopied(false);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(edited);
      setCopied(true);
      showToast('Message copied! Paste it into WhatsApp, email, or any messaging app', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast('Could not copy the message', 'error');
    }
  };

  const download = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  /** Both images come back as a PNG, or as JSON with a message when they fail. */
  const generate = async (kind: 'invite' | 'matches') => {
    if (!data || generating) return;
    const round = data.current_round;
    const body = kind === 'invite'
      ? {
          competitionName: data.competition.name,
          inviteCode: data.competition.invite_code,
          lockTime: round?.round_number === 1 && round.lock_time ? formatLockTime(round.lock_time) : null,
          entryFee: data.competition.entry_fee,
          prizeStructure: data.competition.prize_structure,
          gameType: 'matchday',
        }
      : {
          competitionName: data.competition.name,
          roundNumber: round?.round_number,
          lockTime: round?.lock_time ? `Predictions lock ${formatLockTime(round.lock_time)}` : 'Predict every match',
          fixtures: (round?.matches ?? []).map(m => ({ home: m.home_team, away: m.away_team })),
          gameType: 'matchday',
        };
    try {
      setGenerating(kind);
      const response = await fetch(kind === 'invite' ? '/api/generate-invite-image' : '/api/generate-fixtures-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.headers.get('Content-Type')?.includes('application/json')) {
        const failure = await response.json();
        showToast(failure.message || 'The image could not be made', 'error');
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      if (kind === 'invite') setInviteImageUrl(url); else setMatchesImageUrl(url);
    } catch {
      showToast('Network error - please check your connection', 'error');
    } finally {
      setGenerating(null);
    }
  };

  const closeImage = (kind: 'invite' | 'matches') => {
    const url = kind === 'invite' ? inviteImageUrl : matchesImageUrl;
    if (url) URL.revokeObjectURL(url);
    if (kind === 'invite') setInviteImageUrl(null); else setMatchesImageUrl(null);
  };

  const header = (
    <header className="border-b border-ink/30">
      <div className="mx-auto flex max-w-3xl items-center px-4 py-4 sm:px-6">
        <Link href={`/game/${competitionId}`} className={`${LABEL} flex items-center gap-1.5 text-ink-fade transition-colors hover:text-ink`}>
          <ArrowLeftIcon className="h-4 w-4" />
          Back to competition
        </Link>
      </div>
    </header>
  );

  if (error || !data) {
    return (
      <div className="min-h-screen bg-stock font-body text-ink">
        <ToastContainer toasts={toasts} onClose={removeToast} />
        {header}
        <main className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
          <div className={`${PANEL} p-8 text-center`}>
            {error ? (
              <>
                <p className={`${HEADING} text-2xl`}>Could not load this page</p>
                <p className="mt-2 text-[15px] text-ink-fade">{error}</p>
              </>
            ) : (
              <>
                <div className="mb-4 inline-flex h-8 w-8 animate-spin items-center justify-center rounded-full border-2 border-ink border-t-transparent" />
                <p className={EYEBROW}>Loading</p>
                <p className="mt-2 text-[17px] text-ink-fade">Fetching your messages&hellip;</p>
              </>
            )}
          </div>
        </main>
      </div>
    );
  }

  const show = data.template_context;
  const stats = data.prediction_stats;
  const round = data.current_round;

  return (
    <div className="min-h-screen bg-stock font-body text-ink">
      <ToastContainer toasts={toasts} onClose={removeToast} />
      {header}

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6 sm:py-10">
        <div>
          <p className={EYEBROW}>Promote · Matchday</p>
          <h1 className={`${HEADING} mt-1 text-3xl`}>Share your competition</h1>
          <p className="mt-1 text-[15px] text-ink-fade">Choose a message, edit it if you like, then copy it into your group chat.</p>
        </div>

        {messages.length === 0 ? (
          <div className={`${PANEL} p-5 sm:p-6`}>
            <p className={`${HEADING} text-xl`}>Nothing to send yet</p>
            <p className="mt-1 text-[15px] text-ink-fade">
              Messages appear here when there is something to say: an invitation while people can
              join, a reminder when a round opens, and results once matches are played.
            </p>
          </div>
        ) : (
          <div className={`${PANEL} p-5 sm:p-6`}>
            <p className={`${HEADING} text-xl`}>WhatsApp messages</p>
            {show.show_reminder && round && (
              /* What the reminder is for, said on the screen where the organiser decides to send it. */
              <p className="mt-1 text-[14px] text-ink-fade">
                <span className="text-ink">{stats.predicted} of {stats.players}</span> {stats.players === 1 ? 'player has' : 'players have'} predicted
                Round {round.round_number} so far.
              </p>
            )}

            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {messages.map(message => (
                <button
                  key={message.id}
                  onClick={() => choose(message)}
                  className={`${LABEL} flex items-center justify-center gap-2 border px-4 py-3 transition-colors ${
                    selected?.id === message.id ? 'border-ink bg-ink text-stock-lit' : 'border-ink/30 text-ink hover:border-ink'
                  }`}
                >
                  <ClipboardDocumentIcon className="h-4 w-4" />
                  {message.name}
                </button>
              ))}
            </div>

            {selected && (
              <>
                <textarea
                  value={edited}
                  onChange={e => setEdited(e.target.value)}
                  aria-label={`${selected.name} message`}
                  className="mt-4 h-72 w-full resize-none rounded-sm border border-ink bg-transparent p-4 text-[15px] text-ink focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
                />
                <div className="mt-4 flex items-center justify-between gap-3">
                  <button
                    onClick={() => { setEdited(selected.content); showToast('Message reset', 'success'); }}
                    disabled={edited === selected.content}
                    className={`${BTN_OUTLINE} flex items-center gap-1.5 disabled:opacity-50`}
                  >
                    <ArrowPathIcon className="h-4 w-4" />
                    Reset
                  </button>
                  <button onClick={copy} className={`${BTN_DARK} flex items-center gap-2 px-6 py-2 text-base`}>
                    {copied ? <CheckCircleIcon className="h-5 w-5" /> : <ClipboardDocumentIcon className="h-5 w-5" />}
                    {copied ? 'Copied!' : 'Copy to clipboard'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {show.show_invitation && (
          <div className={`${PANEL} p-5 sm:p-6`}>
            <p className={`${HEADING} text-xl`}>Join QR code</p>
            <p className="mt-1 text-[14px] text-ink-fade">Put it on a poster, a screen, or a social post</p>
            <div className="mt-4 flex flex-col items-start gap-5 sm:flex-row sm:items-center">
              <div className="border border-ink/30 bg-white p-3">
                {joinQrUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={joinQrUrl} alt="QR code to join this competition" className="h-[160px] w-[160px]" />
                ) : (
                  <div className="h-[160px] w-[160px] animate-pulse bg-ink/10" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className={`${LABEL} text-ink-fade`}>Scanning it opens</p>
                <p className="mt-1 break-all font-data text-[15px] text-ink">{data.competition.join_url}</p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    onClick={() => { download(joinQrUrl, `${data.competition.name}-Join-QR.png`); showToast('QR code downloaded', 'success'); }}
                    disabled={!joinQrUrl}
                    className={`${BTN_DARK} inline-flex items-center gap-2 px-5 py-2.5 text-base disabled:opacity-50`}
                  >
                    <PhotoIcon className="h-4 w-4" />
                    Download QR
                  </button>
                  <button
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(data.competition.join_url);
                        showToast('Join link copied', 'success');
                      } catch {
                        showToast('Could not copy the link', 'error');
                      }
                    }}
                    className={`${BTN_OUTLINE} inline-flex items-center gap-2 px-5 py-2.5 text-base`}
                  >
                    <ClipboardDocumentIcon className="h-4 w-4" />
                    Copy link
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {show.show_invitation && (
          <ImagePanel
            title="Invitation image"
            action="Make invitation image"
            busy={generating === 'invite'}
            url={inviteImageUrl}
            onMake={() => generate('invite')}
            onDownload={() => { if (inviteImageUrl) download(inviteImageUrl, `${data.competition.name}-Invitation.png`); }}
            onClose={() => closeImage('invite')}
          />
        )}

        {show.show_reminder && round && round.matches.length > 0 && (
          <ImagePanel
            title="Matches image"
            action={`Make Round ${round.round_number} matches image`}
            busy={generating === 'matches'}
            url={matchesImageUrl}
            onMake={() => generate('matches')}
            onDownload={() => { if (matchesImageUrl) download(matchesImageUrl, `${data.competition.name}-Round-${round.round_number}-Matches.png`); }}
            onClose={() => closeImage('matches')}
          />
        )}
      </main>
    </div>
  );
}

/** A square image for Facebook, Instagram or X: make it, look at it, download it. */
function ImagePanel({ title, action, busy, url, onMake, onDownload, onClose }: {
  title: string;
  action: string;
  busy: boolean;
  url: string | null;
  onMake: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  return (
    <div className={`${PANEL} p-5 sm:p-6`}>
      <p className={`${HEADING} text-xl`}>{title}</p>
      <p className="mt-1 text-[14px] text-ink-fade">Share on Facebook, Instagram, or X</p>
      {!url ? (
        <button
          onClick={onMake}
          disabled={busy}
          className={`${BTN_OUTLINE} mt-4 flex w-full items-center justify-center gap-2 px-6 py-3 text-base disabled:opacity-50`}
        >
          {busy ? <ArrowPathIcon className="h-5 w-5 animate-spin" /> : <PhotoIcon className="h-5 w-5" />}
          {busy ? 'Making image…' : action}
        </button>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="border border-ink/30">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt={`${title} preview`} className="h-auto w-full" />
          </div>
          <div className="flex items-center gap-3">
            <button onClick={onDownload} className={`${BTN_DARK} flex flex-1 items-center justify-center gap-2 px-6 py-3 text-base`}>
              Download PNG
            </button>
            <button onClick={onClose} className={`${BTN_OUTLINE} px-6 py-3`}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
