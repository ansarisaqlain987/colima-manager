# Development

**Snapshot:** 2026-12-26, based on `main` @ `27c22ca`.

This is the day-to-day guide for running, changing, and checking Colima
Manager. Commands use **pnpm**; do not substitute npm or yarn.

## Prerequisites

- macOS (the app is configured as a macOS accessory application).
- [Xcode](https://developer.apple.com/xcode/) or the Xcode command-line tools
  for Tauri's native build.
- [Rust](https://www.rust-lang.org/tools/install) (the CI image pins 1.96.1).
- [Node.js](https://nodejs.org/) and [pnpm](https://pnpm.io/). The repository
  pins pnpm 11.8.0 in `package.json`'s `packageManager` field; the CI image
  uses Node 24.
- [Colima](https://github.com/abiosoft/colima#installation) installed and on
  `PATH` for the app to manage a VM. Set `COLIMA_PATH` to an executable if the
  GUI cannot find it.
- Optional: `kubectl` on `PATH` for managing Kubernetes from the Mac. The
  Kubernetes panel only checks for an executable when it calls
  `get_kubernetes_info`; it never runs `kubectl`, and suggests
  `brew install kubectl` when it is missing.
- Optional: Docker, for the containerized CI check.
- For local releases only: [GitHub CLI](https://cli.github.com/) authenticated
  with `gh` and the updater minisign private key (never committed). No Apple
  Developer ID or notarization credentials are required. See
  [Release and build output](#release-and-build-output).

The UI can launch without Colima installed, but status and lifecycle actions
will report that the CLI is unavailable.

## First-time setup

```bash
pnpm install
pnpm tauri dev
```

The first Rust build takes a while. The first launch always shows the main
window. Later launches start hidden in the menu bar by default; enable **Open
window at launch** in the header **Preferences** dialog to show the window on
later launches. Use **Open App** from the tray to show it, and closing the
window hides it again. The app has no Dock icon.

`pnpm tauri dev` runs the complete desktop app (it starts the Vite dev server
through `beforeDevCommand`). `pnpm dev` starts only the browser frontend; Tauri
commands do not exist there, so use it only for purely visual work and expect
`invoke` to fail.

### Ports and dev host

- The frontend dev server is fixed to **1420** with `strictPort: true`. If
  another process owns the port, stop it first.
- `TAURI_DEV_HOST` can override the Tauri dev host.
- When `TAURI_DEV_HOST` is set, Vite uses port 1421 for HMR.
- Vite ignores `src-tauri/**`; let `tauri dev` rebuild Rust changes.

## Command reference

Run these from the repository root unless a command says otherwise.

| Command                        | What it does                                                              | When to use it                                 |
| ------------------------------ | ------------------------------------------------------------------------- | ---------------------------------------------- |
| `pnpm install`                 | Install JS dependencies from the lockfile                                 | After pulling or changing JS dependencies      |
| `pnpm dev`                     | Start Vite only on port 1420                                              | Frontend-only visual work; not the desktop app |
| `pnpm tauri dev`               | Start Vite + Rust and launch the desktop app                              | Whenever testing real app behaviour            |
| `pnpm build`                   | `tsc && vite build` → `dist/`                                             | After frontend/TS changes                      |
| `pnpm test`                    | Run the Vitest suite once                                                 | After frontend logic changes                   |
| `pnpm test:watch`              | Run Vitest in watch mode                                                  | While writing frontend tests                   |
| `pnpm test:release`            | Run the Node release-guard tests (43 tests)                               | After changing `scripts/release-*.mjs`         |
| `pnpm preview`                 | Preview the built Vite output                                             | Quick check of the web build only              |
| `pnpm tauri build`             | Build/package the desktop app                                             | Release-style local check                      |
| `pnpm build:macos`             | `pnpm tauri build --bundles app dmg` (plus updater archive/signature)     | Build the macOS `.app` and DMG locally         |
| `pnpm release:macos`           | Local unsigned (or ad-hoc) release: guards, build, verify, **draft** only | Manual release from `release` (never `main`)   |
| `pnpm release:macos --dry-run` | Read-only release guards and printed plan                                 | Preflight before a real local release          |
| `pnpm build:app`               | `pnpm tauri build --no-bundle`                                            | Compile the app without installers             |
| `pnpm lint:check`              | ESLint `src/` + Prettier check on TS/TSX                                  | After frontend edits                           |
| `pnpm lint:fix`                | ESLint `--fix` + Prettier write                                           | To auto-fix frontend style issues              |
| `pnpm lint:rust`               | `cargo clippy --manifest-path Cargo.toml` in `src-tauri`                  | Quick Rust lint (does not add `-D warnings`)   |
| `pnpm verify`                  | Shared CI/pre-commit verification pipeline                                | Before handing off; also runs on commit        |
| `pnpm verify:rust`             | Rust fmt-check, Clippy (`-D warnings`), `cargo check`, and `cargo test`   | Rust-only slice of `pnpm verify`               |
| `pnpm lint-staged-run`         | Run lint-staged directly                                                  | Debugging pre-commit staging checks            |
| `pnpm tauri`                   | Pass a command through to the Tauri CLI                                   | Other Tauri CLI operations                     |

Rust, frontend, and Node release-guard tests are all part of `pnpm verify`. See
[Testing](#testing).

`pnpm lint:check` and `pnpm lint:fix` use the declared Prettier devDependency.
If the combined script is blocked in a restricted environment, run the local
binaries directly:

```bash
./node_modules/.bin/eslint src/
./node_modules/.bin/prettier --check 'src/**/*.{ts,tsx}'
```

## After changing code

Choose the smallest check set that covers the change, then run the full
baseline before handing off.

| What changed                                           | Run at minimum                                                                                                                                                                                                                                                                                                                   | Notes                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| TS/TSX in `src/`                                       | `pnpm lint:check`, `pnpm test`, then `pnpm build`                                                                                                                                                                                                                                                                                | Also exercise the behaviour with `pnpm tauri dev`.                                                                |
| CSS only                                               | `pnpm build`                                                                                                                                                                                                                                                                                                                     | Visually check both light and dark appearance.                                                                    |
| Rust in `src-tauri/`                                   | `cargo fmt --manifest-path src-tauri/Cargo.toml --all --check`; `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings`; `cargo check --manifest-path src-tauri/Cargo.toml --all-targets --all-features`; `cargo test --manifest-path src-tauri/Cargo.toml --all-targets --all-features` | Then run `pnpm tauri dev` to verify the real command flow. The Rust unit tests must pass.                         |
| Tauri window/CSP config, capabilities, or `Info.plist` | `pnpm tauri dev` (restart) and `pnpm build`                                                                                                                                                                                                                                                                                      | Capability/permission failures often only appear at runtime.                                                      |
| `package.json`, `Cargo.toml`, lockfiles, dependencies  | Install/build checks relevant to the ecosystem, then the full baseline                                                                                                                                                                                                                                                           | Commit the corresponding lockfile. Avoid mixing unrelated dependency changes.                                     |
| Scripts, lint config, `tsconfig`, Vite config          | The affected check plus the full baseline                                                                                                                                                                                                                                                                                        | Update this file and `AGENTS.md` when commands/conventions change.                                                |
| CI workflow or `Dockerfile`                            | The same command CI runs: `docker build --pull -t colima-manager-ci .`                                                                                                                                                                                                                                                           | Requires Docker. Tauri CI is manual-only while the self-hosted runner is unavailable.                             |
| Release scripts, promotion guard, or ruleset           | `pnpm test:release`; after the ruleset rollout and the updater key exist, `pnpm release:macos --dry-run`                                                                                                                                                                                                                         | Guards fail closed until the PR-gated ruleset and content match pass; package only from content-mirror `release`. |
| Docs only                                              | Re-read the links and claims; run Prettier on changed Markdown and check relative links/anchors                                                                                                                                                                                                                                  | No build needed, but verify commands/paths you mention still exist.                                               |

### Full baseline (frontend + Rust + release)

From the repository root:

```bash
pnpm lint:check
pnpm test
pnpm test:release
pnpm build
cargo fmt --manifest-path src-tauri/Cargo.toml --all --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings
cargo check --manifest-path src-tauri/Cargo.toml --all-targets --all-features
cargo test --manifest-path src-tauri/Cargo.toml --all-targets --all-features
pnpm tauri build --no-bundle
```

`pnpm verify` is the shared verification pipeline used by both the
Dockerfile/CI and the pre-commit hook. It runs `pnpm lint:check`, `pnpm test`,
`pnpm test:release`, `pnpm build`, `pnpm verify:rust` (format check, Clippy,
`cargo check`, and `cargo test`), and `pnpm tauri build --no-bundle`. The manual
baseline above is the same set of checks, run step by step.

The containerized equivalent used by CI is:

```bash
docker build --pull -t colima-manager-ci .
```

**Current CI status:** `Tauri CI` is manual-only (`workflow_dispatch`) while
the self-hosted runner is unavailable; the push and pull-request triggers are
disabled. Run the Docker command locally, or start the workflow manually from
the Actions tab once the runner is working.

The `Dockerfile` installs Rust 1.96.1, Node 24, and pnpm 11.8.0, then runs
`pnpm verify` — the same shared pipeline the pre-commit hook runs.

## Pre-commit hook

`.husky/pre-commit` runs, in order:

1. `npx lint-staged` — for staged `src/**/*.{ts,tsx}` files: `eslint --fix`,
   `prettier --write`, `eslint`, `prettier --check`. lint-staged re-stages fixes.
2. `pnpm verify` — the shared CI pipeline: `pnpm lint:check`, `pnpm test`,
   `pnpm test:release`, `pnpm build`, Rust format check, Clippy with
   `-D warnings`, `cargo check`, `cargo test`, and `pnpm tauri build --no-bundle`.

`pnpm verify` does not run `pnpm tauri dev`. If lint-staged fixes files,
inspect the changes and make sure they are staged before retrying.
If the hook fails, fix the cause in scope (including running
`cargo fmt --manifest-path src-tauri/Cargo.toml --all` for Rust formatting),
re-stage, and retry. Never bypass it with `--no-verify`.

## Testing

At this snapshot:

- The suites contain 61 Rust tests, 125 Vitest tests (99 in
  `src/App.test.tsx`, 26 in `src/lib/colima.test.ts`), and 39 Node
  release-guard tests in `scripts/release-lib.node-test.mjs`.
- Rust unit tests in `src-tauri/src/lib.rs`, `settings.rs`,
  `notifications.rs`, and `kubernetes.rs` cover status JSON parsing and
  formatting (including the optional `kubernetes` flag), profile-list parsing,
  error classification, start-argument validation, the Kubernetes tri-state
  start flag, stop/lifecycle flag builders, delete-confirmation validation,
  operation action names, failure/timeout/cancellation messages, the operation
  guard, subprocess stream capture, timeout/cancel handling, and shared
  fixtures. They also cover tray tooltip formatting; `Preferences`/`AppSettings`
  snake_case shapes and defaults; partial preference patches; refresh-interval
  validation (5..=300) and invalid stored-value normalization; missing-field
  and malformed settings fallback, failed-save rollback, reset defaults, and
  unknown-field preservation; the first-run/window-show decision; notification
  window gating (including the `notifications_enabled` gate) and copy;
  Kubernetes config parsing and Colima config-base precedence,
  context/kubeconfig resolution, the `kubectl` PATH lookup, profile enrichment,
  and `KubernetesInfo` snake_case serialization. Run them with
  `cargo test --manifest-path src-tauri/Cargo.toml --all-targets --all-features`.
- Frontend tests use Vitest and React Testing Library:
  `src/App.test.tsx` covers profiles, new-profile flow, selected status,
  auto-refresh/stale states, tray errors, onboarding, start options/presets,
  diagnostics, cancellation, live regions, the activity log, lifecycle
  confirmation dialogs, availability rules, Kubernetes/force-stop warnings,
  typed delete confirmation, busy-disabled action controls, and dialog-scoped
  Cancel operation, plus the Kubernetes panel's live/config/unknown/mismatch
  states, tri-state toggle persistence and storage migration, disabled-state
  rules, `+k3s` runtime handling, copyable details, documentation commands,
  loading/error/retry, failure guidance, and the Preferences dialog's
  accessibility, focus handling (including the reset-confirmation focus
  handoff), loading/retry, per-control saving/error state, default-profile
  busy/error feedback, launch-at-login actual values, default-profile
  selection, settings-path copy, reset confirmation/outcome/partial-warning/
  failure, and availability when Colima is missing.
  They also cover auto-refresh and interval changes, confirm-before-stop, and
  the notification toggle. The About & updates tests cover versions and
  fallbacks, no check on mount or a timer, check only on request, update
  version/date/notes, separate download/install and restart, progress events
  (including the no-content-length fallback), inline check/install/restart
  errors, busy-disabled install/restart, repository command errors, and closing
  stale update objects. `src/lib/colima.test.ts` covers helpers, lifecycle
  argument contracts, cancellation warnings, the type-key contract, Kubernetes
  preference, flag, and preview mapping, runtime normalization and support
  checks, `classifyKubernetesFailure`, and preference default/validation/
  normalization helpers.
  `vitest.config.ts` uses jsdom and `src/test/setup.ts` registers the DOM
  matchers. Run `pnpm test` or `pnpm test:watch`.
- Node release tests in `scripts/release-lib.node-test.mjs` use `node --test`
  and cover SemVer precedence and version agreement, changelog section
  extraction, architecture/asset naming, `latest.json` generation, version
  ordering, PR-gated content-mirror release-source checks (SHA divergence with
  matching trees, tree drift rejection, local HEAD versus `origin/release`),
  the promotion-check/ruleset gate (required GitHub Actions check integration
  id 15368, merge-only `pull_request` rule, no required linear history, every
  template protection, active enforcement, and empty bypass actors), updater
  signing preflight and key lookup, the release-plan warning, secret
  redaction, duplicate-release detection by commit SHA (published releases,
  drafts, and all repository tags at HEAD), the ruleset template, and the
  `pull_request` guard workflow. Run `pnpm test:release`.
- `src/fixtures/colima-status.json` is the shared status contract fixture; the
  Rust serialization test and the TypeScript key test both read it.
  `src/fixtures/colima-list.json` is the captured `colima list --json` fixture
  used by the Rust profile parser test; it has no `kubernetes` field (upstream
  list output does not provide one), so Kubernetes enrichment is tested with
  injected configs and temp directories.
- All three suites are part of `pnpm verify`, so the Dockerfile/CI and
  pre-commit hook run them.

Place new tests beside the module they cover and update the shared fixtures if
the `ColimaStatus` or list shape changes. Document any new test command in the
table and full baseline above.

### Manual verification checklist

When changing runtime behaviour, verify in `pnpm tauri dev`; macOS integration
items that need a built `.app` are called out at the end of the checklist:

1. A first run (or a cleared `first-run-complete` marker) shows the window and
   welcome card regardless of the startup preference. With **Open window at
   launch** off (the default) in the header **Preferences** dialog, later
   launches start hidden in the menu bar and **Open App** shows/focuses the
   window; with it on, later launches show the window. Confirm the preference
   persists across restarts.
2. Status renders correctly for a stopped and a running VM, including missing
   detail values.
3. Multiple profiles appear with all list fields; switching changes the
   dashboard, and the selection survives a restart and drives tray actions.
4. **New profile** creates and starts a named profile using the shared
   start-options form.
5. Start options are prefilled from the selected profile; presets, remembered
   values, command preview, disk-growth validation, and fixed arch/runtime
   behavior are visible. Kubernetes is not in the Start options accordion; its
   control is the separate Kubernetes panel.
6. The selected profile's **Kubernetes** panel shows live and next-start state
   separately, including **Unknown** and mismatch warnings. With a stopped
   profile, known status, no operation in flight, and a reported docker or
   containerd runtime (including `docker+k3s` or `containerd+k3s`), the
   **Kubernetes for next start** switch is enabled and persists per profile
   across profile switches and reloads. Confirm it is disabled while running,
   busy, when status is unavailable, and for a reported unsupported runtime
   (for example incus); an unreported runtime allows changing it with a
   caution. Confirm the command preview omits Kubernetes for inherit, shows a
   single `--kubernetes` token for enable, and shows a single
   `--kubernetes=false` token for disable (never `--kubernetes=true`).
7. With Kubernetes enabled or live, the panel shows copyable context and
   kubeconfig paths, version, port, and the kubeconfig-not-created note. A
   missing `kubectl` shows `brew install kubectl`; loading, load-error/Retry,
   and config-error states are visible; both documentation buttons invoke
   their commands. `kubectl` availability is only a `PATH` lookup, not a run
   of the binary.
8. Start, Stop, and lifecycle controls stay disabled until the post-action
   refresh completes. Activity shows the action-specific phase, elapsed time,
   log tail, Copy log, and a warned Cancel operation.
9. With **Confirm before stopping** on (the default), Stop opens a confirmation
   dialog; the running-container warning is shown, Kubernetes is called out
   when live status or the config-enriched profile reports it, and the Force
   stop checkbox shows its warning. Cancel or Escape closes without starting an
   operation; confirming passes the selected profile and `force` only when
   checked. Turn the preference off and confirm Stop opens no dialog, calls
   `colima_stop` with `force: false`, and never sends a force option.
10. Restart and Update are enabled only while the selected profile is running;
    Prune is available whether it is running or stopped; Delete is disabled
    while running. Every action button is disabled while an operation is in
    flight. The dialog stays open during the operation and exposes a **Cancel
    operation** control (disabled with a **Cancelling...** label after the
    request) that uses the same cancellation path as the Activity panel.
11. Restart and Update runtime confirm for the selected profile and invoke
    `colima_restart` or `colima_update`. Prune caches explains that it clears
    the shared Colima cache used by all profiles (not only the selected one)
    and invokes `colima_prune`; it does not prune Lima assets. Delete explains
    that all profile containers, runtime data, and settings are permanently
    removed, enables only after the exact profile name is typed, and invokes
    `colima_delete` with `confirm_name`; a mismatch is rejected by the backend.
    Dialogs close after the action result.
12. A failure is persistent/dismissible with exit/stream detail; a failed
    refresh marks prior data Stale; a missing CLI or bad COLIMA_PATH shows a
    dedicated setup panel. Kubernetes-related action errors (including captured
    stdout/stderr detail; port, memory, missing `kubectl`, or generic Kubernetes
    failures) show the troubleshooting region and documentation buttons;
    Dismiss or the next action clears it, stale operation-log lines never
    trigger it, and unrelated errors do not trigger Kubernetes guidance.
13. Health and diagnostics shows path/source, version, default profile,
    platform, Re-check, Copy diagnostics, and install/update links.
14. With auto-refresh on, window focus, visibility, the configured interval
    (10 seconds by default), and tray actions keep the window and tray in sync;
    tray failures bring the window forward with the error. Confirm changing the
    interval applies without a reload, and turning auto-refresh off stops timer
    and focus/visibility refreshes while manual Refresh and status-event
    updates still work.
15. Closing the window hides it; the tray remains available.
16. Light and dark appearances remain readable; a narrow window does not
    overflow, and reduced-motion preferences disable the animations.
17. The **Preferences** button in the header opens an accessible modal dialog
    (focus trap, Escape to close, focus restored on close). It shows loading and
    a load error with **Retry**, exposes the Status refresh, Notifications,
    Behavior, Startup, and Settings file sections, and disables each toggle or
    select while its own save is pending with a **Saving…** label. During reset
    the other controls are disabled and the reset button shows **Resetting…**.
    Confirm an inline error keeps the previous value on a failed save, and that
    the dialog stays available when Colima is missing. Copy the settings path
    and check the displayed file; verify the tray reminder points to **Open
    App**.
18. In **Preferences**, **Launch at login** toggles the macOS login item (a
    `LaunchAgent`) and reflects the value returned by the backend; confirm the
    login item in System Settings. **Open window at launch** persists across
    launches. **Default profile** changes the shared selected profile, survives
    a restart, and shows its own **Saving…** state and inline error. **Reset to
    defaults** asks for confirmation, moves focus to **Cancel** and restores it
    to **Reset to defaults** after cancelling or resolving, clears the five
    persisted fields, turns off launch at login, returns the selection to
    `default` or the first profile where possible, and reports the outcome;
    cancelling leaves values unchanged. A hard reset failure shows the error and
    keeps the previous values displayed. A partial reset (persisted reset
    succeeded but launch-at-login disabling failed) shows the warning, applies
    the persisted defaults immediately, and still returns the selection to
    `default` or the first profile. If that post-reset selection is rejected,
    the failure appears inline under **Default profile** and the reset success
    message is not shown.
19. Change **Refresh interval** and confirm the new cadence applies without a
    restart. Turn **Auto-refresh** off and confirm the timer and focus/visibility
    refreshes stop while manual Refresh, post-action refreshes, and backend
    status events still work. Turn **Confirm before stopping** off and confirm
    Stop performs a direct graceful stop (`force: false`) with no dialog; turn
    it back on and confirm the dialog returns. Toggle **Background
    notifications** and confirm notifications are suppressed when off and still
    only occur for hidden or minimized windows when on.
20. From a built `.app`, launch a second instance (or reopen the app while its
    window is hidden): the existing process shows/focuses the window instead of
    opening a second window.
21. With **Background notifications** on and the main window hidden or
    minimized, a guarded operation posts a notification for both success and
    failure. The title is
    `Colima <action> finished` or `failed`; the body names the profile and does
    not include raw output. A visible-window operation must not notify. Allow
    notifications in **System Settings → Notifications → Colima Manager**; the
    app has no in-app permission command (the toggle lives in **Preferences**).
22. The tray uses the dedicated template icon and its tooltip reads
    `Colima Manager — <profile>: Running|Stopped|Unavailable` (initially
    `Checking…`). **Refresh** refreshes tray status and the window; **Open
    App**, Start/Stop, and **Quit** keep their existing behavior.
23. The **About & updates** card shows the app and Colima versions (with
    `Checking…`/`Unavailable` fallbacks), **View repository** opens the GitHub
    repository, and **Check for updates** is the only update-check trigger: no
    check happens on mount or on the auto-refresh timer. With an available
    update, version, release date, and notes appear; nothing downloads until
    **Download and install update**, progress is shown, and after installation
    the old build keeps running until **Restart now** is clicked. Check,
    install, and restart errors are inline; install/restart are disabled with a
    wait message while a Colima operation is busy. Confirm the card is present
    when Colima is missing or unavailable.
24. A real update check → download → install → relaunch needs a published
    newer GitHub Release with a valid updater minisign signature and an older
    updater-capable installed build. Apple signing/notarization is not
    required, but Gatekeeper may warn or block the first direct launch of an
    unsigned (or Tauri default ad-hoc) build; users may need to right-click
    Open, approve it in System Settings, or clear the quarantine attribute with
    `xattr`. At this snapshot this end-to-end flow is not yet verified. Version
    0.1.0 cannot self-update; install the 0.2.0 DMG manually first.

Launch at login, single-instance handoff, and notification delivery need a
built `.app` (for example `pnpm build:app` or `pnpm tauri build`) and cannot be
fully verified in unit tests. Do not treat the Vitest/Rust suites as covering
those macOS integrations. An update check/download/install/relaunch also needs
a published newer release with a valid updater minisign signature; Apple
signing/notarization is not required. Do not treat the updater Vitest coverage
as an end-to-end update test.

`colima start`, `colima stop`, `restart`, `update`, `prune`, and `delete`
change local VM state (delete removes the profile's containers, runtime data,
and settings; prune clears the shared cache used by all profiles) and can take
minutes. Do not run them as part of an automated or casual test unless that
action is intended; prefer a disposable profile or ask the user.

The Kubernetes panel's info lookup is read-only. Changing its switch only
changes the per-profile saved preference until a later intended start; do not
run `colima start` or `stop` merely to verify the panel. Unit tests cover the
toggle, preview, and read-only info with injected configs.

## Release and build output

Releases are manual, local macOS releases distributed through GitHub Releases
only; there is no App Store, TestFlight, or Apple-hosted distribution. There is
no CI release workflow (`.github/workflows/release-macos.yml` was removed). The
only release-related workflow is
`.github/workflows/release-promotion-guard.yml`: it runs on `pull_request`
targeting `release` with `permissions: contents: read`, no secrets, and no
build/publish steps. Its job/check is named `release-promotion-source` and
fails unless the PR comes from this repository's `main` branch, its head SHA
equals the current `origin/main` (re-fetched so a main move during the run
fails), and `origin/release` has no content changes outside `main` since the
merge-base (full-history checkout/fetch). Promotion is a `main → release`
pull request merged with a **merge commit** (not squash or rebase). All
changes, including release tooling, docs/skills, and version/changelog updates,
land on `main` first; nothing updates `release` directly and release-only
commits are forbidden. Release content/tree must equal `main`'s tree at
promotion time, while the merge-commit SHA legitimately differs.

- `pnpm build:macos` is `pnpm tauri build --bundles app dmg`. With
  `bundle.createUpdaterArtifacts: true` it produces the `.app`, DMG,
  `.app.tar.gz`, and `.app.tar.gz.sig` (given the updater minisign signing key;
  no Apple signing setup is required) under
  `src-tauri/target/release/bundle/`.
- `pnpm build:app` builds without bundling.
- `pnpm release:macos --dry-run` runs all release guards with read-only
  `gh api` calls and prints the plan; it does not build, tag, stage, or write.
- `pnpm release:macos` is the only release entry point
  (`scripts/release-macos.mjs`, with pure guards/helpers in
  `scripts/release-lib.mjs`). It requires macOS, Node 24, authenticated `gh`,
  `CI` unset, a clean checkout on `release`, local HEAD == `origin/release`,
  and local HEAD tree == `origin/main` tree (heads and trees fetched through
  `gh api branches/...`). `release` is the only branch that may create a
  package; never build from `main`, and never add a release-only commit. It
  also requires every protection in `scripts/release-branch-ruleset.json` on
  the effective `release` rules (deletion, non-fast-forward, signed commits,
  merge-only `pull_request`, and the required `release-promotion-source` check
  from GitHub Actions integration id 15368), plus active source rulesets with
  empty bypass actors. It rejects a lingering `required_linear_history` rule
  and missing/malformed/multiple allowed merge methods. GitHub enforced the
  required PR check when the promotion PR merged; the post-merge script
  verifies the active ruleset and content equality, not a check run on the
  release merge SHA. It also requires the three version files agreeing on a
  version greater than the highest published release, a non-empty
  `CHANGELOG.md` section for that version, and the updater minisign key
  (`TAURI_SIGNING_PRIVATE_KEY`, defaulting to
  `~/.tauri/colima-manager.key`). It does not require or use Apple
  signing/notarization credentials, certificates, or tools, and it strips
  inherited `APPLE_*` variables from the Tauri build environment. It refuses
  duplicates by commit SHA across published releases, drafts, and all
  repository tags pointing at HEAD, prints only whether the updater key is
  present, builds the unsigned (or Tauri default ad-hoc) app and DMG with
  `pnpm build:macos`, validates that the app bundle, DMG, updater archive, and
  `.sig` exist and are non-empty (optionally inspecting `codesign` only as a
  non-fatal diagnostic), stages
  `Colima.Manager_<version>_<arch>.dmg`,
  `Colima.Manager_<version>_<arch>.app.tar.gz`, its `.sig`, `latest.json`, and
  notes under ignored `.release-artifacts/`, then creates a **draft** with
  `gh release create ... --draft --target <full HEAD SHA>`. It never publishes,
  force-pushes, or deletes/overwrites a release or asset. `latest.json` lists
  both `darwin-<arch>` and `darwin-<arch>-app` entries with the same signature
  and URL. Gatekeeper may warn or block the first direct launch of the
  unsigned (or ad-hoc) build; users may need to right-click Open, approve it
  in System Settings, or clear the quarantine attribute with `xattr`. The
  script does not automate any Gatekeeper bypass or Apple step.
- **Rollout state at this snapshot:** `release` is protected and 0.2.0 is
  released. The live release ruleset still needs to match the PR-gated
  content-mirror template: set `allowed_merge_methods` to exactly `["merge"]`
  and remove `required_linear_history`. Apply
  `scripts/release-branch-ruleset.json` to `release`, land this change on
  `main`, then promote through a `main → release` PR merged with a merge commit
  (the required `release-promotion-source` check must pass). Verify
  `gh api repos/ansarisaqlain987/colima-manager/rules/branches/release`; the
  script fails closed until the active ruleset and content match. Exact
  commands are in
  [`.skills/publish-release/SKILL.md`](../.skills/publish-release/SKILL.md).
- **Distribution and signing:** GitHub Releases is the only distribution
  channel. Local builds and the DMG are unsigned or Tauri default ad-hoc; no
  Apple Developer ID identity or notarization credentials are used, and
  Gatekeeper may warn on the first direct launch. The updater minisign key is
  local at `~/.tauri/colima-manager.key`; never print, commit, or regenerate it
  casually.
- Version numbers are present in `package.json`, `src-tauri/Cargo.toml`, and
  `src-tauri/tauri.conf.json` (0.2.0 at this snapshot); keep them in sync when
  bumping, and add the matching `CHANGELOG.md` section.
- Build output is ignored (`dist/`, `src-tauri/target/`,
  `.release-artifacts/`) and must not be committed.
- Version 0.2.0 is the first updater-capable release; 0.1.0 cannot self-update
  and needs a manual DMG install.
- The full policy and publish step (separate explicit confirmation) is in
  [`.skills/publish-release/SKILL.md`](../.skills/publish-release/SKILL.md);
  `pnpm release:macos` only creates a draft.

## Troubleshooting

| Symptom                                                      | Check                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App window is not visible after `pnpm tauri dev`             | Expected after the first launch unless **Open window at launch** is on (default off); use the menu-bar tray → **Open App** or enable it in **Preferences**. A fresh first run always shows the window.                                                                                                                                                                                   |
| Launch at login does not take effect                         | Check **Preferences** → **Launch at login** and the macOS login items; autostart uses a `LaunchAgent` and needs a built `.app`.                                                                                                                                                                                                                                                          |
| No notification after an operation                           | Notifications only appear when **Background notifications** is on and the operation finishes while the window is hidden or minimized. Check **Preferences** and **System Settings → Notifications → Colima Manager**; there is no in-app permission prompt.                                                                                                                              |
| Refresh interval is rejected or reset to 10                  | The valid range is 5–300 seconds. `update_preferences` returns `Refresh interval must be between 5 and 300 seconds.` for invalid input; an invalid value already stored in `settings.json` normalizes to 10 on load. Check the message under the interval control.                                                                                                                       |
| Reset reports launch-at-login failure                        | The persisted preferences were reset before launch at login is disabled, so the dialog shows the warning and already reflects the reset defaults. Check **Preferences** → **Launch at login** and the macOS login items, then retry.                                                                                                                                                     |
| `colima` not found when launched from Finder/app bundle      | Confirm `COLIMA_PATH` points to the executable, or ensure the login shell's `PATH` includes it. The backend calls `fix_path_env::fix()`.                                                                                                                                                                                                                                                 |
| Vite fails with "Port 1420 is already in use"                | Free the port or stop the other dev server; the port is strict by design.                                                                                                                                                                                                                                                                                                                |
| `pnpm lint:check` cannot create a `pnpm dlx` cache           | Run the local ESLint/Prettier binaries shown above, or fix cache permissions/network access.                                                                                                                                                                                                                                                                                             |
| Frontend says Tauri invoke is unavailable                    | You are running `pnpm dev` in a browser; use `pnpm tauri dev`.                                                                                                                                                                                                                                                                                                                           |
| Rust changes do not appear                                   | Restart `pnpm tauri dev`; Vite intentionally ignores `src-tauri/**`.                                                                                                                                                                                                                                                                                                                     |
| Kubernetes info says the config could not be read            | The panel shows `config_path`/`config_error`. Check `<config-base>/<profile>/colima.yaml`; the config base follows Colima's precedence (existing `COLIMA_HOME`, existing `~/.colima`, `$XDG_CONFIG_HOME/colima`, then `~/.colima`).                                                                                                                                                      |
| Kubernetes details are Unknown or the switch is disabled     | Unknown saved state can mean a missing/unreadable/malformed profile config. The switch is intentionally disabled while running, busy, or when status is unavailable, and for runtimes other than docker/containerd (`incus`). Stop the profile and re-check status before changing it.                                                                                                   |
| `kubectl is not installed` warning                           | The panel checks `PATH` for an executable `kubectl` only. Install it (for example `brew install kubectl`), then reload the panel; the app never runs `kubectl` for this check.                                                                                                                                                                                                           |
| `Check for updates` fails or offers no version               | It reads the published GitHub `releases/latest/download/latest.json`; drafts are not served there, and the manifest must name a newer version with a valid updater minisign signature. Check network access, that the release is published, and the inline error. There is no background or timer check.                                                                                 |
| `pnpm release:macos` reports a missing ruleset or protection | At this snapshot the live release ruleset still needs its rollout update: apply `scripts/release-branch-ruleset.json` to `release` (merge-only `allowed_merge_methods`, no `required_linear_history`), land the change on `main`, then promote through a `main → release` PR merged with a merge commit. Verify `/rules/branches/release`. Do not weaken or bypass the check or ruleset. |
| Release signing preflight fails                              | It checks only the updater minisign key: `TAURI_SIGNING_PRIVATE_KEY` or a non-empty, readable `~/.tauri/colima-manager.key`. No Apple environment variable or certificate is required. Never print or commit the key.                                                                                                                                                                    |

## Documentation upkeep

When a command, script, prerequisite, check, or troubleshooting step changes,
update this file. For architecture, structure, and agent-facing rules, update
[architecture.md](architecture.md), [project-structure.md](project-structure.md),
or [agent-guide.md](agent-guide.md) respectively.
