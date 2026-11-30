'use client';

/*
  A made-up team's shirt (docs/matchday-party.md §2, 2026-11-30): two colours and a pattern, drawn as
  a plain flat shirt with an ink outline, as if printed on the coupon. The colours are the one place
  outside the two inks (docs/design-system.md §2): on the shirt and nowhere else - never on text,
  buttons or rules. Decoration only: the team's name always sits beside it.
*/

import { useId } from 'react';
import type { PartyShirt } from '@/lib/api';

const OUTLINE = 'M15 4 L8 6 L2 13 L7 17 L10 14 L10 37 L30 37 L30 14 L33 17 L38 13 L32 6 L25 4 Q20 9 15 4 Z';

function Pattern({ shirt }: { shirt: PartyShirt }) {
  const c = shirt.secondary;
  switch (shirt.pattern) {
    case 'stripes':
      return <>{[11, 17, 23, 29].map((x) => <rect key={x} x={x} y={0} width={3} height={40} fill={c} />)}</>;
    case 'hoops':
      return <>{[12, 20, 28].map((y) => <rect key={y} x={0} y={y} width={40} height={4} fill={c} />)}</>;
    case 'halves':
      return <rect x={20} y={0} width={20} height={40} fill={c} />;
    case 'sash':
      return <polygon points="5,4 13,4 35,38 27,38" fill={c} />;
    default:
      // Plain: the colour at the collar and the cuffs.
      return (
        <>
          <path d="M15 4 Q20 9 25 4" stroke={c} strokeWidth={3} fill="none" />
          <polygon points="2,13 7,17 8.5,15.5 3.5,11.5" fill={c} />
          <polygon points="38,13 33,17 31.5,15.5 36.5,11.5" fill={c} />
        </>
      );
  }
}

export default function Shirt({ shirt, className = 'h-10 w-10' }: { shirt: PartyShirt; className?: string }) {
  const clip = `shirt-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <defs>
        <clipPath id={clip}><path d={OUTLINE} /></clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect x={0} y={0} width={40} height={40} fill={shirt.primary} />
        <Pattern shirt={shirt} />
      </g>
      <path d={OUTLINE} fill="none" stroke="#1c2620" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}
