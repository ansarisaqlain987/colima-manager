# Pull Request Skill

Creates or updates a Pull Request targeting `main`, using the GitHub CLI
(`gh`).

## File Structure

```text
.skills/pull-request/
├── SKILL.md      — Instructions an agent follows when this skill is active
└── README.md     — Human-readable documentation
```

## When to Activate

- The user explicitly says "create a PR", "open a pull request", or similar.
- The work is committed and the user agrees the branch is ready for review.
- Do not open a PR automatically after finishing a task; ask first.

## What It Does

1. Verifies `gh` authentication, the repository remote, the current branch, and
   a clean working tree.
2. Fetches `origin/main`, shows the commits and diff that the PR will contain,
   and stops if the branch has no new commits.
3. Pushes the current branch if needed (never force-pushes).
4. Checks for **open** PRs from this branch:
   - none → creates a new PR against `main`;
   - one → updates only its body;
   - several → asks the user which one to update.
     Closed/merged PRs are left alone and do not block a new PR.
5. Writes the body with **What / Why / Changes / Testing / Checklist** sections,
   marking only checks that were actually run.
6. Returns the PR URL and verifies the base is `main`.

## Safety

- Requires a clean, committed working tree. If changes are uncommitted, the
  agent offers the `code-commit` skill instead of committing for you.
- Does not change an existing PR's title unless asked; never merges or closes a
  PR without an explicit request.
- Uses only the repository's required base branch: `main`.
