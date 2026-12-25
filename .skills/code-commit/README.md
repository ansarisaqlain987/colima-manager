# Code Commit Skill

Stages the requested changes and creates a Conventional Commit for this
repository.

## File Structure

```text
.skills/code-commit/
├── SKILL.md      — Instructions an agent follows when this skill is active
└── README.md     — Human-readable documentation
```

## When to Activate

- Only when the user explicitly asks to commit, stage and commit, or accepts an
  offer to commit.
- Do **not** commit automatically after finishing a task. It is fine to ask
  whether the user wants the changes committed.

## What It Does

1. Inspects the current branch, `git status`, unstaged diff, and staged diff.
2. Verifies the commit scope; stages only the requested files and never stages
   `audit/`, generated output, dependencies, or secrets.
3. Builds a Conventional Commit message with an optional scope, body, and
   footer. A valid message supplied by the user is kept verbatim.
4. Runs `git commit`, letting the husky hook validate the change.
5. Reports the new commit and any remaining uncommitted changes. It does not
   push unless asked.

## Pre-commit Hook

`.husky/pre-commit` runs `npx lint-staged` on staged `src/**/*.{ts,tsx}` files
(ESLint auto-fix, Prettier write, then checks), followed by `cargo fmt --all`
(writes formatting), `cargo clippy --all-targets --all-features -- -D warnings`,
and `cargo check --all-targets --all-features`.

The hook can modify files. Review and re-stage any intended fixes. If it fails,
fix the root cause in scope or report the error — never bypass it with
`--no-verify`.
