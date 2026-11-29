# Changelog

All notable changes to this plugin. Versions follow LancerLogin's release rules: stable `X.Y.Z`, beta `X.Y.Z-beta.N`. Testing-only nightly builds (`X.Y.Z-nightly.YYYYMMDD`) are not listed here; their GitHub prereleases list their commits. Full patch notes for each release are in [docs/releases](docs/releases/README.md).

Add a `## [X.Y.Z] - YYYY-MM-DD` entry above older entries for each stable or beta release.

## [0.1.0] - 2026-11-28

Requires LancerLogin Core `>=2.1.0-beta.14 <3.0.0` (module SDK `^1.10.0`). [Release notes](docs/releases/v0.1.0.md).

First release, and an early one: Notion setup only. It does not assign chores yet.

### Added

- The Chores and Chore log database pickers, **Verify databases** and the **Person-write check**, on Core's shared Notion connection.
- **Settings > Modules > Chores** with the on/off switch and **Dry-run**.
- Member-to-Notion-account matches read from Core's people matching (`listNotionPeopleAccounts`).
