# Publish Release Skill

Colima Manager releases are **manual, local macOS releases** from the `release`
branch. The entry point is `pnpm release:macos`. It builds and verifies the
unsigned (or Tauri default ad-hoc) artifacts and creates a **draft** GitHub
release; it never publishes. Publishing always needs a separate explicit
confirmation. **GitHub Releases is the only distribution channel**: there is
no App Store, TestFlight, or Apple-hosted distribution. No Apple Developer ID
signing or notarization is used. Gatekeeper may warn or block the first direct
launch of the unsigned (or ad-hoc) app/DMG; users may need to right-click
Open, approve the app in System Settings, or clear the quarantine attribute
with `xattr`. Never automate a Gatekeeper bypass or Apple signing step.

There is no CI release pipeline. `.github/workflows/release-macos.yml` is
intentionally removed; do not reintroduce a dispatchable release build.

## Non-negotiable policy

- **Only `release` can be released.** `release` is an exact fast-forward mirror
  of `main`: both branches have the same commit SHA. Land every change on `main`
  first, wait for its `release-promotion-source` check, then fast-forward
  `release` to that commit. Never add a release-only commit, PR, squash, merge,
  or cherry-pick on `release`. Release-related changes (release tooling,
  docs/skills, version and changelog updates) follow the same path: land on
  `main` first, then promote through the exact mirror.
- **A commit can be released once.** If the current `release` HEAD already has a
  published release, no different release may be created from it. A draft at
  HEAD must be inspected manually: the script refuses it and never
  deletes/overwrites it. Any repository tag pointing at HEAD also blocks the
  release. If the intended tag/release exists, bump the version instead of
  reusing it.
