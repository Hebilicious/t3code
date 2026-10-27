---
name: sync-fork
description: Keep this fork (Hebilicious/t3code, branch heb) current with upstream and the same on every device. Use to update T3 to the latest upstream, to pull the fork onto another laptop, or to change one of the fork's own commits. Rebases heb onto upstream/main, verifies, restarts T3 and pushes.
---

# Sync the fork

This checkout runs Hebilicious/t3code, branch `heb`: upstream's `main` plus
a few commits of our own, one per change. Every device runs `heb` from
GitHub, so `origin/heb` is the source of truth and is always pushed.

- `origin` is the fork, `https://github.com/Hebilicious/t3code`.
- `upstream` is `https://github.com/pingdotgg/t3code`. Add it if missing:
  `git remote add upstream https://github.com/pingdotgg/t3code.git`.
- `gh repo set-default --view` must print `Hebilicious/t3code`. With two
  remotes, `gh` and T3's `pull_request_create` open pull requests in the
  default repository, so an upstream default sends them to pingdotgg/t3code.
  Fix it with `gh repo set-default Hebilicious/t3code`.
- `heb` is the only local branch. Updating rewrites its history, so other
  devices reset to `origin/heb`; they never merge it.

List the fork's commits with `git log --oneline upstream/main..heb`. Keep each
commit to one change, and put a fix to a change into that change's commit.

## Run T3

`scripts/t3dev` builds the web app from this checkout and runs the server,
which serves it and shares itself on the tailnet; state is in
`~/.t3/userdata`. Nothing watches the files, so a change reaches T3 only when
T3 restarts. `t3dev --dev` runs the Vite dev stack instead (several GiB more
memory, restarts the server on every file change); only use it to work on T3,
and never edit the checkout that runs T3: work in a worktree. Each device
links the script onto its PATH once:
`ln -sf "$PWD/scripts/t3dev" ~/.local/bin/t3dev`. Start T3 with `t3dev`, or
through the device's `t3dev` systemd user unit if it has one.

Agents that T3 starts inherit its `PATH`, so their bare `vp` is this
checkout's (`node_modules/.t3dev-bin/vp`). In a worktree that loads a second
copy of vitest, and every test fails with "Cannot read properties of
undefined (reading 'config')". In a worktree, run `pnpm exec vp`, or put
`$PWD/node_modules/.bin` first on `PATH`.

`.env.schema` (gitignored, one per device) holds the dev login token for
`--dev`, encrypted with varlock. Never print it.

## Set up a new device

Needs git, proto, sqlite3, and Tailscale signed in to the tailnet (for
`--share`).

```sh
git clone -b heb https://github.com/Hebilicious/t3code.git ~/GitHub/t3code
cd ~/GitHub/t3code
git remote add upstream https://github.com/pingdotgg/t3code.git
gh repo set-default Hebilicious/t3code
proto install && pnpm install
ln -sf "$PWD/scripts/t3dev" ~/.local/bin/t3dev
t3dev
```

## Before anything: match origin/heb

```sh
git fetch origin && git fetch upstream
git status -sb                      # heb...origin/heb [ahead N, behind M]
```

- Behind only: `git reset --hard origin/heb`.
- Ahead (local commits not on GitHub): these are unpublished changes. Rebase
  them onto `origin/heb` (`git rebase origin/heb`), then continue.
- Uncommitted changes: commit or stash them; never discard them without
  asking.

## Update from upstream

T3 runs from this checkout and restarts when its files change, so do the
rebase in a separate worktree and switch the checkout over in one step.

1. Rebase:

   ```sh
   git worktree add ../t3code-update heb -b heb-update
   cd ../t3code-update && git rebase upstream/main
   ```

   A conflict is usually upstream moving or restructuring the code our commit
   touched. Reapply the same change at its new place; keep the commit's scope.

   Then check that every fork commit came through. `git rebase` silently drops
   a commit that became empty (upstream shipped the same change, or a conflict
   resolved to nothing):

   ```sh
   git range-diff upstream/main heb heb-update
   ```

   Each old commit must pair with a new one (`=` unchanged, `!` changed). A
   line with only a left side (`<`) is a dropped commit: confirm upstream
   really contains that change, otherwise reapply it. Read every `!` pair to
   check the change kept its meaning.

2. Privacy check. No telemetry, metrics, traces, crash reports, usage events
   or identifiers may leave the machine for T3's servers or any third party
   unless the user opts in. The fork commit "Turn telemetry off unless
   T3CODE_TELEMETRY_ENABLED=true" holds every such gate. Review what upstream
   added:

   ```sh
   base=$(git merge-base heb upstream/main)
   git diff "$base" upstream/main -- apps packages scripts ':!apps/marketing' \
     | grep -nE '^\+.*(telemetry|analytics|posthog|otlp|OTEL_|tracesUrl|metrics|sentry|axiom|crashReporter|ingest\.|t3\.codes|\.track\(|\.capture\()'
   ```

   Read the code behind every hit. A new reporting path, a new endpoint, or a
   gate whose default flipped back on must be off by default and opt-in only:
   fix it in the telemetry commit (`git commit --fixup`, see below). Then run
   the tests that commit changed, so a gate upstream moved still fails closed.

