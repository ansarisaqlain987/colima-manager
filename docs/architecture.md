# Architecture

**Snapshot:** 2026-12-25, `main` @ `26160a9`.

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
React UI (App.tsx)
   │  invoke("get_colima_status")
   │  invoke("colima_start" | "colima_stop")
   ▼
Tauri commands in src-tauri/src/lib.rs
   │  spawn_blocking(Command::new(resolved colima))
   ▼
colima status / colima show --json / colima start / colima stop
   │  stdout + stderr
   ▼
Rust structs / Result<_, String> ──► React state / error banner
```

The tray menu is built in Rust. Its **Start/Stop Colima** item can call the
same command functions without involving the React UI.

## Startup and lifecycle

1. [`src-tauri/src/main.rs`](../src-tauri/src/main.rs) calls
   `fix_path_env::fix()` so a Finder-launched app sees the login shell's
   `PATH`, then calls `colima_manager_lib::run()`.
2. [`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) builds the Tauri app. In
   `setup`, it hides the `main` window, builds the tray icon and menu, and
   schedules an initial status check to set the tray labels.
3. The tray menu contains **Open App**, a disabled **Status** item, a
   **Start Colima** / **Stop Colima** toggle, and **Quit**.
4. `Open App` shows, unminimizes, and focuses the window. `Quit` sets the
   process's exit flag and exits.
5. The toggle disables itself, re-checks status in an async task, runs start or
   stop, then refreshes the tray labels. It does not show a window.
6. `CloseRequested` on a window is intercepted: the close is prevented and the
   window is hidden instead. The app keeps running in the menu bar.
7. `RunEvent::ExitRequested` is prevented unless the tray's Quit handler set
   the exit flag. At this snapshot, tray **Quit** is therefore the normal exit
   path.

The app declares itself as a macOS accessory application (`LSUIElement` in
[`src-tauri/Info.plist`](../src-tauri/Info.plist)): it has no Dock icon. On
first launch the window is hidden, so the tray icon is the entry point.

## Frontend

### Entry and components

- [`src/main.tsx`](../src/main.tsx) mounts `<App />` inside React
  `StrictMode` to `#root`.
- [`src/App.tsx`](../src/App.tsx) contains all current UI and state. There are
  no separate component files yet.
- [`src/App.css`](../src/App.css) contains all styling, including a
  `prefers-color-scheme: dark` variant.
- [`index.html`](../index.html) provides the root element and page title.

### State in `App.tsx`

| State                            | Purpose                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `status: ColimaStatus \| null`   | Last successful result from `get_colima_status`.                                   |
| `loading: boolean`               | Initial status request still running. Shows a full-page loading state.             |
| `actionLoading` + `activeAction` | A `start` or `stop` command is in flight and which button should show its spinner. |
| `error: string \| null`          | Latest status or action error; rendered in the error banner.                       |

`fetchStatus()` invokes `get_colima_status` and updates `status`/`error`.
It runs on mount, when the user refreshes, and after every action.

`handleAction(action)` invokes `` `colima_${action}` `` (that is,
`colima_start` or `colima_stop`) with no arguments, then calls `fetchStatus()`
in its `finally` block.

### Rendering

- While `loading` is true: full-page spinner with "Checking Colima status...".
- Otherwise: title, optional error banner, and one status card.
- `status.active === true`: status dot says **Running**, the **Stop** button is
  shown, and four spec tiles may show CPUs, Memory, Disk, and Runtime. Missing
  values show `—`; the Runtime tile is omitted when `container_runtime` is null.
- `!status.active`: status says **Stopped**, **Start** is shown, and a hint
  says to click Start.
- A refresh icon sits in the card header, a **Refresh Status** button sits in
  the running card body, and a **Refresh Status** text link sits in the footer.

The frontend talks only to the three registered Tauri commands. It never spawns
processes, opens sockets, or reads files itself.

