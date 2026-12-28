# Project structure and code placement

**Snapshot:** 2026-12-26, based on `main` @ `27c22ca`.

## Directory tree (tracked files)

```text
.
├── .github/workflows/
│   ├── release-promotion-guard.yml  # PR-to-release release-promotion-source check
│   └── tauri-build.yaml             # Manual-only Docker build verification (runner unavailable)
├── .husky/pre-commit          # Pre-commit hooks
├── .skills/                   # Repository agent skills (commit, PR, review, review fix, release)
├── docs/                      # This developer documentation
├── public/favicon.svg          # Product favicon served at the site root
├── scripts/
│   ├── release-branch-ruleset.json  # PR-gated, merge-only release ruleset template
│   ├── release-lib.mjs              # Pure release guards and artifact helpers
│   ├── release-lib.node-test.mjs    # Node release-guard tests
│   └── release-macos.mjs            # Local release entry point (draft only)
├── src/                       # React frontend
│   ├── components/
│   │   ├── ActivityPanel.tsx
│   │   ├── AboutUpdates.tsx
│   │   ├── HealthPanel.tsx
│   │   ├── KubernetesFailureGuidance.tsx
│   │   ├── KubernetesPanel.tsx
│   │   ├── LifecycleActions.tsx
│   │   ├── LifecycleDialog.tsx
│   │   ├── PreferencesDialog.tsx
│   │   ├── ProfileSwitcher.tsx
│   │   └── StartOptionsFields.tsx
│   ├── fixtures/colima-list.json
│   ├── fixtures/colima-status.json
│   ├── hooks/
│   │   ├── useAppUpdater.ts
│   │   ├── useColima.ts
│   │   └── usePreferences.ts
│   ├── lib/colima.ts
│   ├── lib/colima.test.ts
│   ├── test/setup.ts
│   ├── App.test.tsx
│   ├── App.css
│   ├── App.tsx
│   ├── main.tsx
│   └── vite-env.d.ts
├── src-tauri/                 # Rust + Tauri backend
│   ├── capabilities/default.json
│   ├── icons/                 # App icons incl. tray-template.png (menu-bar template)
│   ├── src/
│   │   ├── cli.rs
│   │   ├── kubernetes.rs
│   │   ├── lib.rs
│   │   ├── main.rs
│   │   ├── notifications.rs
│   │   └── settings.rs
│   ├── build.rs
│   ├── Cargo.toml
│   ├── Cargo.lock
│   ├── Info.plist
│   └── tauri.conf.json
├── AGENTS.md                  # Rules for AI coding agents
├── CHANGELOG.md               # Versioned release notes read by the release script
├── Dockerfile                 # Reproducible CI verification image
├── README.md                  # Project introduction
├── index.html                 # Vite/React HTML entry
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── tsconfig.json
├── tsconfig.node.json
├── vite.config.ts
├── vitest.config.ts
├── eslint.config.js
├── .prettierrc / .prettierignore
├── .lintstagedrc.json
└── .dockerignore / .gitignore / .vscode/extensions.json
```

## What each part does

