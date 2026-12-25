# Pull Request Skill

Use this skill when the user explicitly asks to create or update a Pull Request.
It uses the GitHub CLI (`gh`). Every PR in this repository targets `main`.

## Prerequisites

- `gh` is installed and authenticated. Run `gh auth status`; if it fails, stop
  and ask the user to run `gh auth login`.
- The working tree is clean and the change is committed. If there are
  uncommitted changes, stop and offer the `code-commit` skill; do not commit as
  part of this skill unless the user asks.
- `origin` exists and the current branch is not `main`.
  If the user is on `main`, ask how they want to proceed rather than creating or
  switching branches yourself.
- The branch is pushed to `origin` before creating the PR. A request to open a
  PR implies pushing the current branch if needed; never force-push.

## Workflow

### 1. Verify the repository, branch, and commits

```bash
gh auth status
gh repo view --json nameWithOwner,url
git remote -v
git branch --show-current
git status --short --branch
```

If authentication or `origin` is missing, stop and ask the user to fix it.

Fetch `main` and inspect what the PR will contain:

```bash
git fetch origin
git log --oneline origin/main..HEAD
git diff --stat origin/main...HEAD
```

If there are no commits ahead of `origin/main`, stop and report that there is
nothing to open a PR for.

### 2. Make sure the branch is on GitHub

If the branch has no upstream or is ahead of it, push it:

```bash
git push -u origin "$(git branch --show-current)"
```

Never force-push. If the push is rejected, report the reason to the user rather
than rewriting history.

### 3. Check for open PRs from this branch

```bash
branch="$(git branch --show-current)"
gh pr list --head "$branch" --base main --state open --json number,title,url
```

Only **open** PRs count as existing PRs. A closed or merged PR from the same
branch is history; do not edit it — create a new PR instead.

| Open PRs        | Action                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **0**           | Create a new PR against `main`.                                                                                                 |
| **1**           | Update its description only: `gh pr edit <number> --body-file <file>`. Do not change the title unless the user explicitly asks. |
| **More than 1** | Show each PR's number, title, and URL, then ask the user which one to update. Do not choose automatically.                      |

### 4. Write the PR description

Use these sections. Include the headings that apply; do not invent results for
empty sections.

```markdown
## What

<One-line summary of the change>

## Why

<Why this change was needed — business or technical motivation>

## Changes

- <bullet>
- <bullet>

## Testing

<Commands run and their results, plus any manual verification>

## Checklist

- [ ] `pnpm lint:check`
- [ ] `pnpm build`
- [ ] Rust checks pass (if `src-tauri/` changed)
- [ ] Verified in `pnpm tauri dev` (if runtime behaviour changed)
```

- Include a **Screenshots** section for UI changes when useful.
- List the actual checks from `docs/development.md` that were run. Mark a
  checkbox only when the check actually ran and passed; if something was not
  run, say so instead of ticking it.
- Keep the title concise. If the user supplied one, use it. For an update, do
  not change an existing title unless asked.

Write a multiline body to a temporary file outside the repository, then pass it
with `--body-file`; quote all paths. For example:

```bash
gh pr create --base main --head "$branch" --title "<title>" --body-file /tmp/pr-body.md
```

### 5. Verify and report

After creating or updating the PR, confirm it with:

```bash
gh pr view <number> --json number,title,state,url,baseRefName
```

Report the PR number, title, action taken (created or updated), and URL.
Confirm the base is `main`. If there were uncommitted changes, mention them and
offer the `code-commit` skill — do not commit them yourself.

Never merge, close, reopen, or mark a PR ready without the user's explicit
request.
