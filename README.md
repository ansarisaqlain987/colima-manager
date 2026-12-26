# Colima Manager

A desktop application for managing [Colima](https://github.com/colima-dev/colima) built with Tauri 2, React 19, TypeScript, and Rust.

Features include multi-profile management, start configuration with presets,
auto-refreshing status, streamed operation logs with cancellation, confirmed
restart/update/prune/delete lifecycle actions, and first-run/diagnostics
guidance. Stop and other lifecycle actions explain their impact in accessible
dialogs; Delete requires typing the profile name, and Stop warns about
Kubernetes and offers a warned force-stop option.

> Before making any changes, read `AGENTS.md` for repository conventions and
> workflow, then use the [developer documentation](docs/README.md) for
> architecture, code placement, and development checks.

## Repo Overview

- `src/` — React frontend. Entry point: `main.tsx`
- `src-tauri/` — Rust backend and Tauri integration
- `public/` — Static assets
- `docs/` — Developer documentation: architecture, structure, development, and agent guide
- `AGENTS.md` — Repository-specific guidance for skills and workflows

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) with [pnpm](https://pnpm.io/)
- [Rust](https://www.rust-lang.org/tools/install)
- [Xcode](https://developer.apple.com/xcode/) (macOS)
- [Colima](https://github.com/colima-dev/colima#installation) (required for the app to manage a VM)
- Docker (optional, for the containerized CI checks)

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
- `pnpm tauri build` — Package the desktop app
- `pnpm build:macos` — Build a macOS DMG installer
- `pnpm lint:check` — Check lint and formatting
- `pnpm lint:fix` — Fix lint and formatting issues
- See [docs/development.md](docs/development.md) for the full command reference and the checks to run after each type of change.

## Repository Notes

- Frontend dev server port: `1420`
- `src-tauri/**` is excluded from Vite file watching during `tauri dev`
- `TAURI_DEV_HOST` can override the Tauri dev host
- Rust crate name: `colima_manager_lib`
- The app is a macOS menu-bar accessory app with no Dock icon. The first launch
  shows the window; later launches start hidden. Use the tray menu's **Open
  App** item to show the window; closing the window hides it again.

## Where to Look First

1. Read `AGENTS.md` for repository rules, skills, and workflow.
2. Read [docs/README.md](docs/README.md) for how the app works, where code
   belongs, and which checks to run after a change.
