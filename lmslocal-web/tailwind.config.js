/* eslint-disable @typescript-eslint/no-require-imports */
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      // Landing page "pools coupon" system: tinted stock, two inks.
      colors: {
        // Three clearly separated grounds: banded section, page, lifted panel.
        'stock-deep': '#CDD3C4',
        stock: '#DDE1D6',
        'stock-lit': '#F2F3EC',
        ink: '#1C2620',
        // 6:1 on stock, so secondary text still passes WCAG AA.
        'ink-fade': '#4A5249',
        overprint: '#C8341E',
        // Third ink, added for the game screens (docs/design-system.md §8): a
        // player is in, out, or has not picked yet, and two inks cannot carry
        // three states plus emphasis. Deep bottle green, same printed register.
        // 7.3:1 on `stock` — clears AA with room to spare.
        moss: '#2F4B32',
        // The same green as a ground rather than an ink. `moss` is dark enough
        // that a hairline or small text in it reads as black, while filling a
        // whole card with it makes a murky slab — it works as a stamp and at no
        // other size. This is the ground for anything larger: unmistakably
        // green, light enough to take `ink` text at 11.5:1. Never use it for
        // text or rules; that is what `moss` is for.
        'moss-wash': '#CFE4C4',
        // Matchday's paper (docs/design-system.md §2, §8): pools companies printed different
        // coupons on different coloured stock. The ground of a Matchday card where LMS uses
        // stock-lit. A ground only - never text or rules. overprint TEXT fails on it (4.2:1).
        buff: '#F1E4C2',
      },
      fontFamily: {
        display: ['var(--font-big-shoulders)', 'ui-sans-serif', 'sans-serif'],
        body: ['var(--font-instrument-sans)', 'ui-sans-serif', 'sans-serif'],
        data: ['var(--font-courier-prime)', 'ui-monospace', 'monospace'],
      },
      keyframes: {
        'slide-in': {
          '0%': { transform: 'translateX(100%)', opacity: '0' },
          '100%': { transform: 'translateX(0)', opacity: '1' },
        },
        // Matchday Party's seat board (components/mdparty/Seats.tsx): a person sitting down, and the
        // stamp going on when the seats are full or the game has started.
        'seat-in': {
          '0%': { transform: 'scale(0.92)', opacity: '0' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        'stamp-in': {
          '0%': { transform: 'translate(-50%, -50%) rotate(-8deg) scale(1.6)', opacity: '0' },
          '100%': { transform: 'translate(-50%, -50%) rotate(-8deg) scale(1)', opacity: '1' },
        },
      },
      animation: {
        'slide-in': 'slide-in 0.3s ease-out',
        'seat-in': 'seat-in 0.3s ease-out',
        'stamp-in': 'stamp-in 0.25s ease-out',
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
}

