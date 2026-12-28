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

Read the relevant source before editing. The docs describe `main` @ `27c22ca`
(2026-12-26). If code and docs disagree, trust the code and fix the docs in the
same change.

Update the matching document whenever behaviour, structure, commands, or tooling
changes. `audit/` is local-only and gitignored: never commit its contents or
use it as source material for tracked documentation.

## How the app works

- React UI in `src/App.tsx` and `src/components/` uses the `useColima` hook for
  status/action state, `usePreferences` for preference state, and
  `useAppUpdater` for app-update state, and invokes the profile, diagnostics,
  operation, Kubernetes, guide, repository, and preferences commands:
  `get_colima_status`, `get_kubernetes_info`, `list_colima_profiles`,
  `set_selected_profile`, `cancel_colima_operation`, `get_diagnostics`,
  `colima_start`, `colima_stop`, `colima_restart`, `colima_update`,
  `colima_prune`, `colima_delete`, `open_install_guide`, `open_update_guide`,
  `open_kubernetes_guide`, `open_k3s_requirements`, `open_repository`,
  `get_preferences`, `update_preferences`, `reset_preferences`, and
  `set_launch_at_login`. The old
  `get_macos_settings`/`set_open_window_at_launch` commands and `MacosSettings`
  type are gone; there are twenty-one registered commands. The About &
  updates card also uses the `@tauri-apps/plugin-updater` and
  `@tauri-apps/plugin-process` JS plugin APIs for manual checks, install, and
  relaunch.
- Rust in `src-tauri/src/lib.rs` builds the tray, runs the installed `colima`
  CLI via the shared operation runner, and streams output to the UI. Pure
  parsing/argument helpers live in `src-tauri/src/cli.rs`, preference storage
  in `src-tauri/src/settings.rs`, notification gating/copy in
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
- The header **Preferences** dialog (`usePreferences` + `PreferencesDialog`)
  stays available even when Colima is missing/unavailable. Its unified commands
  are `get_preferences`, `update_preferences`, `reset_preferences`, and
  `set_launch_at_login`; `launch_at_login` comes from the autostart plugin's
  macOS `LaunchAgent` and is OS-managed (not in `settings.json` or the update
  patch). `<app_config_dir>/settings.json` persists the five fields:
  `open_window_at_launch` (default false), `auto_refresh` (default true),
  `refresh_interval_seconds` (default 10; valid 5..=300),
  `notifications_enabled` (default true), and `confirm_before_stop` (default
  true). Missing fields fall back; malformed JSON falls back to defaults;
  invalid stored intervals normalize to 10; partial `update_preferences` patches
  validate before saving; unknown fields are preserved on update and reset.
  Reset clears the five persisted fields and disables launch at login; a partial
  reset returns the reset snapshot with a `warning` and the UI still applies it.
  The dialog exposes Status refresh (auto-refresh and interval), Background
  notifications, Confirm before stopping, Default profile (the shared
  selected-profile state), Launch at login, Open window at launch, settings-path
  copy, and confirmed reset, with loading/retry and per-control saving/error
  state. Reset confirmation moves focus inside the dialog and restores it to
  **Reset to defaults** afterwards. The main window is configured `visible:false`
  to avoid a flash.
- The **About & updates** card (`AboutUpdates` + `useAppUpdater`) is rendered
  after health/diagnostics on the dashboard, including when Colima is missing
  or unavailable. It shows app and Colima versions, **View repository**
  (`open_repository`), and manual **Check for updates**. It never checks on
  mount or a timer and never installs automatically: an available update shows
  version/date/notes, a separate **Download and install update** action streams
  progress, and after install a separate **Restart now** calls `relaunch()`
  from plugin-process. Inline
  errors cover check/install/restart; install and restart are disabled while a
  Colima operation is busy. `plugins.updater` uses the GitHub `latest.json`
  endpoint with the embedded public key and `requireSignedVersion: true`;
  `bundle.createUpdaterArtifacts: true`; the app has `updater:default` and
  `process:allow-restart`. The JS packages are `@tauri-apps/plugin-updater`
  2.14.1 and `@tauri-apps/plugin-process` 2.4.0, with the Rust plugins
  registered in `lib.rs`. The updater private key is local at
  `~/.tauri/colima-manager.key` and never belongs in the repo/CI. **0.2.0 is the
  first updater-capable release; 0.1.0 needs a manual DMG install.**
