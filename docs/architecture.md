# Architecture

**Snapshot:** 2026-12-25, based on `main` @ `b4eba9b`.

This document describes how the application is wired at this snapshot. Update
it whenever a command, data flow, lifecycle rule, or security boundary changes.

## Big picture

Colima Manager has three layers:

| Layer      | Location                     | Responsibility                                                                       |
| ---------- | ---------------------------- | ------------------------------------------------------------------------------------ |
| React UI   | `src/` (webview)             | Render status, collect clicks, and call Tauri commands.                              |
| Rust host  | `src-tauri/src/`             | Tauri setup, tray menu, window lifecycle, CLI invocation, status parsing.            |
| Colima CLI | external `colima` executable | Owns the VM and container runtime; the Rust host only invokes it as a child process. |

There is no HTTP API, database, or remote service. All application state lives
in React state or the Colima CLI's own state.

```text
React UI (App.tsx, useColima hook)
   │  invoke("get_colima_status")
   │  invoke("colima_start" | "colima_stop")
   ▼
Tauri commands in src-tauri/src/lib.rs (CLI helpers in cli.rs)
   │  spawn_blocking(Command::new(resolved colima))
   ▼
colima status --json / colima start / colima stop
   │  stdout + stderr
   ▼
Rust structs / Result<_, String> ──► React status state / action error banner
colima-operation-output events ──► React activity log
```

The tray menu is built in Rust. Its **Start/Stop Colima** item can call the
same command functions without involving the React UI.

## Startup and lifecycle

1. [`src-tauri/src/main.rs`](../src-tauri/src/main.rs) calls
   `fix_path_env::fix()` so a Finder-launched app sees the login shell's
   `PATH`, then calls `colima_manager_lib::run()`.
