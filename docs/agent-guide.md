# AI agent guide

This is the short operating manual for AI coding agents working on Colima
Manager. Read [`../AGENTS.md`](../AGENTS.md) first; it remains the source of
truth for repository rules.

## Orientation order

1. [`../AGENTS.md`](../AGENTS.md) — rules, skills, commands.
2. [architecture.md](architecture.md) — how the app fits together.
3. [project-structure.md](project-structure.md) — where code belongs.
4. [development.md](development.md) — commands and required checks.
5. The exact source files for the area you will change.

The docs describe the code based on `main` @ `f2cd46d` (2026-12-26). Trust the
code if it differs, then fix the docs in the same change.

## Mental model

- React 19 + TypeScript UI in `src/App.tsx` + `src/components/` (styles in
  `src/App.css`). The `useColima` hook owns status/profile/diagnostic/action
  state; shared types and pure helpers live in `src/lib/colima.ts`.
- Tauri 2 + Rust host in `src-tauri/src/lib.rs` (pure CLI helpers in
  `src-tauri/src/cli.rs`, startup settings in `src-tauri/src/settings.rs`,
  notification gating/copy in `src-tauri/src/notifications.rs`, and read-only
  Kubernetes config/file/PATH inspection in `src-tauri/src/kubernetes.rs`);
  `main.rs` is only bootstrap. The single-instance, autostart, and notification
  plugins are Rust-owned.
- Nineteen registered commands: `get_colima_status`, `get_kubernetes_info`,
  `list_colima_profiles`, `set_selected_profile`, `cancel_colima_operation`,
  `get_diagnostics`, `colima_start`, `colima_stop`, `colima_restart`,
  `colima_update`, `colima_prune`, `colima_delete`, `open_install_guide`,
  `open_update_guide`, `open_kubernetes_guide`, `open_k3s_requirements`,
  `get_macos_settings`, `set_launch_at_login`, and
  `set_open_window_at_launch`.
- The Rust host runs the `colima` CLI in blocking child processes; the UI never
  spawns processes or touches the filesystem itself.
- The selected profile is shared by window/tray and persisted in the app config
  directory. Profile cards come from `colima list --json` (NDJSON or array);
  `ColimaProfile.kubernetes` is then enriched in Rust from the profile's
  `colima.yaml` because the upstream list command has no `kubernetes` field.
- The selected profile's **Kubernetes** panel has two distinct state sources:
  live `status.kubernetes` and the saved config `kubernetes.enabled` returned
  by read-only `get_kubernetes_info`. Its switch is the per-profile tri-state
  `StartOptions.kubernetes` (`inherit`/`enable`/`disable`): `enable` sends
  `kubernetes: true` and the builder emits one `--kubernetes` token, `disable`
  sends `false` and emits one `--kubernetes=false` token, and `inherit` omits
  it (never `--kubernetes=true`). The switch is disabled while running, busy,
  when status is unavailable, and for reported runtimes other than
  docker/containerd; `+k3s` suffixes are stripped for support checks and start
  args. The panel shows context/kubeconfig/version/port, a kubeconfig-not-created
  note, a missing-`kubectl` warning, guide buttons, loading/error/retry, and
  `classifyKubernetesFailure` guidance for port/memory/missing-kubectl/generic
  start failures. `kubectl` availability is a `PATH` lookup only.
- All operation output is streamed as `colima-operation-output` events into the
  window's Activity log; started/finished events carry action and profile.
  Failures include exit status and both streams; a 30-minute timeout kills a
  stuck operation and cancellation sets a flag the runner checks. The phase and
  cancellation warning are action-specific.
- Stop and lifecycle actions (`restart`, `update`, `prune`, `delete`) open
  accessible confirmation dialogs. Restart/Update require a running profile,
  Prune works whether the profile is running or stopped, and Delete requires a
  stopped profile and typing the exact profile name. Delete's confirmation name
  and stopped state are re-validated in Rust. Prune clears the shared Colima
  cache used by all profiles and does not prune Lima assets; Delete runs with
  `--force --data`, which removes container runtime data too. While an
  operation runs the dialog stays open with a Cancel operation control wired
  to the same `cancelOperation` state as the Activity panel. All operation
  paths share the operation lock and Activity log.
