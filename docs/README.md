# Colima Manager — developer documentation

This folder is the tracked guide for people and AI coding agents changing
Colima Manager. It explains how the current application works, where code
belongs, and what to run after making a change.

> **Conventions first:** read [`../AGENTS.md`](../AGENTS.md). Its repository
> rules take precedence. If this documentation and the code disagree, trust the
> code and update the docs in the same change.

**Documentation snapshot:** 2026-12-26, based on `main` @ `6cf1239`.

## Read in this order

1. [`../AGENTS.md`](../AGENTS.md) — repository rules, skills, and commands.
2. [architecture.md](architecture.md) — how the desktop app is wired together.
3. [project-structure.md](project-structure.md) — folder map and where code goes.
4. [development.md](development.md) — setup, run, and post-change checks.
5. [agent-guide.md](agent-guide.md) — task recipes and guardrails for AI agents.

## Documents

| Document                                     | What it covers                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------- |
| [architecture.md](architecture.md)           | Frontend/backend flow, commands, tray and window lifecycle, security, data flow.  |
| [project-structure.md](project-structure.md) | Directory tree, file responsibilities, and placement rules for new code.          |
| [development.md](development.md)             | Prerequisites, daily commands, and exactly what to run after each type of change. |
| [agent-guide.md](agent-guide.md)             | Orientation, invariants, common recipes, guardrails, and a done checklist.        |

## What this repository is

- A **macOS menu-bar desktop app** for managing a local
  [Colima](https://github.com/abiosoft/colima) VM.
- Built with **Tauri 2**: a React 19 + TypeScript 5.8 + Vite 7 frontend in
  `src/`, and a Rust backend in `src-tauri/`.
- The frontend invokes profile, diagnostics, operation, Kubernetes, guide, and
  preferences commands: `get_colima_status`, `get_kubernetes_info`,
  `list_colima_profiles`, `set_selected_profile`, `cancel_colima_operation`,
  `get_diagnostics`, `colima_start`, `colima_stop`, `colima_restart`,
  `colima_update`, `colima_prune`, `colima_delete`, `open_install_guide`,
  `open_update_guide`, `open_kubernetes_guide`, `open_k3s_requirements`,
  `get_preferences`, `update_preferences`, `reset_preferences`, and
  `set_launch_at_login`. The old `get_macos_settings` and
  `set_open_window_at_launch` commands are gone. The backend runs the user's
  `colima` CLI and returns typed status/profile, Kubernetes, or preferences
  data, or error detail strings.
- It is an accessory app (`LSUIElement`): it has no Dock icon and lives in the
  menu bar. The first launch always shows its window; later launches show it
  only when **Open window at launch** is enabled (default off). The tray
  menu's **Open App** item shows the window again, and closing the window hides
  it. A second launch or macOS reopen shows and focuses the existing window.
- The **Preferences** dialog opens from the header and remains available when
  Colima is missing. It controls **Auto-refresh** and its 5–300 second interval
  (default 10), **Background notifications** (default on), **Confirm before
  stopping** (default on), the **Default profile** (the shared selected-profile
  state, not a separate file), **Launch at login** (macOS `LaunchAgent`
  autostart), and **Open window at launch**. It shows the
  `<app_config_dir>/settings.json` path with copy, plus **Reset to defaults**
  with confirmation; reset clears the five persisted fields, turns off launch
  at login, and returns the selection to `default` or the first profile when
  possible. Operations that finish while the window is hidden or
  minimized post a success/failure notification only when background
  notifications are enabled; macOS System Settings manages notification
  permission. The tray uses a dedicated template icon, shows
  `Colima Manager — <profile>: Running|Stopped|Unavailable` in its tooltip, and
  has a **Refresh** item.
- It manages multiple Colima profiles: a selected profile drives status,
  start/stop, lifecycle, and tray actions and survives restart. The UI includes
  a new-profile flow, prefilled start options and presets, live refresh with a
  stale state, an activity drawer with cancellation, and a health/diagnostics
  panel. A **Lifecycle actions** card offers confirmed restart, runtime update,
  cache prune, and profile delete operations; stopped/running requirements are
  enforced in the UI, Delete requires typing the profile name, and Stop and
  Restart surface Kubernetes warnings. Prune clears the shared cache used by
  all profiles, Delete removes container runtime data too, and Stop offers a
  warned force-stop option.
- The selected profile's **Kubernetes** panel separates live status
  (`status.kubernetes`) from the saved `kubernetes.enabled` setting used for the
  next start. Its per-profile tri-state switch chooses inherit, enable, or
  disable for the next start; it is locked while the profile runs and when the
  runtime is unsupported. The read-only `get_kubernetes_info` data supplies the
  context name, kubeconfig path, version, port, and warnings for missing
  kubeconfig or `kubectl`, with a `kubectl` PATH-existence check and Kubernetes
  start-failure guidance.
- Rust and Vitest tests, including a shared Rust↔TypeScript status fixture,
  run through `pnpm verify`. See [development.md](development.md#testing).

## Quick start

```bash
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` builds and launches the real desktop app. `pnpm dev` starts
only the browser frontend, where Tauri commands are unavailable. After making
a change, use the checklist in [development.md](development.md#after-changing-code).

## Keeping these docs current

Documentation is part of the change. Update the matching file whenever
behaviour, commands, structure, or tooling changes:

- **Architecture or command flow changed?** Update [architecture.md](architecture.md).
- **Files moved, added, or new kinds of code introduced?** Update
  [project-structure.md](project-structure.md).
- **Script, dependency, tooling, or check added/changed?** Update
  [development.md](development.md).
- **Agent workflow or repository rule changed?** Update
  [agent-guide.md](agent-guide.md) and/or [`../AGENTS.md`](../AGENTS.md).

Local review notes are kept outside version control and are not part of this
documentation set.