- **Releases are manual, local-only GitHub Releases, promoted through a
  PR-gated content mirror.** GitHub Releases is the only distribution channel:
  there is no App Store, TestFlight, or Apple-hosted distribution. All changes
  land on `main` first, including release tooling, docs/skills, and version
  and changelog updates; `main` is never a packaging branch, release-only
  commits are forbidden, and nothing updates `release` directly. A promotion
  is a `main → release` pull request merged with a **merge commit** (not
  squash or rebase), so the `release` merge-commit SHA legitimately differs
  from `main`; the `release` content/tree must equal `main`'s tree at
  promotion time. `pnpm release:macos` runs `scripts/release-macos.mjs` from a
  clean `release` checkout whose HEAD equals `origin/release` and whose tree
  equals `origin/main`'s tree.
  `.github/workflows/release-promotion-guard.yml` runs only on pull requests
  targeting `release` and supplies the required `release-promotion-source`
  check. It verifies that the PR comes from this repository's `main` branch,
  that its head SHA is the current `origin/main`, and that `origin/release`
  has no content changes outside `main` since the merge-base. It has
  read-only contents permissions, no secrets, and no build/publish steps. The
  active `scripts/release-branch-ruleset.json` ruleset requires that check
  from GitHub Actions (integration id 15368), a merge-only `pull_request`
  rule, signed commits, deletion/non-fast-forward protection, active
  enforcement, and empty bypass actors; it does not require linear history.
  GitHub enforces the required PR check when the PR merges; the post-merge
  release script verifies the active ruleset and content equality but does
  not look for a check run on the release merge SHA. The script also requires
  a newer version with matching `CHANGELOG.md` notes, the updater minisign
  key (`TAURI_SIGNING_PRIVATE_KEY`, defaulting to
  `~/.tauri/colima-manager.key`), and no existing release, draft, or
  repository tag targeting the same commit SHA. It builds the unsigned (or
  Tauri default ad-hoc) `.app`, DMG, `.app.tar.gz`, `.sig`, and `latest.json`,
  then creates a **draft** release only; never publish automatically,
  force-push, overwrite, or delete a release. No Apple Developer ID signing or
  notarization is required or performed, and inherited `APPLE_*` variables
  are stripped from the build environment. Gatekeeper may warn or block the
  first direct launch; users may need to right-click Open, approve the app in
  System Settings, or clear the quarantine attribute with `xattr`. At this
  snapshot `release` is protected and 0.2.0 is released. The live release
  ruleset still needs its rollout update to match the template (merge-only
  `allowed_merge_methods` and removal of `required_linear_history`); this
  change must land on `main` and then be promoted to `release` through a
  `main → release` PR merged with a merge commit under that updated ruleset.
