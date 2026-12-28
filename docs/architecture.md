# Architecture

**Snapshot:** 2026-12-26, based on `main` @ `27c22ca`.

This document describes how the application is wired at this snapshot. Update
it whenever a command, data flow, lifecycle rule, or security boundary changes.

## Big picture

Colima Manager has four layers:

| Layer           | Location                                               | Responsibility                                                                                              |
| --------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| React UI        | `src/` (webview)                                       | Render status, collect clicks, call Tauri commands and the updater/process JS plugin APIs.                  |
| Rust host       | `src-tauri/src/`                                       | Tauri setup and plugins, tray menu, window lifecycle, CLI invocation, status parsing, updater host.         |
| Colima CLI      | external `colima` executable                           | Owns the VM and container runtime; the Rust host only invokes it as a child process.                        |
| GitHub Releases | external `latest.json` + minisign-signed `.app.tar.gz` | Public updater manifest and minisign-signed archive, read only after the user clicks **Check for updates**. |

There is no custom HTTP API, database, or remote service. The only remote read
is the public GitHub Releases updater manifest and minisign-signed archive, fetched by
the Tauri updater plugin after the user clicks **Check for updates**.
Application state lives in React state, webview `localStorage` (per-profile
start-option drafts and onboarding), app config files (`selected-profile`,
`settings.json`, the first-run marker), Colima's per-profile `colima.yaml`, and
the Colima CLI's own state.

```text
React UI (App.tsx, useColima/usePreferences/useAppUpdater hooks, PreferencesDialog, AboutUpdates)
   │  invoke("get_colima_status")
   │  invoke("get_kubernetes_info")
   │  invoke("colima_start" | "colima_stop" | "colima_restart")
   │  invoke("colima_update" | "colima_prune" | "colima_delete")
   │  invoke("get_preferences" | "update_preferences" | "reset_preferences" | "set_launch_at_login")
   │  invoke("open_kubernetes_guide" | "open_k3s_requirements" | "open_repository")
   │  plugin-updater check()/downloadAndInstall(), plugin-process relaunch()
   ▼
Tauri commands in src-tauri/src/lib.rs (plugins: single-instance, autostart, notification,
   updater, process; CLI helpers in cli.rs, settings store in settings.rs,
   read-only Kubernetes config/file checks in kubernetes.rs)
   │  spawn_blocking(Command::new(resolved colima)) / read-only config + PATH checks
   ├── GitHub Releases latest.json + minisign-signed .app.tar.gz (manual Check for updates only)
   ▼
colima status --json / colima <start|stop|restart|update|prune|delete>
colima.yaml kubernetes.* / KUBECONFIG / PATH kubectl lookup
   │  stdout + stderr
   ▼
Rust structs / Result<_, String> ──► React status state / Kubernetes info / action error banner / preferences dialog
colima-operation-output events ──► React activity log
guarded operation result ──► notification when enabled and the window is hidden or minimized
```

The tray menu is built in Rust. Its **Start/Stop Colima** item can call the
same command functions without involving the React UI.

## Startup and lifecycle

1. [`src-tauri/src/main.rs`](../src-tauri/src/main.rs) calls
   `fix_path_env::fix()` so a Finder-launched app sees the login shell's
   `PATH`, then calls `colima_manager_lib::run()`.
