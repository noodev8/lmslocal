import Link from 'next/link';
import { LABEL, EYEBROW, HEADING, PANEL } from '@/lib/design';

export const metadata = {
  title: 'Last Man Standing FAQ: Playing and Running One | LMSLocal',
  description:
    'Answers to common questions about Last Man Standing and Matchday: joining, buy-backs, resets, bringing a player back, what it costs, entry fees, and running a competition for your workplace, friends or club.',
  keywords:
    'last man standing FAQ, last man standing help, last man standing buy back, rejoin after elimination, run a last man standing competition, matchday prediction game',
  alternates: { canonical: 'https://lmslocal.co.uk/help/faq' },
  openGraph: {
    title: 'Last Man Standing: Frequently Asked Questions',
    description:
      'Joining, buy-backs, resets, what it costs and Matchday — the questions organisers and players actually ask.',
    type: 'article'
  }
};

/*
  The FAQ is data, not markup.

  Two reasons. Google's FAQPage rich result needs every question and answer a second time as
  JSON-LD, and a hand-maintained copy of a page's own text drifts the moment somebody edits one
  and not the other — at which point the structured data is a lie we are actively publishing.
  Here the page and the schema are rendered from the same array, so they cannot disagree.

  Grouped by game first, then by job (2026-11-24), as the help home is. The pure rules questions
  (draws, extra time, same team twice, missed picks, postponements, everyone out, how long it
  lasts) moved to /help/how-to-play, which is the page that ranks for rules searches - two pages
  answering the same question compete with each other in search. A pointer at the top of the LMS
  section links to them. Section ids playing, organising and matchday are linked from other help
  pages: keep them.

  Second, answers are plain strings rather than JSX so they can be flattened to text for the
  schema. That also means writing an apostrophe as an apostrophe: React escapes on render, so
  none of the &apos; noise the hand-written version was carrying.
*/

type Block = { p: string } | { ul: string[] } | { ol: string[] };

type Faq = {
  q: string;
  a: Block[];
};

type Section = {
  id: string;
  title: string;
  /* Questions answered on another page, linked rather than repeated. */
  pointer?: { text: string; links: { href: string; label: string }[] };
  faqs: Faq[];
};

