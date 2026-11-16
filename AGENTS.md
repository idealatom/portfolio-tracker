# Portfolio tracker: contributing, landing and releases

The code lives on GitHub in `idealatom/portfolio-tracker` (private). `main` is the only integration and release branch: production always runs a commit that is on `origin/main`. `README.md` covers setup, the local demo and the code map.

## Owner or contributor

Run `gh api user --jq .login` to see whose account you push as:

* `idealatom`: you work for the owner. Do the work on a branch, then land it on `main` yourself (see "Landing on main").
* Any other account: you work for a contributor. Do the work on a branch, then open a pull request (see "Contributors: pull requests"). Never push to `main` and never deploy. Nothing on GitHub stops a push to `main`, because a private repository on the Free plan has no branch protection, so following this rule is the only safeguard.

## Branches

1. Start every task from the current `origin/main` on your own branch, in its own worktree: `git fetch origin && git worktree add -b <prefix>/<topic> <path> origin/main`. A worktree your tool creates is fine too, as long as it starts from `origin/main`. Never base work on another agent's branch.
2. Leave the main checkout alone. That is the folder the repository was cloned into, with `main` checked out; the owner's is `/Users/idealatom/projects/portfolio-tracker`. People and other agents may have uncommitted work there, so do not switch branches, reset, stash, commit or merge in it. The one exception is the fast-forward in step 3 of "Landing on main".
3. Commit on your branch as you go.

## Landing on main (owner)

1. In your worktree, run `git fetch origin && git merge origin/main`, resolve any conflicts, then run the checks below.
   * Keep the behavior of both sides. Never drop the other side's changes to make a merge pass. If a change no longer fits the current code, port it and adapt its tests.
2. Run `git push origin HEAD:main`. Only fast-forward: never force-push `main` and never rewrite its history. If the push is rejected because `main` has moved, go back to step 1.
3. The push updates GitHub only. The local `main` in the main checkout stays where it was until that checkout pulls, so sync it with `git -C <main checkout> pull --ff-only` if it is on `main`. If Git refuses because it would overwrite uncommitted files, leave it as it is and say so.
4. Clean up right away, as part of landing:
   * remove your worktree with `git worktree remove <path>`;
   * delete your local branch with `git branch -d <branch>`;
   * if you pushed the branch, delete it on GitHub too with `git push origin --delete <branch>`.

   Finished or deployed work must not live only on a side branch, and merged branches and worktrees must not pile up. Other sessions' worktrees may still be in use, so leave them alone unless the owner asks you to remove them.
5. GitHub Actions checks every push to `main` (see "Checks"). Look at the run with `gh run list --branch main --limit 1`. If it fails, fix it at once.
6. In your report, say whether the work is merged into `main` and pushed, whether the local `main` was synced, and that the worktree and branches are gone.

To undo work that has already landed, push a `git revert` of it the same way. History on `main` is never rewritten.

## Contributors: pull requests

1. Do the work on your branch as above. Before you open a pull request, merge `origin/main` into it and run the checks.
2. Run `git push -u origin <branch>`, then open a pull request against `main` with `gh pr create --base main`. Say what changed and how you checked it. Point out anything the release will need:
   * new files in `supabase/migrations/`;
   * changes to the Edge function (`supabase/functions`, `src/lib/server`, `src/lib/shared`, `src/lib/domain`);
   * new environment variables or secrets.
3. Answer review comments by pushing more commits to the same branch. Do not merge the pull request yourself.
4. Once the pull request is merged, remove your worktree and delete your local branch.

The owner lands a pull request only once its GitHub Actions checks pass, the same way as any other branch:
1. check it out in a worktree (`gh pr checkout <number>` there);
2. merge `origin/main` and run the checks;
3. push `HEAD:main`; GitHub then marks the pull request as merged;
4. clean up as in "Landing on main", including the pull request's branch on GitHub.

## Checks

Run these before landing or opening a pull request. GitHub Actions (`.github/workflows/ci.yml`) runs the same checks on every pull request and every push to `main`, with the desktop browser tests. Pull requests show the result.

* Run `npm run check` and `npm test`. For UI changes, also run `npm run test:e2e`, or at least `npx playwright test --project=desktop` (install the browser once with `npx playwright install chromium`).
* None of these checks touch a hosted database. SQL tests run the migrations in an in-memory PostgreSQL, and browser tests use the local demo (`PUBLIC_DEMO_MODE=true`).
* Node must be 22.17 or newer. Non-interactive shells may not have `node` on the path; on the owner's machine Node is managed by mise (`~/.local/share/mise/installs/node/<version>/bin`).

## Deploy (owner only)

Deploy only when the owner asks, and only from `main`. Deploying needs the owner's credentials: `.env.deploy.local` in the owner's main checkout and a `wrangler` login to the owner's Cloudflare account. Contributors do not have them.

1. Deploy a clean commit of `origin/main` that has been pushed and contains everything currently live.
   * Find the live commit with `npx wrangler pages deployment list --project-name portfolio-tracker --environment production`.
   * Check it with `git merge-base --is-ancestor <live-commit> HEAD`. If it is not an ancestor, merge it into `main` first.
   * A deploy ships everything that has landed on `main` since the live commit, including other people's work. List it with `git log --first-parent <live-commit>..HEAD`. If it includes work beyond what the owner asked to deploy, especially migrations, tell the owner and confirm before going on.
2. Back up first, in a new folder `~/Backups/portfolio-tracker/.env.<topic>-release-<YYYY-MM-DD>/` (folder mode 700, files 600):
   * the live Edge function: `GET https://api.supabase.com/v1/projects/jbiscjsislapgbunqlfs/functions/portfolio-api` and `…/body`, authenticated with `SUPABASE_ACCESS_TOKEN` from the main checkout's `.env.deploy.local`;
   * `manifest.json` with the source commit, the previous Edge version and the previous Pages deployment ID;
   * a portfolio data export whenever the release includes migrations or changes stored data.
3. Apply new files from `supabase/migrations/` to the hosted project before deploying code that needs them.
4. Deploy the Edge function from the repository root: `SUPABASE_ACCESS_TOKEN=… npx -y supabase@3.1.0 functions deploy portfolio-api --project-ref jbiscjsislapgbunqlfs --yes`.
5. Deploy Pages. Rebuild immediately before deploying, because e2e runs overwrite `build/` with a demo-mode build.
   * Use a `.env` with `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `PUBLIC_SUPABASE_REGION=eu-west-1` (the database's region) and `PUBLIC_DEMO_MODE=false`. Copy it from the main checkout and delete the copy afterwards.
   * Run `npm run build && npx wrangler pages deploy build --project-name portfolio-tracker --branch main --commit-hash $(git rev-parse HEAD)`.
6. Verify, and record the result in the backup folder:
   * the production Pages deployment shows the deployed commit;
   * the Edge function version went up, is `ACTIVE` and still has `verify_jwt=false`;
   * an unauthenticated `POST` to `/functions/v1/portfolio-api` returns 401.
7. To roll back, redeploy the previous commit: both the Edge function and Pages.
