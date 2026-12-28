# Changelog

All notable changes to Colima Manager are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Release tooling reads the section whose heading matches the version in
`package.json` and requires non-empty notes. For each new release, add a
versioned heading such as `## [0.2.0] - 2026-12-26`.

## [0.2.0] - 2026-12-26

### Added

- In-app update checks and minisign-signed macOS app updates (FP-10).
- Local, release-branch-only release tooling (`pnpm release:macos`) that builds
  unsigned (or Tauri default ad-hoc) macOS app/DMG artifacts and
  minisign-signed updater artifacts, generates `latest.json`, and creates a
  draft GitHub release for manual review.
- Exact-mirror release promotion: `release` is the only packaging branch and
  must match `main`'s commit SHA. A main-push-only
  `release-promotion-source` GitHub Actions check and an active release-branch
  ruleset requiring it (integration id 15368, no bypass actors) gate promotion;
  all release-related changes land on `main` first.

### Changed

- macOS releases are now built and published locally by the maintainer; the
  GitHub Actions release-build workflow is removed.
- GitHub Releases is the only distribution channel. The local release tooling
  no longer requires or performs Apple Developer ID signing or notarization:
  the macOS app and DMG are unsigned (or Tauri default ad-hoc), so Gatekeeper
  may warn or block the first direct launch. The updater's minisign signature
  remains required.

## [0.1.0] - 2026-07-10

Initial release.
