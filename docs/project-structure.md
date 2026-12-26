# Project structure and code placement

**Snapshot:** 2026-12-26, based on `main` @ `f2cd46d`.

## Directory tree (tracked files)

```text
.
├── .github/workflows/
│   ├── release-macos.yml      # Manual macOS release workflow
│   └── tauri-build.yaml       # Manual-only Docker build verification (runner unavailable)
├── .husky/pre-commit          # Pre-commit hooks
├── .skills/                   # Repository agent skills (commit, PR, review, review fix, release)
├── docs/                      # This developer documentation
├── public/favicon.svg          # Product favicon served at the site root
├── src/                       # React frontend
│   ├── components/
│   │   ├── ActivityPanel.tsx
│   │   ├── HealthPanel.tsx
│   │   ├── KubernetesFailureGuidance.tsx
│   │   ├── KubernetesPanel.tsx
│   │   ├── LifecycleActions.tsx
│   │   ├── LifecycleDialog.tsx
│   │   ├── MacosSettingsPanel.tsx
│   │   ├── ProfileSwitcher.tsx
│   │   └── StartOptionsFields.tsx
│   ├── fixtures/colima-list.json
│   ├── fixtures/colima-status.json
│   ├── hooks/useColima.ts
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

| Path                                                    | Responsibility                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.tsx`                                          | React entry point; mounts `<App />` in `StrictMode`.                                                                                                                                                                                                                               |
| `src/App.tsx`                                           | Dashboard composition: profiles, status, setup, onboarding, lifecycle action dialogs, macOS settings, Kubernetes panel wiring, error/activity/health wiring.                                                                                                                       |
| `src/components/`                                       | `ProfileSwitcher`, `StartOptionsFields`, `HealthPanel`, `ActivityPanel`, `KubernetesPanel`, `KubernetesFailureGuidance`, `LifecycleActions`, `LifecycleDialog`, and `MacosSettingsPanel` presentational components.                                                                |
| `src/hooks/useColima.ts`                                | Status/profile/diagnostic state, six-operation invokes, cancellation, polling, events, and last-checked time. The macOS settings panel owns its load/save state; `KubernetesPanel` owns its `get_kubernetes_info` loading/error state.                                             |
| `src/lib/colima.ts`                                     | Shared types (including `Operation`/`OperationArgsMap`, `MacosSettings`, `KubernetesInfo`) and pure helpers for start forms, Kubernetes preferences/failure classification, phases/cancellation warnings, diagnostics, and redaction.                                              |
| `src/App.test.tsx`, `src/lib/colima.test.ts`            | Vitest/RTL coverage for profiles, diagnostics, refresh/cancel, lifecycle confirmations/guards, Kubernetes panel/guidance, UI state, onboarding, macOS settings, and helpers.                                                                                                       |
| `src/test/setup.ts`, `src/fixtures/`                    | DOM matcher setup; captured status/list contract fixtures.                                                                                                                                                                                                                         |
| `src/App.css`                                           | All component styles and light/dark colour rules.                                                                                                                                                                                                                                  |
| `public/favicon.svg`                                    | Product favicon referenced by `index.html`.                                                                                                                                                                                                                                        |
| `src-tauri/src/main.rs`                                 | Native entry: `fix_path_env::fix()`, then calls the library. Keep it a tiny bootstrap.                                                                                                                                                                                             |
| `src-tauri/src/cli.rs`                                  | Pure Colima helpers: status/profile parsing (status carries optional `kubernetes`; the list parser tolerates the field), path inspection, start/stop/lifecycle argument validation and builders, delete-confirmation validation, and option DTOs.                                  |
| `src-tauri/src/kubernetes.rs`                           | Read-only Kubernetes helpers: Colima config-base precedence, `colima.yaml` parsing, context/kubeconfig resolution, kubectl PATH lookup, profile-list enrichment, and `KubernetesInfo`.                                                                                             |
| `src-tauri/src/lib.rs`                                  | Tauri builder, plugins (single-instance, autostart, notification), commands, selected-profile state, shared guarded operation runner/cancel, delete precondition, diagnostics, Kubernetes info/guide commands, macOS settings commands, notification trigger, tray, window events. |
| `src-tauri/src/settings.rs`                             | `AppSettings`/`SettingsStore` for `<app_config_dir>/settings.json`, default startup preference, unknown-field preservation, and the first-run/window-show decision.                                                                                                                |
| `src-tauri/src/notifications.rs`                        | Hidden/minimized-window notification decision and success/failure title/body copy; never includes command output.                                                                                                                                                                  |
| `src-tauri/icons/tray-template.png`                     | Dedicated template icon used by the menu-bar tray.                                                                                                                                                                                                                                 |
| `src-tauri/tauri.conf.json`                             | App identity, window config, CSP, dev/build hooks, bundle targets/icons.                                                                                                                                                                                                           |
| `src-tauri/capabilities/default.json`                   | Tauri permissions for the `main` window (`core:default`).                                                                                                                                                                                                                          |
| `src-tauri/Info.plist`                                  | macOS bundle metadata; sets `LSUIElement` so the app has no Dock icon.                                                                                                                                                                                                             |
| `src-tauri/Cargo.toml` / `Cargo.lock`                   | Rust crate (`colima_manager_lib`), Tauri, Rust-only single-instance/autostart/notification plugins, `serde_yaml_ng`, and the `tempfile` dev-dependency.                                                                                                                            |
| `package.json` / `pnpm-lock.yaml`                       | Frontend/Tauri/test scripts and JS dependencies. Use `pnpm` only.                                                                                                                                                                                                                  |
| `vite.config.ts`                                        | Port 1420, strict port, dev host/HMR, ignores `src-tauri/**` in watch.                                                                                                                                                                                                             |
| `vitest.config.ts`                                      | jsdom test environment and test setup file.                                                                                                                                                                                                                                        |
| `tsconfig*.json`                                        | TypeScript project settings; `strict` and unused checks are on.                                                                                                                                                                                                                    |
| `eslint.config.js`, `.prettierrc`, `.lintstagedrc.json` | Lint/format configuration and staged-file tasks.                                                                                                                                                                                                                                   |
| `.husky/pre-commit`                                     | Runs lint-staged, then `pnpm verify` (the same pipeline as the Dockerfile/CI).                                                                                                                                                                                                     |
| `.github/workflows/`                                    | Compile/check validation and the manual release workflow.                                                                                                                                                                                                                          |
| `Dockerfile`                                            | Container recipe used by CI for the full verification pipeline.                                                                                                                                                                                                                    |
| `.skills/`                                              | Local skill definitions for commit, PR, review, review-fix, and release workflows.                                                                                                                                                                                                 |
| `docs/`                                                 | Tracked architecture, structure, development, and agent documentation.                                                                                                                                                                                                             |
| `AGENTS.md`                                             | Repository-wide rules for AI agents; conventions take precedence.                                                                                                                                                                                                                  |