- When a guarded operation that runs finishes, Rust posts a notification only
  when `notifications_enabled` is true (default) and the main window is hidden
  or minimized, for both success and failure (`Colima <action> finished` /
  `failed`; the body names the profile, never raw stderr). Rust reads
  `notifications_enabled` from `SettingsStore` before window-state gating;
  `should_notify_for_window_state` takes the flag. Visible-window operations do
  not notify, and notification show errors are ignored. The **Background
  notifications** switch in Preferences is the only in-app toggle; macOS System
  Settings manages permission and there is no permission command.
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
- Restart, Update, Prune, and Delete always open confirmation dialogs. Stop
  opens its dialog while `confirm_before_stop` is true (the default): it warns
  about running containers and Kubernetes and offers a warned force-stop
  checkbox. When the preference is off, Stop directly performs a graceful stop
  with `force: false` and no dialog. Restart and Update are available only
  while running, Prune whenever status is known, and Delete only while stopped
  after typing the exact profile name. Delete is re-validated in Rust before it
  runs. Prune clears the shared Colima cache used by all profiles (no Lima
  assets); Delete runs with `--data` to remove container runtime data. Dialogs
  are accessible; while an operation is in flight the dialog stays open and
  exposes a Cancel operation control (disabled/cancelling after the request)
  wired to the shared cancel state.
- All operation paths share the `OperationState` guard and emit
  `colima-status-changed` / `colima-error` plus operation started/finished
  events to keep the tray and window in sync. They stream
  `colima-operation-output` lines into an activity log; failures include exit
  status and both streams, operations time out after 30 minutes, and a cancel
  flag stops the child with an action-specific warning. With auto-refresh on
  (default) the window polls while visible and on focus at the configured
  interval; turning auto-refresh off disables the timer and focus/visibility
  triggers while manual, post-action, and status-event refreshes still work.

Full flow: [`docs/architecture.md`](docs/architecture.md).

## Structure and code placement

- `src/main.tsx` — React entry; `src/App.tsx` — UI; `src/App.css` — styling.
- `src/components/` — `ProfileSwitcher`, `StartOptionsFields`, `HealthPanel`,
  `ActivityPanel`, `KubernetesPanel`, `KubernetesFailureGuidance`,
  `LifecycleActions`, `LifecycleDialog`, `PreferencesDialog`, `AboutUpdates`.
- `src/hooks/useColima.ts` — status/action state, invokes, events, polling;
  `src/hooks/usePreferences.ts` — preference loading/saving state, per-control
  busy/errors, and the serialized update queue; `src/hooks/useAppUpdater.ts` —
  manual update check, download/install progress, and explicit restart state
  using the updater/process JS plugins; `src/lib/colima.ts` — shared types and
  pure start/diagnostics helpers.
- `src/App.test.tsx`, `src/lib/colima.test.ts` — Vitest/RTL coverage;
  `src/fixtures/colima-status.json` and `colima-list.json` — contract/list
  fixtures.
- `scripts/release-macos.mjs` — local release entry point (`pnpm release:macos`
  and `--dry-run`); `scripts/release-lib.mjs` — pure release guard and artifact
  helpers; `scripts/release-lib.node-test.mjs` — 43 Node release tests;
  `scripts/release-branch-ruleset.json` — release-branch ruleset template.
- `CHANGELOG.md` — release notes source keyed by app version.
- `src-tauri/src/lib.rs` — Tauri builder, commands, operation runner/guard,
  tray, and window events; `src-tauri/src/cli.rs` — pure CLI parsers,
  validators, option DTOs, and argument builders; `src-tauri/src/settings.rs` —
  preference settings store; `src-tauri/src/notifications.rs` — hidden-window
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
- Keep lifecycle safety layered: Restart, Update, Prune, and Delete always
  confirm; Stop opens its dialog while `confirm_before_stop` is true (default)
  and otherwise directly performs a graceful stop with `force: false`. Delete
  requires the exact profile name (re-validated in Rust with a stopped-state
  re-check), and lifecycle controls stay disabled in invalid states. Route
  every operation through the shared guarded runner, the same activity log,
  cancellation, and timeout.
- Keep pure `colima` parsing and argument logic in `src-tauri/src/cli.rs`;
  keep Tauri command registration and orchestration in `lib.rs`; keep Kubernetes
  config/file/PATH inspection in `kubernetes.rs`. Do not run `colima` or
  `kubectl` to answer Kubernetes panel queries.
