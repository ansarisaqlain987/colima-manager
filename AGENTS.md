# Colima Manager — Agent Notes

Tauri 2 + React 19 + TypeScript 5.8 + Vite 7 desktop app for managing a local
[Colima](https://github.com/abiosoft/colima) VM. It is a **macOS menu-bar
accessory app**: it has no Dock icon, always shows its window on first launch,
and otherwise follows the **Open window at launch** preference (default off).

## Read first

Start with [`docs/README.md`](docs/README.md) for the tracked developer
documentation:

- [`docs/architecture.md`](docs/architecture.md) — how the frontend, Rust backend, tray, and Colima CLI fit together
- [`docs/project-structure.md`](docs/project-structure.md) — folder map and where each type of code belongs
- [`docs/development.md`](docs/development.md) — setup, commands, and checks to run after a change
- [`docs/agent-guide.md`](docs/agent-guide.md) — task recipes, invariants, guardrails, and done checklist

Read the relevant source before editing. The docs describe `main` @ `f2cd46d`
(2026-12-26). If code and docs disagree, trust the code and fix the docs in the
same change.

Update the matching document whenever behaviour, structure, commands, or tooling
changes. `audit/` is local-only and gitignored: never commit its contents or
use it as source material for tracked documentation.

## How the app works

- React UI in `src/App.tsx` and `src/components/` uses the `useColima` hook for
  state and invokes the profile, diagnostics, operation, Kubernetes, guide, and
  macOS settings commands: `get_colima_status`, `get_kubernetes_info`,
  `list_colima_profiles`, `set_selected_profile`, `cancel_colima_operation`,
  `get_diagnostics`, `colima_start`, `colima_stop`, `colima_restart`,
  `colima_update`, `colima_prune`, `colima_delete`, `open_install_guide`,
  `open_update_guide`, `open_kubernetes_guide`, `open_k3s_requirements`,
  `get_macos_settings`, `set_launch_at_login`, and
  `set_open_window_at_launch`.
- Rust in `src-tauri/src/lib.rs` builds the tray, runs the installed `colima`
  CLI via the shared operation runner, and streams output to the UI. Pure
  parsing/argument helpers live in `src-tauri/src/cli.rs`, startup settings in
  `src-tauri/src/settings.rs`, notification gating/copy in
  `src-tauri/src/notifications.rs`, and read-only Kubernetes config, kubeconfig,
  and `kubectl` inspection in `src-tauri/src/kubernetes.rs`; `main.rs` only
  fixes `PATH` and starts the library.
- The tray is built in Rust from the dedicated `icons/tray-template.png`
  template icon, shows `Colima Manager — <profile>: Running|Stopped|Unavailable`
  in its tooltip (`Checking…` initially), and can start/stop Colima without
  opening the window. Its menu is **Open App**, **Refresh**, **Status**,
  **Start/Stop Colima**, and **Quit**; **Refresh** refreshes tray status and
  emits `colima-status-changed`. Closing the window hides it. First launch
  always shows the window; later launches show it only when **Open window at
  launch** is enabled (default off). A second launch or macOS reopen shows and
  focuses the existing window; the single-instance plugin is registered first.
  Normal quit paths (tray **Quit**, Cmd+Q, OS termination) exit.
- **Launch at login** uses the autostart plugin's macOS `LaunchAgent`.
  **Open window at launch** is persisted in `<app_config_dir>/settings.json` as
  `{ "open_window_at_launch": bool }` (default false; unknown fields preserved).
  The main window is configured `visible:false` to avoid a flash.
  `MacosSettingsPanel` stays visible even when Colima is missing/unavailable;
  its labelled switches save through the macOS settings commands, disable while
  saving, apply the actual returned value, and show load/retry and inline save
  errors.
- When a guarded operation that runs finishes, Rust posts a notification only
  if the main window is hidden or minimized, for both success and failure
  (`Colima <action> finished` / `failed`; the body names the profile, never raw
  stderr). Visible-window operations do not notify, and notification show
  errors are ignored. There is no notification toggle or permission command;
  macOS System Settings manages notification permission.
- The selected profile is shared by the window and tray and persisted in the
  app config directory. The UI shows profile cards from `colima list --json`,
  a new-profile flow, prefilled start options with presets, a command preview,
  a stale/updating status treatment, a health/diagnostics panel, and a
  phase/elapsed/cancel-capable activity drawer.
- The selected profile's **Kubernetes** panel keeps live `status.kubernetes`
  (true only while active; null when stopped) separate from saved
  `kubernetes.enabled`, which `get_kubernetes_info` reads from
  `<config-base>/<profile>/colima.yaml` without running `colima`.
  `load_colima_profiles` enriches `ColimaProfile.kubernetes` from that config;
  upstream `colima list --json` has no `kubernetes` field. The panel's switch is
  the per-profile tri-state `StartOptions.kubernetes`
  (`inherit`/`enable`/`disable`): true emits one `--kubernetes` token, false
  emits one `--kubernetes=false` token, and inherit omits it (never
  `--kubernetes=true`). The switch is disabled while running/busy, when status
  is unavailable, and for runtimes other than docker/containerd; `docker+k3s`
  and `containerd+k3s` are normalized by stripping `+k3s`. The panel shows
  context/kubeconfig/version/port details, a kubeconfig-not-created note, a
  missing-`kubectl` warning, guide buttons, and Kubernetes start-failure
  guidance. `kubectl` availability is a PATH lookup only; nothing runs it.
- Stop and lifecycle actions open confirmation dialogs: Stop warns about
  running containers and Kubernetes and offers a warned force-stop checkbox;
  Restart and Update are available only while running, Prune whenever status is
  known, and Delete only while stopped after typing the exact profile name.
  Delete is re-validated in Rust before it runs. Prune clears the shared
  Colima cache used by all profiles (no Lima assets); Delete runs with `--data`
  to remove container runtime data. Dialogs are accessible; while an operation
  is in flight the dialog stays open and exposes a Cancel operation control
  (disabled/cancelling after the request) wired to the shared cancel state.
- All operation paths share the `OperationState` guard and emit
  `colima-status-changed` / `colima-error` plus operation started/finished
  events to keep the tray and window in sync. They stream
  `colima-operation-output` lines into an activity log; failures include exit
  status and both streams, operations time out after 30 minutes, and a cancel
  flag stops the child with an action-specific warning. The window polls while
  visible and on focus.

Full flow: [`docs/architecture.md`](docs/architecture.md).

## Structure and code placement

- `src/main.tsx` — React entry; `src/App.tsx` — UI; `src/App.css` — styling.
- `src/components/` — `ProfileSwitcher`, `StartOptionsFields`, `HealthPanel`,
  `ActivityPanel`, `KubernetesPanel`, `KubernetesFailureGuidance`,
  `LifecycleActions`, `LifecycleDialog`, `MacosSettingsPanel`.
- `src/hooks/useColima.ts` — status/action state, invokes, events, polling;
  `src/lib/colima.ts` — shared types and pure start/diagnostics helpers.
- `src/App.test.tsx`, `src/lib/colima.test.ts` — Vitest/RTL coverage;
  `src/fixtures/colima-status.json` and `colima-list.json` — contract/list
  fixtures.
- `src-tauri/src/lib.rs` — Tauri builder, commands, operation runner/guard,
  tray, and window events; `src-tauri/src/cli.rs` — pure CLI parsers,
  validators, option DTOs, and argument builders; `src-tauri/src/settings.rs` —
  startup settings store; `src-tauri/src/notifications.rs` — hidden-window
  notification decisions and copy; `src-tauri/src/kubernetes.rs` — read-only
  Kubernetes profile config, context/kubeconfig, and `kubectl` PATH inspection.
- `src-tauri/icons/tray-template.png` — dedicated menu-bar template icon.
- `src-tauri/src/main.rs` — bootstrap only; keep it small.
- `src-tauri/tauri.conf.json` — window, CSP, build hooks, bundle settings.
- `src-tauri/capabilities/default.json` — permissions for the `main` window.
- `src-tauri/Info.plist` — macOS metadata, including `LSUIElement`.
- `docs/` — tracked developer documentation; `audit/` — ignored local notes only.

Rules for new code:

- Add `#[tauri::command]` functions to `src-tauri/src/lib.rs` and register them
  in `tauri::generate_handler![]`. The frontend's `invoke` name must match
  exactly.
- Keep blocking Colima CLI work inside `tauri::async_runtime::spawn_blocking`
  (follow the existing async-command pattern). Never block the event loop.
- Build commands with separate `Command::arg(...)` calls; never interpolate
  arguments into a shell string. Trim/validate optional string inputs.
- Keep the Rust `ColimaStatus` struct, the TypeScript `ColimaStatus` interface
  in `src/lib/colima.ts`, and `src/fixtures/colima-status.json` in sync. Their
  JSON fields are snake_case: `active`, `container_runtime`, `cpu`, `memory`,
  `disk`, `kubernetes`.
- Keep lifecycle safety layered: destructive actions need explicit
  confirmation, Delete requires the exact profile name (re-validated in Rust
  with a stopped-state re-check), and lifecycle controls stay disabled in
  invalid states. Route every operation through the shared guarded runner, the
  same activity log, cancellation, and timeout.
- Keep pure `colima` parsing and argument logic in `src-tauri/src/cli.rs`;
  keep Tauri command registration and orchestration in `lib.rs`; keep Kubernetes
  config/file/PATH inspection in `kubernetes.rs`. Do not run `colima` or
  `kubectl` to answer Kubernetes panel queries.
- Persist user settings through `SettingsStore` in `src-tauri/src/settings.rs`
  (not `tauri.conf.json`); keep its JSON fields snake_case and preserve unknown
  keys when saving.
- Keep the single-instance plugin registered before any other plugin. Call the
  single-instance, autostart, and notification plugin APIs only from Rust; do
  not add JS plugin packages or Tauri capability permissions for them.
  Notification permission is managed in macOS System Settings, not by the app.
- Use the shared `SelectedProfile` state for window and tray actions; never
  assume the default profile on a new command path. Profile-list parsing
  accepts both NDJSON and a JSON array.
- The React layer only renders and invokes commands; all filesystem/CLI access
  belongs in Rust.
- Put UI composition in `src/App.tsx`, reusable view pieces in
  `src/components/`, data/command state in `src/hooks/useColima.ts`, shared
  types and pure helpers in `src/lib/colima.ts`, and backend modules under
  `src-tauri/src/`. Update `docs/project-structure.md` if you add structure.
- New config belongs in the existing place: app settings in
  `src-tauri/tauri.conf.json`, user runtime settings in
  `<app_config_dir>/settings.json` via `SettingsStore`, permissions in
  `capabilities/`, macOS metadata in `Info.plist`, Vite settings in
  `vite.config.ts`.

## Commands

All commands use **pnpm** (referenced in `tauri.conf.json` scripts). Do not
substitute npm/yarn.

| Command            | What                                                |
| ------------------ | --------------------------------------------------- |
| `pnpm dev`         | Vite dev server only (port 1420)                    |
| `pnpm tauri dev`   | Full Tauri desktop app (starts Vite under the hood) |
| `pnpm build`       | `tsc && vite build`                                 |
| `pnpm test`        | Run the Vitest frontend suite                       |
| `pnpm test:watch`  | Run Vitest in watch mode                            |
| `pnpm tauri build` | Builds and packages the desktop app                 |
| `pnpm build:macos` | Builds a macOS DMG installer                        |
| `pnpm build:app`   | Builds the app without bundling                     |
| `pnpm lint:check`  | ESLint on `src/` plus Prettier check on TS/TSX      |
| `pnpm lint:fix`    | Auto-fix frontend lint and formatting               |
| `pnpm lint:rust`   | Run cargo clippy for the Rust project               |
| `pnpm verify`      | Run the shared CI/pre-commit verification pipeline  |

The full command reference and post-change matrix are in
[`docs/development.md`](docs/development.md#after-changing-code).

## After changing code

- **Frontend (TS/TSX/CSS):** `pnpm lint:check`, `pnpm test`, then `pnpm build`.
- **Rust (from the repository root):**

  ```bash
  cargo fmt --manifest-path src-tauri/Cargo.toml --all --check
  cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings
  cargo check --manifest-path src-tauri/Cargo.toml --all-targets --all-features
  cargo test --manifest-path src-tauri/Cargo.toml --all-targets --all-features
  ```

- **Runtime behaviour:** verify in `pnpm tauri dev`. First launch shows the
  window; later launches start hidden unless **Open window at launch** is
  enabled—use the tray menu's **Open App** item. Autostart, single-instance
  handoff/reopen, and notification delivery need a built `.app` and cannot be
  fully verified by unit tests.
- **Shared verification pipeline:** `pnpm verify` — the same step the Dockerfile
  and pre-commit hook run (frontend lint/test/build, Rust checks, Tauri build).
- **Full CI equivalent:** `docker build --pull -t colima-manager-ci .` (requires Docker).
  Tauri CI is currently manual-only while its self-hosted runner is unavailable.
- **Tests:** Vitest/RTL tests cover the frontend and Rust unit tests cover the
  CLI/state logic. `pnpm test`, `cargo test`, and `pnpm verify` run them. Add
  tests with logic changes and keep them in `pnpm verify`.
- `pnpm lint:check` and `pnpm lint:fix` use the local Prettier devDependency. If
  the combined script is blocked in a restricted environment, run the
  equivalents directly:

  ```bash
  ./node_modules/.bin/eslint src/
  ./node_modules/.bin/prettier --check 'src/**/*.{ts,tsx}'
  ```

- The pre-commit hook runs `npx lint-staged`, then `pnpm verify` (the shared
  pipeline above). Fix failures before committing; never bypass the hook.

## Invariants — do not break these

- Port **1420** is fixed in both `vite.config.ts` and `tauri.conf.json`.
  `src-tauri/**` is excluded from Vite's watcher. `TAURI_DEV_HOST` overrides the
  dev host, and HMR uses port 1421 when it is set.
- `fix_path_env::fix()` runs in `src-tauri/src/main.rs` before the app starts;
  keep it so Finder-launched builds can find `colima`.
- The Rust crate name is `colima_manager_lib`; the npm package is
  `colima-manager`.
- TypeScript is strict with `noUnusedLocals` and `noUnusedParameters`; remove
  unused values rather than disabling checks.
- Tauri capabilities are intentionally minimal (`core:default`). Add
  permissions only when a feature genuinely requires them. Single-instance,
  autostart, and notification plugins are Rust-owned: there are no JS plugin
  packages or plugin capability permissions, and notification permission is
  managed in macOS System Settings.
- First launch always shows the main window. Subsequent launches show it only
  when `open_window_at_launch` is true (default false). Window close hides it;
  closing should not become an exit. Keep the main window `visible:false` and
  keep the single-instance plugin registered first; a second launch or macOS
  reopen should show and focus the existing window.
- **Kubernetes state has two sources.** Live state is `ColimaStatus.kubernetes`
  from `colima status --json`; saved next-start state is
  `kubernetes.enabled` from the profile config via read-only
  `get_kubernetes_info` (also enriched into `ColimaProfile.kubernetes`). Do not
  use the saved setting as live status. Config lookup follows Colima's
  precedence: existing `COLIMA_HOME`, existing `~/.colima`,
  `$XDG_CONFIG_HOME/colima`, then `~/.colima`. Context is `colima` for the
  default/`colima`/empty profile and `colima-<name>` otherwise; kubeconfig is
  the first non-empty `KUBECONFIG` entry, else `~/.kube/config`.
- **Kubernetes start flags are tri-state.** `kubernetes: None` omits the flag,
  `Some(true)` adds the single token `--kubernetes`, and `Some(false)` adds the
  single token `--kubernetes=false`. Never emit `--kubernetes=true`. Keep the
  frontend preference (`inherit`/`enable`/`disable`), the start form preview,
  and the Rust builder in sync, and keep the panel toggle out of
  `StartOptionsFields`.

## Guardrails

- **GitHub CLI first.** For every Git or GitHub operation, try `gh` first and
  use it where it supports the task (PRs, issues, runs, releases, workflows,
  auth, or `gh api`). Prefer a `gh`-authenticated path over asking for SSH or
  HTTPS setup. Use another path only when `gh` has no equivalent, and say why.
  Local-only actions that `gh` does not cover (`git status`, `git diff`,
  `git add`, `git commit`, branch switching) still use `git`.
- **Do not commit, stage, push, open a PR, or create a branch unless the user
  explicitly asks.**
- **Never publish a release** or make a draft public without explicit user
  confirmation; follow `.skills/publish-release/`.
- **Never commit `audit/`**, paste its contents into public docs/commits/PRs, or
  reference private review findings from tracked files.
- **Do not run state-changing Colima commands casually.** `colima start`,
  `stop`, `restart`, `delete`, `prune`, and `update` affect the user's real VM
  and can take minutes. Run them only when the task requires it.
- **Do not weaken lifecycle safety.** Destructive actions need explicit
  confirmation, Delete needs a typed profile name plus backend re-validation,
  invalid lifecycle states stay disabled, and every operation uses the shared
  operation lock and activity log.
- **Do not commit generated or ignored output:** `dist/`, `src-tauri/target/`,
  `src-tauri/gen/`, `node_modules/`, or `audit/`.
- **Stay scoped.** Do not reformat or rename unrelated files. Do not bypass a
  failing check, disable lint/TypeScript rules, or leave failing checks
  unreported.
- **Keep docs and trackers current.** Behaviour → `docs/architecture.md`;
  structure → `docs/project-structure.md`; commands/tooling →
  `docs/development.md`; agent rules → this file and `docs/agent-guide.md`.
  If `audit/` exists locally, update `audit/progress.md` as its items progress.
- Ask the user when a destructive action, new permission, release step, or
  ambiguous requirement needs a decision.

## Skills

Custom OpenCode skills live under `.skills/`. Load them with `skill` tool when their trigger condition is met.

| Skill                              | Trigger                                                              | Key behavior                                                                                                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.skills/code-commit/`             | User explicitly says "commit", "stage and commit", etc.              | Stages only in-scope files and writes a Conventional Commit (`feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`). Never commits or pushes without an explicit request; never bypasses hooks. |
| `.skills/pull-request/`            | User says "create a PR", "open pull request", etc.                   | Uses `gh`. Always targets `main`. Only open PRs count: update the body if one exists, ask if several; closed/merged PRs are not edited.                                                               |
| `.skills/pull-request-review/`     | User asks to review a PR, a Copilot-style review, or a re-review     | Reads context and tests; posts a `COMMENT` review with evidence-backed path/line findings unless a local-only preview is requested. Never edits code or auto-runs the fix skill.                      |
| `.skills/pull-request-review-fix/` | User says "fix the review comments", "address review feedback", etc. | Reads existing PR review threads, applies focused fixes and checks, reports the mapping. Never re-runs review posting; no commit/push unless explicitly asked.                                        |
| `.skills/publish-release/`         | User says "publish release", "create release", "draft release", etc. | Creates a draft first, never publishes without separate explicit confirmation, and verifies auth, clean state, version/tag, and the artifact.                                                         |
