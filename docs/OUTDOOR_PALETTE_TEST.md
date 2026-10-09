# Outdoor palette test (required before launch)

`PROJECT_CONTEXT.md` section 9: test the palette outdoors on two or three low-cost Android phones and adjust only if readability suffers. The automated contrast tests prove the ratios; this proves they survive real sunlight on cheap screens. It needs a person and phones, so it cannot be automated.

## Setup

- 2-3 phones: at least one with a low-brightness LCD, aged 2+ years, Android 8-10, 2 GB RAM, screen protector on (as students use them). Note model and brightness for each.
- Build the **theme gallery** screen (all tokens and the pairs below) and one real question screen in light and dark mode. Set brightness to maximum, auto-brightness off.
- Test in direct sun, in shade, and indoors under a bright window. 3 testers aged 14-19 if possible, plus one colour-blind tester or a colour-blindness simulator.

## Checks (score each: easy / hard / unreadable)

| # | Item | Pass rule |
|---|------|-----------|
| 1 | White text on indigo (header, main button) | readable in sun without shading the screen |
| 2 | Dark text on gold badge (XP, rank, streak count) | readable; gold not mistaken for white |
| 3 | White text on energy orange ("Play now", "Battle") | readable at 16sp, bold |
| 4 | Correct vs wrong feedback | tester states the result correctly using icon + label alone |
| 5 | Secondary grey text (hints, timestamps) | readable at 14sp; if "hard" in sun, darken `textSecondary` |
| 6 | Control borders (inputs, option cards) | boundaries visible |
| 7 | Gold on indigo (share card, header glyphs) | visible |
| 8 | Dark mode screens and dark-mode text/surface | readable; surface vs background distinguishable |
| 9 | Question stem with LaTeX at default and at font scale 1.3 and 2.0 | no clipping or overlap |
| 10 | Timer, flag and navigation panel colours in the CBT screen | state of each question number readable |

## Recording and changing tokens

Record results in a table (phone, light condition, item, score, notes) and attach photos. If an item is "hard" or "unreadable":

1. Change ONLY the token value in `packages/theme/src/tokens.ts` (never in a screen).
2. Run `npm test`. The contrast and "no hard-coded colour" tests must pass. Any new colour or pairing must meet WCAG AA (4.5:1 normal text, 3:1 large text/icons).
3. Re-test the failing item outdoors. Record the decision and date here.

## Results log

| Date | Phones | Findings | Token changes |
|------|--------|----------|---------------|
| _pending_ | | | |
