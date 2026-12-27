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
`pnpm release:macos` from a clean `release` checkout that exactly mirrors
`main` (same commit SHA). Every change, including release tooling, docs/skills,
and version and changelog updates, must land on `main` first; `main` is never a
packaging branch, and release-only commits are forbidden. The main-push-only
`release-promotion-source` check plus the active release-branch ruleset gate
promotion.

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
   `release`, and local HEAD == `origin/main` == `origin/release`.
2. Requires the active release-branch ruleset and a successful latest
   `release-promotion-source` check from GitHub Actions (integration id 15368)
   on HEAD. `scripts/release-branch-ruleset.json` is the ruleset template and
   requires that check.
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

## Pending bootstrap

At this snapshot the release ruleset has not been applied yet and `release` is
currently unprotected. After this tooling merges to `main`, wait for the
successful `release-promotion-source` check on that merge commit, fast-forward
`release` to that same SHA while it is unprotected, then apply
`scripts/release-branch-ruleset.json` and verify the `/rules/branches/release`
endpoint. The exact commands and safeguards are in `SKILL.md`.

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