2. [`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) builds the Tauri app. In
   `setup`, it registers the shared `OperationState` and tray item state, then
   checks for a `first-run-complete` marker in the app config directory. On
   first launch it shows and focuses the window and writes the marker;
   subsequent launches hide the window. Setup also builds a tray with the
   app icon, a tooltip, and an initial status update.
3. The tray menu contains **Open App**, a disabled **Status** item, a
   **Start Colima** / **Stop Colima** toggle, and **Quit**.
4. `Open App` shows, unminimizes, and focuses the window. `Quit` calls
   `app.exit(0)`.
5. The toggle disables itself, re-checks status, then runs the shared guarded
   start/stop operation. On success it emits `colima-status-changed` and
   refreshes tray labels. On failure it sets a failure label, re-enables the
   toggle, shows the main window, and emits `colima-error`.
6. `CloseRequested` on a window is intercepted: the close is prevented and the
   window is hidden instead. The app keeps running in the menu bar.

Other normal quit paths, such as Cmd+Q or OS-initiated termination, are not
intercepted.

The app declares itself as a macOS accessory application (`LSUIElement` in
[`src-tauri/Info.plist`](../src-tauri/Info.plist)): it has no Dock icon. On
first launch the window is shown for onboarding; after that, the tray icon is
the entry point.

## Frontend

### Entry and components

- [`src/main.tsx`](../src/main.tsx) mounts `<App />` inside React
  `StrictMode` to `#root`.
- [`src/App.tsx`](../src/App.tsx) renders the dashboard, start-options form,
  onboarding card, and error banner. It delegates data loading and operations
  to the `useColima` hook.
- [`src/hooks/useColima.ts`](../src/hooks/useColima.ts) owns the status/action
  state machine, Tauri calls, polling, and event listeners.
- [`src/lib/colima.ts`](../src/lib/colima.ts) holds shared TypeScript types and
  start-form parsing.
- [`src/App.css`](../src/App.css) contains all styling, including a
  `prefers-color-scheme: dark` variant.
- [`index.html`](../index.html) provides the root element and page title.
- [`vitest.config.ts`](../vitest.config.ts) configures the jsdom test
  environment; component and unit tests live beside the frontend code.

### State in `App.tsx`

| State                                  | Purpose                                                                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `statusState`                          | Discriminated union: `loading`, `ready` with a `ColimaStatus`, or `unavailable` with a message.                                                             |
| `operation: 'start' \| 'stop' \| null` | The operation/refresh sequence currently in flight. Every action and refresh control is disabled while it is non-null.                                      |
| `actionError: string \| null`          | Persistent error from the latest start/stop action or tray error event. It is cleared by Dismiss or when the next action starts, never by a status refresh. |
| `lastChecked: Date \| null`            | Time of the most recent completed status request, shown in the footer.                                                                                      |
| `operationLog: string[]`               | Last 400 stdout/stderr lines received from `colima-operation-output`, cleared at the next action.                                                           |
| `requestVersion` / `actionInFlight`    | Refs used to drop stale status responses and reject a second action before React has rendered the busy state.                                               |

`refreshStatus()` invokes `get_colima_status` with a request number. On success
it sets `ready`; on failure it replaces the status with `unavailable` and the
error message (stale data is not shown). A response whose number is no longer
current is ignored. It runs on mount, on manual refresh, after every action,
on window focus/visibility while idle, every 10 seconds while the window is
visible, and on the `colima-status-changed` event. It never clears
`actionError`.

`runAction(action, args?)` clears `actionError`, invalidates pending status
responses, sets `operation`, and invokes `` `colima_${action}` ``. The start
command receives `ColimaStartArgs` when the options form has values. The
operation finishes only after `refreshStatus()` completes; then the busy
state is cleared. The hook also listens for `colima-error` (shown in the
action alert and followed by a refresh) and `colima-operation-output` (appended
to the capped activity log).

### Rendering

- While `statusState.kind === 'loading'`: full-page spinner with "Checking
  Colima status...".
- Otherwise: title, a first-run welcome card until dismissed, an optional
  action-error alert with a Dismiss button, and one status card.
- `status.active === true`: status dot says **Running**, the **Stop** button is
  shown, and four spec tiles may show CPUs, Memory, Disk, and Runtime. Missing
  values show `—`; the Runtime tile is omitted when `container_runtime` is null.
- Ready status with `active === false`: status says **Stopped**, **Start** is
  shown, and an expandable **Start options** form exposes profile, CPU, memory,
  disk, architecture, runtime, and mount type.
- `statusState.kind === 'unavailable'`: status says **Unavailable**, Start/Stop
  are not shown, and the card shows the error detail with a **Retry** button.
- A single refresh icon sits in the card header and is disabled while an
  operation runs; the footer shows the last-checked time.
- When output has been received, a collapsible **Activity log** shows the
  line count and a **Copy log** button. The log is cleared when the next window
  action starts.
- Loading and status labels are `role="status"` live regions; decorative
  glyphs/spinners are `aria-hidden="true"`. `App.css` has `:focus-visible`
  outlines, a narrow-width layout, and a `prefers-reduced-motion` rule.
- The welcome card explains the menu-bar behaviour, links to the Colima
  installation guide, and stays dismissed via local storage.

The frontend talks only to registered Tauri commands and events. It never
spawns processes, opens sockets, or reads files itself.

## Backend commands

[`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) defines the commands and
registers them with `tauri::generate_handler![...]`. Pure CLI helpers and their
data types live in [`src-tauri/src/cli.rs`](../src-tauri/src/cli.rs).

| Command              | Arguments                  | What it runs                            | Returns                        |
| -------------------- | -------------------------- | --------------------------------------- | ------------------------------ |
| `get_colima_status`  | none                       | `colima status --json`                  | `Result<ColimaStatus, String>` |
| `colima_start`       | optional `ColimaStartArgs` | `colima start` plus any supplied flags  | `Result<(), String>`           |
| `colima_stop`        | optional `ColimaStopArgs`  | `colima stop` plus optional `--profile` | `Result<(), String>`           |
| `open_install_guide` | none                       | macOS `open` on the Colima install URL  | `Result<(), String>`           |

The three Colima commands are `async` and hand blocking process work to
`tauri::async_runtime::spawn_blocking`, so the Tauri event loop is not blocked
while Colima runs. Start and stop stream stdout/stderr lines through
`colima-operation-output` events (`{ action, stream, line }`).
`open_install_guide` is synchronous and launches the hard-coded documentation
URL.

### Status flow

1. `get_colima_status` runs `colima status --json`.
2. A zero exit status means the instance is running. The JSON is deserialized
   into `ColimaStatusJson`; `runtime` becomes `container_runtime`, and top-level
   `cpu`, `memory`, and `disk` become the resource fields. Memory and disk are
   byte counts and are formatted for display (for example, `2 GB`).
3. A non-zero exit is treated as a stopped instance only when stdout or stderr
   contains the known `is not running` message. The command then returns
   `ColimaStatus { active: false, ... }`.
4. Any other failure, invalid JSON, or missing status JSON is returned as an
   error and presented as an unavailable state in the UI. Status failures use
   the shared failure formatter, so they include the exit code (when available)
   and labeled stdout/stderr. Missing or zero optional resource fields remain
   `None` and render as `—`.

The serialized Rust field names are already snake_case, which is why the
frontend uses the same names. See [Data shapes](#data-shapes).

### Start and stop flow

`colima_start` accepts an optional `ColimaStartArgs`:

| Field               | CLI flag used by the code at this snapshot |
| ------------------- | ------------------------------------------ |
| `profile`           | `--profile <value>`                        |
| `cpu`               | `--cpus <value>`                           |
| `memory`            | `--memory <value>`                         |
| `disk`              | `--disk <value>`                           |
| `arch`              | `--arch <value>`                           |
| `container_runtime` | `--runtime <value>`                        |
| `mount_type`        | `--mount-type <value>`                     |

`build_start_flags` trims strings, drops empty values, and validates before
spawning: CPU 1–64, memory greater than 0 and at most 512 GB, disk 1–8192 GB,
arch one of `aarch64` or `x86_64`, runtime one of `docker`, `containerd`, or
`incus`, and mount type one of `sshfs`, `9p`, or `virtiofs`. `colima_stop`
accepts only an optional `profile`, passed as `--profile`. Both operations use
the timeout-aware `run_operation_command` and share the `OperationState`
guard; a second concurrent operation is rejected.

`run_operation_command` reads stdout and stderr line by line on reader threads,
emits each non-empty line as a `colima-operation-output` event, and keeps the
last 400 captured lines per stream for an error message. A non-zero exit
returns `Colima <action> failed with exit code N.` plus trimmed, labeled
`stdout:` and `stderr:` sections. If both streams are empty the message still
contains the exit status. An operation that exceeds 30 minutes is killed and
returns a timeout message with whatever partial output was captured.

The UI exposes all start options (including profile); the tray uses Colima
defaults, and Stop still targets the default profile.

### Colima executable resolution

`resolve_colima_path` works in this order:

1. If `COLIMA_PATH` is set, use it only when it points to a file; otherwise
   return a clear error.
2. Otherwise scan the directories in `PATH` for a file named `colima`.
3. If neither finds a file, return an installation hint.

`build_colima_command` wraps the resolved path in `std::process::Command`.
Arguments are passed directly to the executable, never through a shell.

## Data shapes

Rust `ColimaStatus` is serialized with Serde's default field names:

| Field               | Rust type        | TypeScript type  | Meaning                              |
| ------------------- | ---------------- | ---------------- | ------------------------------------ |
| `active`            | `bool`           | `boolean`        | VM is reported running.              |
| `container_runtime` | `Option<String>` | `string \| null` | Runtime from config, when available. |
| `cpu`               | `Option<usize>`  | `number \| null` | Allocated CPUs, when available.      |
| `memory`            | `Option<String>` | `string \| null` | Formatted memory value, e.g. `4 GB`. |
| `disk`              | `Option<String>` | `string \| null` | Formatted disk value, e.g. `100 GB`. |

The TypeScript interface in `src/lib/colima.ts` is hand-written. When changing
the Rust struct, change the TS interface and every field use in the same edit.
Both sides are checked against the shared
`src/fixtures/colima-status.json`: a Rust serialization test and a TypeScript
key-contract test consume the same fixture. All command failures are plain
strings, now formatted with exit code and labeled stdout/stderr by
`format_command_failure`/`format_command_timeout`; they are not structured
error objects.

## Tray and window behavior

- The tray uses the app's default window icon as a template icon, a tooltip,
  and a built menu.
- `spawn_update_tray_items` reads the shared tray item state, runs
  `get_colima_status`, and sets the disabled Status item text to a
  green/red/white dot and the toggle text to Start/Stop. Errors disable the
  toggle and use different labels for a missing CLI vs. another unavailable
  state.
- Tray and window actions both call the same guarded start/stop helpers. A
  window action success emits `colima-status-changed` and refreshes tray
  labels. A tray action success emits the same event, which makes the window
  refresh. Tray failures set a failure label, show the main window, and emit
  `colima-error` so the window can display the persistent action error.
- The window refreshes status on mount, manual refresh, focus/visibility,
  every 10 seconds while visible, after every action, and on
  `colima-status-changed`.
- Start/stop output is streamed through `colima-operation-output`; the window
  activity log is capped at 400 lines and can be copied for a failure report.

## Security and capabilities

- **No shell interpolation.** Colima is invoked via `std::process::Command`
  with separate arguments.
- **Minimal Tauri capability.** `src-tauri/capabilities/default.json` applies
  only `core:default` to the `main` window.
- **Restrictive CSP.** `src-tauri/tauri.conf.json` sets `default-src 'self'`,
  script/style self-only, and `img-src`/`font-src` self plus `data:`.
- **No network or plugin surface** is used by the frontend beyond Tauri's
  invoke mechanism.
- The window title, size (800×600), identifier, bundle targets, icons, and
  build hooks live in `src-tauri/tauri.conf.json`.

## Build configuration

- `src-tauri/tauri.conf.json` runs `pnpm dev` before `tauri dev`, uses
  `http://localhost:1420`, runs `pnpm build` before a production build, and
  embeds `../dist`.
- `vite.config.ts` pins port **1420** with `strictPort: true`, ignores
  `src-tauri/**` in the watcher, and uses port 1421 for HMR when
  `TAURI_DEV_HOST` is set.
- `pnpm build` runs TypeScript (`tsc`) then Vite, producing `dist/`.
- `cargo` produces the Rust binary; `pnpm tauri build` embeds the frontend.

## Current implementation notes

These are facts about the code at this snapshot, useful when reading or
changing it:

- The dashboard, status calls, stop, and tray toggle operate on the default
  Colima profile. The Start options form can pass a different profile to
  `colima start`.
- Status details are read from `colima status --json` (see the flow above).
- Status is fetched on mount, on manual refresh, on focus/visibility, every
  10 seconds while visible, after actions, and on backend events.
- The main window is shown on first launch; later launches start hidden in the
  tray. The tray has a tooltip and template icon.
- The frontend exposes start configuration options; the tray uses defaults.
- Shared state guards reject overlapping operations, and stale status requests
  are ignored by a request counter.

For file-level responsibilities and placement rules see
[project-structure.md](project-structure.md). For commands to run after a
change see [development.md](development.md).