- The app is a macOS menu-bar accessory app: the first launch always shows the
  window; later launches show it only when **Open window at launch** is enabled
  (default off), otherwise they start hidden in the tray. Window close hides
  it. The tray uses the dedicated `tray-template.png`, a dynamic
  `Colima Manager — <profile>: Running|Stopped|Unavailable` tooltip
  (`Checking…` initially), and a **Refresh** item.
- The single-instance plugin is registered first. A second launch and the macOS
  `RunEvent::Reopen` handler call `show_main_window`, which shows and focuses
  the existing window.
- `MacosSettingsPanel` is rendered even when Colima is missing or unavailable.
  It loads `get_macos_settings` and saves the labelled **Launch at login** and
  **Open window at launch** switches, with loading/retry, saving state, inline
  errors, and the backend's actual returned boolean. **Launch at login** uses
  the autostart plugin's macOS `LaunchAgent`; **Open window at launch** is
  stored in `<app_config_dir>/settings.json` as
  `{ "open_window_at_launch": bool }` (default false; unknown fields
  preserved). The main window is configured `visible:false`.
- After a guarded operation's result is known, Rust notifies only when the main
  window is hidden or minimized, for both success and failure. Titles are
  `Colima <action> finished` / `failed`; bodies name the profile and never
  include raw stderr. Visible-window operations do not notify, and show errors
  are ignored. There is no notification toggle or permission command; macOS
  System Settings manages permission.
- Both frontend and backend rely on a shared shape:
  `active`, `container_runtime`, `cpu`, `memory`, `disk`, `kubernetes`.
- Profile-list JSON is normalized to `ColimaProfile`; its captured fixture is
  `src/fixtures/colima-list.json` and has no `kubernetes` field.
  `load_colima_profiles` enriches `kubernetes` from the profile config;
  `KubernetesInfo` is the separate read-only info shape. Health data is
  `ColimaDiagnostics`.

## Invariants — do not break these

- **Register every Tauri command** in `tauri::generate_handler![]` in
  `src-tauri/src/lib.rs`. The frontend's `invoke` name must match exactly.
- **Use snake_case JSON fields.** Rust `ColimaStatus` has `container_runtime`
  and the TS interface uses the same. `MacosSettings` uses `launch_at_login`
  and `open_window_at_launch`, and `settings.json` uses
  `open_window_at_launch`. `KubernetesInfo` uses `context_name`,
  `kubeconfig_path`, `kubeconfig_exists`, `kubectl_available`, `config_path`,
  and `config_error`. Change both sides together.
- **Do not block the event loop.** Keep blocking `Command::output()` work
  inside `tauri::async_runtime::spawn_blocking`, as the existing commands do.
- **No shell strings.** Use `Command::arg(...)` for each argument. Do not pass
  user input through `sh -c`.
- **Port 1420 is fixed** in `vite.config.ts` and `tauri.conf.json`. HMR uses
  1421 when `TAURI_DEV_HOST` is set. `src-tauri/**` stays out of Vite's
  watcher.
- **`fix_path_env::fix()` runs before the app starts** in `main.rs`; keep it.
- **Rust crate name is `colima_manager_lib`**; npm package is
  `colima-manager`.
- **Use pnpm only.** Do not introduce npm/yarn scripts or lockfiles.
- **Tauri capabilities are intentionally minimal** (`core:default`). Add new
  permissions only when the feature genuinely needs them, and update the
  capability file. The single-instance, autostart, and notification plugins are
  Rust-owned: do not add JS plugin packages or capability permissions for
  them. Notification permission is managed in macOS System Settings.
- **Startup follows the persisted preference.** The first run always shows the
  window and writes a `first-run-complete` marker; later runs show it only when
  `open_window_at_launch` is true (default false). Load and save through
  `SettingsStore` in `<app_config_dir>/settings.json`, preserving unknown
  fields. Keep the main window `visible:false` to avoid a flash; window close
  still hides it.
- **Register single-instance first and reuse the window.** Its callback and the
  macOS `RunEvent::Reopen` handler must call `show_main_window`, showing and
  focusing the existing window instead of opening a second one.
