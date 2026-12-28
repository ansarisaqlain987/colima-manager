# Publish Release Skill

Creates a **draft** GitHub Release for Colima Manager from a locally built,
unsigned (or Tauri default ad-hoc) macOS artifact, using GitHub CLI (`gh`).
Publishing the draft requires a separate, explicit confirmation. GitHub
Releases is the only distribution channel; there is no App Store, TestFlight,
or Apple-hosted distribution. No Apple Developer ID signing or notarization is
used. Gatekeeper may warn or block the first direct launch; users may need to
right-click Open, approve the app in System Settings, or clear the quarantine
attribute with `xattr`.

Releases are manual and local; there is no CI release build. The entry point is
`pnpm release:macos` from a clean `release` checkout whose HEAD equals
`origin/release` and whose content/tree matches `origin/main`. Promotion is a
`main → release` pull request merged with a merge commit (not squash or
rebase); `release` SHAs legitimately differ from `main`. Every change,
including release tooling, docs/skills, and version and changelog updates,
must land on `main` first; `main` is never a packaging branch, release-only
commits are forbidden, and nothing updates `release` directly. The
`pull_request` `release-promotion-source` check plus the active merge-only
release-branch ruleset gate promotion. GitHub enforces that check when the PR
merges; the post-merge script does not look for a check run on the release
merge SHA.

## File Structure

```text
.skills/publish-release/
├── SKILL.md      — Instructions an agent follows when this skill is active
└── README.md     — Human-readable documentation
```

## When to Activate

- The user explicitly says "create release", "draft release", or "publish
  release".
- The user asks to prepare a local macOS release for a version.
- Even when the user says "publish", always start with a draft and ask before
  making it public.

## What It Does

1. Verifies macOS, Node 24, `gh` authentication, `CI` unset, a clean worktree on
   `release`, local HEAD == `origin/release`, and local HEAD tree ==
   `origin/main` tree (branch heads and trees come from `gh api branches/...`).
2. Requires the active release-branch ruleset: a merge-only `pull_request` rule,
   the required `release-promotion-source` check from GitHub Actions
   (integration id 15368), no `required_linear_history`, active enforcement,
   and empty bypass actors. `scripts/release-branch-ruleset.json` is the
   ruleset template. It does not look for a check run on the release merge SHA;
   GitHub enforced the required PR check when promotion merged.
3. Confirms `package.json`, `src-tauri/Cargo.toml`, and
   `src-tauri/tauri.conf.json` agree, the version is greater than the highest
   published release, and `CHANGELOG.md` has a non-empty section for it.
4. Refuses duplicate releases by commit SHA across published releases, drafts,
   and tags. An existing release, draft, or tag targeting the same commit
   blocks the run; nothing is deleted or overwritten.
5. Checks, without printing values, only the updater minisign signing key
   (`TAURI_SIGNING_PRIVATE_KEY`, defaulting to
   `~/.tauri/colima-manager.key`). No Apple Developer ID or notarization
   credentials are used.
6. `pnpm release:macos --dry-run` runs the read-only guards and prints the plan;
   it does not build, tag, stage, or write to GitHub.
7. The full run builds with `pnpm build:macos`, validates that the app bundle,
   DMG, updater archive, and `.sig` exist and are non-empty (optionally
   inspecting `codesign` only as a non-fatal diagnostic), stages the
   `.app.tar.gz` + `.sig`, DMG, `latest.json`, and notes under ignored
   `.release-artifacts/`, rechecks state, and creates a **draft** release with
   `gh release create ... --draft --target <full HEAD SHA>`.
8. Verifies from the release API that the new release is still a draft, targets
   HEAD, and has the expected non-empty assets, then reports its URL and
   assets.
9. Only after the user explicitly asks to publish does it run
   `gh release edit <version> --draft=false`.

## Rollout state

At this snapshot `release` is protected and 0.2.0 is released. The live release
ruleset still allows `merge`, `squash`, and `rebase` and still requires linear
history, so it must be updated to match
`scripts/release-branch-ruleset.json`: `allowed_merge_methods` exactly
`["merge"]`, `required_linear_history` removed, and the
`release-promotion-source` check from GitHub Actions (integration id 15368)
kept. Land this change on `main`, update the existing ruleset from the
template, verify `/rules/branches/release`, then promote `main` to `release`
through a `main → release` PR merged with a merge commit that passes the
required check. The exact commands and safeguards are in `SKILL.md`.

## Safety

- A draft request is not permission to publish. Publishing needs explicit
  wording from the user.
- Never bypass the promotion check or release ruleset, force-push, move or
  delete a tag, delete/overwrite a release, or upload with `--clobber`.
- Never print or commit the updater private key. GitHub Releases is the only
  distribution channel; the app and DMG are unsigned or Tauri default ad-hoc,
  with no Apple Developer ID signing or notarization. Gatekeeper may warn on
  first launch; never automate a bypass.
- Report failures with the exact command error. After a partial
  `gh release create`, inspect the draft rather than retrying blindly.
