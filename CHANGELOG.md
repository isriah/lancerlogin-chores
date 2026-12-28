# Changelog

All notable changes to this plugin. Versions follow LancerLogin's release rules: stable `X.Y.Z`, beta `X.Y.Z-beta.N`. Full patch notes for each release are in [docs/releases](docs/releases/README.md).

Add a `## [X.Y.Z] - YYYY-MM-DD` entry above older entries for each stable or beta release.

## [1.7.2] - 2026-12-28

Requires LancerLogin Core `>=2.1.0-beta.19 <3.0.0` (module SDK `^1.15.0`), as 1.7.1. [Release notes](docs/releases/v1.7.2.md). No migration; backup version 5.

### Changed

- The background job uses less CPU and fewer D1 queries. One query says which steps have work, so the others are skipped; Done is written only where it changed; and a Chore log nobody has edited for 15 minutes stops returning the same rows.

## [1.7.1] - 2026-12-20

Requires LancerLogin Core `>=2.1.0-beta.19 <3.0.0` (module SDK `^1.15.0`), as 1.7.0. [Release notes](docs/releases/v1.7.1.md). No migration; backup version 5.

### Fixed

- After three failed edits of the day's Discord post, a later Chore log row gets the full three tries again, not one.
- Choosing another Chores database empties Chores' copy of the old one, and the next assignment pass reads the whole new database first. A sweep of the old database part way through, or a page of it read while the new one was saved, never leaves a partial or mixed list.

## [1.7.0] - 2026-12-03

Requires LancerLogin Core `>=2.1.0-beta.19 <3.0.0` (module SDK `^1.15.0`). [Release notes](docs/releases/v1.7.0.md). Migrations 0009 and 0010 add `chores_log_rows` and columns on `chores_runs` and `chores_catalog`; backup version 5.

### Changed

- One Chore log row per chore per day, named after the chore, with everyone on it in Person. Replacements, hand reassignments and reshuffles change Person on the same row; Status is Assigned or Missed.
- The day's Discord post is edited to show who has each chore now, links each chore to its Chore log row and ends with an "Updated" time. A reply pings only members newly given a chore.

### Added

- Each new Chore log row gets a copy of its chore page's checklist, with to-do items unticked.

### Removed

- **Post updated list** on Today's chores, and the Replacement and Reassigned statuses.

## [1.6.1] - 2026-12-02

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`), as 1.6.0. [Release notes](docs/releases/v1.6.1.md). No migration; backup version 5.

### Added

- **Refresh from Notion** on the Chores card reads the Chores database at once, and the card says when it was last read and how many chores are active.

### Changed

- Preview chores names only the members it picked, and shows every chore when they fit in the window.
- The Today's chores meeting card heading shows the meeting title without its time.

## [1.6.0] - 2026-12-02

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`); the live Notion check needs Core 2.1.0-beta.18 or later (module SDK 1.14.0). [Release notes](docs/releases/v1.6.0.md). Migration 0008 adds `chores_assignments.missed`; backup version 5.

### Added

- After its day, a chore whose Done is still empty says **Missed** in the Chore log, so Notion views stop showing it as open. Ticking Done later still counts, and Chores puts the Status back to Assigned or Replacement. Chores marks the last 30 days once the Chore log's Status column has a Missed option; until an Admin adds it in Settings > Chores, nothing else changes and Today's chores says so.

## [1.5.0] - 2026-12-01

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`); the live Notion check needs Core 2.1.0-beta.18 or later (module SDK 1.14.0). [Release notes](docs/releases/v1.5.0.md). No migration; backup version 5.

### Added

- Before the kiosk reminds or refuses a member whose chore isn't Done, Chores checks their Chore log row in Notion; a chore ticked Done a moment ago lets them out on that scan with a thank-you.

### Changed

- Kiosk reminders and refusals put the chore on its own line, and the refusal says "Then scan again" instead of "in a minute".

## [1.4.1] - 2026-11-30

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`). [Release notes](docs/releases/v1.4.1.md). No migration; backup version 5.

### Fixed

- Discord posts link chore names on any Notion host, including app.notion.com.
- Reshuffle chores starts the chores it moves fresh: earlier Reassigned rows are dropped and trashed in Notion, and everyone picked is Assigned.

## [1.4.0] - 2026-11-30

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`). [Release notes](docs/releases/v1.4.0.md). Migration 0007 adds `chores_assignments.retired_by`; backup version 5.

### Added

- Post updated list on Today's chores: a reply with today's chores as they stand, pinging only members whose chore wasn't announced yet.
- Reshuffle chores on Today's chores: chores not yet Done go to members checked in now; old Chore log rows go to Notion's trash.

## [1.3.1] - 2026-11-30

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`). [Release notes](docs/releases/v1.3.1.md). No migration; backup version 5.

### Fixed

- Preview chores shows its note about team tags only when a tag is shown.

### Removed

- Leftover dry-run wording on Today's chores.

## [1.3.0] - 2026-11-30

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`). [Release notes](docs/releases/v1.3.0.md). Migration 0005 adds the pairing switch; migration 0006 retires dry-run and switches off any installation that was on in dry-run; backup version 5.

### Added

- **Preview chores:** who would get which chore at the next required meeting if everyone expected were checked in; saves nothing.
- **Pair members from different teams** can be turned off.
- The Schedule card lists this week's meetings that get chores.
- Chores reads the Chores database while it's off, so the preview is current.

### Changed

- Hand-run passes and reassignments on Today's chores are refused while Chores is off.

### Removed

- Dry-run.

## [1.2.0] - 2026-11-30

Requires LancerLogin Core `>=2.1.0-beta.17 <3.0.0` (module SDK `^1.13.0`). [Release notes](docs/releases/v1.2.0.md). Migration 0004 adds the kiosk settings and the gate log; backup version 3.

### Added

- The kiosk shows a member their chore when they check in.
- At check-out, the kiosk can remind a member whose chore isn't Done, or not let them check out until it is; **Release** on Today's chores lets a member out.

### Changed

- Done is copied from Notion every 5 minutes instead of 10, and again within about a minute after the kiosk reminds or stops someone.

## [1.1.0] - 2026-11-29

Requires LancerLogin Core `>=2.1.0-beta.16 <3.0.0` (module SDK `^1.12.0`). [Release notes](docs/releases/v1.1.0.md). Migration 0003 adds the meeting-relative schedule to `chores_settings`; backup version 2.

### Added

- **When chores run:** at fixed times of day, or relative to the start of the day's first required meeting, with an offset before or after it for each pass.

### Changed

- The Schedule and label cards keep only their controls, with explanations in info tooltips.
- The label card is "Who gets chores and how they're paired", with "Pair across these teams".

### Fixed

- The replacement pass takes an absent member off their chore and leaves the slot unfilled when the member picked to replace them was hand-assigned another chore at the same moment.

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
