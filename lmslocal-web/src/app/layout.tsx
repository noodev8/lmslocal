import type { Metadata } from "next";
import {
  Geist,
  Geist_Mono,
  Big_Shoulders,
  Instrument_Sans,
  Courier_Prime,
} from "next/font/google";
import "./globals.css";
import ErrorBoundary from "@/components/ErrorBoundary";
import GlobalErrorHandler from "@/components/GlobalErrorHandler";
import { AppDataProvider } from "@/contexts/AppDataContext";
import CookieConsent from "@/components/CookieConsent";
import SiteSchema from "@/components/public/SiteSchema";
import { Analytics } from "@vercel/analytics/next";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Landing page faces: signage display, form body, typewriter data.
const bigShoulders = Big_Shoulders({
  variable: "--font-big-shoulders",
  subsets: ["latin"],
  display: "swap",
});

const instrumentSans = Instrument_Sans({
  variable: "--font-instrument-sans",
  subsets: ["latin"],
  display: "swap",
});

const courierPrime = Courier_Prime({
  variable: "--font-courier-prime",
  subsets: ["latin"],
  weight: ["400", "700"],
  display: "swap",
});

/*
  TITLE AND DESCRIPTION ARE TUNED FOR CLICK-THROUGH, NOT FOR US.

  Search Console, Sept 2026: the two highest-impression terms were "last man standing football"
  (648 impressions, average position 7.6) and "lms football" (306, position 5.5), converting at
  1.7% and 0.7%. At those positions 5-8% is normal. The old title led with "Run a Last Man
  Standing Competition That Raises Money" and never said "football" - people scan the results
  for their own words, did not see them, and scrolled past a result they were already ranking
  for. Impressions were never the problem; the snippet was.

  So the title leads with the phrase people type, not with the brand. LMSLocal means nothing to
  a stranger yet, and putting it first spends the most valuable characters on a word nobody is
  searching for.

  Keep "football" in the title. If you rewrite this, check the query report first
  (node lmslocal-server/scripts/seo-report.js, property sc-domain:lmslocal.co.uk) rather than guessing.

  Two claims are deliberately worded to promise nothing about the future (Andreas, 2026-09-13).
  The free tier says "First twenty player places free" and NOT "free for good" - neither the
  twenty nor the free is fixed, and a snippet promising permanence is the one that gets quoted
  back at us. The fixture service is stated flat rather than hedged, because ~99% of new
  organisers take it and it is not currently charged for; it is still per-competition in the
  data model, so anything more specific than "handled for you" belongs on the pricing page,
  where it can change, and not in metadata.

  Audience reordered 2026-11-24, title untouched: "for your workplace, friends or club" replaces
  "for your pub, club or workplace", from who actually signs up (the last 40 competitions were
  mostly workplaces and groups of friends, then clubs, with pubs close to none - see the comment
  at the top of app/page.tsx). The title keeps the search phrase it ranks for.
*/
export const metadata: Metadata = {
  title: "Run a Last Man Standing Football Competition | LMSLocal",
  description: "Set up a Last Man Standing football competition for your workplace, friends or club. Fixtures and results handled for you. First twenty player places free.",
  keywords: "last man standing, last man standing football, last man standing rules, last man standing app, run a last man standing competition, lms football, office football competition, football prediction league, club fundraising, sweepstake alternative",
  authors: [{ name: "LMSLocal" }],
  creator: "LMSLocal",
  publisher: "LMSLocal",
  metadataBase: new URL('https://lmslocal.co.uk'),
  alternates: {
    canonical: '/',
  },
  openGraph: {
    // Share cards, not search results: no "| LMSLocal" tail, because a link pasted into WhatsApp
    // is read by someone who was sent it rather than someone scanning ten competing snippets.
    // The money line went 2026-11-24 with the home page's fundraising headline: most organisers
    // are not raising money, and the pot is now an option lower on the page.
    // No game named since 2026-12-02 (Andreas): a link sent to a friend is a pitch for the site,
    // not an answer to a search, and the site runs more than one game (more may follow, all
    // football). The search title above stays LMS-led - see the note above and app/page.tsx.
    title: "Football competitions for your workplace, friends or club",
    description: "Run a football competition on the real fixtures. We put the matches and results in. Twenty player places free.",
    url: "https://lmslocal.co.uk",
    siteName: "LMSLocal",
    locale: "en_GB",
    type: "website",
    images: [{
      url: "/og-image.png",
      width: 1200,
      height: 630,
      alt: "LMSLocal - Run a football competition"
    }]
  },
  twitter: {
    card: "summary_large_image",
    title: "Football competitions for your workplace, friends or club",
    description: "Run a football competition on the real fixtures. We put the matches and results in. Twenty player places free.",
    images: ["/og-image.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} ${bigShoulders.variable} ${instrumentSans.variable} ${courierPrime.variable} antialiased`}
      >
        {/* Who we are, what the site is and what it costs, in one place - see the component. */}
        <SiteSchema />
        <ErrorBoundary>
          <GlobalErrorHandler />
          <AppDataProvider>
            {children}
          </AppDataProvider>
          <CookieConsent />
          {/*
            Vercel Web Analytics. Counts page views by path, which is what makes
            the mailshot measurable: /club-a, /club-b and /bar-a are reached
            only by scanning a leaflet, so their view counts are scan counts.

            Cookieless and stores no personal data, so it sits outside
            CookieConsent deliberately rather than behind it.

            Page views are all the Hobby plan collects — custom events and UTM
            parameters are Pro features. Do not rewrite the leaflet tracking to
            use either without checking the plan first.
          */}
          <Analytics />
        </ErrorBoundary>
      </body>
    </html>
  );
}