const SECTIONS: Section[] = [
  {
    id: 'playing',
    title: 'Last Man Standing · playing',
    pointer: {
      text: 'The rules questions — draws, extra time, using a team twice, rounds where not every team plays, missed picks, postponed matches, everyone going out at once — are answered on the rules page.',
      links: [
        { href: '/help/how-to-play#draw', label: 'Does a draw count?' },
        { href: '/help/how-to-play#postponed', label: 'Postponed match?' },
        { href: '/help/how-to-play#same-team', label: 'Same team twice?' },
        { href: '/help/how-to-play#not-every-team', label: 'Not every team playing?' },
        { href: '/help/how-to-play#deadline', label: 'When do picks lock?' },
        { href: '/help/how-to-play#everyone-out', label: 'Everyone out?' },
        { href: '/help/how-to-play', label: 'All the rules' }
      ]
    },
    faqs: [
      {
        q: 'How do you win at Last Man Standing?',
        a: [
          {
            p: 'By being the last player left — and in a competition of any size that is a genuine achievement rather than a lucky streak. Surviving ten rounds means reading form and injuries, knowing which sides travel badly, and spotting the week where the obvious pick is a trap.'
          },
          {
            p: 'What makes it a game of judgement rather than chance is the squeeze. Everyone starts with the same teams, and every round you spend one of them for good, so the question is never simply who will win — it is which win you can afford to use now. Burn the strong sides early and the later rounds have nothing safe left in them. Hoard them and you may not reach the rounds you were saving them for. The player still standing at the end got that order right more often than anybody else did.'
          }
        ]
      },
      {
        q: 'How do I join a competition?',
        a: [
          {
            p: 'Your organiser gives you an invite code. Enter it in the join box on the LMSLocal home page, then sign in or create an account. If they sent you a link instead, the code is already in it — just follow the link.'
          },
          {
            p: 'You can only join before round 1 locks. After that the competition is closed and you will have to wait for the next one.'
          }
        ]
      },
      {
        q: 'Can I change my pick?',
        a: [
          {
            p: 'Yes — right up until the round locks. You can switch to a different team as often as you like, or clear your pick and come back to it later. Once the deadline passes, whatever is showing is your pick and it can no longer be changed.'
          }
        ]
      },
      {
        q: 'Can I join multiple competitions?',
        a: [{ p: 'Yes, as many as you like on one account. Your picks and your used teams are tracked separately in each one.' }]
      },
      {
        q: 'How do I know if I am eliminated?',
        a: [
          {
            p: 'Your dashboard shows your status and how many lives you have left. If you are out, it says so and tells you which round you went out in.'
          }
        ]
      },
      {
        q: 'Can other players see my picks?',
        a: [
          {
            p: 'Not before the deadline. Until the round locks, your pick is yours alone — nobody else can see it, including players who have already picked.'
          },
          {
            p: 'Once the round locks, everybody’s picks become visible on the standings. That is the point at which the second-guessing starts.'
          }
        ]
      },
      {
        q: 'Can eliminated players rejoin?',
        a: [
          {
            p: 'Not under your own steam — there is no button on your side, and elimination is final unless your organiser decides otherwise. They can bring you back in, so it is worth asking rather than assuming.'
          },
          {
            p: 'Some organisers run this as a buy-back, the way poker does: pay into the pot again and you are back in for another go. Whether that is offered at all, what it costs and how late you can do it are entirely your organiser’s decisions — LMSLocal is not involved in the money and cannot tell you their rules. Ask them.'
          },
          {
            p: 'If you are brought back, you return with no lives left, so the next team that fails to win puts you out again. You do not get a fresh start ahead of the players who never went out.'
          },
          { p: 'A competition reset is the other route: it starts the whole thing again with everybody back in.' }
        ]
      }
    ]
  },
  {
    id: 'organising',
    title: 'Last Man Standing · running one',
    faqs: [
      {
        q: 'How do I run a Last Man Standing competition?',
        a: [
          {
            p: 'Set the competition up, send people a join link, and let each round play out. You choose whether there is an entry fee and what the prize is; we never touch that money. The first twenty player places are free and there is no card to enter.'
          },
          {
            p: 'Week to week there is very little to do. The matches arrive in the round already, players pick on their own phones, results land after full time and the eliminations follow without anybody working them out by hand. A round update is written for you to paste into WhatsApp.'
          },
          {
            p: 'The decisions worth making before round one are how many lives players get, when picks lock, and what happens if everyone goes out at once. The rules page covers all three.'
          }
        ]
      },
      {
        q: 'Who supplies the fixtures and results?',
        a: [
          {
            p: 'Us, normally. Where we cover the league your competition is using you are offered the service as you create it, and almost every new organiser takes it. Where we do not cover the league, you run the fixtures yourself.'
          },
          {
            p: 'Do it for me — we add each round’s fixtures and enter the results as they come in. You pick a start date up front, round 1 is there from the moment the competition exists, and your job is just to get people to join.'
          },
          {
            p: 'I’ll do my own — you enter the matches and the results yourself each round, and you set the lock time. More work, but complete control over what counts and when.'
          },
          {
            p: 'It is not something you can change yourself once the competition exists, but it is not set in stone either: ask us and we will switch a competition from one to the other.'
          }
        ]
      },
      {
        q: 'Do I have to wait for every match to finish before entering results?',
        a: [
          {
            p: 'No — if you run your own fixtures, put results in as they come in. Enter one and process the round, and anyone whose team has lost is out there and then: they find out on Saturday evening instead of Sunday night, and the players still in can see where they stand.'
          },
          {
            p: 'The rest of the round carries on as normal, and you keep adding results as the matches finish. If we supply your fixtures there is nothing to do — we enter them for you as the results come in.'
          }
        ]
      },
      {
        q: 'What do I do if a match is postponed?',
        a: [
          {
            p: 'If it is called off after picks have locked, it is void: everyone who picked it goes through, whichever team they backed, and the team still counts as used. If you put in your own results, tap the small Void beside the match on the Round screen, then process the round as usual. If we supply your results, we do it for you.'
          },
          {
            p: 'If it is called off before picks lock, it is worth telling your players: anyone who picked it can still change their pick, and anyone who leaves it goes through on the void. A match that kicks off late but is still played is an ordinary result.'
          }
        ]
      },
      {
        /* The organiser's side of /help/how-to-play#not-every-team, which answers it for players. */
        q: 'What happens on a cup weekend, when not every team plays?',
        a: [
          {
            p: 'The round goes ahead with the matches that are on, and it counts like any other. If we supply your matches, an FA Cup weekend can mean only part of the league is in the round. If you put your own in, add the ones being played.'
          },
          {
            p: 'Each player picks from the teams in the round that they have not already used. A player whose remaining teams are all sitting it out has nothing to pick, and it counts as a missed pick — a life, or out if they have none left. Their unused teams are not handed back early to save them.'
          },
          {
            p: 'It is worth telling your players when a short round is coming. It is part of the strategy rather than a quirk: the player who saves every strong side for later can find those sides are not playing when the time comes, so choosing teams wisely means looking at the weekends ahead as well as this one.'
          }
        ]
      },
      {
        q: 'What if I enter the wrong result?',
        a: [
          {
            p: 'While you are still entering them, tap a result again to clear it and put a different one in. Nothing is committed until you submit the round.'
          },
          {
            p: 'Once you submit, the results are final and there is no way to change them in the app. Get in touch with us and we will see what can be done. Be aware that unwinding a submitted round is not a simple edit — it has already decided who won, who lost a life and who went out, and every one of those has to be put back by hand — so it is worth checking the results carefully before you submit.'
          },
          {
            p: 'If the only damage is that one player has been knocked out who should not have been, say so and we will sort it. Do not use Bring back in for that — it would use one of your places to correct a mistake that was not yours to pay for.'
          }
        ]
      },
      {
        q: 'Can I change the rules after starting?',
        a: [
          { p: 'Some of them:' },
          {
            ul: [
              'Name and description: yes, whenever you like',
              'Lives and the no-team-twice rule: no, these lock once the first round starts'
            ]
          },
          {
            p: 'Changing the game rules underneath people who are already playing would not be fair on them, which is why those two set hard.'
          }
        ]
      },
      {
        q: 'What does resetting a competition actually do?',
        a: [
          {
            p: 'It puts the competition back to the start. Every round, pick and result is cleared and everyone still in it is restored to full lives, ready for a new set of fixtures. It does not finish the current game or file the stats away — the previous run is simply gone.'
          },
          {
            p: 'The point of it is that you do not have to invite everybody again. The invite code stays the same and your players keep their place without lifting a finger. If one of them does not fancy another go, remove that single player rather than starting from scratch.'
          },
          {
            p: 'Your first 20 places are still free. Beyond that, bringing a player back uses a place, the same as if they were joining for the first time — the last run’s places were spent on the last run. You are shown the exact number before you confirm, with the option to back out and tidy up your player list first.'
          }
        ]
      },
      {
        q: 'Can I bring an eliminated player back in?',
        a: [
          {
            p: 'Yes. On your Players screen, open the menu against their name and choose Bring back in. They go straight back into the competition and can pick in the next round.'
          },
          {
            p: 'They come back with no lives left, whatever the competition started with. That puts them level with everyone who has already used theirs rather than ahead of them: the next loss puts them out again. It would not be fair on the players who never went out to hand somebody a fresh cushion on the way back in.'
          },
          {
            p: 'Bringing a player back uses one place, exactly as though they were joining for the first time. Your first 20 places are free, so if you are inside that it costs you nothing and you will not be asked about it. Beyond 20 it uses a credit, and you are told the price and what you will have left before you confirm — never by pressing the button.'
          },
          {
            p: 'It is worth telling your other players when you do it, whatever your reason. Somebody reappearing in the standings with no explanation is the sort of thing that causes an argument in week six.'
          }
        ]
      },
      {
        q: 'Can I run a buy-back, like poker?',
        a: [
          {
            p: 'Yes, and this is what a lot of organisers use Bring back in for. A player goes out in week three, pays into the pot again, and you put them back in. Their money grows the prize, they get another go, and your competition keeps the people who would otherwise have stopped paying attention the moment they were knocked out.'
          },
          {
            p: 'How you charge for it is entirely up to you. LMSLocal never touches your players’ money — we do not take entry fees, buy-backs or prizes, and we do not know what you charge. Most organisers collect a buy-back the same way they collected the entry fee in the first place, at the bar or by bank transfer, and simply bring the player back in once it is paid.'
          },
          {
            p: 'Set the rules before you need them, not after. Decide whether buy-backs are allowed at all, what they cost, and — the one people forget — how late into the competition you will still accept one. Poker rooms close late registration for a reason: if anyone can buy back in during the closing weeks, finishing has stopped meaning very much. A common shape is to allow buy-backs for the first few rounds and make it a straight knockout after that.'
          },
          {
            p: 'Be even-handed about it. If you let one person buy back in, be ready to let the next person do the same, or say up front why not. The cost to you is one place per buy-back, on the same terms as any other player joining.'
          }
        ]
      },
      {
        q: 'Can I give a player an extra life instead?',
        a: [
          {
            p: 'No. Lives are set by the competition and worked out from the results — they are shown on your Players screen but you cannot hand them out.'
          },
          {
            p: 'That is deliberate. If lives could be topped up each round, nobody would ever be eliminated and the competition could never finish, which is not much of a Last Man Standing. Where an organiser genuinely wants to give somebody another go, Bring back in does that job openly: it is visible, it is on the record, and everyone can see it happened.'
          },
          {
            p: 'If a player has been knocked out by a result that was entered wrongly, that is our problem to fix rather than something you should be paying for. Get in touch and we will put it right.'
          }
        ]
      },
      {
        q: 'What is the "Set Pick" option against a player’s name for?',
        a: [
          {
            p: 'An optional override for making or correcting a pick on somebody’s behalf — the player who texts you their team because they will be on a plane at lock time, or one who has picked the wrong side of a fixture by mistake. You do not need to use it to confirm picks players have made themselves.'
          }
        ]
      },
      {
        q: 'How do I handle disputes?',
        a: [
          { p: 'You have the final say, and the tools to back it up:' },
          {
            ul: [
              'Set or change any player’s pick before the round locks',
              'Put a player out, or bring an eliminated player back in',
              'Add or remove players at any point',
              'Reset the whole competition and start again'
            ]
          },
          {
            p: 'The platform runs the competition; it does not referee it. Where a call is a judgement rather than a fact — a player who says they picked and did not, say — the decision is yours, and being seen to make it consistently matters more than which way you go.'
          }
        ]
      }
    ]
  },
  /*
    Matchday, the second game. Rules from docs/matchday.md §1, words from §2: a "prediction", never
    a "pick", and none of the betting words. Open to every organiser since 2026-12-01, still a
    beta.
  */
  {
    id: 'matchday',
    title: 'Matchday · in beta',
    faqs: [
      {
        q: 'What is Matchday?',
        a: [
          {
            p: 'A second game from LMSLocal, played on the same real matches as Last Man Standing. Instead of one team a round, players predict the winner of every match in the gameweek, and the points go on a league table. Nobody is knocked out, and whoever has the most points after the last round wins.'
          }
        ]
      },
      {
        q: 'Can I run a Matchday competition?',
        a: [
          {
            p: 'Yes. Matchday is in beta and open to every organiser: start a competition and choose Matchday when we ask which game. The price is the same as Last Man Standing, one player, one place, with the first twenty free.'
          }
        ]
      },
      {
        q: 'How does Matchday scoring work?',
        a: [
          {
            ul: [
              'Predicted team wins: +3',
              'The match is a draw: +1 if you predicted the away team, 0 if the home team',
              'Predicted team loses: 0',
              'Match left blank: 0'
            ]
          },
          {
            p: 'Nothing ever takes points away, so a total only goes up. A wrong prediction scores the same as a blank, so it always pays to predict every match.'
          }
        ]
      },
      {
        q: 'Can you predict a draw in Matchday?',
        a: [
          {
            p: 'No. For each match you choose the home team or the away team. If it ends level, everyone who predicted the away team gets a point; predicting the home team scores nothing.'
          }
        ]
      },
      {
        q: 'Do players have to predict every match?',
        a: [
          {
            p: 'No. A match left blank scores 0 and there is no penalty for skipping it. But the number of predictions made is one of the tie-breaks, so filling in the whole round never hurts.'
          }
        ]
      },
      {
        q: 'How does a Matchday competition end?',
        a: [
          {
            p: 'After a set number of rounds — 3, 4 or 5, chosen by the organiser when they set it up. The most points after the last round wins. Level on points, the player with more winning predictions finishes higher, then the one who made more predictions. Still level after that, they share it.'
          }
        ]
      },
      {
        q: 'When do Matchday predictions lock?',
        a: [
          {
            p: 'There is one deadline for the whole gameweek, shown on the dashboard and on the predictions screen. Until then predictions can be changed or cleared as often as you like. Once the round has locked, everyone in the competition can see who predicted what.'
          }
        ]
      },
      {
        q: 'Who enters the matches and results in Matchday?',
        a: [
          {
            p: 'We do, always. Every Matchday competition runs on the leagues we cover, with the matches and results supplied by us, so an organiser has nothing to enter.'
          }
        ]
      },
      {
        q: 'Can I play Matchday in the app?',
        a: [
          {
            p: 'Very soon. Until the app update arrives, Matchday is played in a web browser at lmslocal.co.uk, on a phone, tablet or computer. If you try to join a Matchday competition in the app before then, it will tell you to open the website and join with the same code.'
          }
        ]
      },
      {
        q: 'Can an organiser put in predictions for a player?',
        a: [
          {
            p: 'No. In Matchday every player makes their own predictions. That is different from Last Man Standing, where an organiser can add somebody who does not use the app and put their pick in for them.'
          }
        ]
      },
      {
        q: 'What does Matchday cost?',
        a: [
          {
            p: 'The same as Last Man Standing. One player is one place, the first 20 places are free, and joining is free for players.'
          }
        ]
      }
    ]
  },
  {
    id: 'money',
    title: 'Costs, places and entry fees',
    faqs: [
      {
        q: 'How much does it cost?',
        a: [
          {
            p: 'Players: nothing. Joining is free. Your organiser may run their own entry fee or kitty, which is between you and them and has nothing to do with us.'
          },
          {
            p: 'Organisers: 20 free places, no card needed. They are shared across everything you run, not 20 per competition, and each player holds one for as long as their competition exists — including competitions that have finished. Every player past the 20 uses a credit, and credits come in packs starting at £10 for 20 more places.'
          }
        ]
      },
      {
        q: 'How many players can join?',
        a: [
          {
            p: 'As many as you like — there is no cap on the size of a competition. Your first 20 places are free across everything you run, and each player after that uses a credit, so a big competition is a question of credits rather than a limit.'
          }
        ]
      },
      {
        q: 'How many competitions can I run?',
        a: [
          {
            p: 'As many as you want, all from one account. Remember the 20 free places are shared across them rather than granted to each — including competitions that have finished, which carry on holding the places their players took.'
          }
        ]
      },
      {
        q: 'Why are my free places still used when a competition has finished?',
        a: [
          {
            p: 'Because a place is held by a player rather than spent on a game. Each player takes one of your 20 for as long as their competition exists, so a competition that finished last month is still holding the places its players took. That is why you can be at the limit on a brand new competition with only a handful of people in it.'
          },
          {
            p: 'Your billing page lists every competition and how many places each one is holding, so you can see exactly where the 20 have gone.'
          },
          {
            p: 'Deleting a competition frees the free places its players are holding. It also removes that competition’s results for good, and does not refund credits you have bought.'
          }
        ]
      },
      {
        q: 'If I remove a player, do I get their credit back?',
        a: [
          {
            p: 'Only if you remove them before the competition has started. Once it is underway, removing a player frees up their place but does not refund a credit that has been spent.'
          }
        ]
      },
      {
        q: 'What happens if a player tries to join when I am full?',
        a: [
          {
            p: 'They see a message saying the competition is full and to get in touch with you. You get a notice on your dashboard shortly afterwards, so you can buy more places or tell them where they stand. Your billing page lists which of your competitions are holding your places.'
          }
        ]
      },
      {
        q: 'Can I charge an entry fee, and is that gambling?',
        a: [
          {
            p: 'Plenty of organisers charge one, and most fundraisers sit well inside the rules — but it is a real question rather than a formality, and the answer depends on who is playing and where the money ends up. A competition with no entry fee is not gambling at all, whatever the prize.'
          },
          {
            p: 'The Is it gambling? page in this help centre maps it out in plain English and links to the Gambling Commission pages it comes from. We are not lawyers, so treat it as a starting point rather than a ruling.'
          }
        ]
      },
      {
        q: 'Does LMSLocal take the entry money or pay the prizes?',
        a: [
          {
            p: 'No. We never take entry fees, hold stakes or pay prizes, and that is deliberate — the money is between you and your players, collected and handed out however you like. The only thing you ever pay us for is player places.'
          }
        ]
      },
      {
        q: 'How do I get people to join?',
        a: [
          {
            p: 'Getting players in is the hardest part of running a competition, and it is the part we can actually help with. Every competition has a Promote page with the work already done:'
          },
          {
            ul: [
              'Ready-made WhatsApp messages you can edit and copy',
              'An image to post on Facebook or Instagram',
              'A QR code to print and put up behind the bar',
              'Your join link, ready to paste anywhere'
            ]
          },
          {
            p: 'Most organisers find one good WhatsApp message to the right group does more than everything else put together.'
          }
        ]
      }
    ]
  },
  {
    id: 'account',
    title: 'Account, app and problems',
    faqs: [
      {
        q: 'Can I play on mobile?',
        a: [
          {
            p: 'Yes. It works in any browser on a phone, tablet or computer — there is nothing to install, and most players do the whole thing on their phone.'
          }
        ]
      },
      {
        q: 'I cannot log in — what should I try?',
        a: [
          {
            ol: [
              'Check you are using the email address you signed up with',
              'Use the forgot password link to set a new one',
              'Try a different browser, or clear this one’s cache',
              'Get in touch if none of that works'
            ]
          }
        ]
      },
      {
        q: 'Can I change the name I play under?',
        a: [
          {
            p: 'Yes, and it does not have to be the same everywhere. Set your name in Profile, and under it a separate name for each competition you are in — the name the pub knows you by is not always the one the office does.'
          }
        ]
      },
      {
        q: 'Can I give a competition a name of my own?',
        a: [
          {
            p: 'Yes. Tap the pencil beside a competition on your dashboard and call it whatever tells you which one it is.'
          },
          {
            p: 'Only you see that name. Everyone else still sees the one the organiser chose, and the competition itself is not renamed — organisers who want to change the real name do it in the competition settings.'
          }
        ]
      },
      {
        q: 'What timezone are the deadlines in?',
        a: [
          {
            p: 'Yours. Times are converted to whatever timezone your device is set to, so the deadline you see is the deadline where you are.'
          }
        ]
      },
      {
        q: 'Is my data safe?',
        a: [
          {
            p: 'Passwords are hashed, connections are encrypted, and we do not sell or share personal data. We ask for an email address and a display name and no more, because we would rather not hold anything we do not need.'
          }
        ]
      },
      {
        q: 'Can I delete my account?',
        a: [
          {
            p: 'Yes, from your profile settings. It takes you out of every competition you have joined and deletes your picks and history along with the account.'
          },
          { p: 'If you organise competitions of your own, delete those first — the account cannot be removed while it still owns live ones.' }
        ]
      }
    ]
  },
];

