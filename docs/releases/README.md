# Release notes

Every stable or beta release tag has a matching `vX.Y.Z.md` or `vX.Y.Z-beta.N.md` file in this directory. The release is published with it as the GitHub release body. Start with the heading `# <title from .github/plugin-release.json> vX.Y.Z`, then a plain-English summary, followed by **Bugs fixed**, **Features added** and **Features removed** (write `None.` for an empty section). Include update or repair instructions only when specific user action is required.

List each release below as `- [vX.Y.Z](vX.Y.Z.md) - one-line summary`.

- [v1.7.2](v1.7.2.md) - The background job does less work when nothing changed.
- [v1.7.1](v1.7.1.md) - Discord post edit retries, and a changed Chores database.
- [v1.7.0](v1.7.0.md) - One Chore log row per chore with its checklist; the Discord post stays current.
- [v1.6.1](v1.6.1.md) - Refresh from Notion; Preview chores shows every chore and names only the picked.
- [v1.6.0](v1.6.0.md) - Past chores left undone say Missed in the Chore log.
- [v1.5.0](v1.5.0.md) - The kiosk checks Notion before reminding or refusing a check-out.
- [v1.4.1](v1.4.1.md) - Reshuffle starts fresh; Discord links chores on app.notion.com.
- [v1.4.0](v1.4.0.md) - Post updated list and Reshuffle chores on Today's chores.
- [v1.3.1](v1.3.1.md) - Tidy-up: no leftover dry-run wording on Today's chores; the team-tags note shows only with tags.
- [v1.3.0](v1.3.0.md) - Preview chores replaces dry-run; a switch to turn off pairing across teams; this week's meetings on the Schedule card.
- [v1.2.0](v1.2.0.md) - Chores at the kiosk: your chore at check-in, a check-out reminder or gate with Release, and Done copied every 5 minutes.
- [v1.1.0](v1.1.0.md) - Chores can run relative to the meeting's start time; tighter settings cards with tooltips; a replacement-pass race fixed.
- [v1.0.0](v1.0.0.md) - Chores assigns chores: fair picking, the replacement pass, the Chore log, Discord, the Chores page and Reports.
- [v0.1.0](v0.1.0.md) - First release: Notion setup for Chores. It does not assign chores yet.
