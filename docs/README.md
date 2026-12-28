# Colima Manager — developer documentation

This folder is the tracked guide for people and AI coding agents changing
Colima Manager. It explains how the current application works, where code
belongs, and what to run after making a change.

> **Conventions first:** read [`../AGENTS.md`](../AGENTS.md). Its repository
> rules take precedence. If this documentation and the code disagree, trust the
> code and update the docs in the same change.

**Documentation snapshot:** 2026-12-26, based on `main` @ `27c22ca`.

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
- The frontend invokes profile, diagnostics, operation, Kubernetes, guide,
  repository, and preferences commands: `get_colima_status`, `get_kubernetes_info`,
  `list_colima_profiles`, `set_selected_profile`, `cancel_colima_operation`,
  `get_diagnostics`, `colima_start`, `colima_stop`, `colima_restart`,
  `colima_update`, `colima_prune`, `colima_delete`, `open_install_guide`,
  `open_update_guide`, `open_kubernetes_guide`, `open_k3s_requirements`,
  `open_repository`, `get_preferences`, `update_preferences`,
  `reset_preferences`, and `set_launch_at_login`. The old
  `get_macos_settings` and `set_open_window_at_launch` commands are gone. The
  backend runs the user's `colima` CLI and returns typed status/profile,
  Kubernetes, or preferences data, or error detail strings. The About &
  updates card also calls the `@tauri-apps/plugin-updater` and
  `@tauri-apps/plugin-process` JS APIs; there are twenty-one registered
  commands.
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
- The **About & updates** card (`AboutUpdates` + `useAppUpdater`) is shown with
  the dashboard even while Colima is missing or unavailable. It shows app and
  Colima versions, **View repository** (through `open_repository`), and
  **Check for updates**. Checking is manual only (never on mount or a timer):
  an available update shows version, release date, and notes;
  **Download and install update** is a separate action with progress events;
  after install a separate **Restart now** uses plugin-process `relaunch()`.
  Check/install/restart errors are inline, and install/restart are disabled
  while a Colima operation is busy. The updater uses the GitHub `latest.json`
  endpoint, the embedded public key, and `requireSignedVersion: true`. Version
  0.2.0 is the first updater-capable release; 0.1.0 needs a manual DMG install.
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
- **Releases are manual, local macOS releases from a PR-gated content-mirror
  `release` branch**, distributed through GitHub Releases only. There is no
  App Store, TestFlight, or Apple-hosted distribution. Every change lands on
  `main` first, including release tooling, docs/skills, and version/changelog
  updates; `main` is never a packaging branch, release-only commits are
  forbidden, and nothing updates `release` directly. A promotion is a
  `main → release` pull request merged with a merge commit (not squash or
  rebase): release SHAs legitimately differ from `main`, while the release
  content/tree must equal `main`'s tree at promotion time.
  `.github/workflows/release-promotion-guard.yml` runs only on pull requests
  targeting `release`, with read-only contents permission, no secrets, and no
  build/publish steps. Its `release-promotion-source` check requires this
  repository's `main` head to equal the current `origin/main` and verifies
  that `origin/release` has no content changes outside `main` since the
  merge-base. The active ruleset requires that GitHub Actions check
  (integration id 15368), a merge-only `pull_request` rule, signed commits,
  deletion/non-fast-forward protection, active enforcement, and empty bypass
  actors; linear history is not required. GitHub enforces the required check
  when the PR merges. `pnpm release:macos` requires a clean `release` checkout
  whose HEAD equals `origin/release` and whose tree matches `origin/main`, the
  active ruleset (it does not look for a check run on the release merge SHA),
  agreeing versions with a newer version and matching `CHANGELOG.md` notes,
  the updater minisign key (`TAURI_SIGNING_PRIVATE_KEY`, default
  `~/.tauri/colima-manager.key`), and no existing release, draft, or
  repository tag at the same commit SHA. It builds the unsigned (or Tauri
  default ad-hoc) `.app`, DMG, `.app.tar.gz`, `.sig`, and `latest.json`, then
  creates a **draft** only. No Apple Developer ID signing or notarization is
  required or performed. Gatekeeper may warn or block the first direct launch;
  users may need to right-click Open, approve the app in System Settings, or
  clear the quarantine attribute with `xattr`. There is no auto publish. At
  this snapshot `release` is protected and 0.2.0 is released; the live ruleset
  still needs its rollout update to the template (merge-only
  `allowed_merge_methods` and removal of `required_linear_history`). Land this
  change on `main`, apply the updated template, then promote it through a
  `main → release` PR merged with a merge commit.
- Rust (61), Vitest (125), and Node release-guard (43) tests, including a shared
  Rust↔TypeScript status fixture, run through `pnpm verify`. See
  [development.md](development.md#testing).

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
