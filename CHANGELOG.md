# Changelog

All notable changes to this plugin. Versions follow LancerLogin's release rules: stable `X.Y.Z`, beta `X.Y.Z-beta.N`. Full patch notes for each release are in [docs/releases](docs/releases/README.md).

Add a `## [X.Y.Z] - YYYY-MM-DD` entry above older entries for each stable or beta release.

## [1.0.1] - 2026-11-29

Requires LancerLogin Core `>=2.1.0-beta.16 <3.0.0` (module SDK `^1.12.0`). [Release notes](docs/releases/v1.0.1.md).

### Fixed

- The replacement pass takes an absent member off their chore and leaves the slot unfilled when the member picked to replace them was hand-assigned another chore at the same moment; before, the absent member kept the chore.

## [1.0.0] - 2026-11-29

Requires LancerLogin Core `>=2.1.0-beta.16 <3.0.0` (module SDK `^1.12.0`). [Release notes](docs/releases/v1.0.0.md).

### Added

- Picking for each required meeting, with fair counts from Attendance's reporting start date, team mix and a weekly or daily crew, and a replacement pass for anyone not checked in.
- The `chores.run` job: Chore log rows, the Discord post and its reply, the chore catalogue and Done copied back from Notion.
- The **Chores** page (Today's chores) for Admins and Operators, with Run now, Reassign/Fill and a message preview.
- Schedule, Who gets chores and Discord cards in **Settings > Modules > Chores**.
- Reports: **Chore assignments** and **Members - Chores**.

### Changed

- The Chores and Chore log columns are matched in Core's table, so they can have any names; Verify databases is replaced by saving the matches.

## [0.1.0] - 2026-11-28

Requires LancerLogin Core `>=2.1.0-beta.14 <3.0.0` (module SDK `^1.10.0`). [Release notes](docs/releases/v0.1.0.md).

First release, and an early one: Notion setup only. It does not assign chores yet.

### Added

- The Chores and Chore log database pickers, **Verify databases** and the **Person-write check**, on Core's shared Notion connection.
- **Settings > Modules > Chores** with the on/off switch and **Dry-run**.
- Member-to-Notion-account matches read from Core's people matching (`listNotionPeopleAccounts`).