/* Anchors, so an answer can be linked to directly and search results can deep-link into it. */
const slug = (q: string) =>
  q
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);

/* Flatten an answer to the plain text the FAQPage schema wants. */
const asText = (blocks: Block[]) =>
  blocks.map((b) => ('p' in b ? b.p : 'ul' in b ? b.ul.join('. ') : b.ol.join('. '))).join(' ');

const faqSchema = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: SECTIONS.flatMap((s) =>
    s.faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: asText(f.a) }
    }))
  )
};

function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        if ('p' in b) {
          return (
            <p key={i} className={`text-[17px] leading-relaxed text-ink${i > 0 ? ' mt-3' : ''}`}>
              {b.p}
            </p>
          );
        }
        if ('ul' in b) {
          return (
            <ul key={i} className="mt-3 space-y-1.5">
              {b.ul.map((item, j) => (
                <li key={j} className="flex gap-3 text-[17px] leading-relaxed text-ink">
                  <span aria-hidden="true" className="text-ink-fade">
                    &mdash;
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          );
        }
        return (
          <ol key={i} className="mt-3 space-y-1.5">
            {b.ol.map((item, j) => (
              <li key={j} className="flex gap-3 text-[17px] leading-relaxed text-ink">
                <span className={`${LABEL} flex-none translate-y-[5px] text-ink-fade`}>{j + 1}</span>
                <span>{item}</span>
              </li>
            ))}
          </ol>
        );
      })}
    </>
  );
}

