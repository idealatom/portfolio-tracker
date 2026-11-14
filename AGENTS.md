# Portfolio tracker: branches and releases

## Branches

1. `main` is the only integration and release branch. Production always runs a commit that is on `origin/main`.
2. Start every task from the current `origin/main` in your own branch or worktree (`git fetch origin && git switch -c <prefix>/<topic> origin/main`). Never base work on another agent's branch.
3. Finish every task by landing it on `main`:
   * `git fetch origin && git merge origin/main`, resolve conflicts, then run the checks below.
   * Resolve conflicts by keeping the behavior of both sides. Never drop the other side's changes to make a merge pass; if a change no longer fits the current code, port it and adapt its tests.
   * `git push origin HEAD:main`. Fast-forward only: never force-push `main` and never rewrite its history.
4. Finished or deployed work must not live only on a side branch. Say in your report whether the work is merged into `main` and pushed. Delete side branches once they are merged.
5. Other agents may have uncommitted work in the main checkout (`/Users/idealatom/projects/portfolio-tracker`). Unless that checkout belongs to your session, do not switch branches, reset, stash, commit or merge there; use your own worktree.

## Checks before landing

* `npm run check` and `npm test`; for UI changes also `npm run test:e2e` (at least `npx playwright test --project=desktop`).
* Node ≥ 22.17. Non-interactive shells may lack `node`; Node is managed by mise (`~/.local/share/mise/installs/node/<version>/bin`).

## Deploy

Deploy only when the user asks, and only from `main`.

1. Deploy a clean, pushed commit of `origin/main` that contains everything currently live. Find the live commit with `npx wrangler pages deployment list --project-name portfolio-tracker --environment production`, then check `git merge-base --is-ancestor <live-commit> HEAD`. If it is not an ancestor, merge it into `main` first.
2. Back up first, in a new folder `~/Backups/portfolio-tracker/.env.<topic>-release-<YYYY-MM-DD>/` (mode 700, files 600):
   * the live Edge function (`GET https://api.supabase.com/v1/projects/jbiscjsislapgbunqlfs/functions/portfolio-api` and `…/body`, authenticated with `SUPABASE_ACCESS_TOKEN` from the main checkout's `.env.deploy.local`);
   * `manifest.json` with the source commit, the previous Edge version and the previous Pages deployment ID;
   * a portfolio data export whenever the release includes migrations or changes stored data.
3. Apply new files from `supabase/migrations/` to the hosted project before deploying code that needs them.
4. Edge function, from the repository root: `SUPABASE_ACCESS_TOKEN=… npx -y supabase@3.1.0 functions deploy portfolio-api --project-ref jbiscjsislapgbunqlfs --yes`.
5. Pages: rebuild immediately before deploying, because e2e runs overwrite `build/` with a demo-mode build. Use a `.env` with `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `PUBLIC_SUPABASE_REGION=eu-west-1` (the database's region) and `PUBLIC_DEMO_MODE=false` (copy it from the main checkout and delete the copy afterwards), then run `npm run build && npx wrangler pages deploy build --project-name portfolio-tracker --branch main --commit-hash $(git rev-parse HEAD)`.
6. Verify, and record the result in the backup folder:
   * the production Pages deployment shows the deployed commit;
   * the Edge function version went up, is `ACTIVE` and still has `verify_jwt=false`;
   * an unauthenticated `POST` to `/functions/v1/portfolio-api` returns 401.
7. Roll back by redeploying the previous commit: both the Edge function and Pages.
