# Publish Release Skill

Creates a **draft** GitHub Release for Colima Manager from a locally built
artifact, using GitHub CLI (`gh`). Publishing the draft requires a separate,
explicit confirmation.

## File Structure

```text
.skills/publish-release/
├── SKILL.md      — Instructions an agent follows when this skill is active
└── README.md     — Human-readable documentation
```

## When to Activate

- The user explicitly says "create release", "draft release", or "publish
  release".
- A local release artifact exists (normally a DMG in
  `src-tauri/target/release/bundle/dmg/`).
- Even when the user says "publish", always start with a draft and ask before
  making it public.

## What It Does

1. Verifies `gh` authentication, the remote, a clean worktree, and the intended
   branch/commit.
2. Confirms the version/tag and checks that `package.json`,
   `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` agree.
3. Verifies the artifact is an existing regular file and records its name, size,
   and checksum.
4. Checks whether the tag and/or release already exist and refuses to move tags
   or delete/rewrite releases.
5. Summarizes the plan — repository, commit, tag, title, notes source, artifact —
   and gets explicit confirmation before creating a tag or release.
6. Creates the tag only if needed, pushes it, and creates a **draft** release
   (`--draft`) with the artifact and notes.
7. Verifies the draft via `gh release view` and reports its URL and assets.
8. Only after the user explicitly asks to publish does it run
   `gh release edit <tag> --draft=false`.

## Safety

- A draft request is not permission to publish. Publishing needs explicit
  wording from the user.
- Never guesses versions or uploads missing files; never force-pushes tags.
- Never overwrites an asset (`--clobber`) without confirmation.
- Reports failures with the exact command error rather than retrying
  destructively.
