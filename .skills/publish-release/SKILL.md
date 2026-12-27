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

- **Only `release` can be released; `main` is never a packaging branch.**
  `release` and `main` may be at different SHAs. Release-related changes
  (release tooling, docs/skills, version and changelog updates) may be present
  on both branches and kept in sync through normal PRs.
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

## Release ruleset

The release branch must have the active ruleset described by
`scripts/release-branch-ruleset.json`: it blocks deletion and force-push and
requires linear history and signed commits. There is no main-push promotion
workflow and no required `release-promotion-source` check. The script verifies
all template protections from the effective branch rules, plus active
enforcement and empty bypass actors from the rulesets API. Do not weaken or
bypass this ruleset.

## Requirements

- macOS, Node 24, pnpm, and authenticated `gh` (`gh auth status`).
- A clean local checkout of `release` whose HEAD equals `origin/release`
  (`gh api repos/ansarisaqlain987/colima-manager/branches/...`); `origin/main`
  may be at a different SHA.
- The ruleset above is active. A missing ruleset usually means the one-time
  bootstrap below is unfinished.
- `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` agree
  on the SemVer version, and it is **greater** than the highest published
  release. Make the version bump and changelog edit normally; release-related
  changes may be present on both branches and should stay in sync.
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

## One-time bootstrap

The ruleset does not exist until this tooling is present. Do this after the
release tooling is available on `release`.

1. Confirm the local `release` checkout is clean and equals `origin/release`.
2. Apply the guarded ruleset from the repository template:

   ```bash
   gh api --method POST \
     repos/ansarisaqlain987/colima-manager/rulesets \
     --input scripts/release-branch-ruleset.json
   ```

   It targets `refs/heads/release`, blocks deletion and force-push, and
   requires linear history and signed commits, with active enforcement and no
   bypass actors.

3. Confirm the rules:

   ```bash
   gh api repos/ansarisaqlain987/colima-manager/rules/branches/release
   gh api repos/ansarisaqlain987/colima-manager/rulesets
   ```

After bootstrap, every release push must satisfy the ruleset. Keep the local
`release` checkout clean and equal to `origin/release` before running the
release script (it only reads remote branch SHAs via `gh`; it never fetches).
`main` may be at a different SHA; keep both branches' release-related changes
in sync through normal PRs.

## Release workflow

1. **Prepare on `main`.** Add the version bump and a non-empty `CHANGELOG.md`
   section for that version, plus any release tooling or documentation
   changes. Release-related changes may be present on both branches.
2. **Sync `release`.** Bring main's changes to `release` with a normal PR (or
   fast-forward) so both branches share the same release-related changes, then
   check out clean `release` at `origin/release`. `origin/main` does not need
   to match at release time.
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
   `origin/release` (never `main`; `origin/main` may differ); requires the
   active release ruleset; checks the three versions agree and are
   greater than the highest published release; reads notes from `CHANGELOG.md`;
   resolves every release and enumerates all repository tags at HEAD (plus
   draft target SHA/ref) to refuse duplicates by commit SHA; requires only the
   updater minisign signing environment; prints a preflight including
   the unsigned-build/Gatekeeper warning; runs `pnpm build:macos` (app + DMG +
   updater archive); validates that the app bundle, DMG, updater archive, and
   `.sig` exist and are non-empty (optionally inspecting `codesign` only as a
   non-fatal diagnostic); stages safe asset names; generates `latest.json`;
   rechecks state; then runs `gh release create ... --draft --target <full
HEAD SHA>`. It never publishes.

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

- Ruleset missing: finish the one-time bootstrap and verify the effective
  release rules.
- Branch/remote mismatch: check out the clean `release` branch at
  `origin/release`; `main` is never a packaging branch.
- Version/CHANGELOG failure: fix it on `main`, sync `release`, and rerun.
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
