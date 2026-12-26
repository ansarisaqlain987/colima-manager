# Changelog

All notable changes to Colima Manager are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Release tooling reads the section whose heading matches the version in
`package.json` and requires non-empty notes. For each new release, add a
versioned heading such as `## [0.2.0] - 2026-12-26`.

## [0.2.0] - 2026-12-26

### Added

- In-app update checks and signed macOS app updates (FP-10).
- Local, release-branch-only release tooling (`pnpm release:macos`) that builds
  signed and notarized updater artifacts, generates `latest.json`, and creates a
  draft GitHub release for manual review.
- A `release-promotion-source` check for pushes to `main`, plus a documented
  exact-mirror promotion flow for the `release` branch.

### Changed

- macOS releases are now built and published locally by the maintainer; the
  GitHub Actions release-build workflow is removed.

## [0.1.0] - 2026-07-10

Initial release.