- **Notifications are hidden-window only.** After a guarded operation's result
  is known, notify both success and failure only when the main window is hidden
  or minimized. Use `Colima <action> finished` / `failed` with the profile in
  the body, never raw stderr; visible operations do not notify, show errors are
  ignored, and there is no notification permission command or toggle.
- **Keep the tray in sync.** Use the dedicated `tray-template.png` with
  `.icon_templated(...)`, keep the tooltip on
  `Colima Manager — <profile>: Running|Stopped|Unavailable` (initial
  `Checking…`), and keep **Refresh** refreshing tray status and emitting
  `colima-status-changed`. Open App, Status, Start/Stop, Quit, and close-to-tray
  behavior stay intact.
- **Operations are serialized.** Start, stop, restart, update, prune, delete,
  and the tray toggle must go through the shared `OperationState` guard so
  overlapping operations get rejected cleanly.
- **Lifecycle safety is layered.** Destructive actions need explicit
  confirmation. Delete requires the exact profile name, with the name and
  stopped state re-validated in Rust under the operation lock. Restart/Update
  stay disabled unless running and Delete stays disabled while running. Every
  action uses the shared activity log, cancellation, and timeout.
- **Selected profile is one source of truth.** Persist and update it through
  `SelectedProfile`; window, tray status, and tray start/stop must use it.
- **Kubernetes state has two sources.** Live state is
  `ColimaStatus.kubernetes` from `colima status --json`; saved next-start state
  is `kubernetes.enabled` from `get_kubernetes_info` (and the config-enriched
  `ColimaProfile.kubernetes`). Never use saved config as live state. The
  Kubernetes panel's toggle defaults from the profile config, persists
  `inherit`/`enable`/`disable` per profile, and is disabled while running,
  busy, status-unavailable, or runtime-unsupported. Keep it out of
  `StartOptionsFields`.
- **Kubernetes inspection is read-only.** `get_kubernetes_info` defaults to the
  selected profile, reads `<config-base>/<profile>/colima.yaml` with Colima's
  config-base precedence, checks kubeconfig existence, and scans `PATH` for an
  executable `kubectl`. It must never spawn `colima` or `kubectl`. Keep the
  config-base/YAML/context/kubeconfig logic in `kubernetes.rs` and its
  `KubernetesInfo` interface in `src/lib/colima.ts` in sync.
- **Kubernetes start flags are tri-state.** `None` omits the flag,
  `Some(true)` adds the single token `--kubernetes`, and `Some(false)` adds the
  single token `--kubernetes=false`. Never emit `--kubernetes=true`. Keep
  `StartOptions.kubernetes`, `parseStartArgs`, the command preview, and the
  Rust builder consistent; `+k3s` is stripped from profile runtime values for
  support checks and start args.
- **Diagnostics are best-effort.** `get_diagnostics` must return partial
  health data (path/version/profile errors as fields) rather than failing as a
  whole just because Colima is missing.

## Common task recipes

### Add or change a Tauri command

1. Add an `async fn` with `#[tauri::command]` in `src-tauri/src/lib.rs`. For
   blocking CLI calls, use the existing `spawn_blocking` pattern.
2. Add its name to `tauri::generate_handler![]`.
3. Call it from the frontend using `invoke` from `@tauri-apps/api/core`.
4. If it introduces data, add/update matching Rust and TypeScript types.
5. Update [architecture.md](architecture.md) if the flow changes.
6. Run the Rust checks and `pnpm build`; verify with `pnpm tauri dev`.

### Change a Colima CLI call or option

1. Check the installed CLI's help first (for example `colima start --help`).
   Flags differ across versions; do not assume.
2. Update the pure argument builder in `src-tauri/src/cli.rs`
   (`build_start_flags`, `build_stop_flags`, or `build_lifecycle_flags`) and
   the command orchestration in `lib.rs` (`run_guarded_operation` plus the
   relevant `*_colima_operation` helper) using separate `.arg(...)` calls.
3. Validate option values in the pure builder; the UI must pass only supported
   choices and the backend rejects invalid bounds/values.
