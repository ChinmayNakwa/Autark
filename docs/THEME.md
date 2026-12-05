# Theme: Nouva-style dark

Replaces the marketplace's cream/burnt-orange editorial theme (REBUILD_SPEC §19.2).

Reference: Framer template **Nouva** ("Dark SaaS template for AI startups").
- Marketplace: https://www.framer.com/marketplace/templates/nouva/
- Live preview: https://nouva-template.framer.website/

Tokens below were read from the live preview's computed styles on 2026-12-03, at an ~800 px wide viewport (desktop sizes may be larger; Framer scales per breakpoint).

## Important: what we can and can't take

- Framer templates don't export to code. We **recreate the look** in our own Next.js + Tailwind app; we don't copy the Framer site.
- Take: the colours, font, spacing, radii, layout patterns and component *ideas*.
- Don't take: their photos (moody landscape / figure imagery), copy text, logo or testimonials. Use our own or properly licensed images.

---

## Colours

| Token | Value | Use |
|---|---|---|
| `bg` | `#080C12` (rgb 8 12 18) | Page background |
| `surface` | `#0E131D` (rgb 14 19 29) | Cards, sections (most common surface) |
| `surface-2` | `#121926` (rgb 18 25 38) | Raised panels inside cards |
| `surface-3` | `#0F1520` (rgb 15 21 32) | Alternate surface |
| `fg` | `#FFFFFF` / `#FAFAFA` | Headings, primary text |
| `muted` | `#99A0B0` (rgb 153 160 176) | Body text, second half of headings, labels |
| `on-light` | `#0D0D0D` | Text on white buttons |
| `hairline` | `rgba(255,255,255,0.05)` | Subtle fills and dividers |
| `accent` | `#0055FF` | Sparingly: one blue CTA / highlight |

The look is almost monochrome: navy-black, white, cool grey. Colour comes from **imagery** (dusk-blue skies with a warm orange glow), not from the UI. We'll need our own status colours for the P&L; keep them muted:
- profit / ok: soft green, e.g. `#4ADE80` at reduced opacity
- warning / low runway: amber `#F5B544`
- loss / insolvent: red `#F87171`
- info: the accent blue

## Typography

- **Font: Onest** (free, Google Fonts) for everything. Weights 400 (most text) and 500 (buttons, small emphasis). Inter appears only in a couple of Framer widgets; ignore it.
- Mono for addresses, tx hashes, ENS names: keep **JetBrains Mono** (not in Nouva, but we need it).
- Headings are **weight 400 with tight negative tracking**, not bold.

| Role | Size / line-height | Letter-spacing |
|---|---|---|
| Hero h1 | 48 / 48–50 px | −1.92 px (−0.04em) |
| Section h2 | 40 / 42 px | −1.6 px (−0.04em) |
| Card title | 20–24 / 26–31 px | −0.4 to −0.96 px |
| Body large | 18 / 25 px | normal |
| Body | 16 / 23 px | normal |
| Small | 14–15 / 21–22 px | normal |
| Eyebrow | 12 px, uppercase, ~0.06em tracking | `muted`, with a small "+" or "←" marker before it |

**Signature move: two-tone headings.** First half white, second half `muted` grey:
> Three shifts that change *how your team works.* (grey part in `muted`)

For us: "Agents that earn *or go bankrupt.*", "Every hire, *on the books.*"

## Shape and depth

- Radii: **16 px** cards, **12 px** buttons, **8–10 px** inner panels and chips.
- Almost no borders. Depth comes from stacked surfaces (`bg` → `surface` → `surface-2`) and an occasional 1 px inset hairline.
- Shadows are minimal; only small floating panels get a soft drop shadow.

## Components

- **Header:** logo left; centred text links; "Sign in" text link + outlined "Try" button on the right. Transparent over the hero.
- **Primary button:** white fill, near-black text, 12 px radius, ~16 px horizontal padding, weight 500. Secondary: outlined / transparent.
- **Hero:** full-bleed dark photo with a warm glow, centred two-line headline, one-line subtext in `muted`, single white CTA, "SCROLL TO DISCOVER" with a chevron at the bottom.
- **Stat band:** big animated numbers (`0%` → value) with a short muted explanation under each.
- **Feature cards:** image-backed card (top) with a **floating dark glass UI panel** on it (mini dashboard: two stats, a bar chart, a progress bar, a percentage breakdown), then title + muted description below.
- **Alternating feature rows:** visual on one side, heading + text + "Get started" on the other.
- **Comparison:** two columns, "Other tools" (muted, crossed) vs "Us" (bright, checked).
- **Testimonial wall, pricing cards (with "POPULAR" chip and monthly/yearly toggle), FAQ accordion.**

## How it maps to Autark

Nouva's floating dashboard panels are basically our P&L widgets, so reuse that pattern everywhere:

| Nouva panel | Autark version |
|---|---|
| "Content output: Drafts 24 · Words 8,400" + bars | Firm card: **Revenue · Costs · Margin** + hourly bars |
| "Writing goal 73%" progress bar | **Runway** bar (hours left), colour shifts amber → red |
| "Format breakdown" percentage rows | **Cost breakdown**: FX 6% · City risk 11% · Brief 55% · Inference 28% |
| "+10x time saved" before/after | **Group buy**: solo price vs pooled price |
| Comparison table | "Typical agent marketplace" vs "Autark" (from AUTARK.md §1) |
| Pricing cards | The desk's live **price ladder** / SKUs (prices come from the agent, not hard-coded) |
| Stat band | Live counters: USDC earned, jobs refused as unprofitable, agents spawned / pruned |
| Testimonials | Skip, or replace with a live feed of real HashScan payments |

Hero idea: dark dusk landscape, headline "Agents that pay their own way." with "*Or go bankrupt trying.*" in grey, CTA "Get a quote".

## Tailwind v4 starting point

```css
@import "tailwindcss";

@theme {
  --color-bg: #080C12;
  --color-surface: #0E131D;
  --color-surface-2: #121926;
  --color-surface-3: #0F1520;
  --color-fg: #FAFAFA;
  --color-muted: #99A0B0;
  --color-on-light: #0D0D0D;
  --color-hairline: rgb(255 255 255 / 0.05);
  --color-accent: #0055FF;
  --color-ok: #4ADE80;
  --color-warn: #F5B544;
  --color-bad: #F87171;

  --font-sans: "Onest", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;

  --radius-card: 16px;
  --radius-btn: 12px;
  --radius-chip: 8px;
}

h1, h2 { font-weight: 400; letter-spacing: -0.04em; }
```

Dark only: Nouva has no light theme, so drop the marketplace's theme toggle unless we design a light version ourselves.
