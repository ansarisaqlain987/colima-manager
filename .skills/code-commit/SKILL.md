# Code Commit Skill

Use this skill only when the user explicitly asks you to commit changes (or
accepts an offer to commit). It covers checking the stage, writing a
Conventional Commit message, handling the repository's pre-commit hook, and
reporting the result.

Do not stage or commit without an explicit request. Do not push, amend, or
rewrite history as part of this skill unless the user asks.

## Before committing

1. Run `git branch --show-current`, `git status --short`, `git diff`, and
   `git diff --cached` to understand the branch and the exact scope.
2. If the branch or scope is unclear, ask. Do not switch branches, create a
   branch, or commit directly to `main` unless the user asked for that.
3. If there are no changes, stop and report that there is nothing to commit.
4. Stage only the files in scope:
   - If the user named files, use `git add -- <path> ...`.
   - If changes are already staged, verify that the staged diff is complete and
     contains no unrelated files.
   - If nothing is staged and the scope is clear, stage the relevant paths.
     Do not use `git add -A` or `git add .` blindly.
5. Never stage `audit/`, generated output (`dist/`, `src-tauri/target/`,
   `src-tauri/gen/`), dependencies, secrets, or local environment files.
6. Review `git diff --cached --stat` and `git diff --cached` before writing the
   message. Make sure any required documentation updates are included
   (see `docs/development.md` and `AGENTS.md`).

## Commit message format

Every commit must follow Conventional Commits, with the scope optional:

```text
<type>(<optional-scope>): <short description>

<optional body>

<optional footer>
```

### Types

| Type       | When to use                                               |
| ---------- | --------------------------------------------------------- |
| `feat`     | A new feature                                             |
| `fix`      | A bug fix                                                 |
| `docs`     | Documentation-only changes                                |
| `style`    | Formatting, semicolons, etc. (no code logic change)       |
| `refactor` | A change that neither fixes a bug nor adds a feature      |
| `test`     | Adding or updating tests                                  |
| `chore`    | Build process, dependencies, or auxiliary tooling changes |

### Rules

1. **Subject:** imperative mood, lowercase start where natural, under 72
   characters, and no trailing period.
   - Good: `feat: add profile selector`
   - Bad: `added a feature` / `Fixed bug.`
2. **Body:** wrap at 72 characters; explain **what** and **why**, not **how**.
   Omit it for small, self-evident changes.
3. **Footer:** use Conventional Commit footers for breaking changes
   (`BREAKING CHANGE: ...`) and issue references (`Refs #12`, `Closes #34`).
4. If the user supplies a message, use it verbatim when it already conforms.
   If it does not, ask whether to keep it as-is or adjust it — do not silently
   rewrite the user's wording.

## Pre-commit hook

The repository's husky hook runs automatically on `git commit`:

1. `npx lint-staged` applies `.lintstagedrc.json` to staged
   `src/**/*.{ts,tsx}` files: `eslint --fix`, `prettier --write`, then
   `eslint` and `prettier --check` to verify. lint-staged re-stages its fixes.
2. `pnpm verify` runs the same verification pipeline as the Dockerfile/CI:
   `pnpm lint:check`, `pnpm test`, `pnpm build`, Rust format check, Clippy
   with `-D warnings`, `cargo check`, `cargo test`, and
   `pnpm tauri build --no-bundle`.

The hook does **not** run `pnpm tauri dev`. Run the checks relevant to the
change from `docs/development.md#after-changing-code` before handing work back.

If lint-staged fixes files, review and re-stage the intended changes before
retrying. `pnpm verify` uses `cargo fmt --check`, so run
`cargo fmt --manifest-path src-tauri/Cargo.toml --all` if it reports Rust
formatting errors. If the hook fails, fix the root cause when it is in scope or
report the failing command and relevant output. Never bypass it with
`--no-verify` or disable a lint/TypeScript rule.

## Commit and report

```bash
git commit -m "feat: add profile selector"
```

For a body, prefer a heredoc so paragraph breaks are preserved:

```bash
git commit -F - <<'EOF'
feat: add profile selector

Explain why the change is needed and anything reviewers should know.
EOF
```

After a successful commit:

- Show the short hash, subject, and changed files, for example with
  `git show --stat --oneline -1`.
- Run `git status --short` and report anything left uncommitted.
- Do not push unless the user asks.

If the commit fails, read the full output, fix what is in scope, re-check the
stage, and retry. Do not use `git commit --amend`, `git reset --hard`, or
history rewrites unless the user explicitly asks for them.
