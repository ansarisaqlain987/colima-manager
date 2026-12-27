# Colima Manager

A desktop application for managing [Colima](https://github.com/abiosoft/colima) built with Tauri 2, React 19, TypeScript, and Rust.

Features include multi-profile management, start configuration with presets,
auto-refreshing status, streamed operation logs with cancellation, confirmed
restart/update/prune/delete lifecycle actions, and first-run/diagnostics
guidance. A per-profile Kubernetes panel compares live status with the saved
config, lets a stopped profile enable, disable, or inherit Kubernetes for the
next start, shows context/kubeconfig details, and offers troubleshooting
guidance for common start failures. macOS integration adds single-instance
window focusing, notifications for operations finished while the window is
hidden or minimized, and a tray tooltip that shows the selected profile and
status with a Refresh item. A Preferences dialog controls auto-refresh and its
interval, background notifications, confirmation before stopping, the default
profile, and startup (launch at login and open window at launch); it also shows
the settings file path and can reset preferences to defaults. Stop and other
lifecycle actions explain their impact in accessible dialogs; Delete requires
typing the profile name, and Stop warns about Kubernetes and offers a warned
force-stop option when confirmation is enabled.

The **About & updates** card shows app and Colima versions, links to the GitHub
repository, and offers **Check for updates** only when clicked. It never checks
on a timer or installs automatically: an available update shows its version,
date, and notes, installation is a separate action with progress, and
**Restart now** is required to relaunch. Version 0.2.0 is the first
updater-capable release; 0.1.0 must be updated with a manual DMG install.
macOS releases are built and drafted locally from the `release` branch with
`pnpm release:macos`; drafts are never published automatically.

> Before making any changes, read `AGENTS.md` for repository conventions and
> workflow, then use the [developer documentation](docs/README.md) for
> architecture, code placement, and development checks.

## Repo Overview

- `src/` — React frontend. Entry point: `main.tsx`
- `src-tauri/` — Rust backend and Tauri integration
- `public/` — Static assets
- `scripts/` — local macOS release entry point, guard library, ruleset template, and Node tests
- `CHANGELOG.md` — versioned release notes read by the release script
- `docs/` — Developer documentation: architecture, structure, development, and agent guide
- `AGENTS.md` — Repository-specific guidance for skills and workflows

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) with [pnpm](https://pnpm.io/)
- [Rust](https://www.rust-lang.org/tools/install)
- [Xcode](https://developer.apple.com/xcode/) (macOS)
- [Colima](https://github.com/abiosoft/colima#installation) (required for the app to manage a VM)
- `kubectl` on `PATH` (optional, for managing Kubernetes clusters from the Mac; the app only checks that it exists)
- Docker (optional, for the containerized CI checks)
- For local releases only: [GitHub CLI](https://cli.github.com/)
  authenticated with `gh` and the updater minisign signing key (never
  committed). No Apple Developer ID or notarization credentials are required.
  See [docs/development.md](docs/development.md#release-and-build-output).

### Install

```bash
pnpm install
```

### Useful Commands

Use `pnpm` for all commands in this repository.

- `pnpm dev` — Start the Vite dev server on port `1420`
- `pnpm tauri dev` — Run the full desktop app in development
- `pnpm build` — Build the frontend and output production assets
- `pnpm test` — Run the Vitest frontend test suite
- `pnpm test:release` — Run the Node release-guard tests (also part of `pnpm verify`)
- `pnpm tauri build` — Package the desktop app
- `pnpm build:macos` — Build the macOS `.app` and DMG (plus updater archive/signature)
- `pnpm release:macos --dry-run` — Run release guards and print the plan without building or writing
- `pnpm release:macos` — Build unsigned (or ad-hoc) macOS artifacts and create a **draft** release from `release`
- `pnpm lint:check` — Check lint and formatting
- `pnpm lint:fix` — Fix lint and formatting issues
- See [docs/development.md](docs/development.md) for the full command reference and the checks to run after each type of change.

## Repository Notes

- Frontend dev server port: `1420`
- `src-tauri/**` is excluded from Vite file watching during `tauri dev`
- `TAURI_DEV_HOST` can override the Tauri dev host
- Rust crate name: `colima_manager_lib`
- The app is a macOS menu-bar accessory app with no Dock icon. The first launch
  always shows the window; later launches show it only when **Open window at
  launch** is enabled (default off). Use the tray menu's **Open App** item to
  show the window; closing the window hides it again. **Launch at login** uses
  a macOS `LaunchAgent`, and a second launch or reopen focuses the existing
  window. The tray tooltip shows `Colima Manager — <profile>: Running|Stopped|Unavailable`
  and **Refresh** re-reads status. Operations that finish while the window is
  hidden or minimized post a notification when **Background notifications** is
  enabled in **Preferences**; macOS System Settings manages notification
  permission. The Preferences dialog also shows the
  `<app_config_dir>/settings.json` path.
- App updates use the Tauri updater with a minisign-signed GitHub `latest.json`
  manifest. The updater public key is embedded in `tauri.conf.json`; the
  private key is local at `~/.tauri/colima-manager.key` and is not in the
  repository.
- GitHub Releases is the only distribution channel: there is no App Store,
  TestFlight, or Apple-hosted distribution. Releases are manual and local-only,
  and `release` is the only branch that may create a package. `release` must
  exactly mirror `main` (same commit SHA): every change lands on `main` first,
  including release tooling/docs and version/changelog updates, and is promoted
  to `release` only through that exact mirror (never a release-only commit).
  A push to `main` supplies the required `release-promotion-source` GitHub
  Actions check, and the active release-branch ruleset requires it. The script
  creates a draft only.
  The macOS `.app` and DMG are unsigned or use Tauri's default ad-hoc
  signature, so Apple Developer ID signing and notarization are not required.
  Gatekeeper may warn or block the first direct launch; users may need to
  right-click Open, approve the app in System Settings, or clear the
  quarantine attribute with `xattr`. At this snapshot the release ruleset has
  not been applied yet (post-merge bootstrap is pending).

## Where to Look First

1. Read `AGENTS.md` for repository rules, skills, and workflow.
2. Read [docs/README.md](docs/README.md) for how the app works, where code
   belongs, and which checks to run after a change.