- Persist preferences through `SettingsStore` in `src-tauri/src/settings.rs`
  (not `tauri.conf.json`); keep snake_case fields, the safe defaults, partial
  update semantics, refresh-interval validation/normalization (5..=300, invalid
  stored values become 10), and unknown keys on update/reset. `launch_at_login`
  is OS-managed and stays outside `settings.json` and `update_preferences`.
- Keep the single-instance plugin registered before any other plugin. Call the
  single-instance, autostart, and notification plugin APIs only from Rust; do
  not add JS plugin packages or Tauri capability permissions for them.
  Notification permission is managed in macOS System Settings, not by the app.
  The updater and process plugins are the intentional JS exceptions:
  `@tauri-apps/plugin-updater` and `@tauri-apps/plugin-process` are called
  through `useAppUpdater`, with `updater:default` and `process:allow-restart`.
- Keep updater behavior manual-only: no automatic check on mount or a timer, no
  automatic install or restart, separate explicit install and **Restart now**
  actions, inline errors, and install/restart disabled during busy Colima
  operations. Updates are minisign-signed via the updater public key in
  `tauri.conf.json`; the private key stays outside the repo.
- Release only from the clean `release` branch using `pnpm release:macos`;
  land release-related changes on `main` first, then promote via a
  `main → release` pull request merged with a merge commit (never a direct
  update, squash, or rebase). Keep it draft-only and never bypass the
  promotion check, ruleset, version/changelog, updater-signing, or
  duplicate-by-SHA guards.
- Use the shared `SelectedProfile` state for window and tray actions; never
  assume the default profile on a new command path. Profile-list parsing
  accepts both NDJSON and a JSON array.
- The React layer only renders and invokes commands; all filesystem/CLI access
  belongs in Rust.
- Put UI composition in `src/App.tsx`, reusable view pieces in
  `src/components/`, status/action state in `src/hooks/useColima.ts`,
  preference state in `src/hooks/usePreferences.ts`, shared types and pure
  helpers in `src/lib/colima.ts`, and backend modules under `src-tauri/src/`.
  Update `docs/project-structure.md` if you add structure.
- New config belongs in the existing place: app settings in
  `src-tauri/tauri.conf.json`, user runtime settings in
  `<app_config_dir>/settings.json` via `SettingsStore`, permissions in
  `capabilities/`, macOS metadata in `Info.plist`, Vite settings in
  `vite.config.ts`.

## Commands

All commands use **pnpm** (referenced in `tauri.conf.json` scripts). Do not
substitute npm/yarn.

| Command              | What                                                                             |
| -------------------- | -------------------------------------------------------------------------------- |
| `pnpm dev`           | Vite dev server only (port 1420)                                                 |
| `pnpm tauri dev`     | Full Tauri desktop app (starts Vite under the hood)                              |
| `pnpm build`         | `tsc && vite build`                                                              |
| `pnpm test`          | Run the Vitest frontend suite                                                    |
| `pnpm test:watch`    | Run Vitest in watch mode                                                         |
| `pnpm test:release`  | Run the Node release-guard unit tests                                            |
| `pnpm tauri build`   | Builds and packages the desktop app                                              |
| `pnpm build:macos`   | Builds the macOS `.app` + DMG (+ updater archive/signature)                      |
| `pnpm release:macos` | Build, verify, and create a DRAFT local release (`--dry-run` checks guards only) |
| `pnpm build:app`     | Builds the app without bundling                                                  |
| `pnpm lint:check`    | ESLint on `src/` plus Prettier check on TS/TSX                                   |
| `pnpm lint:fix`      | Auto-fix frontend lint and formatting                                            |
| `pnpm lint:rust`     | Run cargo clippy for the Rust project                                            |
| `pnpm verify`        | Run the shared CI/pre-commit verification pipeline                               |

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
  fully verified by unit tests. A real update check/download/install/restart
  needs a published newer GitHub Release with a valid updater minisign
  signature; Apple signing/notarization is not required, but Gatekeeper may
  warn on the first launch of an unsigned (or ad-hoc) build. That flow has not
  been exercised.
