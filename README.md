# livy-content

The public content for the Livy app, plus the watcher that drafts new cards.

- `docs/content.json`: everything the app shows (cards, Decode words, numbers, calendar). Published by GitHub Pages at `https://santaz22.github.io/livy-content/content.json`. **Merging to `main` publishes.**
- `docs/index.html`, `docs/privacy.html`: the support page and privacy policy (App Store URLs).
- `watcher/`: runs every 15 minutes on GitHub Actions.

## How the watcher works

1. Checks the Federal Register, the White House presidential actions feed and Congress.gov for new items (`watcher/sources.ts`). No AI is used at this step.
2. Handles some items without AI:
   - A bill presented to the President adds a calendar deadline: 10 days, Sundays excepted.
   - A Federal Register copy of an action already on a card becomes that card's main source.
3. For everything else, Claude drafts a card, new Decode words and calendar dates from the official text (`watcher/draft.ts`, rules in `watcher/prompt.md`). Routine items like ceremonial proclamations are skipped.
4. Runs the rulebook checks (`watcher/validate.ts`):
   - required fields
   - a list of loaded words
   - length limits
   - real Decode links
   - sources present

   Anything that fails is listed in the pull request but **not** added.
5. Adds what passed to one rolling pull request, `watcher/drafts`, and updates the executive order count from the Federal Register.
6. Story extras (`watcher/extras.ts`):
   - **Photo:** the White House photo from the action's own page, never the generic share card.
   - **Coverage and each side:** about 2 hours after drafting, while the card waits in the pull request, Claude searches the outlets in `watcher/outlets.json`. The lean comes from that file (AllSides ratings), never from Claude. Headlines must be exact and every link must be one the search returned. Quotes need a named speaker and are flagged for you to check. It tries 3 times, then leaves it to you.

## The numbers job (once a day)

`watcher/numbers.ts`, run by `.github/workflows/numbers.yml` every morning.

- **Published straight away, if they pass the sanity checks:**
  - day in office
  - executive orders, this term and the same day of past terms (Federal Register)
  - bills signed into law on the same day of each term (Congress.gov; laws passed over a veto don't count)
  - unemployment and inflation (BLS), gas price (EIA)
- **Sent to a pull request, "Approval average", for you to check:** the 5 highest-rated pollsters on `watcher/pollster-ratings.json` with a national poll that ended in the last 7 days. Fewer than 3 qualifying polls means no update.
- A number that fails a check (it went down, jumped too far, or looks impossible) is left as it was, and the reason is in the run summary.
- Not automated yet: vetoes (the watcher adds them as they happen) and trips abroad.

## Commands

```bash
npm install
npm run validate     # check docs/content.json
npm run watch:dry    # test the watcher with fake items: no AI, no git
npm run numbers:dry  # test the numbers job with watcher/fixtures/numbers.json (made-up inputs)
```

## Keys (Settings → Secrets and variables → Actions)

- Secrets:
  - `ANTHROPIC_API_KEY`
  - `CONGRESS_API_KEY` (free at api.congress.gov/sign-up)
  - `BLS_API_KEY` (free at data.bls.gov/registrationEngine)
  - `EIA_API_KEY` (free at eia.gov/opendata)
- Variable:
  - `ANTHROPIC_MODEL` (the current Claude Sonnet model id)

`watcher/schema.ts` and `watcher/validate.ts` are copies of `src/data/types.ts` and `src/data/validate.ts` in the app. Change them together.

Two lists to keep current by hand: `watcher/outlets.json` (outlets and AllSides leans; entries with `checked: null` still need a look) and `watcher/pollster-ratings.json` (Silver Bulletin order).