3. Toolchain: compare `engines.node` and `packageManager` in `package.json`
   with `.prototools`. If upstream moved, update `.prototools` in the commit
   that adds it, then `proto install`.
4. Verify in CI. The fork is public, so GitHub Actions are free, and the
   fork commit "Run CI on GitHub-hosted runners for heb" makes CI run on
   pushes to `heb` and `heb-update`. Do not run the full checks on this
   machine: other agents share its cores, and a loaded machine times tests out.

   ```sh
   pnpm install --frozen-lockfile        # also proves the lockfile is consistent
   git push --force-with-lease origin heb-update
   gh run list -R Hebilicious/t3code --branch heb-update --workflow ci.yml -L 1
   gh run view -R Hebilicious/t3code <run-id>
   ```

   Wait for the run to finish; `Check` must pass. Stop and report if any job
   fails. While you resolve conflicts, run only the focused tests you need
   (`pnpm exec vp test run <files>`).

5. Back up T3's state (`~/.t3/userdata/*.sqlite`). Do it in step 6, after
   T3 stops: a copy taken while T3 writes can come out incomplete.

6. Switch and restart. Find how T3 runs on this device:
   `systemctl --user status t3dev`, or `pgrep -af 'dev-runner.ts dev'`.

   You are probably an agent that T3 started. When T3 stops, it ends every
   session it runs, yours included, so a command that stops T3 never reaches
   the step that starts it again, and T3 stays down. Do the switch as one job
   outside T3, detached with `systemd-run` (this skill asks for it), and check
   the result in step 7. Keep the script and every other temporary file of
   the sync in the update worktree's `.tmp/`, never in the checkout that runs
   T3. With the `t3dev` unit, from the update worktree:

   ```sh
   mkdir -p .tmp && cat > .tmp/t3-switch.sh <<'EOF'
   #!/usr/bin/env bash
   set -euo pipefail
   trap 'systemctl --user start t3dev' EXIT   # T3 comes back even if a step fails
   systemctl --user stop t3dev
   for db in "$HOME"/.t3/userdata/*.sqlite; do
     sqlite3 "$db" ".backup '$db.bak-$(date +%F)'"
   done
   cd "$HOME/GitHub/t3code"
   git reset --hard heb-update
   pnpm install
   rm -rf node_modules/.vite node_modules/.vite-temp apps/web/node_modules/.vite apps/web/node_modules/.vite-temp
   EOF
   chmod +x .tmp/t3-switch.sh
   systemd-run --user --unit=t3-sync-switch --collect -- /usr/bin/zsh -lc "exec $PWD/.tmp/t3-switch.sh"
   journalctl --user -u t3-sync-switch -f   # watch it; T3 starts again when it ends
   ```

   Without the unit, T3 runs from a terminal (`t3dev`): ask the user to stop
   it, then run the same steps and start `t3dev` again in that terminal.

7. Check it works: `curl -s -o /dev/null -w '%{http_code}' <T3 URL>/.well-known/t3/environment`
   returns 200, and the app loads in a browser with the thread list.
   Remove the worktree only after this confirms T3 is back:

   ```sh
   git worktree remove ../t3code-update && git branch -D heb-update
   git push origin --delete heb-update
   ```

8. Publish:

   ```sh
   git push --force-with-lease origin heb
   git push origin upstream/main:main    # keep the fork's main equal to upstream
   ```

   The fork's `main` may already be synced on GitHub ("Sync fork"); then that
   push changes nothing.

Roll back with `git reset --hard heb@{1}`, restore the `.bak-<date>`
databases, and restart T3 (as a job outside T3, see step 6).

## Pull the fork onto another device

```sh
git fetch origin
git status -sb                  # must show no local-only commits; see above
git reset --hard origin/heb
proto install                   # node and pnpm from .prototools
pnpm install
```

Then restart T3 there (`t3dev`). Nothing to push.

## Change one of the fork's commits

First match origin/heb (see "Before anything" above), so the change lands on
the published history. Then commit the change as a fixup of the commit it
belongs to, fold it in and push. The push to `heb` runs CI; wait for it as in
step 4, then switch the checkout to `origin/heb` and restart T3 with the
step 6 job (`git reset --hard origin/heb` in place of `heb-update`), and
check it (step 7):

```sh
git commit --fixup=<commit>
# The fork's current base, not upstream/main: after a fetch, upstream/main has
# moved, and rebasing onto it would turn this into a full upstream update.
GIT_SEQUENCE_EDITOR=true git rebase -i --autosquash "$(git merge-base heb upstream/main)"
git push --force-with-lease origin heb
```

A change that fits none of the commits gets its own commit.