2. [`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) registers the
   single-instance plugin first, then the autostart plugin (using
   `MacosLauncher::LaunchAgent` on macOS), the notification plugin, then the
   updater and process plugins. The main window in
   [`src-tauri/tauri.conf.json`](../src-tauri/tauri.conf.json) is configured
   `visible:false` to avoid a flash.
3. In `setup`, the app manages the shared `OperationState`, the
   `SelectedProfile`, and a `SettingsStore` loaded from
   `<app_config_dir>/settings.json`; it checks for a `first-run-complete`
   marker. `should_show_main_window` returns true on the first run (which always
   shows and focuses the window and writes the marker) and otherwise follows
   `open_window_at_launch` (show and focus when true, hide when false). Setup
   also builds the tray with the dedicated template icon, an initial
   `Colima Manager — <profile>: Checking…` tooltip, and the menu described
   below, then starts the initial status update.
4. The tray menu contains **Open App**, **Refresh**, a disabled **Status**
   item, a **Start Colima** / **Stop Colima** toggle, and **Quit**. `Open App`
   shows, unminimizes, and focuses the window. `Refresh` refreshes tray status
   and emits `colima-status-changed`. `Quit` calls `app.exit(0)`.
5. The toggle disables itself, re-checks status, then runs the shared guarded
   start/stop operation. On success it emits `colima-status-changed` and
   refreshes tray labels. On failure it sets a failure label, re-enables the
   toggle, shows the main window, and emits `colima-error`.
6. `CloseRequested` on a window is intercepted: the close is prevented and the
   window is hidden instead. The app keeps running in the menu bar. The macOS
   `RunEvent::Reopen` handler and the single-instance callback both call
   `show_main_window`, which shows, unminimizes, and focuses the existing
   window, so a second launch or reopen does not create a new window.
7. Other normal quit paths, such as Cmd+Q or OS-initiated termination, are not
   intercepted.

The app declares itself as a macOS accessory application (`LSUIElement` in
[`src-tauri/Info.plist`](../src-tauri/Info.plist)): it has no Dock icon. On
first launch the window is shown for onboarding; after that, later launches
follow the **Open window at launch** preference (default off), and the tray
icon is the entry point.

## Frontend

### Entry and components

- [`src/main.tsx`](../src/main.tsx) mounts `<App />` inside React
  `StrictMode` to `#root`.
- [`src/App.tsx`](../src/App.tsx) composes the dashboard: profile switcher,
  selected-profile status, new-profile/start-options forms, activity drawer,
  health panel, About & updates card, Preferences dialog, onboarding, and error
  banner.
- [`src/components/`](../src/components/) contains `ProfileSwitcher`,
  `StartOptionsFields`, `HealthPanel`, `ActivityPanel`, `LifecycleActions`,
  `LifecycleDialog`, `PreferencesDialog`, `KubernetesPanel`, and
  `KubernetesFailureGuidance`, plus `AboutUpdates` for the manual updater.
- [`src/hooks/useColima.ts`](../src/hooks/useColima.ts) owns the status/action
  state machine, profile and diagnostics state, Tauri calls, polling,
  cancellation, and event listeners. It accepts `autoRefresh` and
  `refreshIntervalSeconds` options from the loaded preferences.
- [`src/hooks/usePreferences.ts`](../src/hooks/usePreferences.ts) loads
  `get_preferences` and exposes preferences updates, reset, launch-at-login
  changes, reload, and per-control saving/error state. Mutations are queued so
  full `Preferences` responses apply in order.
- [`src/hooks/useAppUpdater.ts`](../src/hooks/useAppUpdater.ts) owns the manual
  app-update state machine and calls `check`/`downloadAndInstall` from
  `@tauri-apps/plugin-updater` and `relaunch` from
  `@tauri-apps/plugin-process`. It exposes update info, download progress,
  inline check/install/restart errors, and the explicit restart action.
- [`src/lib/colima.ts`](../src/lib/colima.ts) holds shared TypeScript types and
  pure helpers for start forms, operation phases/cancellation warnings,
  diagnostics, redaction, Kubernetes preference/runtime normalization,
  Kubernetes failure classification, preference defaults, refresh-interval
  validation, and payload normalization.
- [`src/App.css`](../src/App.css) contains all styling, including a
  `prefers-color-scheme: dark` variant. Preferences switches and
  `KubernetesPanel` share the `toggle-switch` class.
- [`index.html`](../index.html) provides the root element and page title.
- [`vitest.config.ts`](../vitest.config.ts) configures the jsdom test
  environment; component and unit tests live beside the frontend code.

### State in `useColima`

| State                                                     | Purpose                                                                                                                                                                                                                                                                |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `statusState`                                             | `loading`; `ready` with `ColimaStatus`, `stale`, and `error`; or `unavailable` with a message. A failed refresh keeps the last ready value but marks it stale.                                                                                                         |
| `profiles` / `selectedProfile`                            | The `colima list --json` summaries and the profile selected in the persisted backend state.                                                                                                                                                                            |
| `operation: Operation \| null`                            | The window action/refresh sequence currently in flight: `start`, `stop`, `restart`, `update`, `prune`, or `delete`. Lifecycle, dialog, and refresh controls are disabled while non-null; the dialog's and Activity panel's Cancel operation controls remain available. |
| `refreshing`                                              | True while a list+status refresh is in flight; drives the subtle "Updating..." footer text.                                                                                                                                                                            |
| `actionError: string \| null`                             | Persistent error from the latest action or tray event. It is cleared by Dismiss or the next action, never by a status refresh.                                                                                                                                         |
| `lastChecked: Date \| null`                               | Time of the most recent completed status request.                                                                                                                                                                                                                      |
| `operationLog: string[]`                                  | Last 400 stdout/stderr lines from `colima-operation-output`, cleared at the next action.                                                                                                                                                                               |
| `operationStartedAt` / `cancelling`                       | Local elapsed-time anchor and whether cancellation has been requested.                                                                                                                                                                                                 |
| `diagnostics` / `diagnosticsLoading` / `diagnosticsError` | Health data from `get_diagnostics` and its independent loading/error state.                                                                                                                                                                                            |
| `requestVersion` / `actionInFlight`                       | Refs used to drop stale responses and reject a second action before React has rendered the busy state.                                                                                                                                                                 |

`refreshStatus()` first calls `list_colima_profiles`, then
`get_colima_status({ profile: selected_profile })`, under one request number.
It stores the profile list and resolves the selected profile to an existing
name (`default`, then the first profile, if the stored one disappeared). On
success it clears `stale`/`error`; on failure, a prior `ready` state is kept
and marked stale with the error, while a first failure becomes `unavailable`.
Responses from older request numbers are ignored. It runs on mount, manual
refresh, after actions, and on backend events. While `auto_refresh` is true (the
default), it also runs on focus/visibility while idle and on the configured
interval (10 seconds by default, valid 5–300 seconds) while visible. With
auto-refresh off, the interval and focus/visibility triggers stop, but mount,
manual refresh, post-action refresh, and backend status/operation events still
work. Changing the interval in Preferences applies to the running hook without
a reload; it never clears `actionError`.

`runAction(action, args?)` clears `actionError`, invalidates pending status
responses, records the operation start time, resets the log, and invokes
the matching `colima_*` command from `OPERATION_COMMANDS` with the typed
argument union for that action. It awaits `refreshStatus()` before clearing the
busy state and returns whether the call succeeded. The hook's `actionInFlight`
ref and the backend `OperationState` guard together reject overlapping
operations. `selectProfile()` persists the selection through
`set_selected_profile` and refreshes status/diagnostics; `cancelOperation()`
asks the backend to flag the running operation for cancellation.
`refreshDiagnostics()` and `recheck()` load/refresh health data.

The hook also listens for `colima-status-changed`, `colima-error`,
`colima-operation-output` (capped activity log), and the operation
started/finished events (refresh when no local action is in flight).

### State in `usePreferences`

`usePreferences` loads `get_preferences` on mount and keeps the last full
`Preferences` snapshot. Until the first successful load it supplies safe
defaults (`open_window_at_launch: false`, `auto_refresh: true`,
`refresh_interval_seconds: 10`, `notifications_enabled: true`,
`confirm_before_stop: true`, and an empty `settings_path`), so the confirmation
dialog and refresh behavior stay safe while settings are loading or
unavailable. It exposes `reload`, `updatePreferences(patch, control)`,
`resetPreferences`, and `setLaunchAtLogin`, with per-control saving and error
state. Mutations are serialized through a queue so an older full `Preferences`
response cannot overwrite a newer one. The returned snapshot is applied to
state—for example, launch at login uses the boolean actually read back by the
backend. A failed mutation keeps the previous value and shows the inline
error. `resetPreferences` resolves with `{ resetApplied, warning, profileError }`:
the hook leaves `profileError` null and the app's reset handler sets it when
the post-reset profile selection is rejected. A warning means the persisted
reset succeeded but launch-at-login cleanup or readback did not, and its reset
snapshot is still applied (only a hard error means the persisted reset
failed). `preferencesWithDefaults`/`isRefreshIntervalSeconds` in
`src/lib/colima.ts` also normalize malformed payloads and intervals, falling
back to the 10-second default.

### Rendering

- While `statusState.kind === 'loading'`: the header with its **Preferences**
  button, plus a full-page spinner with "Checking Colima status...".
- Otherwise: the header (title and **Preferences** button), a first-run welcome
  card until dismissed, an optional action-error alert with a Dismiss button,
  profile cards, and selected-profile content.
- **Profiles** renders radio-style cards with name, status, arch, CPUs, memory,
  disk, runtime, and Kubernetes `on`/`off`/`unknown` state from the
  config-enriched profile list. A **New profile** action opens the shared
  start-options form with a profile-name field.
- An empty profile list is an onboarding state, not a stopped VM: it shows a
  create-profile prompt and no Start button.
- When Colima is missing or `COLIMA_PATH` is invalid, the normal dashboard is
  replaced by a setup panel with the actionable message, install command,
  Retry, and install/update guide actions.
- `status.active === true`: status dot says **Running**, the **Stop** button
  opens its confirmation dialog by default (or stops directly when **Confirm
  before stopping** is off), and four spec tiles may show CPUs, Memory, Disk,
  and Runtime. Missing values show `—`; the Runtime tile is omitted when
  `container_runtime` is null.
- Ready status with `active === false`: status says **Stopped**, **Start** is
  shown, and an expandable **Start options** form exposes CPU, memory, disk,
  architecture, runtime, and mount type. Fields are prefilled from the profile
  list; presets (Lean/Balanced/Heavy), a current-config line, a per-profile
  remembered form, and a command preview are included. Architecture/runtime
  are fixed for existing profiles; disk is guarded against shrinking. Kubernetes
  is not an accordion field; its per-profile preference is controlled by the
  Kubernetes panel.
- `statusState.kind === 'unavailable'`: status says **Unavailable**, Start/Stop
  are not shown, and the card shows the error detail with a **Retry** button.
- When at least one profile exists, the selected profile's **Kubernetes** panel
  shows live state (from `status.kubernetes`) and next-start state (from
  `get_kubernetes_info` and the local preference) separately, including
  **Unknown** and mismatch notes. Its **Kubernetes for next start** switch is
  the primary tri-state control (`inherit`/`enable`/`disable`); it is disabled
  while running, while another operation is busy, when status is unavailable,
  or when the reported runtime is not docker/containerd. A running profile
  explains that it must be stopped to change the setting. The panel notes extra
  CPU/memory needs; when the next start is enabled or Kubernetes is live it
  shows copyable context name and kubeconfig path, version, port, and a
  kubeconfig-not-created note. It also warns about missing `kubectl` (with
  `brew install kubectl`), has its own loading/error/**Retry** state for
  `get_kubernetes_info`, and opens the Colima Kubernetes guide and k3s
  requirements through Tauri commands.
- Kubernetes failures in the persistent action error (including captured
  stdout/stderr detail) are classified by `classifyKubernetesFailure` only when
  the text has Kubernetes context; the **Kubernetes start troubleshooting**
  region shows port, memory, missing-`kubectl`, or generic guidance with
  documentation buttons. Dismissing the error or starting the next action
  clears the guidance; stale operation-log lines and unrelated errors do not
  show it.
- When at least one profile exists, a **Lifecycle actions** card offers
  **Restart**, **Update runtime**, **Prune caches**, and **Delete profile**.
  Restart and Update are disabled unless the selected profile is running, Prune
  is available regardless of running state once status is known, and Delete is
  disabled while running; hints explain the unavailable state, including an
  unknown status. Prune clears the shared Colima cache used by all profiles
  (not just the selected one) and does not prune Lima assets. Every action is
  disabled while another operation runs.
- Restart, Update, Prune, and Delete always open an accessible modal dialog
  (`role="dialog"`, `aria-modal`, labelled title/description, focus trap,
  Escape close when idle, focus restoration, busy-disabled action controls).
  Stop opens the same dialog while **Confirm before stopping** is true (the
  default); when it is false the Stop button calls the stop action directly
  with `{ profile, force: false }`, so no dialog appears and force is never
  passed. While an operation runs the dialog stays open, focuses its **Cancel
  operation** control, repeats the action's cancellation warning, and shows a
  disabled **Cancelling...** state after the request; that control uses the same
  `cancelOperation` hook state as the Activity panel. Stop and Restart explain
  that running containers and Kubernetes workloads are interrupted and show a
  Kubernetes warning when either live status or the config-enriched profile
  list reports Kubernetes enabled. Stop also offers a **Force stop** checkbox
  with a warning that graceful shutdown is skipped and containers or filesystems
  may be left inconsistent. Prune explains that it clears the shared Colima
  cache used by all profiles. Delete explains that all containers, runtime
  data, and settings for this profile are permanently removed and requires
  typing the exact profile name. Dialogs close after the action result, leaving
  failures in the existing alert.
- A single refresh icon sits in the card header and is disabled while an
  operation runs. The footer shows the last-checked time and "Updating..."
  while refreshing; a stale status gets a **Stale** badge and error detail.
  Manual refresh still works when auto-refresh is off.
- A collapsible **Health and diagnostics** panel shows the executable path,
  discovery source, COLIMA_PATH value, Colima version, default profile state,
  platform, app version, Re-check, Copy diagnostics, and install/update guides.
- The **About & updates** card sits after **Health and diagnostics** and
  renders even while Colima is missing or unavailable. It shows the diagnostics
  app version (or **Checking…**/**Unavailable**), the Colima
  version (without a repeated `colima version` prefix), **View repository**,
  and **Check for updates**. Checking is triggered only by that button; results
  show an available update's version, date, and notes, or **You're up to
  date**. An available update has a separate **Download and install update**
  action with download progress (percentage when the content length is known,
  otherwise downloaded bytes), then an installed message and a separate
  **Restart now** action. Check, install, and restart failures are inline
  alerts; install/restart are disabled with a wait message while a Colima
  operation is busy.