| Path                                                    | Responsibility                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.tsx`                                          | React entry point; mounts `<App />` in `StrictMode`.                                                                                                                                                                                                                                                                                                                   |
| `src/App.tsx`                                           | Dashboard composition: profiles, status, setup, onboarding, lifecycle action dialogs, the Preferences dialog, Kubernetes panel wiring, About & updates wiring (`AboutUpdates`, `open_repository`), and error/activity/health wiring.                                                                                                                                   |
| `src/components/`                                       | `ProfileSwitcher`, `StartOptionsFields`, `HealthPanel`, `ActivityPanel`, `KubernetesPanel`, `KubernetesFailureGuidance`, `LifecycleActions`, `LifecycleDialog`, `PreferencesDialog`, and `AboutUpdates` presentational components.                                                                                                                                     |
| `src/hooks/useColima.ts`                                | Status/profile/diagnostic state, six-operation invokes, cancellation, preference-driven polling, events, and last-checked time. `KubernetesPanel` owns its `get_kubernetes_info` loading/error state.                                                                                                                                                                  |
| `src/hooks/usePreferences.ts`                           | Preferences loading with safe defaults, serialized update/reset/setLaunchAtLogin calls, per-control saving/error state, and reload.                                                                                                                                                                                                                                    |
| `src/hooks/useAppUpdater.ts`                            | Manual app-update state machine using `@tauri-apps/plugin-updater` and `@tauri-apps/plugin-process`: check/download/install/restart phases, progress, inline errors.                                                                                                                                                                                                   |
| `src/lib/colima.ts`                                     | Shared types (including `Operation`/`OperationArgsMap`, `Preferences`/`PreferencesPatch`, `KubernetesInfo`) and pure helpers for start forms, preferences defaults/interval validation, Kubernetes preferences/failure classification, phases/cancellation warnings, diagnostics, and redaction.                                                                       |
| `src/App.test.tsx`, `src/lib/colima.test.ts`            | Vitest/RTL coverage for profiles, diagnostics, refresh/cancel, lifecycle confirmations/guards, Kubernetes panel/guidance, the manual About & updates flow, UI state, onboarding, Preferences dialog/behavior, and helpers.                                                                                                                                             |
| `src/test/setup.ts`, `src/fixtures/`                    | DOM matcher setup; captured status/list contract fixtures.                                                                                                                                                                                                                                                                                                             |
| `src/App.css`                                           | All component styles and light/dark colour rules.                                                                                                                                                                                                                                                                                                                      |
| `public/favicon.svg`                                    | Product favicon referenced by `index.html`.                                                                                                                                                                                                                                                                                                                            |
| `scripts/`                                              | `release-macos.mjs` local release entry (`--dry-run`), `release-lib.mjs` pure guard/artifact helpers, `release-lib.node-test.mjs` (43 Node tests), and `release-branch-ruleset.json` ruleset template.                                                                                                                                                                 |
| `src-tauri/src/main.rs`                                 | Native entry: `fix_path_env::fix()`, then calls the library. Keep it a tiny bootstrap.                                                                                                                                                                                                                                                                                 |
| `src-tauri/src/cli.rs`                                  | Pure Colima helpers: status/profile parsing (status carries optional `kubernetes`; the list parser tolerates the field), path inspection, start/stop/lifecycle argument validation and builders, delete-confirmation validation, and option DTOs.                                                                                                                      |
| `src-tauri/src/kubernetes.rs`                           | Read-only Kubernetes helpers: Colima config-base precedence, `colima.yaml` parsing, context/kubeconfig resolution, kubectl PATH lookup, profile-list enrichment, and `KubernetesInfo`.                                                                                                                                                                                 |
| `src-tauri/src/lib.rs`                                  | Tauri builder, plugins (single-instance, autostart, notification, updater, process), commands (including `open_repository`), selected-profile state, shared guarded operation runner/cancel, delete precondition, diagnostics, Kubernetes info/guide commands, preferences (get/update/reset) and launch-at-login commands, notification trigger, tray, window events. |
| `src-tauri/src/settings.rs`                             | `AppSettings`/`SettingsStore` for `<app_config_dir>/settings.json`: preference defaults, partial updates, refresh-interval validation/normalization, reset, unknown-field preservation, and the first-run/window-show decision.                                                                                                                                        |
| `src-tauri/src/notifications.rs`                        | Hidden/minimized-window notification decision (with the `notifications_enabled` gate) and success/failure title/body copy; never includes command output.                                                                                                                                                                                                              |
| `src-tauri/icons/tray-template.png`                     | Dedicated template icon used by the menu-bar tray.                                                                                                                                                                                                                                                                                                                     |
| `src-tauri/tauri.conf.json`                             | App identity, version, window config, CSP, dev/build hooks, bundle targets/icons, updater artifacts and `plugins.updater` (public key, GitHub endpoint, signature requirement).                                                                                                                                                                                        |
| `src-tauri/capabilities/default.json`                   | Tauri permissions for the `main` window (`core:default`, `updater:default`, `process:allow-restart`).                                                                                                                                                                                                                                                                  |
| `src-tauri/Info.plist`                                  | macOS bundle metadata; sets `LSUIElement` so the app has no Dock icon.                                                                                                                                                                                                                                                                                                 |
| `src-tauri/Cargo.toml` / `Cargo.lock`                   | Rust crate (`colima_manager_lib`), Tauri, single-instance/autostart/notification/updater/process plugins, `serde_yaml_ng`, and the `tempfile` dev-dependency.                                                                                                                                                                                                          |
| `package.json` / `pnpm-lock.yaml`                       | Frontend/Tauri/test/release scripts and JS dependencies (including the updater/process plugins). Use `pnpm` only.                                                                                                                                                                                                                                                      |
| `vite.config.ts`                                        | Port 1420, strict port, dev host/HMR, ignores `src-tauri/**` in watch.                                                                                                                                                                                                                                                                                                 |
| `vitest.config.ts`                                      | jsdom test environment and test setup file.                                                                                                                                                                                                                                                                                                                            |
| `tsconfig*.json`                                        | TypeScript project settings; `strict` and unused checks are on.                                                                                                                                                                                                                                                                                                        |
| `eslint.config.js`, `.prettierrc`, `.lintstagedrc.json` | Lint/format configuration and staged-file tasks.                                                                                                                                                                                                                                                                                                                       |
| `.husky/pre-commit`                                     | Runs lint-staged, then `pnpm verify` (the same pipeline as the Dockerfile/CI).                                                                                                                                                                                                                                                                                         |
| `.github/workflows/`                                    | Manual-only Docker verification plus the `pull_request` `release-promotion-source` guard (no CI release build).                                                                                                                                                                                                                                                        |
| `Dockerfile`                                            | Container recipe used by CI for the full verification pipeline.                                                                                                                                                                                                                                                                                                        |
| `.skills/`                                              | Local skill definitions for commit, PR, review, review-fix, and release workflows.                                                                                                                                                                                                                                                                                     |
| `docs/`                                                 | Tracked architecture, structure, development, and agent documentation.                                                                                                                                                                                                                                                                                                 |
| `AGENTS.md`                                             | Repository-wide rules for AI agents; conventions take precedence.                                                                                                                                                                                                                                                                                                      |
| `CHANGELOG.md`                                          | Versioned release notes; the release script requires a non-empty section for the current version.                                                                                                                                                                                                                                                                      |

### Local-only and generated paths

These are ignored and must not be committed:

- `node_modules/`, `dist/` — installed JS dependencies and frontend build output.
- `src-tauri/target/` — Cargo build artifacts.
- `src-tauri/gen/` — generated Tauri schemas.
- `.husky/_/` — installed hook shim.
- `.release-artifacts/` — local-only release staging (assets, notes, `latest.json`); never commit it.
- `audit/` — local-only review notes and progress tracker (present on this
  machine only). Never stage or reference it from tracked docs.
- `.env`, `.env.*` — environment files.

## Where new code should go

Use the smallest place that matches the change. Keep a change focused; do not
mix a refactor with a behaviour change unless the task needs it.

| If you are changing…                      | Put it in…                                                                                                                                  | Also update…                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A Tauri command or orchestration          | `src-tauri/src/lib.rs`                                                                                                                      | `tauri::generate_handler![]` and [architecture.md](architecture.md)           |
| Pure Colima parsing, validation, or flags | `src-tauri/src/cli.rs`                                                                                                                      | unit tests and [architecture.md](architecture.md)                             |
| Kubernetes config/file/PATH inspection    | `src-tauri/src/kubernetes.rs`                                                                                                               | `KubernetesInfo` TS type, panel/tests, and [architecture.md](architecture.md) |
| A React component, state, or UI text      | `src/App.tsx` (or a new file under `src/`, see below)                                                                                       | styles and affected docs                                                      |
| Styling                                   | `src/App.css` (or CSS imported by a new component)                                                                                          | —                                                                             |
| A new frontend asset                      | `public/` for files served by absolute path; `src/assets/` for imported assets if needed                                                    | any references                                                                |
| Window, CSP, title, size, bundle settings | `src-tauri/tauri.conf.json`                                                                                                                 | [architecture.md](architecture.md)                                            |
| Tauri permissions                         | `src-tauri/capabilities/default.json`                                                                                                       | [architecture.md](architecture.md)                                            |
| macOS bundle metadata                     | `src-tauri/Info.plist`                                                                                                                      | [architecture.md](architecture.md)                                            |
| A Rust dependency                         | `src-tauri/Cargo.toml`; commit the updated `Cargo.lock`                                                                                     | checks in [development.md](development.md)                                    |
| A JS dependency                           | `package.json` + `pnpm-lock.yaml` (`pnpm add …`)                                                                                            | checks in [development.md](development.md)                                    |
| A script/tool/check                       | `package.json` scripts or the relevant config file                                                                                          | [development.md](development.md) and `AGENTS.md` if agents are affected       |
| CI verification automation                | `.github/workflows/tauri-build.yaml` (and `Dockerfile` for the verification image)                                                          | [development.md](development.md)                                              |
| Local release tooling                     | `scripts/release-*.mjs`, `scripts/release-branch-ruleset.json`, `.github/workflows/release-promotion-guard.yml`, and `package.json` scripts | Node tests and [development.md](development.md)                               |
| Updater configuration                     | `src-tauri/tauri.conf.json` (`plugins.updater`, `createUpdaterArtifacts`) and the window capability                                         | [architecture.md](architecture.md)                                            |
| Repository skill/workflow rules           | `.skills/<skill-name>/`                                                                                                                     | `AGENTS.md` if setup/commands change                                          |
| Tracked developer documentation           | `docs/`                                                                                                                                     | —                                                                             |
| Private review notes/progress             | `audit/` only (ignored, local)                                                                                                              | `audit/progress.md`                                                           |

### Backend placement rules

- Add `#[tauri::command]` functions to `src-tauri/src/lib.rs` today, and
  register every one in `tauri::generate_handler![]`. An unregistered command
  cannot be invoked from the frontend.
- Keep pure status parsing, executable lookup, argument validation, and start
  flag building in `src-tauri/src/cli.rs` (plus stop/lifecycle flag builders and
  delete-confirmation validation); read-only Kubernetes config-base, YAML,
  context/kubeconfig, and `kubectl` PATH inspection lives in `kubernetes.rs`.
  Command orchestration, the shared guarded operation runner, tray, and window
  lifecycle stay in `lib.rs`. Startup settings live in `settings.rs`;
  notification gating/copy lives in `notifications.rs`.
- Keep Kubernetes queries read-only: `get_kubernetes_info` must read the
  profile config, check kubeconfig existence, and inspect `PATH` without
  spawning `colima` or `kubectl`. It defaults to `SelectedProfile`. Its config
  lookup follows Colima's precedence (existing `COLIMA_HOME`, existing
  `~/.colima`, `XDG_CONFIG_HOME/colima`, then `~/.colima`), and
  `load_colima_profiles` uses the same parser to enrich
  `ColimaProfile.kubernetes` from profile config. The Kubernetes start flag is
  tri-state in `cli.rs`: true → one `--kubernetes` token, false → one
  `--kubernetes=false` token, `None` → omitted; never `--kubernetes=true`.
- Initialize the single-instance plugin before any other plugin, then the
  autostart (`MacosLauncher::LaunchAgent` on macOS), notification, updater, and
  process plugins. Single-instance, autostart, and notification stay Rust-only
  with no JS packages or capability permissions. The updater and process
  plugins are the intentional JS exception: they are initialized in `lib.rs`
  and called from `useAppUpdater` through the JS packages, with
  `updater:default` and `process:allow-restart` in
  `capabilities/default.json`. Notification permission is managed in macOS
  System Settings.
- Keep updates manual and minisign-signed: only `useAppUpdater` calls `check` on
  **Check for updates** (never on mount or a timer), `downloadAndInstall` only
  after **Download and install update**, and `relaunch` only after **Restart
  now**. Keep install/restart disabled while a Colima operation is busy and
  errors inline. Keep the `plugins.updater` endpoint on the GitHub
  `latest.json` URL, the embedded public key, `requireSignedVersion: true`,
  `bundle.createUpdaterArtifacts: true`, and the updater/process JS plugin
  versions. The updater private key is outside the repo
  (`~/.tauri/colima-manager.key`) and never belongs in docs or logs.
- Keep release tooling split the same way: pure guards/helpers in
  `scripts/release-lib.mjs`, orchestration in `scripts/release-macos.mjs`, and
  tests in `scripts/release-lib.node-test.mjs`; keep
  `scripts/release-branch-ruleset.json` aligned with the release ruleset, and
  keep `.github/workflows/release-promotion-guard.yml` running on
  `pull_request` targeting `release` with its `release-promotion-source`
  job/check name. Promotion is a `main → release` PR merged with a merge
  commit (not squash/rebase), so SHAs legitimately differ while the release
  tree equals `main`'s tree; never update `release` directly and never add
  release-only commits. Releases only run from a clean `release` checkout at
  `origin/release` whose tree matches `origin/main`, are draft-only, and never
  publish automatically. Release-related changes (tooling, docs/skills,
  version/changelog) land on `main` first and promote through that PR flow.
  The active ruleset requires the check from GitHub Actions integration id
  15368 and a merge-only `pull_request` rule, with no required linear history.
  GitHub enforced the check when the PR merged; the post-merge script does not
  look for a check run on the release merge SHA. GitHub Releases is the only
  distribution channel: local app/DMG builds are unsigned or Tauri default
  ad-hoc (no Apple Developer ID signing/notarization), and Gatekeeper may warn
  on first launch. At this snapshot `release` is protected and 0.2.0 is
  released; the live ruleset still needs its rollout update to merge-only
  allowed methods and removal of `required_linear_history`; do not weaken or
  bypass it.
- Persist preferences through `SettingsStore` in
  `<app_config_dir>/settings.json`: keep snake_case fields and these defaults:
  `open_window_at_launch: false`, `auto_refresh: true`,
  `refresh_interval_seconds: 10`, `notifications_enabled: true`,
  `confirm_before_stop: true`. Preserve unknown fields on update and reset;
  accept partial patches (5..=300 for the interval) through
  `update_preferences`, reset the five fields with `reset_preferences`, and
  normalize an invalid stored interval to 10. `launch_at_login` is OS-managed
  by the autostart plugin, is not in `settings.json`, and is changed only by
  `set_launch_at_login` (not by `update_preferences`). The dialogs read all of
  this through the unified `Preferences` snapshot.
- Any blocking CLI work belongs inside `spawn_blocking` (follow the existing
  async command pattern). Do not block the Tauri event loop.
- Build `Command` arguments individually (`cmd.arg("--flag").arg(value)`), never
  by constructing a shell string. Trim/validate optional string inputs as the
  existing code does.
- Lifecycle safety is layered: the UI requires explicit confirmation for
  lifecycle actions (typed profile name for Delete, warned Force stop when the
  Stop dialog is shown), `colima_delete` re-validates the name and stopped state
  under the operation lock, invalid-state actions stay disabled, and all
  operations use `run_guarded_operation` with the shared activity log,
  cancellation, and timeout. Stop honors `confirm_before_stop`; when it is off,
  Stop directly invokes a graceful stop with `force: false` and no dialog.
- The backend owns all `colima` interaction. The React layer must not spawn
  processes or access the filesystem directly; its only JS plugin calls are the
  updater/process calls in `useAppUpdater`.
- Keep shared fields in sync with the TypeScript interfaces in
  `src/lib/colima.ts` (`ColimaStatus`, `ColimaProfile`, `KubernetesInfo`,
  `Preferences`/`PreferencesPatch`, diagnostics) and the shared fixtures used by
  both sides' tests.

`src-tauri/src/cli.rs` holds the pure Colima parsing/argument layer,
`kubernetes.rs` the read-only Kubernetes config/file/PATH helpers,
`settings.rs` the preference settings store, and `notifications.rs`
notification helpers. If `lib.rs` grows further, introduce focused sibling
modules (for example `commands.rs` or `tray.rs`), re-export what `run()` needs,
and update this document in the same change.

### Frontend placement rules

- `src/App.tsx` composes the UI and owns small view-state concerns (form values,
  new-profile visibility, onboarding, preferences dialog visibility). Data
  loading, operations, polling, and events belong in `src/hooks/useColima.ts`;
  preferences loading/saving belongs in `src/hooks/usePreferences.ts`; app
  update state belongs in `src/hooks/useAppUpdater.ts`; shared types and pure
  helpers belong in `src/lib/colima.ts`.
- Reusable view pieces already live in `src/components/` (PascalCase files).
- Use `invoke` from `@tauri-apps/api/core` only; the command names are
  `get_colima_status`, `get_kubernetes_info`, `list_colima_profiles`,
  `set_selected_profile`, `cancel_colima_operation`, `get_diagnostics`,
  `colima_start`, `colima_stop`, `colima_restart`, `colima_update`,
  `colima_prune`, `colima_delete`, `open_install_guide`, `open_update_guide`,
  `open_kubernetes_guide`, `open_k3s_requirements`, `open_repository`,
  `get_preferences`, `update_preferences`, `reset_preferences`, and
  `set_launch_at_login`. The old `get_macos_settings` and
  `set_open_window_at_launch` commands are gone.
- The only Tauri JS-plugin surface is `check`/`downloadAndInstall` from
  `@tauri-apps/plugin-updater` and `relaunch` from
  `@tauri-apps/plugin-process` inside `useAppUpdater`, used by `AboutUpdates`.
  Do not add other JS plugin packages or invoke paths for them. Keep checks
  user-triggered only, with separate explicit install and restart, inline
  errors, busy-disabled install/restart, and progress states.
- The header **Preferences** dialog uses `usePreferences` for its loading,
  per-control saving/error state, update, reset, and launch-at-login calls. It
  stays available when Colima is missing or unavailable; it shows a loading
  state and a load error with **Retry**, and each control applies the value the
  backend returns while keeping its previous value on failure. Safe defaults
  drive behavior until preferences load. The **Default profile** select calls
  the shared `selectProfile` path; it is not a separately stored preference.
  Reset is a confirmed operation that also selects `default` or the first
  profile when possible and returns launch at login to off.
- The **About & updates** card lives in `AboutUpdates` and renders after
  `HealthPanel` with the dashboard, even when Colima is unavailable. It shows
  the diagnostics app/Colima versions, the repository link via
  `open_repository`, and the manual update controls. Keep `useAppUpdater` free
  of mount/timer checks and automatic install or relaunch.
- The selected profile's Kubernetes UI lives in `KubernetesPanel`, with
  `KubernetesFailureGuidance` for classified start failures. Keep
  `StartOptions.kubernetes` tri-state (`inherit`/`enable`/`disable`) and its
  per-profile persistence in `App.tsx`; do not add a Kubernetes toggle to
  `StartOptionsFields`. Keep live `status.kubernetes` separate from saved config
  `KubernetesInfo.enabled`, and normalize a `+k3s` runtime suffix for support
  checks and start args.
- Lifecycle controls live in `LifecycleActions`/`LifecycleDialog`. They call the
  existing `runAction` path and operation state; do not add a parallel busy flag
  or bypass the confirmation dialogs. While busy, `LifecycleDialog` exposes
  Cancel operation through the same `cancelOperation` hook state as
  `ActivityPanel`.
- Keep visual styles in `App.css` unless a new component brings its own CSS
  module; do not add global CSS that shadows existing classes.
- Preserve the `prefers-color-scheme: dark` rules for new UI.
- Updater minisign signing is not app config: the public key is in `tauri.conf.json`,
  while the private key lives at `~/.tauri/colima-manager.key` (or
  `TAURI_SIGNING_PRIVATE_KEY` for the release script) and is never committed.
  Release tags equal the bare version, and `CHANGELOG.md` supplies the notes.
  Keep the version in `package.json`, `src-tauri/Cargo.toml`,
  `src-tauri/tauri.conf.json`, and `CHANGELOG.md` in sync.

### Configuration and conventions

- Use **pnpm**, not npm or yarn.
- TypeScript is strict with `noUnusedLocals` and `noUnusedParameters`; remove
  unused values rather than disabling checks.
- Rust functions are snake_case; structs/types are PascalCase. Tauri command
  names are snake_case strings from the frontend's point of view.
- Serde preserves Rust field names by default; do not add camelCase renaming
  without updating both sides.
- The Rust library crate name is `colima_manager_lib`; the npm package is
  `colima-manager`. Use the correct one for the context.
- Port 1420 is fixed in both `vite.config.ts` and `tauri.conf.json`; port 1421
  is used only for HMR when `TAURI_DEV_HOST` is set.
- Keep configuration in the place Tauri expects: Tauri/window config in
  `tauri.conf.json`, runtime preferences in
  `<app_config_dir>/settings.json` via `SettingsStore`, permissions in
  `capabilities/`, macOS metadata in `Info.plist`, Vite settings in
  `vite.config.ts`.

## Adding a new top-level folder

Before creating a new top-level directory, check whether an existing one fits.
If a new folder is justified:

1. Give it one clear purpose.
2. Add it to this tree and to the responsibility table.
3. Add ignore rules if it contains generated or local-only output.
4. Mention it in `AGENTS.md` if agents must know about it.