## Backend commands

[`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs) defines the commands and
registers them with `tauri::generate_handler![...]`.

| Command             | Arguments                  | What it runs                                                                  | Returns                        |
| ------------------- | -------------------------- | ----------------------------------------------------------------------------- | ------------------------------ |
| `get_colima_status` | none                       | `colima status`, then `colima show --json` when it detects a running instance | `Result<ColimaStatus, String>` |
| `colima_start`      | optional `ColimaStartArgs` | `colima start` plus any supplied flags                                        | `Result<(), String>`           |
| `colima_stop`       | optional `ColimaStopArgs`  | `colima stop` plus optional `--profile`                                       | `Result<(), String>`           |

All three commands are `async` and hand blocking process work to
`tauri::async_runtime::spawn_blocking`, so the Tauri event loop is not blocked
while Colima runs.

### Status flow

1. `get_colima_status` runs `colima status` and inspects its output. Output is
   taken from stdout when non-empty, otherwise from stderr.
2. It considers the VM active when that text equals `running` or contains
   `colima is running`.
3. When active, it runs `colima show --json` and deserializes the result into
   `ColimaConfig`:
   - `container.runtime` becomes `container_runtime`.
   - top-level `cpu`, `memory`, and `disk` become the resource fields. The
     `memory` and `disk` numbers are formatted as `GB` when at least 1,
     otherwise as `MB` after multiplying by 1024.
4. If the details command fails or the JSON does not deserialize, the resource
   fields stay `None`; the command still returns an `Ok(ColimaStatus)`.

The serialized Rust field names are already snake_case, which is why the
frontend uses the same names. See [Data shapes](#data-shapes).

### Start and stop flow

`colima_start` accepts an optional `ColimaStartArgs`:

| Field               | CLI flag used by the code at this snapshot |
| ------------------- | ------------------------------------------ |
| `profile`           | `--profile <value>`                        |
| `cpu`               | `--cpu <value>`                            |
| `memory`            | `--memory <value>`                         |
| `disk`              | `--disk <value>`                           |
| `arch`              | `--arch <value>`                           |
| `container_runtime` | `--runtime <value>`                        |
| `mount_type`        | `--mount-type <value>`                     |

String options are trimmed; empty strings become `None`. `colima_stop` accepts
only an optional `profile`, passed as `--profile`. Both use
`run_blocking_command`, which returns `Err(trimmed stderr)` on a non-zero exit.
The UI currently invokes both commands without arguments.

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

The TypeScript interface at the top of `App.tsx` is hand-written. When changing
the Rust struct, change the TS interface and every field use in the same edit.
All command failures are currently plain strings, not structured error objects.

## Tray and window behavior

- The tray uses the app's default window icon and a built menu. There is no
  separate tray status icon or tooltip in the current code.
- `spawn_update_tray_item` runs `get_colima_status` in an async task and then
  sets the disabled Status item text to a green/red/white dot and the toggle
  text to Start/Stop. On an error it shows "Colima not present" and disables
  the toggle.
- The toggle disables itself while its task runs and changes its label to
  "Starting..." or "Stopping..." during the operation. It runs
  `colima_start(None)` or `colima_stop(None)`, then calls
  `spawn_update_tray_item` again.
- The window action path and tray action path are independent; the tray is not
  refreshed by a window action, and the window is not refreshed by a tray
  action.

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

- The dashboard, status calls, and tray toggle all operate on the default
  Colima profile. Start/stop accept an optional `profile`, but the UI never
  sends one.
- Status details are read from `colima show --json` (see the flow above).
- Status is fetched on mount, on manual refresh, and after window actions;
  there is no polling or focus-based refresh.
- The app starts hidden and must be shown from the tray.
- The frontend calls start/stop with no configuration options.

For file-level responsibilities and placement rules see
[project-structure.md](project-structure.md). For commands to run after a
change see [development.md](development.md).
