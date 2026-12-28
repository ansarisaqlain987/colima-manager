<p align="center">
  <img src="src-tauri/icons/icon.png" width="128" height="128" alt="Colima Manager app icon" />
</p>

<h1 align="center">Colima Manager</h1>

<p align="center">
  <strong>A focused macOS menu-bar app for managing local Colima VMs.</strong><br />
  Profiles, lifecycle, Kubernetes, live status, and operation logs — without leaving the desktop.
</p>

<p align="center">
  <a href="https://github.com/ansarisaqlain987/colima-manager/releases/latest">
    <img src="https://img.shields.io/github/v/release/ansarisaqlain987/colima-manager?label=release&sort=semver" alt="Latest release" />
  </a>
  <img src="https://img.shields.io/badge/platform-macOS-111827" alt="Platform: macOS" />
  <img src="https://img.shields.io/badge/built%20with-Tauri%202-24C8DB" alt="Built with Tauri 2" />
  <img src="https://img.shields.io/badge/React-19-149ECA" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6" alt="TypeScript 5.8" />
  <img src="https://img.shields.io/badge/Rust-stable-000000" alt="Rust" />
</p>

Colima Manager wraps the installed [Colima](https://github.com/abiosoft/colima) CLI in a desktop UI built with Tauri 2, React 19, TypeScript, and Rust. It is a macOS menu-bar accessory app: it has no Dock icon, stays out of the way when closed, and keeps potentially disruptive actions explicit.

## Highlights

- **Profiles and start options** — Manage multiple profiles, choose a default profile, configure CPU, memory, disk, runtime, and Kubernetes for the next start, and preview the Colima command first.
- **Lifecycle with guardrails** — Start, stop, restart, update, prune, or delete a profile. Destructive actions use accessible confirmation dialogs; Delete requires typing the exact profile name and is re-validated by the backend.
- **Live visibility** — Auto-refreshing status, streamed operation output with cancellation, an activity drawer, and a health/diagnostics panel. Operations that finish while the window is hidden can post a notification.
- **Kubernetes awareness** — Keep live Kubernetes status separate from the saved next-start setting. See context, kubeconfig, version, and `kubectl` availability, plus guidance for common start failures.
- **macOS integration** — Tray status with quick actions, Launch at login, optional Open window at launch, single-instance focusing, and a Preferences dialog for auto-refresh, notifications, stop confirmation, the default profile, and resetting settings.
- **Manual updates** — The About & updates card shows app and Colima versions, checks only when you ask, and keeps download/install and **Restart now** as separate actions. Update archives are protected by a minisign signature.

## Install

Download the latest DMG from [GitHub Releases](https://github.com/ansarisaqlain987/colima-manager/releases/latest), open it, and drag **Colima Manager** into **Applications**.

Colima Manager requires a separate [Colima installation](https://github.com/abiosoft/colima#installation). The app uses the installed `colima` CLI; set `COLIMA_PATH` to an executable if the GUI cannot find it. [`kubectl`](https://kubernetes.io/docs/tasks/tools/) is optional and only used for the Kubernetes panel's availability check. The current `0.2.0` release targets Apple silicon (`aarch64`).

> [!WARNING]
> **Unsigned build.** Releases are unsigned or use Tauri's default ad-hoc signature, and are not notarized. macOS Gatekeeper may warn or block the first launch. Use **Open** from the Finder context menu, or approve the app in **System Settings → Privacy & Security**. GitHub Releases is the only distribution channel — there is no App Store or TestFlight build.

> [!NOTE]
> `0.2.0` is the first release with in-app update checks. If you are on `0.1.0`, install `0.2.0` manually from the DMG first. Update checks are never automatic.

## Development

### Prerequisites

- **macOS** with Xcode or the Xcode Command Line Tools for the native build.
- **[Rust](https://www.rust-lang.org/tools/install)** — the container image uses 1.96.1.
- **Node.js** (the CI baseline is Node 24) and **pnpm** (the repository pins 11.8.0).
- **[Colima](https://github.com/abiosoft/colima#installation)** installed and on `PATH` to exercise VM lifecycle flows.
- **`kubectl`** on `PATH` (optional) for the Kubernetes panel.
- **Docker** (optional) for the containerized `pnpm verify` check.

### Quick start

```bash
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` runs the complete desktop app and starts the Vite dev server on port 1420. `pnpm dev` starts only the browser frontend and cannot call Tauri commands, so use it for visual work only. The first Rust build takes a little while.

### Common commands

| Command                        | Purpose                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `pnpm tauri dev`               | Run the full desktop app                                                       |
| `pnpm test`                    | Run the Vitest/RTL frontend tests                                              |
| `pnpm test:release`            | Run the Node release-guard tests                                               |
| `pnpm lint:check`              | Run ESLint and Prettier checks for the frontend                                |
| `pnpm verify`                  | Run the complete lint, test, build, Rust, and Tauri verification pipeline      |
| `pnpm build`                   | Type-check and build the frontend production bundle                            |
| `pnpm build:macos`             | Build the `.app`, DMG, and updater archive/signature                           |
| `pnpm release:macos --dry-run` | Run the release guards and print the plan without building or writing anything |

`pnpm verify` runs ESLint/Prettier, Vitest, the Node release tests, the frontend build, Rust formatting/Clippy/check/tests, and `tauri build --no-bundle`. The pre-commit hook runs the same pipeline. See [docs/development.md](docs/development.md) for all commands and the check to run after each kind of change.

### Project layout

```text
src/                 React 19 UI, hooks, styles, and Vitest tests
src-tauri/           Rust backend, Tauri config, capabilities, and icons
├── src/             lib.rs, cli.rs, settings.rs, notifications.rs, kubernetes.rs
scripts/             Local release entry point, guard library, ruleset, and Node tests
public/              Static frontend assets
docs/                Architecture, project structure, development, and agent guides
.github/workflows/   Manual Tauri CI and the main→release promotion PR guard
AGENTS.md            Repository conventions and agent workflow
CHANGELOG.md         Versioned release notes
```

The React layer handles presentation and invokes Tauri commands. Rust owns Colima CLI execution, filesystem and config inspection, preferences persistence, and the tray, window, notification, and updater integration.

### Documentation

| Document                                       | What it covers                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| [Development guide](docs/development.md)       | Setup, every command, verification matrix, and release/build details        |
| [Architecture](docs/architecture.md)           | End-to-end flows, commands, state, tray/window lifecycle, and security      |
| [Project structure](docs/project-structure.md) | Where each type of code belongs                                             |
| [Agent guide](docs/agent-guide.md)             | Task recipes, invariants, and the finishing checklist                       |
| [AGENTS.md](AGENTS.md)                         | Repository rules, conventions, and workflow — read this before contributing |

## Release and distribution

Releases are manual, local, and distributed **only through GitHub Releases**.

- All changes land on `main` first. `release` is protected and is the only branch used to package a release. Promotions are pull requests from `main` to `release`, merged with a **merge commit**; the branch SHAs legitimately differ, but the `release` tree must match `main`.
- A `main → release` PR runs the `release-promotion-source` check. The active ruleset requires it, allows merge commits only, requires signed commits, and blocks force-pushes and deletion.
- From a clean `release` checkout whose HEAD matches `origin/release` and whose tree matches `origin/main`, `pnpm release:macos` verifies the active ruleset and content, version and `CHANGELOG.md` agreement, duplicate release/tag checks by commit SHA, and the updater minisign key. It builds the unsigned (or Tauri default ad-hoc) `.app`, DMG, updater archive, signature, and `latest.json`, then creates a **draft** GitHub release. Publishing is a separate, explicit step.
- No Apple Developer ID signing or notarization is used. The updater uses its own minisign signature and the GitHub-hosted `latest.json` endpoint; `0.2.0` is the first updater-capable release.

For the full release checklist and guard details, see the [publish-release skill](.skills/publish-release/SKILL.md) and [docs/development.md](docs/development.md#release-and-build-output).
