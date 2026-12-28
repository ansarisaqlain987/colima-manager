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

- **Promote through a PR; only `release` can be released.** A promotion is a
  `main → release` pull request merged with a **merge commit** (not squash or
  rebase). It must pass the required `release-promotion-source` check and the
  active release ruleset, including its merge-only `pull_request` rule. Land
  every change on `main` first, including release tooling, docs/skills,
  version and changelog updates; nothing updates `release` directly and
  release-only commits are forbidden. The release tree must equal `main`'s
  tree at promotion time; the `release` merge-commit SHA legitimately differs
  from `main`.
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

`.github/workflows/release-promotion-guard.yml` triggers only on
`pull_request` targeting `release`. It has `permissions: contents: read`, no
secrets, and no build or publish logic. Its only job (and therefore its check
context) is named `release-promotion-source`. It checks out full history and
fails unless:

- the event is a pull request, the head repository is this repository, the
  head branch is exactly `main`, and the base branch is exactly `release`;
- the PR head SHA equals the current `origin/main` head (fetched and
  re-checked; a main move during the run fails the job);
- `merge-base(origin/release, origin/main)` exists and
  `git diff --quiet <merge-base> origin/release --` is clean, so `release`
  contains no content changes that are not in `main` since the previous
  promotion. After a merge-commit promotion this merge-base is the previously
  promoted main commit, so the check holds for the next promotion.

Do not add `workflow_dispatch`, a push trigger, or release logic to it. GitHub
enforces the required `release-promotion-source` check when the promotion PR
merges; it is a `pull_request` check, not a check run on the release merge SHA.

The release branch must have the active ruleset described by
`scripts/release-branch-ruleset.json`: deletion protection, non-fast-forward
protection, required signatures, the required `release-promotion-source` check
from GitHub Actions (`integration_id 15368`), and a `pull_request` rule whose
`allowed_merge_methods` is exactly `["merge"]`. It has no
`required_linear_history` rule. The script verifies all required protections
from the effective branch rules (including merge-only pull request methods),
plus active enforcement and empty bypass actors from the rulesets API. Apply
the template to `release` before relying on the PR flow, and verify the
effective release rules. Do not weaken or bypass this ruleset.

## Requirements

- macOS, Node 24, pnpm, and authenticated `gh` (`gh auth status`).
- A clean local checkout of `release` whose HEAD equals `origin/release` and
  whose tree equals `origin/main` (`gh api` `branches/...` gives `commit.sha`
  and `commit.commit.tree.sha`). A promoted release merge commit legitimately
  has a different SHA from `origin/main`.
- The PR-gated ruleset above is active: a merge-only `pull_request` rule, the
  required `release-promotion-source` check from integration id 15368, no
  `required_linear_history`, active enforcement, empty bypass actors. GitHub
  enforced the required check when the promotion PR merged; the local script
  does not look for a check run on the release merge SHA. A missing ruleset
  or protection usually means the rollout below is unfinished. Do not bypass
  it.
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

## Rollout after this change

At this snapshot `release` is already protected and 0.2.0 is released. The live
release ruleset still allows `merge`, `squash`, and `rebase` and still requires
linear history, so it does not yet match `scripts/release-branch-ruleset.json`.
Complete this rollout before relying on the PR-gated content-mirror flow:

1. Review the template. It removes `required_linear_history`, allows only
   `["merge"]`, and requires `release-promotion-source` from GitHub Actions
   (`integration_id 15368`) with active enforcement and empty bypass actors.
2. Land this change on `main` through the normal PR flow. Include any release
   tooling, workflow, docs/skills, version, or changelog changes on `main`
   first; never update `release` directly.
3. Update the existing `Release branch protection` ruleset from the template:

   ```bash
   gh api repos/ansarisaqlain987/colima-manager/rulesets \
     --jq '.[] | {id,name,target,enforcement}'
   RULESET_ID="..." # id of the existing "Release branch protection" ruleset
   gh api --method PUT \
     "repos/ansarisaqlain987/colima-manager/rulesets/${RULESET_ID}" \
     --input scripts/release-branch-ruleset.json
   ```

   Verify the response shows `allowed_merge_methods` exactly `["merge"]`, no
   `required_linear_history`, a `pull_request` rule, deletion and
   non-fast-forward protection, signed commits, and the required
   `release-promotion-source` check from integration id `15368`.

4. Confirm the effective branch rules, then open the promotion PR:

   ```bash
   gh api repos/ansarisaqlain987/colima-manager/rules/branches/release
   ```

   Open a `main → release` pull request. Wait for its `release-promotion-source`
   check to pass and merge it with a **merge commit** (not squash or rebase).

After rollout, every promotion is still a `main → release` PR. The merged
release commit SHA differs from `main`, but its tree must equal `main`'s tree
at promotion time. Then make the local `release` checkout clean and at
`origin/release`; the script reads branch heads and trees via `gh api` and
never fetches.

## Release workflow

1. **Prepare on `main`.** Land the feature on `main` through the normal PR
   flow, include the version bump and a non-empty `CHANGELOG.md` section for
   that version, plus any release tooling or documentation changes, and make
   sure the `release-promotion-source` workflow is on `main` before opening the
   promotion PR. The check runs on the promotion PR, not on pushes to `main`.
2. **Promote via a `main → release` pull request.** Open a PR with head `main`
   and base `release`, wait for `release-promotion-source` to pass, and merge
   with a **merge commit** (not squash or rebase). This is the only way to
   update `release`; never force-push it or push to it directly. The merged
   release commit SHA differs from `main`, while its tree must equal `main`'s
   tree at promotion time. Then fetch and check out `release` so local HEAD ==
   `origin/release` and the local tree matches `origin/main`, and keep the
   worktree clean.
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
   `origin/release`, and local HEAD tree == `origin/main` tree via `gh api`
   branch heads and trees; requires the active ruleset with a merge-only
   `pull_request` rule and the required `release-promotion-source` check from
   GitHub Actions; does not look for a check run on the release merge SHA
   (GitHub enforced that check when the PR merged); checks the three versions
   agree and are greater than the highest published release; reads notes from
   `CHANGELOG.md`; resolves every release and enumerates all repository tags at
   HEAD (plus draft target SHA/ref) to refuse duplicates by commit SHA;
   requires only the updater minisign signing environment; prints a preflight
   including the unsigned-build/Gatekeeper warning; runs `pnpm build:macos`
   (app + DMG + updater archive); validates that the app bundle, DMG, updater
   archive, and `.sig` exist and are non-empty (optionally inspecting
   `codesign` only as a non-fatal diagnostic); stages safe asset names;
   generates `latest.json`; rechecks state; then runs `gh release create` in
   draft mode targeting the full HEAD SHA. It never publishes.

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

- Ruleset missing or misconfigured: complete the rollout above and verify the
  merge-only `pull_request` rule, removal of `required_linear_history`, and
  the required check from integration id `15368`. A pending or failed
  `release-promotion-source` check belongs on the `main → release` promotion
  PR: inspect the Release Promotion Guard run, fix the PR, and wait for it to
  pass; the post-merge script does not look up a check run on the release
  merge SHA. Never forge the context from another GitHub App.
- Branch/remote or content mismatch: promote the `main` content through a
  `main → release` PR merged with a merge commit, then fetch and check out
  `release`; do not create a release-only commit or update `release` directly.
- Version/CHANGELOG failure: fix it on `main` through the normal PR flow,
  promote again through a `main → release` PR merged with a merge commit, and
  rerun. Do not edit release-only files.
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