- A **Preferences** button in the header opens the modal Preferences dialog.
  The header is rendered during the loading state and when Colima is missing or
  unavailable, and the dialog stays available there. It is an accessible modal
  (`role="dialog"`, `aria-modal`, labelled title/description, focus trap,
  initial focus on the close control, Escape closes—cancelling a pending reset
  confirmation first—and focus restoration on close). The hook loads
  preferences on app mount: the dialog shows "Loading preferences…", then the
  controls, or a load error with **Retry**. Its sections control **Status
  refresh** (**Auto-refresh**, **Refresh interval**), **Notifications**
  (**Background notifications** plus the macOS System Settings permission
  note), **Behavior** (**Confirm before stopping**, **Default profile**),
  **Startup** (**Launch at login**, **Open window at launch**), and **Settings
  file** (the resolved `settings_path`, **Copy settings path** with copied/error
  feedback, and **Reset to defaults** with confirmation). Each toggle/select
  has its own saving and error state: it is disabled while its own save is in
  flight (the interval also while auto-refresh is saving), shows "Saving…" and
  an inline error, and applies the value returned by the backend, keeping the
  previous value on failure. The **Default profile** select uses that same
  saving/error treatment for its selection request. During reset all preference
  controls are disabled and the reset button shows "Resetting…"; its error
  appears under Settings file. Reset confirmation moves focus to **Cancel** and
  restores it to **Reset to defaults** on cancel, Escape, or after the reset
  resolves. The interval select offers
  5, 10, 30, and 60 seconds plus any other valid stored value, and is disabled
  when auto-refresh is off. **Default profile** calls the shared `selectProfile`
  path; it is disabled while busy or with no profiles and is not a separate
  settings file field. **Launch at login** applies the actual boolean returned
  by `set_launch_at_login`. **Reset to defaults** clears the five persisted
  fields, disables launch at login, and, after a successful reset, selects
  `default` or the first profile when possible and when no operation is busy;
  it shows an outcome message unless that reset-triggered selection is
  rejected. A rejected selection keeps the previous profile, shows the same
  inline error under **Default profile** (with the profile row busy while the
  selection request runs), and suppresses the success message even though the
  reset snapshot still applies. A hard reset error (the persisted reset failed)
  keeps the previous values and selection and shows the error; a partial reset
  (persisted reset succeeded, launch-at-login cleanup warned) applies the
  returned snapshot, shows the warning under Settings file, and still selects
  `default` or the first profile; a selection failure is shown alongside that
  warning. Copy failures and the tray
  reminder (closing the window hides it; use **Open App**) are also shown.
- **Activity** shows an action-specific phase, elapsed time, live stdout/stderr
  tail, Copy log, and a warning-labelled Cancel operation with an
  action-specific cancellation warning while a window action is running. It
  remains as an Activity log after completion.
- Loading and status labels are `role="status"` live regions; decorative
  glyphs/spinners are `aria-hidden="true"`. `App.css` has `:focus-visible`
  outlines, a narrow-width layout, and a `prefers-reduced-motion` rule.
- The welcome card explains the menu-bar behaviour, links to the Colima
  installation guide, and stays dismissed via local storage.

The frontend talks to registered Tauri commands and events; the only plugin
APIs are the updater/process calls in `useAppUpdater`. It never spawns
processes, opens sockets, or reads files itself.

## Backend commands

