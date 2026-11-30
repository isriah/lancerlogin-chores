# Release notes

Every stable or beta release tag has a matching `vX.Y.Z.md` or `vX.Y.Z-beta.N.md` file in this directory. The release is published with it as the GitHub release body. Start with the heading `# <title from .github/plugin-release.json> vX.Y.Z`, then a plain-English summary, followed by **Bugs fixed**, **Features added** and **Features removed** (write `None.` for an empty section). Include update or repair instructions only when specific user action is required.

List each release below as `- [vX.Y.Z](vX.Y.Z.md) - one-line summary`.

- [v1.0.1](v1.0.1.md) - The replacement pass no longer leaves an absent member on a chore when their replacement was hand-assigned elsewhere at the same moment.
- [v1.0.0](v1.0.0.md) - Chores assigns chores: fair picking, the replacement pass, the Chore log, Discord, the Chores page and Reports.
- [v0.1.0](v0.1.0.md) - First release: Notion setup for Chores. It does not assign chores yet.