- **Shared verification pipeline:** `pnpm verify` — the same step the Dockerfile
  and pre-commit hook run (frontend lint/test, Node release tests, frontend
  build, Rust checks, Tauri build).
- **Full CI equivalent:** `docker build --pull -t colima-manager-ci .` (requires Docker).
  Tauri CI is currently manual-only while its self-hosted runner is unavailable.
- **Tests:** Vitest/RTL tests cover the frontend, Rust unit tests cover the
  CLI/state logic, and 43 Node tests cover the release-guard library.
  `pnpm test`, `cargo test`, `pnpm test:release`, and `pnpm verify` run them.
  Add tests with logic changes and keep them in `pnpm verify`.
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
- Tauri capabilities are intentionally limited to `core:default`,
  `updater:default`, and `process:allow-restart`. Add permissions only when a
  feature genuinely requires them. Single-instance, autostart, and notification
  plugins stay Rust-owned with no JS plugin packages or permissions; the
  updater and process plugins are the deliberate JS exception used by
  `useAppUpdater`. Notification permission is managed in macOS System Settings.
- **Updates are manual and minisign-signed.** Never check on mount or a timer, never
  auto-install or auto-relaunch; keep an explicit **Download and install
  update** and a separate **Restart now** (`relaunch()`), progress/status,
  inline errors, and busy-disabled install/restart. Keep
  `plugins.updater.endpoints` on the GitHub `latest.json` URL, keep the embedded
  public key and `requireSignedVersion: true`, and never commit the private key
  (`~/.tauri/colima-manager.key`). 0.2.0 is the first updater-capable version;
  0.1.0 requires a manual DMG install.
- **Releases stay manual, local, PR-gated content-mirror, and draft-first.**
  Only a clean `release` checkout whose HEAD equals `origin/release` and whose
  content/tree equals `origin/main` may be released; `main` never packages,
  release-only commits are forbidden, and nothing updates `release` directly.
  Land release-related changes (release tooling, docs/skills,
  version/changelog) on `main` first, then promote them with a
  `main → release` PR merged with a merge commit; SHAs legitimately differ.
  No CI release build or auto publish exists. Run `pnpm release:macos` (never
  bypass its checks), which verifies the active release-branch ruleset
  (merge-only `pull_request` rule, required `release-promotion-source` check
  from GitHub Actions integration id 15368, every other template protection,
  active enforcement, empty bypass actors), content/tree equality,
  version/changelog agreement, the updater minisign key, and duplicate-by-SHA
  protection (drafts and all tags at HEAD included), then creates a draft
  only. GitHub enforced the required PR check when the promotion PR merged;
  the post-merge script does not look for a check run on the release merge
  SHA. GitHub Releases is the only distribution channel. The app and DMG are
  unsigned or Tauri default ad-hoc; no Apple Developer ID signing or
  notarization is used, and Gatekeeper may warn or block the first direct
  launch. At this snapshot `release` is protected and 0.2.0 is released; the
  live ruleset still needs its rollout update to the template (merge-only
  allowed merge methods and no `required_linear_history`) before this change
  can be promoted through the PR flow.
- First launch always shows the main window. Subsequent launches show it only
  when `open_window_at_launch` is true (default false). Window close hides it;
  closing should not become an exit. Keep the main window `visible:false` and
  keep the single-instance plugin registered first; a second launch or macOS
  reopen should show and focus the existing window.