[`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) defines the commands and
registers them with `tauri::generate_handler![...]`. Pure CLI helpers and their
data types live in [`src-tauri/src/cli.rs`](../src-tauri/src/cli.rs). Read-only
Kubernetes config, kubeconfig, and PATH inspection lives in
[`src-tauri/src/kubernetes.rs`](../src-tauri/src/kubernetes.rs).

| Command                   | Arguments                                               | What it runs                                                                                                                                                                             | Returns                                  |
| ------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `get_colima_status`       | optional `profile`                                      | `colima --profile <name> status --json`                                                                                                                                                  | `Result<ColimaStatus, String>`           |
| `get_kubernetes_info`     | optional `profile`                                      | Read-only profile config, kubeconfig metadata, and `kubectl` PATH lookup; does not run Colima or `kubectl`                                                                               | `Result<KubernetesInfo, String>`         |
| `list_colima_profiles`    | none                                                    | `colima list --json`                                                                                                                                                                     | `Result<ColimaProfileList, String>`      |
| `set_selected_profile`    | `profile`                                               | Persists the selection and updates tray state                                                                                                                                            | `Result<(), String>`                     |
| `cancel_colima_operation` | none                                                    | Sets the cancellation flag on a running action                                                                                                                                           | `bool`                                   |
| `get_diagnostics`         | none                                                    | Reads path, version, profiles, and platform                                                                                                                                              | `Result<ColimaDiagnostics, String>`      |
| `colima_start`            | optional `ColimaStartArgs`                              | `colima start` plus any supplied flags                                                                                                                                                   | `Result<(), String>`                     |
| `colima_stop`             | optional `ColimaStopArgs` (`profile`, `force`)          | `colima [--profile <name>] stop [--force]`                                                                                                                                               | `Result<(), String>`                     |
| `colima_restart`          | optional `ColimaLifecycleArgs` (`profile`)              | `colima --profile <name> restart`                                                                                                                                                        | `Result<(), String>`                     |
| `colima_update`           | optional `ColimaLifecycleArgs` (`profile`)              | `colima --profile <name> update`                                                                                                                                                         | `Result<(), String>`                     |
| `colima_prune`            | optional `ColimaLifecycleArgs` (`profile`)              | `colima --profile <name> prune --force`                                                                                                                                                  | `Result<(), String>`                     |
| `colima_delete`           | optional `ColimaDeleteArgs` (`profile`, `confirm_name`) | Validates the typed confirmation, re-checks that the profile is stopped under the operation lock, then runs `colima --profile <name> delete --force --data`                              | `Result<(), String>`                     |
| `open_install_guide`      | none                                                    | macOS `open` on the Colima install URL                                                                                                                                                   | `Result<(), String>`                     |
| `open_update_guide`       | none                                                    | macOS `open` on the Colima update guide                                                                                                                                                  | `Result<(), String>`                     |
| `open_kubernetes_guide`   | none                                                    | macOS `open` on `https://colima.run/docs/runtimes/#kubernetes`                                                                                                                           | `Result<(), String>`                     |
| `open_k3s_requirements`   | none                                                    | macOS `open` on `https://docs.k3s.io/installation/requirements`                                                                                                                          | `Result<(), String>`                     |
| `open_repository`         | none                                                    | macOS `open` on `https://github.com/ansarisaqlain987/colima-manager`                                                                                                                     | `Result<(), String>`                     |
| `get_preferences`         | none                                                    | Reads autostart state, the five persisted preferences, and the settings path                                                                                                             | `Result<Preferences, String>`            |
| `update_preferences`      | `patch` (`PreferencesPatch`)                            | Validates and persists the present persisted fields (not launch at login); returns the full snapshot                                                                                     | `Result<Preferences, String>`            |
| `reset_preferences`       | none                                                    | Resets the five persisted fields, disables launch at login, and returns `{ preferences, warning }`; a warning reports launch-at-login cleanup/readback trouble after the persisted reset | `Result<ResetPreferencesResult, String>` |
| `set_launch_at_login`     | `enabled`                                               | Enables/disables login autostart and returns the actual state                                                                                                                            | `Result<bool, String>`                   |

The six Colima operation commands are `async`, hand blocking process work to
`tauri::async_runtime::spawn_blocking`, and share `run_guarded_operation`. It
holds the global `OperationState` guard while preconditions and the child run,
so a second operation is rejected. An action that passes its preconditions
streams stdout/stderr lines through `colima-operation-output` events with
`{ action, stream, line }` payloads, and emits `colima-operation-started` /
`colima-operation-finished` with `{ action, profile }` (finished also has
`success`). `get_kubernetes_info` is also async and uses `spawn_blocking` for
its read-only filesystem work, but it does not take the operation guard and
does not stream operation events. `set_selected_profile`, the four guide
openers, and `open_repository` are synchronous, as are the four preferences commands
(`get_preferences`, `update_preferences`, `reset_preferences`, and
`set_launch_at_login`). The old `get_macos_settings` and
`set_open_window_at_launch` commands and the `MacosSettings` type/registration
are gone.

### Preferences and startup

`get_preferences` returns the unified `Preferences` snapshot: the five persisted
fields, `launch_at_login` read from the autostart plugin, and `settings_path`
for the resolved `<app_config_dir>/settings.json`.
`update_preferences({ patch })` accepts a partial `PreferencesPatch` with any
of `open_window_at_launch`, `auto_refresh`, `refresh_interval_seconds`,
`notifications_enabled`, and `confirm_before_stop`; omitted fields are left
unchanged. The backend validates `refresh_interval_seconds` in 5..=300 before
writing, saves through `SettingsStore`, updates its in-memory copy only after
the save succeeds, and returns the full snapshot. `launch_at_login` is not
accepted in the patch: it is OS-managed, read from the autostart plugin, and
changed only by `set_launch_at_login({ enabled })`. That command enables or
disables the macOS login item with `MacosLauncher::LaunchAgent` and returns the
state the plugin reports afterwards.

`reset_preferences()` resets the five persisted fields to their defaults and
disables launch at login. If disabling fails (or its state cannot be read)
after the persisted reset succeeded, it returns the reset snapshot with a
`warning` string and the best-known launch-at-login state instead of an error;
a hard error means the persisted reset failed. Unknown settings-file fields
are preserved. The UI separately returns the selected profile to `default` or
the first profile when the persisted reset succeeded (even with a warning) and
no operation is busy; that selection is not part of this command.

`AppSettings` is stored at `<app_config_dir>/settings.json` with these fields
and defaults: `open_window_at_launch: false`, `auto_refresh: true`,
`refresh_interval_seconds: 10` (valid 5..=300), `notifications_enabled: true`,
`confirm_before_stop: true`. Old files with missing fields fill them from the
defaults; a missing, unreadable, or malformed file falls back to all defaults.
A missing or invalid stored `refresh_interval_seconds` (wrong type,
non-integer, or out of range) normalizes to 10 instead of failing startup.
Unknown JSON keys are kept in memory and written back on update and reset.
Saves create the config directory. The `first-run-complete` marker lives beside
the file. `should_show_main_window(first_run, settings)` returns true for the
first run; later launches mirror `open_window_at_launch`. The window config is
`visible:false` so a hidden launch does not flash.

The single-instance, autostart, and notification plugins are initialized in
`lib.rs` and called only from Rust. The updater and process plugins are also
initialized there, but are called from `useAppUpdater` through the JS plugin
packages with the two capability permissions described under
[App updates](#app-updates).

### App updates

The Tauri updater and process plugins are registered in `lib.rs` after the
notification plugin. The JS APIs are called only from `useAppUpdater`: `check`
and `downloadAndInstall` from `@tauri-apps/plugin-updater`, and `relaunch`
from `@tauri-apps/plugin-process`. The related capability permissions are
`updater:default` and `process:allow-restart` in
`src-tauri/capabilities/default.json`.

`src-tauri/tauri.conf.json` sets `bundle.createUpdaterArtifacts: true` and
`plugins.updater` with the embedded public key, the endpoint
`https://github.com/ansarisaqlain987/colima-manager/releases/latest/download/latest.json`,
and `requireSignedVersion: true`. The private updater minisign key is kept outside the
repository at `~/.tauri/colima-manager.key` and is only referenced by the local
release tooling (or `TAURI_SIGNING_PRIVATE_KEY`); it is never printed or
committed.

The updater state machine in `useAppUpdater` moves from `idle` to `checking`,
then to `up-to-date` or `available`, and from `available` to `installing` and
`installed`. `check()` runs only from the **Check for updates** button; there
is no mount effect or timer. A returned `Update` contributes its version,
optional date, and optional body (release notes), which `AboutUpdates` renders.
The update object is closed when a new check starts or the component unmounts.
**Download and install update** is a separate explicit action on the available
update; progress comes from the updater's `Started`, `Progress`, and `Finished`
download events (percentage when `contentLength` is known, otherwise downloaded
bytes; the finished event moves to installing). Success sets `installed` and
leaves the old build running until the separate **Restart now** action calls
`relaunch()`; there is no automatic restart. Check, install, and restart errors
are shown inline, and a failed install keeps the update available for retry.
Install and restart are disabled, with a wait message, while a Colima operation
is busy; checking is disabled while a check, install, installed, or restart
state is active. Read-only diagnostics supply the app and Colima versions
displayed by the card.

Version 0.2.0 is the first build with the updater. Releases before it (0.1.0)
cannot self-update and need a manual DMG install. A real update check,
download, install, and relaunch has not been exercised at this snapshot; it
needs a published newer GitHub Release with a valid updater minisign signature.
Apple signing/notarization is not required for GitHub Release distribution.

### Profile selection

`list_colima_profiles` parses both newline-delimited JSON and a JSON array from
`colima list --json`. Each `ColimaProfile` carries `name`, `status`, `active`,
`arch`, `cpu`, formatted `memory`/`disk`, optional `container_runtime`, and
`kubernetes`. The upstream `colima list --json` row has no `kubernetes` field:
after parsing, `load_colima_profiles` fills it from the profile config's
`kubernetes.enabled`, or sets it to `null` when that config is missing,
unreadable, or malformed. An empty list is valid (`profiles == []`) and becomes
the first-run onboarding state.

The selected profile is persisted in the app config directory
(`selected-profile`), loaded during setup, and shared by the window and tray.
If a stored name no longer exists, selection falls back to `default` and then
to the first profile. Every status, start, stop, restart, update, prune, delete,
and tray action uses the selected profile unless the window supplies an
explicit `profile`. The Preferences dialog's **Default profile** select calls
`selectProfile` and writes this same persisted selection; it is not a separate
`settings.json` field.

### Status flow

1. `get_colima_status` runs `colima --profile <name> status --json` (using the
   shared selected profile when the caller omits one).
2. A zero exit status means the instance is running. The JSON is deserialized
   into `ColimaStatusJson`; `runtime` becomes `container_runtime`, and top-level
   `cpu`, `memory`, and `disk` become the resource fields. Memory and disk are
   byte counts and are formatted for display (for example, `2 GB`). The optional
   top-level `kubernetes` boolean is carried through as `kubernetes`.
3. A non-zero exit is treated as a stopped instance only when stdout or stderr
   contains the known `is not running` message. The command then returns
   `ColimaStatus { active: false, ... }` with null resource fields and
   `kubernetes: null`.
4. Any other failure, invalid JSON, or missing status JSON is returned as an
   error and presented as an unavailable state in the UI. Status failures use
   the shared failure formatter, so they include the exit code (when available)
   and labeled stdout/stderr. Missing optional fields (including `kubernetes`)
   and zero resource fields remain `None`; missing resource values render as
   `—`, while an unknown live Kubernetes state is shown as **Unknown** (or
   **Not running** for a stopped or false status).

The serialized Rust field names are already snake_case, which is why the
frontend uses the same names. See [Data shapes](#data-shapes).

### Kubernetes state and the read-only info command

Kubernetes has two separate state sources:

- **Live state:** `ColimaStatus.kubernetes` comes from the optional top-level
  field in `colima status --json`. It is `true` only while the VM is active and
  reports Kubernetes running. Stopped statuses are constructed with
  `kubernetes: null`; an active status can also return `null` when the field is
  absent. The UI labels `null` as **Unknown** for an active status and **Not
  running** for a stopped or `false` status.
- **Saved next-start setting:** `get_kubernetes_info` accepts an optional
  `profile` (falling back to `SelectedProfile`) and returns `KubernetesInfo`.
  It is read-only and never invokes `colima` or `kubectl`. It reads
  `<config-base>/<profile>/colima.yaml` and parses `kubernetes.enabled`,
  `kubernetes.version`, and `kubernetes.port` (`0` is returned as `null`, i.e.
  automatic). Missing, unreadable, or malformed configs yield `enabled: null`
  and a `config_error`; reads are tolerant, so the rest of the info and the UI
  still render. `load_colima_profiles` uses the same parser to enrich
  `ColimaProfile.kubernetes` with `kubernetes.enabled`.

The config base follows Colima's precedence: an existing `COLIMA_HOME`, else
an existing `~/.colima`, else `$XDG_CONFIG_HOME/colima` when set, else
`~/.colima`. Empty environment values are ignored. The command also reports:

- `context_name`: `colima` for the default, empty, or `colima` profile;
  otherwise `colima-<name>`, without doubling an existing `colima-` prefix.
- `kubeconfig_path`: the first non-empty entry in `KUBECONFIG`, otherwise
  `~/.kube/config`; `kubeconfig_exists` is a path existence check.
- `kubectl_available`: whether an executable `kubectl` exists in a `PATH`
  directory. This is a file/permission check only; the binary is never run.
- `config_path` and `config_error` for the resolved profile config.

### Start, stop, and lifecycle flows

`colima_start` accepts an optional `ColimaStartArgs`:

| Field               | CLI flag used by the code at this snapshot                            |
| ------------------- | --------------------------------------------------------------------- |
| `profile`           | `--profile <value>`                                                   |
| `cpu`               | `--cpus <value>`                                                      |
| `memory`            | `--memory <value>`                                                    |
| `disk`              | `--disk <value>`                                                      |
| `arch`              | `--arch <value>`                                                      |
| `container_runtime` | `--runtime <value>`                                                   |
| `mount_type`        | `--mount-type <value>`                                                |
| `kubernetes`        | true → `--kubernetes`; false → `--kubernetes=false`; `None` → omitted |

`build_start_flags` trims strings, drops empty values, and validates before
spawning: CPU 1–64, memory greater than 0 and at most 512 GB, disk 1–8192 GB,
arch one of `aarch64` or `x86_64`, runtime one of `docker`, `containerd`, or
`incus`, and mount type one of `sshfs`, `9p`, or `virtiofs`. Kubernetes is an
optional boolean tri-state: `Some(true)` adds the single token `--kubernetes`,
`Some(false)` adds the single token `--kubernetes=false`, and `None` omits it.
There is no `--kubernetes=true` token.

`colima_stop` accepts an optional `ColimaStopArgs` (`profile`, `force`), passes
`--profile` when supplied, and appends `--force` only when `force` is `true`.
`colima_restart`, `colima_update`, and `colima_prune` accept an optional
`ColimaLifecycleArgs` (`profile`). `colima_delete` accepts `ColimaDeleteArgs`
(`profile`, `confirm_name`). `build_lifecycle_flags` passes `--force` for prune
and delete, adds `--data` for delete so container runtime data is removed with
the profile, and omits both flags for restart and update. Prune clears the
shared Colima cache used by all profiles; it does not pass `--all`, so Lima
assets are left untouched.

Delete first requires `confirm_name` (trimmed) to exactly match the resolved
profile name; a mismatch returns an error before the runner starts. Under the
operation lock it then re-checks the profile's status and refuses to delete an
active profile. The UI also disables Restart and Update unless the profile is
running, disables Delete while it is running, and enables Prune once status is
known regardless of running state. These running-state restrictions are UI
gating; delete confirmation and the stopped-state check are repeated in Rust.
All six operations use the timeout-aware `run_operation_command` through
`run_guarded_operation` and share the `OperationState` guard, so a second
operation is rejected.

`run_operation_command` reads stdout and stderr line by line on reader threads,
emits each non-empty line as a `colima-operation-output` event, and keeps the
last 400 captured lines per stream for an error message. A non-zero exit
returns `Colima <action> failed with exit code N.` plus trimmed, labeled
`stdout:` and `stderr:` sections. If both streams are empty the message still
contains the exit status. An operation that exceeds 30 minutes is killed and
returns a timeout message with whatever partial output was captured.
`cancel_colima_operation` sets the shared flag checked by the runner; it kills
the child and returns a cancellation warning. The Activity panel maps each
action to its own warning (`cancellationWarning`) and phase (`operationPhase`),
including deleting a partially deleted profile or pruning partially removed
caches. Started/finished events carry the action and profile for each operation
that runs.

Both the window and tray operate on the selected profile. Start options can
change CPU, memory, disk, architecture, runtime, and mount type for that
profile. Start, stop, restart, update, prune, and delete fall back to the
selected profile when `profile` is omitted. Lifecycle actions are window-only;
the tray still only starts and stops Colima.

The Kubernetes panel owns a separate per-profile tri-state preference,
`StartOptions.kubernetes`: `inherit` (the default), `enable`, or `disable`. It
is initialized from the config-enriched profile (`true` → `enable`, `false` →
`disable`, `null` → `inherit`) and persisted per profile in `localStorage`.
Older stored options without the field fall back to that profile-derived
value instead of becoming `inherit`; an explicitly stored preference remains
per profile. `parseStartArgs` sends `kubernetes: true` only for `enable`,
`false` only for `disable`, and omits it for `inherit`, and
`formatStartCommandPreview` follows the same token rules.
`normalizeContainerRuntime` strips a trailing `+k3s` (case-insensitively) for
profile initialization, start args, and support checks; docker and containerd
support Kubernetes, while an unreported runtime is treated as unknown and
allows changing the preference with a caution.

### Colima executable resolution

`inspect_colima_path` produces the serializable `ColimaExecutableInfo` used by
diagnostics; `resolve_colima_path` uses the same logic:

1. If `COLIMA_PATH` is set, use it only when it points to a file; otherwise
   return a clear error.
2. Otherwise scan the directories in `PATH` for a file named `colima`.
3. If neither finds a file, return an installation hint.

`build_colima_command` wraps the resolved path in `std::process::Command`.
Arguments are passed directly to the executable, never through a shell.
Diagnostics also run `colima version`, list profiles for the default-profile
state, and return platform/app version plus path-source metadata.

## Data shapes

Rust `ColimaStatus` is serialized with Serde's default field names:

| Field               | Rust type        | TypeScript type   | Meaning                                            |
| ------------------- | ---------------- | ----------------- | -------------------------------------------------- |
| `active`            | `bool`           | `boolean`         | VM is reported running.                            |
| `container_runtime` | `Option<String>` | `string \| null`  | Runtime from config, when available.               |
| `cpu`               | `Option<usize>`  | `number \| null`  | Allocated CPUs, when available.                    |
| `memory`            | `Option<String>` | `string \| null`  | Formatted memory value, e.g. `4 GB`.               |
| `disk`              | `Option<String>` | `string \| null`  | Formatted disk value, e.g. `100 GB`.               |
| `kubernetes`        | `Option<bool>`   | `boolean \| null` | Live Kubernetes flag; null when absent or stopped. |

The TypeScript interface in `src/lib/colima.ts` is hand-written. When changing
the Rust struct, change the TS interface and every field use in the same edit.
Both sides are checked against the shared
`src/fixtures/colima-status.json`: a Rust serialization test and a TypeScript
key-contract test consume the same fixture. All command failures are plain
strings, now formatted with exit code and labeled stdout/stderr by
`format_command_failure`/`format_command_timeout`; they are not structured
error objects. The shared status fixture includes `kubernetes: false`.

`ColimaProfile` is the serialized shape of one `colima list --json` row
(`name`, `status`, `active`, `arch`, `cpu`, `memory`, `disk`,
`container_runtime`, `kubernetes`). `colima list --json` does not emit
`kubernetes`; `load_colima_profiles` fills it from the profile config's
`kubernetes.enabled` and yields `null` when the config is missing, unreadable,
or malformed. `ColimaProfileList` adds the resolved `selected_profile`; the
captured NDJSON fixture is `src/fixtures/colima-list.json` and has no
`kubernetes` field. `ColimaDiagnostics` combines app/platform versions,
`ColimaExecutableInfo` (path, source, COLIMA_PATH value, error), Colima
version/error, optional default-profile summary, and selected profile.

`KubernetesInfo` is the serialized result of `get_kubernetes_info`, mirrored by
the TypeScript interface in `src/lib/colima.ts`:

| Field               | Rust type        | TypeScript type   | Meaning                                                                           |
| ------------------- | ---------------- | ----------------- | --------------------------------------------------------------------------------- |
| `profile`           | `String`         | `string`          | Profile whose info was requested.                                                 |
| `enabled`           | `Option<bool>`   | `boolean \| null` | Saved config `kubernetes.enabled`; `null` when missing, unreadable, or malformed. |
| `version`           | `Option<String>` | `string \| null`  | Configured Kubernetes version, when present.                                      |
| `port`              | `Option<u16>`    | `number \| null`  | Configured API port; `null` for absent, `0` (automatic), or out-of-range values.  |
| `context_name`      | `String`         | `string`          | `colima` for the default/`colima`/empty profile, else `colima-<name>`.            |
| `kubeconfig_path`   | `String`         | `string`          | First non-empty `KUBECONFIG` entry, else `~/.kube/config`.                        |
| `kubeconfig_exists` | `bool`           | `boolean`         | Whether that file exists now.                                                     |
| `kubectl_available` | `bool`           | `boolean`         | Whether an executable `kubectl` was found on `PATH` (no process is started).      |
| `config_path`       | `String`         | `string`          | Resolved `<config-base>/<profile>/colima.yaml`.                                   |
| `config_error`      | `Option<String>` | `string \| null`  | Read/parse error for the profile config, when any.                                |

The Kubernetes panel's live tile and the Stop/Restart warnings use
`ColimaStatus.kubernetes`; the panel's next-start state comes from the
per-profile preference and `KubernetesInfo.enabled`, not from the live flag.

`Preferences` is the serialized shape returned by `get_preferences` and
`update_preferences`, and is mirrored by the TypeScript interface in
`src/lib/colima.ts`. `reset_preferences` returns `ResetPreferencesResult`:
`{ preferences: Preferences, warning: string | null }`, where `warning`
reports launch-at-login cleanup/readback trouble after a persisted reset.

| Field                      | Rust type | TypeScript type | Meaning                                                                                      |
| -------------------------- | --------- | --------------- | -------------------------------------------------------------------------------------------- |
| `launch_at_login`          | `bool`    | `boolean`       | Actual macOS login-autostart state read from the plugin; OS-managed, not in `settings.json`. |
| `open_window_at_launch`    | `bool`    | `boolean`       | Persisted; default false; first launch still always shows the window.                        |
| `auto_refresh`             | `bool`    | `boolean`       | Persisted; default true; controls timer and focus/visibility polling.                        |
| `refresh_interval_seconds` | `u32`     | `number`        | Persisted; default 10; valid 5..=300; invalid stored values normalize to 10.                 |
| `notifications_enabled`    | `bool`    | `boolean`       | Persisted; default true; gates hidden/minimized notifications.                               |
| `confirm_before_stop`      | `bool`    | `boolean`       | Persisted; default true; false makes Stop run with `force: false` and no dialog.             |
| `settings_path`            | `String`  | `string`        | Resolved path of `<app_config_dir>/settings.json`; shown with copy in the dialog.            |

`update_preferences` accepts a `PreferencesPatch` containing any subset of the
five persisted fields; `launch_at_login` is not part of the patch and is
changed only by `set_launch_at_login`, which returns the resulting boolean.
`reset_preferences` restores the five persisted defaults, disables launch at
login, and preserves unknown fields; a partial reset is a successful snapshot
with a warning, not an error. On disk,
`<app_config_dir>/settings.json` holds the five persisted fields plus preserved
unknown fields; `launch_at_login` is owned by the autostart plugin. The old
`MacosSettings` shape and its `get_macos_settings`/`set_open_window_at_launch`
commands are removed. Rust tests cover snake_case shapes, optional patch
fields, interval validation, defaults, malformed/invalid fallbacks, failed-save
rollback, reset, and unknown-field preservation.

## Tray and window behavior

- The tray uses the dedicated
  [`src-tauri/icons/tray-template.png`](../src-tauri/icons/tray-template.png)
  template icon (`.icon_templated(...)`), a tooltip, and a built menu. Its
  initial tooltip is `Colima Manager — <profile>: Checking…`.
- The tray menu contains **Open App**, **Refresh**, a disabled **Status**
  item, the **Start Colima** / **Stop Colima** toggle, and **Quit**. **Refresh**
  calls `spawn_update_tray_items` and emits `colima-status-changed` so the
  window refreshes too; the existing Open App, Status, Start/Stop, and Quit
  behavior is unchanged.
- `spawn_update_tray_items` reads the shared tray item state and selected
  profile, runs the profile-specific status command, and sets the disabled
  Status item text to that profile plus a green/red/white dot, the toggle text
  to Start/Stop, and the tooltip to
  `Colima Manager — <profile>: Running|Stopped`. Errors disable the toggle, use
  different labels for a missing CLI vs. another unavailable state, and set the
  tooltip to `Colima Manager — <profile>: Unavailable`.
- Tray and window actions both call the same guarded start/stop helpers with
  the selected profile. A window action success emits `colima-status-changed`
  and refreshes tray labels. A tray action success emits the same event, which
  makes the window refresh. Tray failures set a failure label, show the main
  window, and emit `colima-error` so the window can display the persistent
  action error.
- Lifecycle actions (restart, update, prune, delete) are invoked only from the
  window. They use the same guarded runner, status-changed event, activity log,
  cancellation, and timeout as start/stop.
- The window refreshes status on mount, manual refresh, after every action, and
  on `colima-status-changed`; operation started/finished events also trigger a
  refresh when a local action is not already managing the cycle. While
  `auto_refresh` is true it also refreshes on focus/visibility and every
  `refresh_interval_seconds` while visible; with auto-refresh off those timer
  and focus/visibility triggers are removed, while manual, post-action, and
  event-driven refreshes still work. The default interval is 10 seconds; valid
  values are 5..=300 and the dialog offers 5, 10, 30, and 60.
- All operation output is streamed through `colima-operation-output`; the
  window activity log is capped at 400 lines and can be copied for a failure
  report.
- Selecting a profile updates the tray immediately. The selected profile
  survives restarts via the `selected-profile` file.

### Notifications

After the CLI result of a guarded operation that runs is known (success or
failure), Rust calls `notify_operation_result_if_hidden`. It reads
`notifications_enabled` from `SettingsStore`, then `notifications.rs` decides
whether the main window is hidden or minimized and builds the notification.
`should_notify_for_window_state(visible, minimized, notifications_enabled)`
requires notifications to be enabled and the window to be hidden
(`visible == Some(false)`) or minimized (`visible == Some(true)` and
`minimized == Some(true)`); if it cannot determine the window state, it does
not notify. Visible-window operations do not notify. The title is
`Colima <action> finished` or `Colima <action> failed`; the body names the
profile and, for a failure, says to open Colima Manager for details. Raw
stdout/stderr is never included. Notification `show()` errors are ignored. The
behavior covers every guarded operation that runs, including tray start/stop.

The **Background notifications** switch in Preferences controls
`notifications_enabled` (default true). Turning it off suppresses all operation
notifications. Notification permission remains a macOS System Settings choice
(System Settings → Notifications → Colima Manager); there is no in-app
notification permission command or notification plugin JS API.

## Security and capabilities

- **No shell interpolation.** Colima is invoked via `std::process::Command`
  with separate arguments.
- **Explicit destructive confirmation.** Restart, Update, Prune, and Delete
  always open a confirmation modal; Stop opens its dialog by default and only
  bypasses it when the user disables **Confirm before stopping**, in which case
  it runs a graceful stop with `force: false`. Delete also requires typing the
  exact profile name; the Rust command re-validates it and re-checks that the
  profile is stopped while holding the operation lock. The UI keeps
  invalid-state actions disabled.
- **Minimal Tauri capability.** `src-tauri/capabilities/default.json` applies
  `core:default`, `updater:default`, and `process:allow-restart` to the `main`
  window. Lifecycle actions reuse the existing Tauri invoke surface and add no
  new permissions. Single-instance, autostart, and notification plugins remain
  Rust-owned with no JS packages or capabilities; the updater and process
  plugins are the intentional JS exception for the About & updates card.
- **Restrictive CSP.** `src-tauri/tauri.conf.json` sets `default-src 'self'`,
  script/style self-only, and `img-src`/`font-src` self plus `data:`.
- **Updates are minisign-signed and user-initiated.** The only JS plugin APIs are
  `check`/`downloadAndInstall` from `@tauri-apps/plugin-updater` and `relaunch`
  from `@tauri-apps/plugin-process` in `useAppUpdater`. The updater reads the
  HTTPS GitHub `latest.json` endpoint and verifies the embedded public key with
  `requireSignedVersion: true`; it runs only after the user clicks **Check for
  updates**, downloads only after **Download and install update**, and
  relaunches only after **Restart now**. Error text stays inline. macOS
  notification permission is a macOS privacy setting managed in System
  Settings, not a Tauri capability. No other frontend network, filesystem, or
  shell surface is exposed.
- **Preferences writes are validated in Rust.** `update_preferences` accepts
  only partial persisted fields and validates `refresh_interval_seconds`
  (5..=300); `launch_at_login` is changed only through the dedicated OS
  command. No new Tauri permission is required for preferences.
- **Read-only Kubernetes inspection.** `get_kubernetes_info` reads the profile
  YAML, checks kubeconfig existence, and inspects `PATH` for an executable
  `kubectl`; it spawns neither `colima` nor `kubectl` and takes no operation
  guard. The two Kubernetes guide commands pass fixed URL constants to macOS
  `open`; the frontend still receives no general filesystem or shell API (the
  process plugin is limited to the declared relaunch permission).
- The window title, size (800×600), `visible:false`, identifier, bundle
  targets, icons, and build hooks live in `src-tauri/tauri.conf.json`.

## Build configuration

- `src-tauri/tauri.conf.json` runs `pnpm dev` before `tauri dev`, uses
  `http://localhost:1420`, runs `pnpm build` before a production build, and
  embeds `../dist`. Its main window is `visible:false`; setup decides whether
  to show it using the first-run/startup-preference rule.
- Rust dependencies pin Tauri 2.13.1 plus
  `tauri-plugin-single-instance` 2.5.5, `tauri-plugin-autostart` 2.7.0,
  `tauri-plugin-notification` 2.8.1, `tauri-plugin-updater` 2.14.1, and
  `tauri-plugin-process` 2.4.0. `serde_yaml_ng` 0.10 parses profile configs,
  and `tempfile` 3 is a dev-dependency for config tests. `@tauri-apps/api` is
  2.13.0, `@tauri-apps/cli` 2.13.1, `@tauri-apps/plugin-updater` 2.14.1, and
  `@tauri-apps/plugin-process` 2.4.0.
- `bundle.createUpdaterArtifacts` is enabled; `plugins.updater` carries the
  embedded public key, GitHub latest.json endpoint, and
  `requireSignedVersion: true` described under [App updates](#app-updates).
  `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` all
  carry version 0.2.0.
- `pnpm build:macos` is `pnpm tauri build --bundles app dmg`; with updater
  artifacts enabled it emits the `.app`, DMG, `.app.tar.gz`, and its `.sig`.
- `vite.config.ts` pins port **1420** with `strictPort: true`, ignores
  `src-tauri/**` in the watcher, and uses port 1421 for HMR when
  `TAURI_DEV_HOST` is set.
- `pnpm build` runs TypeScript (`tsc`) then Vite, producing `dist/`.
- `cargo` produces the Rust binary; `pnpm tauri build` embeds the frontend.

## Release and distribution

Releases are manual and local; there is no CI release workflow
(`.github/workflows/release-macos.yml` was removed). The only release-related
workflow is `.github/workflows/release-promotion-guard.yml`: it runs on
`pull_request` targeting `release` with `permissions: contents: read`, no
secrets, and no build/publish steps. Its job/check is named
`release-promotion-source`; it verifies that the PR is from this repository's
`main` branch, its head SHA equals the current `origin/main`, and that
`origin/release` has no content changes outside `main` since
`merge-base(origin/release, origin/main)` (using a full-history
checkout/fetch). It supplies the required status check for a promotion PR; it
does not build a release. GitHub Releases is the only distribution channel;
there is no App Store, TestFlight, or Apple-hosted distribution.

- Only the `release` branch can be released. Promotion is a `main → release`
  pull request merged with a **merge commit** (not squash or rebase); all
  changes land on `main` first, including release tooling, docs/skills, and
  version/changelog updates. `release` never changes directly and release-only
  commits or history rewrites are forbidden. The release tree must equal
  `main`'s tree at promotion time; the release merge-commit SHA legitimately
  differs from `main`.
- `pnpm release:macos --dry-run` runs read-only `gh api` guards and prints the
  plan. `pnpm release:macos` requires macOS, `CI` unset, a clean worktree on
  `release`, local HEAD == `origin/release`, and a local `HEAD^{tree}` equal to
  the `commit.commit.tree.sha` returned for `origin/main` (branch heads and
  trees come from `gh api branches/...`, not a local `origin/main` ref). It
  requires the pinned repository and an active `release` ruleset that includes
  the merge-only `pull_request` rule, the required `release-promotion-source`
  check from GitHub Actions (integration id 15368),
  deletion/non-fast-forward/signed-commit protections, active enforcement, and
  empty bypass actors. The gate also rejects a lingering
  `required_linear_history` rule, missing/malformed/multiple allowed merge
  methods, and missing or wrong-integration check entries. GitHub enforced the
  required check when the promotion PR merged; the post-merge script verifies
  the active ruleset and content equality, not a check run on the release merge
  SHA. It also requires the three version files to agree with a version greater
  than the highest published release, a non-empty `CHANGELOG.md` section for
  that version, no existing intended tag/release, and no published release,
  draft, or repository tag targeting the same commit SHA (duplicate detection
  resolves releases and tags to commit SHAs, not commit messages). It checks
  only the updater minisign signing key (`TAURI_SIGNING_PRIVATE_KEY`, default
  `~/.tauri/colima-manager.key`) without printing its value; no Apple signing
  credentials or certificates are required, and inherited `APPLE_*` variables
  are stripped from the Tauri build environment.
- The script runs `pnpm build:macos`. The `.app` and DMG are unsigned or use
  Tauri's default ad-hoc signature; no Apple Developer ID signing or
  notarization is required or performed. Gatekeeper may warn or block the
  first direct launch; users may need to right-click Open, approve the app in
  System Settings, or clear the quarantine attribute with `xattr`. The script
  checks that the app bundle, DMG, `.app.tar.gz`, and `.sig` exist, are
  non-empty, and are fresh, optionally inspects `codesign` only as a non-fatal
  diagnostic, stages `Colima.Manager_<version>_<arch>.dmg`,
  `Colima.Manager_<version>_<arch>.app.tar.gz`, its `.sig`, `latest.json`, and
  release notes under ignored `.release-artifacts/`, rechecks state, then runs
  `gh release create ... --draft --target <full HEAD SHA>`. `latest.json`
  contains `version`, `notes`, `pub_date`, and identical entries for
  `darwin-<arch>` and `darwin-<arch>-app`. It never publishes, deletes,
  overwrites, force-pushes, or moves tags.
- `.github/workflows/release-promotion-guard.yml`,
  `scripts/release-branch-ruleset.json` (deletion, non-fast-forward, signed
  commits, merge-only `pull_request`, the required `release-promotion-source`
  check from integration id 15368, no required linear history, no bypass
  actors), and the 43 Node tests (`pnpm test:release`) make up the guard
  tooling. `pnpm verify` includes those tests.
- **Rollout state at this snapshot.** `release` is protected and 0.2.0 is
  released. The live release ruleset still needs to be updated to the
  template: `allowed_merge_methods` must become exactly `["merge"]` and
  `required_linear_history` must be removed. Apply
  `scripts/release-branch-ruleset.json` to `release`, land this change on
  `main`, then promote it through a `main → release` PR merged with a merge
  commit; the required `release-promotion-source` check must pass before the
  merge. Verify
  `GET /repos/ansarisaqlain987/colima-manager/rules/branches/release` and the
  branch rules show the merge-only PR rule and the required check. The script
  fails closed until the active ruleset and content match. Step-by-step
  commands live in
  [`.skills/publish-release/SKILL.md`](../.skills/publish-release/SKILL.md).
- **Distribution and signing state:** GitHub Releases is the only distribution
  channel. Local release builds are unsigned or Tauri default ad-hoc; Apple
  Developer ID signing and notarization are intentionally not used, and
  Gatekeeper may warn or block the first direct launch. The updater minisign
  key is at `~/.tauri/colima-manager.key` (public key embedded) and must never
  be printed, committed, or rotated just to pass a build.

Full policy and commands:
[`.skills/publish-release/SKILL.md`](../.skills/publish-release/SKILL.md).

## Current implementation notes

These are facts about the code at this snapshot, useful when reading or
changing it:

- The dashboard, status calls, start/stop, restart/update/prune/delete, and tray
  toggle operate on the selected profile. Selection persists in the app config
  directory.
- Status details are read from `colima status --json` (see the flow above).
- `ColimaStatus.kubernetes` (live) and the config-enriched
  `ColimaProfile.kubernetes` (saved setting) feed the Kubernetes warnings shown
  by the Stop and Restart dialogs.
- The selected profile's `KubernetesPanel` displays live and next-start state
  separately, owns its `get_kubernetes_info` loading/error/retry state, and
  writes the per-profile tri-state `StartOptions.kubernetes` preference. Stop
  and Restart combine the live flag with the config-enriched profile setting;
  the panel's live tile uses `status.kubernetes`, while its config details and
  toggle default use `get_kubernetes_info` (and the enriched profile list).
  `KubernetesFailureGuidance` classifies the current action error plus operation
  log only when it has Kubernetes context.
- Status is fetched on mount, manual refresh, after actions, and on backend
  events. While `auto_refresh` is enabled (default) it also refreshes on
  focus/visibility and every `refresh_interval_seconds` while visible; turning
  auto-refresh off removes those timer and focus/visibility triggers. The
  default interval is 10 seconds and valid values are 5..=300. A failed refresh
  after prior data shows a Stale badge and the last known state.
- The main window always shows on first launch; later launches show it only
  when `open_window_at_launch` is true (default false), otherwise they start
  hidden in the tray. A second launch or macOS reopen shows and focuses the
  existing window. The tray uses `tray-template.png`, has a dynamic
  profile/status tooltip and a **Refresh** item, and closing the window hides
  it.
- Start options are prefilled from the profile list, use per-profile remembered
  settings, offer Lean/Balanced/Heavy presets, and show a command preview. The
  Kubernetes preference is a separate per-profile tri-state field in
  `KubernetesPanel`, not an accordion field, and older stored options without
  it inherit the config-derived profile value. New profiles use the same form;
  architecture/runtime are fixed for existing profiles and disk growth is
  validated.
- `Health and diagnostics` shows executable/path source, version, default
  profile, platform, and app version, with Re-check and Copy diagnostics.
- `AboutUpdates` sits below health/diagnostics, shows the app/Colima versions
  and repository link, and drives the manual updater state through
  `useAppUpdater`. It has no mount/timer check, no automatic install, and no
  automatic relaunch. `open_repository` opens the fixed GitHub URL. Version
  0.2.0 is the first updater-capable version; 0.1.0 needs a manual DMG install.
  Local GitHub Release builds are unsigned or Tauri default ad-hoc (Gatekeeper
  may warn on first launch), and the release ruleset rollout to merge-only PR
  gating is still pending.
- The header **Preferences** dialog (via `usePreferences`) is available even
  when Colima is missing or unavailable. It controls auto-refresh/interval,
  background notifications, confirm before stopping, default profile, launch at
  login, open window at launch, settings path copy, and reset; controls show
  per-control saving/error state, and a load error offers Retry. Stop opens
  `LifecycleDialog` only when `confirm_before_stop` is true and otherwise calls
  a graceful stop with `force: false`. Operations that finish while the main
  window is hidden or minimized notify on both success and failure only when
  `notifications_enabled` is true, without raw stderr; notification permission
  is managed in macOS System Settings.
- `Activity` shows an action-specific phase, elapsed time, a live log tail, and
  a warned cancel action. A first-run or no-profile state shows a
  create-profile prompt.
- `LifecycleActions` gates action availability and `LifecycleDialog` supplies
  the accessible confirmation UI: Kubernetes and force-stop warnings, typed
  delete confirmation, focus trap/restoration, Escape to close when idle,
  busy-disabled action controls, and a dialog-scoped Cancel operation control
  while busy (disabled/cancelling after the request). Stop uses this dialog
  only while confirm-before-stop is enabled. Dialogs close after the action
  result so failures surface in the existing alert.
- Shared `OperationState` guards reject overlapping operations, the hook's
  `actionInFlight` ref prevents a second UI action, and stale status requests
  are ignored by a request counter.

For file-level responsibilities and placement rules see
[project-structure.md](project-structure.md). For commands to run after a
change see [development.md](development.md).