- **Draft first. Publish last, explicitly.** `pnpm release:macos` only creates a
  draft. Publishing needs separate explicit confirmation ("publish it", "make it
  public") from the maintainer. A request to draft or build is not permission to
  publish.
- **Never** force-push, move/delete a tag, delete a release, upload with
  `--clobber`, or overwrite an asset. Never auto-resolve a duplicate release.
- **Use `gh` for GitHub operations.** This environment has no SSH auth; do not
  switch the release guard to an SSH `git fetch`. Local git commands (`status`,
  `rev-parse`) are fine.
- **Secrets stay private.** Never print, paste, commit, or send the updater
  minisign private key (`~/.tauri/colima-manager.key`), its contents, or
  tokens. Do not put them in CI secrets or commands that GitHub logs. The
  updater key is irreplaceable for existing installs: restore it from the
  secure backup; never generate/rotate it just to get a build through.

## Guard workflow and ruleset

`.github/workflows/release-promotion-guard.yml` triggers only on a push to
`main`. It has `permissions: contents: read`, no secrets, and no build or
publish logic. Its only job (and therefore its check context) is named
`release-promotion-source`; it fails unless `GITHUB_REF` is exactly
`refs/heads/main`. Do not add `workflow_dispatch`, pull-request triggers, or
release logic to it.

The release branch must have the active ruleset described by
`scripts/release-branch-ruleset.json`: it blocks deletion and force-push,
requires linear history and signed commits, and requires
`release-promotion-source` from GitHub Actions (`integration_id 15368`). Apply
it only after the workflow is on `main` and has produced a successful check on
the bootstrap commit. The script verifies all of those protections from the
effective branch rules, plus active enforcement and empty bypass actors from
the rulesets API. Do not weaken or bypass this ruleset.

## Requirements

- macOS, Node 24, pnpm, and authenticated `gh` (`gh auth status`).
- A clean local checkout of `release` whose HEAD equals `origin/main` and
  `origin/release` (`gh api repos/ansarisaqlain987/colima-manager/branches/...`).
- The ruleset above is active, and its `release-promotion-source` check
  succeeded on HEAD. A missing ruleset/check usually means the one-time
  bootstrap below is unfinished, or the workflow is still running or failed.
- `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` agree
  on the SemVer version, and it is **greater** than the highest published
  release. Do the version bump and changelog edit on `main` first.
- `CHANGELOG.md` has a non-empty section for that exact version, for example
  `## [0.2.0] - 2026-12-31`. Move the relevant `Unreleased` entries under it
  during release preparation; do not release from an empty section.
- Updater signing environment (not Apple code signing):
  - `TAURI_SIGNING_PRIVATE_KEY`; when unset the script uses the passwordless
    key at `$HOME/.tauri/colima-manager.key`.
  - The script checks that the updater key is configured and readable without
    printing its value. Missing or invalid updater signing setup is a hard
    failure.
  - No Apple Developer ID identity, signing certificate, Apple ID, App Store
    Connect API key, or notarization credentials are required. Do not run
    Apple signing or notarization tools for this workflow.
  - The script strips inherited `APPLE_*` variables from the Tauri build
    environment so ambient local signing settings are ignored.
- The `.app` and DMG are unsigned or use Tauri's default ad-hoc signature; no
  Apple Developer ID signing or notarization is performed. Gatekeeper may warn
  or block the first direct launch. Users may need right-click Open, approval
  in System Settings, or clearing the quarantine attribute with `xattr`; the
  release tooling does not automate any bypass or Apple step.

## One-time bootstrap after this release tooling merges

The guard workflow and ruleset do not exist until this change is on `main`. Do
this after the feature PR merges, in order. Do not apply the ruleset before
the guard workflow exists and has produced a check on `main`.

1. Wait for the push to `main` to create a successful
   `release-promotion-source` check run on the merge commit.
2. While `release` is still unprotected, fast-forward `release` to the exact
   `main` SHA. Do not force it:

   ```bash
   MAIN_SHA="$(gh api repos/ansarisaqlain987/colima-manager/branches/main --jq .commit.sha)"
   RELEASE_SHA="$(gh api repos/ansarisaqlain987/colima-manager/branches/release --jq .commit.sha)"
   echo "release=$RELEASE_SHA main=$MAIN_SHA"
   gh api --method PATCH \
     repos/ansarisaqlain987/colima-manager/git/refs/heads/release \
     -f sha="$MAIN_SHA" -F force=false
   ```

   `force=false` makes GitHub reject anything that is not a fast-forward. If it
   is rejected, stop and inspect; never use `force=true`.
3. Apply the guarded ruleset from the repository template:

   ```bash
   gh api --method POST \
     repos/ansarisaqlain987/colima-manager/rulesets \
     --input scripts/release-branch-ruleset.json
   ```

   It targets `refs/heads/release`, blocks deletion and force-push, and
   requires linear history and signed commits, and requires
   `release-promotion-source` from integration id `15368` (GitHub Actions),
   with active enforcement and no bypass actors.

4. Confirm the rules and check:

   ```bash
   gh api repos/ansarisaqlain987/colima-manager/rules/branches/release
   gh api repos/ansarisaqlain987/colima-manager/rulesets
   ```

After bootstrap, every `release` promotion still has to satisfy the ruleset.
Fast-forward `release` to a new `main` SHA with `force=false` only after that
SHA's guard check succeeded. Then make the local `release` checkout match the
same SHA and be clean before running the release script (it only reads remote
branch SHAs via `gh`; it never fetches).

## Release workflow

1. **Prepare on `main`.** Land the feature on `main`, include the version bump
   and a non-empty `CHANGELOG.md` section for that version, plus any release
   tooling or documentation changes, and wait for the guard job to pass on the
   new `main` SHA.
2. **Promote the exact commit.** Fast-forward `release` to that same SHA
   (ruleset-protected, `force=false`) while the local checkout is clean, on
   `release`, and at that SHA. Never release a release-only commit.
3. **Dry run guards and the plan.**

   ```bash
   pnpm release:macos --dry-run
   ```

   This makes read-only `gh api` calls. It does not build, tag, stage, or write
   to GitHub.

4. **Build and create the draft.**

   ```bash
   pnpm release:macos
   ```

   The script: checks CI is unset, branch and cleanliness, HEAD ==
   `origin/main` == `origin/release`; requires the ruleset and a successful
   `release-promotion-source` check; checks the three versions agree and are
   greater than the highest published release; reads notes from `CHANGELOG.md`;
   resolves every release and enumerates all repository tags at HEAD (plus
   draft target SHA/ref) to refuse duplicates by commit SHA; requires only the
   updater minisign signing environment; prints a preflight including
   the unsigned-build/Gatekeeper warning; runs `pnpm build:macos` (app + DMG +
   updater archive); validates that the app bundle, DMG, updater archive, and
   `.sig` exist and are non-empty (optionally inspecting `codesign` only as a
   non-fatal diagnostic); stages safe asset names; generates `latest.json`;
   rechecks state; then runs `gh release create ... --draft --target <full HEAD
   SHA>`. It never publishes.

5. **Review the draft.** Check `isDraft:true`, the tag targets the full HEAD
   SHA, and the assets are present:

   ```bash
   gh release view <version> --repo ansarisaqlain987/colima-manager \
     --json isDraft,url,tagName,assets
   ```

   Expected upload names for version `<version>` and architecture `<arch>`
   (`aarch64` or `x86_64`):

   - `Colima.Manager_<version>_<arch>.dmg`
   - `Colima.Manager_<version>_<arch>.app.tar.gz`
   - `Colima.Manager_<version>_<arch>.app.tar.gz.sig`
   - `latest.json` (updater manifest; both `darwin-<arch>` and
     `darwin-<arch>-app` entries)

6. **Publish only after separate explicit confirmation.** Do not run this just
   because a draft exists; ask and wait for the maintainer's explicit confirmation:

   ```bash
   gh release edit <version> --repo ansarisaqlain987/colima-manager --draft=false
   gh release view <version> --repo ansarisaqlain987/colima-manager --json isDraft,url,assets
   ```

   A draft is not live at `/releases/latest/download/latest.json`; it becomes
   the updater's published source only after publication. Report the URL and
   `isDraft:false`. Never publish a second release for the same commit.

## If something fails

Stop and report the exact failure. Do not bypass a guard, resolve a duplicate by
deleting/overwriting, or run a force command. In particular:

- Ruleset missing or check absent/pending/failed: finish the one-time
  bootstrap or wait for the guard workflow; never forge the context from
  another GitHub App.
- Branch/remote mismatch: promote the commit to `main` first, then fast-forward
  `release`; do not create a release-only commit.
- Version/CHANGELOG failure: fix it on `main` through the normal PR flow,
  promote again, and rerun. Do not edit release-only files.
- Existing published release at HEAD: stop; that commit is already released.
- Existing draft at HEAD: inspect it manually; the script will not delete,
  overwrite, or publish it. Reusing/updating it is a deliberate manual decision.
- Existing intended tag/release: bump the version; never reuse a tag.
- Any updater signing or artifact integrity failure (missing/invalid updater
  key, or a missing, empty, or stale app bundle, DMG, updater archive, or
  `.sig`): do not upload; restore the correct updater key or rebuild.
  `codesign` is diagnostic only; there is no Apple Developer ID or
  notarization requirement. Never print secrets.
- A failure after `gh release create`: the script prints the draft URL; inspect
  the draft, do not retry blindly or publish it, and correct the state first.