export default function FAQPage() {
  return (
    <div className="max-w-3xl">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }} />

      <h1 className={`${HEADING} text-5xl sm:text-6xl`}>Frequently asked questions</h1>
      <p className="mt-6 max-w-xl text-[18px] leading-relaxed text-ink">
        The questions players and organisers actually ask, about Last Man Standing, Matchday, and
        what running a competition costs. For the rules themselves &mdash; draws, using a team
        twice, missed picks &mdash; see{' '}
        <Link href="/help/how-to-play" className="underline decoration-dotted underline-offset-4 hover:text-overprint">
          the Last Man Standing rules
        </Link>
        .
      </p>

      {/* Jump links. The page is long and most people arrive wanting one answer. */}
      <div className="mt-9 flex flex-wrap gap-2">
        {SECTIONS.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            className={`${LABEL} rounded-sm border border-ink/30 px-3 py-2 text-ink-fade transition-colors hover:border-ink hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink`}
          >
            {s.title}
          </a>
        ))}
      </div>

      {SECTIONS.map((section) => (
        <section key={section.id} id={section.id} className="mt-20 scroll-mt-8 border-t border-ink/30 pt-12">
          <h2 className={`${HEADING} text-4xl`}>{section.title}</h2>

          {section.pointer && (
            <div className={`${PANEL} mt-7 p-6`}>
              <p className="text-[17px] leading-relaxed text-ink">{section.pointer.text}</p>
              <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
                {section.pointer.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className={`${LABEL} text-ink underline decoration-dotted underline-offset-[6px] transition-colors hover:text-overprint`}
                    >
                      {link.label} &rarr;
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/*
            One hairline between answers rather than a card around each. A page of forty stacked
            panels reads as a list of boxes; the coupon reads as a ruled sheet.
          */}
          <dl className="mt-8 divide-y divide-ink/30 border-y border-ink/30">
            {section.faqs.map((faq) => (
              <div key={faq.q} id={slug(faq.q)} className="scroll-mt-8 py-8">
                <dt className={`${HEADING} text-2xl tracking-[0.02em]`}>{faq.q}</dt>
                <dd className="mt-3">
                  <Blocks blocks={faq.a} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}

      {/*
        Where to go next. The help layout already ends every page with the contact panel, so
        repeating it here just put the same two buttons on screen twice.
      */}
      <section className="mt-20 border-t border-ink/30 pt-12">
        <p className={`${EYEBROW} text-ink-fade`}>Not what you were after?</p>
        <ul className={`${PANEL} mt-5 divide-y divide-ink/30`}>
          {[
            { href: '/help/how-to-play', label: 'The full rules of Last Man Standing' },
            { href: '/help/matchday', label: 'The rules of Matchday, the second game' },
            { href: '/help/getting-started/organizers', label: 'Setting up your first competition' },
            { href: '/help/getting-started/players', label: 'Joining and playing' },
            { href: '/last-man-standing-template', label: 'A free spreadsheet template' },
            { href: '/app', label: 'The iPhone and Android app' },
            { href: '/pricing', label: 'What credits cost' }
          ].map((link) => (
            <li key={link.href}>
              <Link
                href={link.href}
                className="flex items-baseline gap-3 px-5 py-4 text-[17px] text-ink transition-colors hover:bg-stock focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
              >
                <span aria-hidden="true" className="text-ink-fade">
                  &rarr;
                </span>
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