### Local-only and generated paths

These are ignored and must not be committed:

- `node_modules/`, `dist/` — installed JS dependencies and frontend build output.
- `src-tauri/target/` — Cargo build artifacts.
- `src-tauri/gen/` — generated Tauri schemas.
- `.husky/_/` — installed hook shim.
- `audit/` — local-only review notes and progress tracker (present on this
  machine only). Never stage or reference it from tracked docs.
- `.env`, `.env.*` — environment files.

## Where new code should go

Use the smallest place that matches the change. Keep a change focused; do not
mix a refactor with a behaviour change unless the task needs it.

| If you are changing…                      | Put it in…                                                                               | Also update…                                                                  |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A Tauri command or orchestration          | `src-tauri/src/lib.rs`                                                                   | `tauri::generate_handler![]` and [architecture.md](architecture.md)           |
| Pure Colima parsing, validation, or flags | `src-tauri/src/cli.rs`                                                                   | unit tests and [architecture.md](architecture.md)                             |
| Kubernetes config/file/PATH inspection    | `src-tauri/src/kubernetes.rs`                                                            | `KubernetesInfo` TS type, panel/tests, and [architecture.md](architecture.md) |
| A React component, state, or UI text      | `src/App.tsx` (or a new file under `src/`, see below)                                    | styles and affected docs                                                      |
| Styling                                   | `src/App.css` (or CSS imported by a new component)                                       | —                                                                             |
| A new frontend asset                      | `public/` for files served by absolute path; `src/assets/` for imported assets if needed | any references                                                                |
| Window, CSP, title, size, bundle settings | `src-tauri/tauri.conf.json`                                                              | [architecture.md](architecture.md)                                            |
| Tauri permissions                         | `src-tauri/capabilities/default.json`                                                    | [architecture.md](architecture.md)                                            |
| macOS bundle metadata                     | `src-tauri/Info.plist`                                                                   | [architecture.md](architecture.md)                                            |
| A Rust dependency                         | `src-tauri/Cargo.toml`; commit the updated `Cargo.lock`                                  | checks in [development.md](development.md)                                    |
| A JS dependency                           | `package.json` + `pnpm-lock.yaml` (`pnpm add …`)                                         | checks in [development.md](development.md)                                    |
| A script/tool/check                       | `package.json` scripts or the relevant config file                                       | [development.md](development.md) and `AGENTS.md` if agents are affected       |
| CI or release automation                  | `.github/workflows/` (and `Dockerfile` for the verification image)                       | [development.md](development.md)                                              |
| Repository skill/workflow rules           | `.skills/<skill-name>/`                                                                  | `AGENTS.md` if setup/commands change                                          |
| Tracked developer documentation           | `docs/`                                                                                  | —                                                                             |
| Private review notes/progress             | `audit/` only (ignored, local)                                                           | `audit/progress.md`                                                           |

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
  autostart (`MacosLauncher::LaunchAgent` on macOS) and notification plugins.
  Call these plugins from Rust only; do not add JS plugin packages or plugin
  capability permissions. Notification permission is managed in macOS System
  Settings.