4. For the optional Kubernetes toggle, preserve the tri-state: `None` omits the
   flag, `true` emits the single token `--kubernetes`, and `false` emits the
   single token `--kubernetes=false` (never `--kubernetes=true`). Keep the TS
   preference/preview in sync.
5. Add or update focused Rust unit tests for the argument builder/parser.
6. Run the Rust checks and [development.md](development.md#after-changing-code).

### Add or change a lifecycle action

1. Extend `Operation`/`OperationArgsMap` in `src/lib/colima.ts` and
   `OPERATION_COMMANDS` in `src/hooks/useColima.ts`.
2. Add pure flags/validation in `src-tauri/src/cli.rs`, the guarded command in
   `src-tauri/src/lib.rs` (default the profile to `SelectedProfile`), and
   register it in `tauri::generate_handler![]`.
3. Add the button and availability hint in `LifecycleActions.tsx` and the
   confirmation copy/blocked-state rules in `LifecycleDialog.tsx`. Keep
   invalid states disabled, require explicit confirmation (typed profile name
   for Delete), and keep the dialog open while an operation is in flight with
   its action controls disabled and its Cancel operation control wired to the
   shared `cancelOperation` state.
4. Use the existing activity log/cancel/timeout flow; add the action's phase
   and cancellation warning to `operationPhase`/`cancellationWarning`.
5. Add Rust argument/validation tests and Vitest dialog/guard tests.
6. Update [architecture.md](architecture.md),
   [project-structure.md](project-structure.md), and this guide as needed.

### Change the status model

1. Change the Rust `ColimaStatus` fields in `src-tauri/src/cli.rs`.
2. Change the `ColimaStatus` interface in `src/lib/colima.ts` and the shared
   `src/fixtures/colima-status.json` fixture.
3. Update every rendering branch and null fallback.
4. Update the data-shape table in [architecture.md](architecture.md).
5. Run both contract tests (Rust serialization + TypeScript keys) and verify
   the actual UI states.
6. If list JSON changes, update `ColimaProfileJson`/`ColimaProfile`,
   `src/fixtures/colima-list.json`, the TypeScript interface, and its parser
   test together. Upstream `colima list --json` has no `kubernetes` field;
   `load_colima_profiles` enriches it from profile config through
   `kubernetes.rs`, so keep that enrichment and its tests in sync.

### Change the Kubernetes panel or info

1. The backend starts in `src-tauri/src/kubernetes.rs`: keep
   `get_kubernetes_info` read-only (never spawn `colima` or `kubectl`), default
   to `SelectedProfile`, and preserve Colima's config-base precedence
   (existing `COLIMA_HOME`, existing `~/.colima`, `$XDG_CONFIG_HOME/colima`,
   then `~/.colima`), `<base>/<profile>/colima.yaml`, context naming (default/
   empty/`colima` → `colima`, else `colima-<name>`), kubeconfig selection (first
   non-empty `KUBECONFIG` entry, else `~/.kube/config`), and the `kubectl` PATH
   lookup.
2. Keep the two state sources separate: live `ColimaStatus.kubernetes` from
   `colima status --json` and saved `KubernetesInfo.enabled` from config. Only
   the profile config enriches `ColimaProfile.kubernetes`.
3. The start control is `StartOptions.kubernetes` (`inherit`/`enable`/`disable`)
   in `KubernetesPanel`, persisted per profile in `localStorage`; keep it out
   of `StartOptionsFields` and keep the disabled rules (running, busy, status
   unavailable, unsupported runtime) and `+k3s` runtime normalization. Update
   `parseStartArgs`, the preview, and `build_start_flags` together.
4. Update `KubernetesInfo` and `KubernetesPanel`/`KubernetesFailureGuidance`
   wiring in `src/lib/colima.ts` and `src/App.tsx` when the shape, copy, or
   guidance changes. Failure guidance is classified only with Kubernetes
   context and clears on Dismiss or the next action.
5. Add or update Rust tests (using `tempfile` for config roots) and Vitest
   coverage for panel/toggle/info/guidance behavior. Update
   [architecture.md](architecture.md) and
   [project-structure.md](project-structure.md) as needed.
6. Do not run state-changing `colima start`/`stop` or live Kubernetes
   enable/disable to verify the panel unless the task explicitly calls for it;
   the panel's info lookup is read-only.

### Add or change UI state

1. Put data/command state and effects in `src/hooks/useColima.ts`; keep small
   view/state wiring in `src/App.tsx` and reusable presentation in
   `src/components/`. Share types in `src/lib/colima.ts`. `KubernetesPanel`
   owns its read-only `get_kubernetes_info` loading/error state and
   `MacosSettingsPanel` owns its load/save state.
2. Keep loading, error, and empty states distinct in the render tree.
3. Keep both light and dark CSS working (`prefers-color-scheme`); preserve
   live regions, focus-visible outlines, narrow-width rules, and reduced-motion
   handling.
4. For confirmation dialogs, preserve `role="dialog"`/`aria-modal`, labelled
   title and description, focus trap/restoration, Escape close while idle,
   busy-disabled action controls, and a dialog-scoped Cancel operation control
   while busy; close the dialog after the action result so failures appear in
   the existing alert.
5. Add or update Vitest coverage in `src/App.test.tsx` / `src/lib/colima.test.ts`,
   then run `pnpm lint:check`, `pnpm test`, and `pnpm build`.

### Change tray or window lifecycle

1. The relevant setup is in `src-tauri/src/lib.rs` (`run` and plugin
   registration with single-instance first, `OperationState`, `SelectedProfile`,
   `SettingsStore`, stored `TrayItems`, the tray builder with
   `tray-template.png` and `tray_tooltip`, `.on_menu_event`,
   `.on_window_event`, and `RunEvent::Reopen`). Startup settings and
   notification behavior live in `settings.rs` and `notifications.rs`.
2. Keep the frontend and tray behavior consistent when both can trigger the
   same state change; use the `colima-status-changed`, `colima-error`,
   `colima-operation-output`, and operation started/finished events rather than
   duplicating state logic. Tray actions must use the selected profile.
3. Verify window close hides to tray, **Open App**, Start/Stop, and **Quit**
   stay intact, tray actions refresh the window and tooltip, **Refresh**
   refreshes status, and tray failures show the window and emit an error. A
   second launch or macOS reopen must show/focus the existing window.
4. Update [architecture.md](architecture.md).

### Change macOS startup settings or notifications

1. Settings: update `AppSettings`/`SettingsStore` in `settings.rs`, the settings
   commands and `should_show_main_window` use in `lib.rs`, the `MacosSettings`
   type in `src/lib/colima.ts`, and `MacosSettingsPanel`. Keep
   `<app_config_dir>/settings.json` snake_case and preserve unknown keys;
   `launch_at_login` is owned by the autostart plugin, not `settings.json`.
2. Notifications: update `should_notify_for_window_state` and
   `operation_notification` in `notifications.rs` and the call from
   `run_guarded_operation`. Keep them hidden/minimized-only, for both success
   and failure, without raw stderr.
3. Keep these plugins Rust-only: no JS plugin packages or capability
   permissions, and no notification permission command or toggle (macOS System
   Settings manages permission). Keep the main window `visible:false`.
4. Add focused Rust/Vitest tests, then verify launch at login, single
   instance/reopen, hidden-window notifications, the startup preference, and
   tray tooltip/refresh with a built `.app` where needed; unit tests cannot
   fully cover those macOS integrations.
5. Update [architecture.md](architecture.md) and
   [development.md](development.md) as needed.

### Add a dependency, permission, or config key

1. JS dependency: use `pnpm add`, commit `package.json` and
   `pnpm-lock.yaml` when approved.
2. Rust dependency: edit `src-tauri/Cargo.toml`; the lockfile updates through
   Cargo. Rust-only plugins such as single-instance, autostart, and
   notifications do not add JS packages; initialize and call them from Rust.
3. Tauri permission: edit `src-tauri/capabilities/default.json` and explain why
   it is needed. Do not add capability permissions for Rust-owned plugins.
4. App/window config: edit `src-tauri/tauri.conf.json`; runtime startup
   preferences go through `SettingsStore` in `<app_config_dir>/settings.json`
   (preserve unknown fields), and macOS metadata goes in `src-tauri/Info.plist`.
5. Update the matching documentation and run the full baseline in
   [development.md](development.md#after-changing-code).

## Guardrails

- **GitHub CLI first.** For every Git or GitHub operation, try `gh` first and
  use it where it supports the task (PRs, issues, runs, releases, workflows,
  auth, or `gh api`). Prefer a `gh`-authenticated path over asking for SSH or
  HTTPS setup. Use another path only when `gh` has no equivalent, and say why.
  Local-only actions that `gh` does not cover (`git status`, `git diff`,
  `git add`, `git commit`, branch switching) still use `git`.
- **Do not commit unless the user explicitly asks.** Do not stage files
  implicitly, and never push.
- **Never publish a release** or change a draft to public without explicit user
  confirmation. Follow the `.skills/publish-release/` skill.
- **Never commit `audit/`.** It exists only locally and is ignored by git. Do
  not quote private review notes in public docs, commits, or PRs. If the folder
  is present, update `audit/progress.md` as work on its items progresses, but
  keep those notes untracked.
- **Do not change VM state casually.** `colima start`, `colima stop`,
  `colima restart`, `colima update`, `colima prune`, `colima delete`, and
  similar actions affect the user's real environment and can take minutes.
  Only run them when the task calls for it, preferably against a disposable
  profile.
- **Do not weaken lifecycle safety.** Keep explicit confirmation dialogs,
  the typed profile-name confirmation for Delete, backend re-validation,
  invalid-state disabling, the shared operation lock, and activity/cancel/
  timeout behavior. Do not bypass them to simplify a test.
- **Do not commit generated output:** `dist/`, `src-tauri/target/`,
  `src-tauri/gen/`, `node_modules/`.
- **Stay scoped.** Do not rename or reformat unrelated files. If a refactor is
  necessary, keep it separate from behavior changes where possible.
- **Do not bypass the checks.** If a check fails, fix the cause or report the
  blocker; do not disable lint rules or TypeScript checks.
- **Ask when ambiguous.** Especially for destructive actions, new permissions,
  release steps, or commits.

## Done checklist

Before handing work back:

- [ ] The requested behaviour is implemented and tested in the real app when
      runtime behaviour changed (`pnpm tauri dev`).
- [ ] For macOS integration changes, a built `.app` was used to check launch at
      login, single-instance/reopen, hidden-window notifications, the startup
      preference, and tray tooltip/refresh where applicable; unit tests cannot
      fully cover those.
- [ ] `pnpm verify` passes — the shared pipeline used by the pre-commit hook and
      Dockerfile — plus any targeted checks in
      [development.md](development.md#after-changing-code).
- [ ] Tests were added or updated when logic changed: Rust tests via
      `cargo test`, frontend tests via `pnpm test`; both run in `pnpm verify`.
- [ ] For Kubernetes changes, live `status.kubernetes` stays separate from
      saved config, `get_kubernetes_info` stays read-only, start flags remain
      tri-state (`--kubernetes` / `--kubernetes=false`, never
      `--kubernetes=true`), per-profile preferences persist, and the toggle
      stays out of `StartOptionsFields`.
- [ ] For lifecycle changes, destructive actions still require confirmation
      (typed profile name for Delete), are re-validated in Rust, stay disabled
      in invalid states, and use the shared lock, activity log, cancellation,
      and timeout.
- [ ] Affected docs under `docs/` are updated, along with `AGENTS.md` if rules
      or commands changed.
- [ ] No generated files, secrets, or `audit/` contents are staged/committed.
- [ ] If the work maps to an item in `audit/`, its status and notes in
      `audit/progress.md` are updated.
- [ ] Git status is reviewed and only intended files are changed. No commit or
      push unless the user asked.

## Keeping docs and progress current

Documentation is part of the change, not a follow-up:

- Architecture/command flow → [architecture.md](architecture.md).
- Files, folders, placement rules → [project-structure.md](project-structure.md).
- Commands, scripts, checks, tooling → [development.md](development.md).
- Agent rules, workflows, or reproducibility → this file and
  [`../AGENTS.md`](../AGENTS.md).
- Private review status → `audit/progress.md` (local only; never tracked).
