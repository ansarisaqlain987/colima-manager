# Publish Release Skill

Creates a **draft** GitHub Release for Colima Manager from a locally built
artifact (normally the macOS DMG), using the GitHub CLI (`gh`). Publishing the
draft is a separate, explicitly confirmed action.

## Requirements

- `gh` is installed and authenticated (`gh auth status` succeeds).
- An `origin` remote points to the GitHub repository.
- The git worktree is clean and the release commit is known. Prefer `main`.
- The release artifact already exists locally and is a regular file — normally
  under `src-tauri/target/release/bundle/dmg/`.
- The version is consistent in `package.json`, `src-tauri/Cargo.toml`, and
  `src-tauri/tauri.conf.json`.

## Safety rules

1. **Always create the release as a draft first.** Never publish automatically.
2. **Never invent a version, tag, title, or release notes.** Ask for anything
   the user has not supplied. Do not assume a `v` prefix; this repository's
   existing tag is `0.1.0`.
3. **Confirm the release plan before changing git or GitHub state** (creating a
   tag, pushing a tag, or creating/updating a release). Ask again before
   overwriting an asset or changing visibility.
4. **Publishing requires a separate explicit confirmation** with wording such
   as "publish it", "release it now", or "make it public". A request to create
   or draft a release is not permission to publish it.
5. Never delete a release or tag, move an existing tag, overwrite an asset
   without confirmation, or force-push a tag.
6. Upload only a verified regular file. Never upload a directory or a path that
   does not exist.
7. Never trigger a workflow or rebuild as a side effect of this skill unless the
   user asks. If the artifact is missing, stop and ask.

## Workflow

### 1. Verify tools, remote, and state

```bash
gh auth status
git remote -v
gh repo view --json nameWithOwner,url
git status --short --branch
git branch --show-current
git rev-parse HEAD
git tag --list --sort=-version:refname | head -20
```

- If `gh auth status` fails, stop and ask the user to run `gh auth login`.
- If the worktree is dirty, stop and ask the user to commit or stash first.
- Confirm which branch and commit is intended to be released. If it is not
  `main`, or the branch is unexpected, ask before proceeding.
- Record the repository as `OWNER/REPO` from `gh repo view`.

### 2. Agree on the release inputs

Ask the user for any missing values, then verify:

- **Tag/version** — compare with the existing tags (for example `0.1.0`) and
  the version in `package.json`, `src-tauri/Cargo.toml`, and
  `src-tauri/tauri.conf.json`. If they disagree, stop and resolve the mismatch
  with the user; do not guess.
- **Title** — default to the tag only if the user agrees.
- **Release notes** — use user-provided text, a notes file, or
  `--generate-notes`; do not assume a `CHANGELOG.md` exists.
- **Assets** — the exact file(s) to attach.

### 3. Verify the artifact

Legacy DMG filenames use the product name and a space, for example:

```text
src-tauri/target/release/bundle/dmg/Colima Manager_0.1.0_aarch64.dmg
```

List candidates with:

```bash
ls -lh src-tauri/target/release/bundle/dmg/
```

Confirm the chosen path with a command such as:

```bash
test -f "$ASSET" && file "$ASSET" && shasum -a 256 "$ASSET"
```

- If the artifact is missing, stop and tell the user. On macOS,
  `pnpm build:macos` builds the DMG from the current checkout; do not upload a
  different or stale file.
- If several files match, ask which one to publish.
- Include the filename and size in the confirmation summary.

### 4. Check the tag and any existing release

```bash
git rev-parse --verify "refs/tags/$TAG^{commit}"
git rev-parse HEAD
git ls-remote --tags origin "refs/tags/$TAG"
gh release view "$TAG" --repo "$OWNER/REPO" --json isDraft,url,name,assets
```

- If a local tag exists, confirm it points at the intended commit. If it points
  elsewhere, stop and ask; never move or delete it.
- If the tag is missing locally, it can be created after the user approves the
  plan (Step 5).
- If the tag exists only on the remote, fetch/inspect it before using it and
  ask if it does not match HEAD.
- If a release already exists:
  - **Published:** do not modify it without an explicit request; show the user
    its URL and state and ask how to proceed.
  - **Draft:** show its URL and assets. Ask whether to update it. Use
    `gh release edit` for notes or `gh release upload` for a missing asset.
    `--clobber` deletes and re-uploads an existing asset, so require explicit
    confirmation before using it.

### 5. Confirm the plan

Before creating a tag, pushing a tag, or creating the release, summarize:

- repository (`OWNER/REPO`)
- branch and commit SHA
- tag and whether it is new or existing
- title
- release notes source
- absolute artifact path, filename, and size
- draft status

Then ask:

> Ready to create the draft release?

Continue only after explicit confirmation. If any of these details change, ask
again.

### 6. Create and push the tag if needed

```bash
git tag "$TAG"
git push origin "refs/tags/$TAG"
```

Do this only when the tag does not already exist and the user approved the
plan. Never use `--force` for a tag. If the tag already exists, reuse it only
after verifying it points at the intended commit.

### 7. Create the draft release

Create a draft and attach the verified asset:

```bash
gh release create "$TAG" "$ASSET" \
  --repo "$OWNER/REPO" \
  --title "$TITLE" \
  --notes-file "$NOTES_FILE" \
  --draft \
  --verify-tag
```

Use `--generate-notes` instead of `--notes-file` when that is the agreed notes
source. Omit `--notes-file` and `--generate-notes` only if the user explicitly
wants an empty body.

If a draft already exists and the user agreed to update it, for example:

```bash
gh release upload "$TAG" "$ASSET" --repo "$OWNER/REPO"
gh release edit "$TAG" --repo "$OWNER/REPO" --notes-file "$NOTES_FILE"
```

Use `--clobber` only with explicit confirmation. Never create a duplicate
release for the same tag.

### 8. Verify the draft and report

```bash
gh release view "$TAG" --repo "$OWNER/REPO" --json isDraft,url,name,assets
```

Confirm that `isDraft` is `true` and that the asset name and size match.
Report:

- repository and tag
- title
- draft release URL
- attached asset path/name and size
- notes source
- that it is a **draft** and has not been published

### 9. Publish only after separate explicit confirmation

Do not run this step unless the user explicitly says to publish the draft.

```bash
gh release edit "$TAG" --repo "$OWNER/REPO" --draft=false
gh release view "$TAG" --repo "$OWNER/REPO" --json isDraft,url,assets
```

After publishing, show the release URL and confirm that `isDraft` is `false`.

## Stop conditions

Stop and ask the user if any of these occur:

- `gh` is unauthenticated or the remote is wrong.
- The worktree is dirty or the branch/commit is unexpected.
- Version/tag fields disagree, or the tag points at another commit.
- The artifact is missing, is a directory, or does not match the release
  version.
- A release already exists — especially a published one.
- The user has not confirmed the plan or, for publishing, the release itself.
- Any command fails; report the exact error rather than retrying destructively.