- Persist startup preferences through `SettingsStore`: keep the
  `<app_config_dir>/settings.json` shape snake_case, default
  `open_window_at_launch` to false, and preserve unknown fields when saving.
- Any blocking CLI work belongs inside `spawn_blocking` (follow the existing
  async command pattern). Do not block the Tauri event loop.
- Build `Command` arguments individually (`cmd.arg("--flag").arg(value)`), never
  by constructing a shell string. Trim/validate optional string inputs as the
  existing code does.
- Lifecycle safety is layered: the UI requires explicit confirmation (typed
  profile name for Delete, warned Force stop), `colima_delete` re-validates the
  name and stopped state under the operation lock, invalid-state actions stay
  disabled, and all operations use `run_guarded_operation` with the shared
  activity log, cancellation, and timeout.
- The backend owns all `colima` interaction. The React layer must not spawn
  processes or access the filesystem directly.
- Keep shared fields in sync with the TypeScript interfaces in
  `src/lib/colima.ts` (`ColimaStatus`, `ColimaProfile`, `KubernetesInfo`,
  diagnostics) and the shared fixtures used by both sides' tests.

`src-tauri/src/cli.rs` holds the pure Colima parsing/argument layer,
`kubernetes.rs` the read-only Kubernetes config/file/PATH helpers,
`settings.rs` the startup settings store, and `notifications.rs` notification
helpers. If `lib.rs` grows further, introduce focused sibling modules (for
example `commands.rs` or `tray.rs`), re-export what `run()` needs, and update
this document in the same change.

### Frontend placement rules

- `src/App.tsx` composes the UI and owns small view-state concerns (form values,
  new-profile visibility, onboarding). Data loading, operations, polling, and
  events belong in `src/hooks/useColima.ts`; shared types and pure helpers
  belong in `src/lib/colima.ts`.
- Reusable view pieces already live in `src/components/` (PascalCase files).
- Use `invoke` from `@tauri-apps/api/core` only; the command names are
  `get_colima_status`, `get_kubernetes_info`, `list_colima_profiles`,
  `set_selected_profile`, `cancel_colima_operation`, `get_diagnostics`,
  `colima_start`, `colima_stop`, `colima_restart`, `colima_update`,
  `colima_prune`, `colima_delete`, `open_install_guide`, `open_update_guide`,
  `open_kubernetes_guide`, `open_k3s_requirements`, `get_macos_settings`,
  `set_launch_at_login`, and `set_open_window_at_launch`.
- `MacosSettingsPanel` owns its loading/saving state and command calls. It stays
  rendered when Colima is missing or unavailable; its labelled switches must
  show loading/retry and inline save errors and apply the boolean the backend
  returns.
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
  `tauri.conf.json`, runtime startup preferences in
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