- **Preferences are safe-by-default and validated in Rust.** Persisted defaults
  are `open_window_at_launch: false`, `auto_refresh: true`,
  `refresh_interval_seconds: 10`, `notifications_enabled: true`, and
  `confirm_before_stop: true`. Missing fields fall back, malformed JSON falls
  back to defaults, invalid stored refresh intervals normalize to 10,
  `update_preferences` accepts partial patches and validates 5..=300 before
  writing, and unknown JSON keys are preserved on update/reset. Persist through
  `SettingsStore` in `<app_config_dir>/settings.json`; `launch_at_login` is
  OS-managed autostart (macOS `LaunchAgent`), is not a `settings.json` entry or
  update-patch field, and is changed only by `set_launch_at_login`.
  `reset_preferences` resets the five persisted fields and disables launch at
  login; a partial reset returns the reset snapshot with a `warning` (a hard
  error means the persisted reset failed). The Preferences dialog shows the
  resolved settings path; its **Default profile** select is the shared
  selected-profile state, not a separate stored setting, and a successful reset
  selects `default`, else the first profile, when possible.
  Notifications require `notifications_enabled` in addition to hidden/minimized
  window gating. Auto-refresh off stops timer and focus/visibility polling but
  not manual, post-action, or status/operation-event refreshes. Stop confirms
  only while `confirm_before_stop` is true; when off it runs a graceful stop
  with `force: false`.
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
- **Do not bypass release governance.** Releases come only from `release`
  after a guarded `main` commit is promoted through a `main → release` PR
  merged with a merge commit. Never add release-only commits, update `release`
  directly, weaken or bypass the promotion check, the release ruleset,
  version/changelog, updater-signing, or duplicate-by-SHA guards, reuse a
  commit/tag, or publish automatically. Never print or commit the updater
  private key.
- **Never commit `audit/`**, paste its contents into public docs/commits/PRs, or
  reference private review findings from tracked files.
- **Do not run state-changing Colima commands casually.** `colima start`,
  `stop`, `restart`, `delete`, `prune`, and `update` affect the user's real VM
  and can take minutes. Run them only when the task requires it.
- **Do not weaken lifecycle safety.** Restart, Update, Prune, and Delete always
  require explicit confirmation; Stop confirms by default and only skips its
  dialog through the user's `confirm_before_stop` preference, then performs a
  graceful stop with `force: false`. Delete needs a typed profile name plus
  backend re-validation, invalid lifecycle states stay disabled, and every
  operation uses the shared operation lock and activity log.
- **Do not commit generated or ignored output:** `dist/`, `src-tauri/target/`,
  `src-tauri/gen/`, `node_modules/`, `.release-artifacts/`, or `audit/`.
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

| Skill                              | Trigger                                                              | Key behavior                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.skills/code-commit/`             | User explicitly says "commit", "stage and commit", etc.              | Stages only in-scope files and writes a Conventional Commit (`feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`). Never commits or pushes without an explicit request; never bypasses hooks.                                                                                                                                                                                           |
| `.skills/pull-request/`            | User says "create a PR", "open pull request", etc.                   | Uses `gh`. Always targets `main`. Only open PRs count: update the body if one exists, ask if several; closed/merged PRs are not edited.                                                                                                                                                                                                                                                         |
| `.skills/pull-request-review/`     | User asks to review a PR, a Copilot-style review, or a re-review     | Reads context and tests; posts a `COMMENT` review with evidence-backed path/line findings unless a local-only preview is requested. Never edits code or auto-runs the fix skill.                                                                                                                                                                                                                |
| `.skills/pull-request-review-fix/` | User says "fix the review comments", "address review feedback", etc. | Reads existing PR review threads, applies focused fixes and checks, reports the mapping. Never re-runs review posting; no commit/push unless explicitly asked.                                                                                                                                                                                                                                  |
| `.skills/publish-release/`         | User says "publish release", "create release", "draft release", etc. | Releases locally from PR-gated content-mirror `release` after a `main → release` PR passed the required `release-promotion-source` check and the active merge-only ruleset; uses GitHub Releases only; creates a draft only, never publishes without separate explicit confirmation, and verifies the ruleset, content/tree equality, version/changelog, updater signing, and duplicate-by-SHA. |
