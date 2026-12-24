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

## Commands

```bash
npm install
npm run validate     # check docs/content.json
npm run watch:dry    # test the watcher with fake items: no AI, no git
```

## Keys (Settings → Secrets and variables → Actions)

- Secrets:
  - `ANTHROPIC_API_KEY`
  - `CONGRESS_API_KEY` (free at api.congress.gov/sign-up)
- Variable:
  - `ANTHROPIC_MODEL` (the current Claude Sonnet model id)

`watcher/schema.ts` and `watcher/validate.ts` are copies of `src/data/types.ts` and `src/data/validate.ts` in the app. Change them together.
