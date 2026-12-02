# LancerLogin Chores plugin

A LancerLogin module plugin that assigns rotating shop chores to the members checked in at a meeting, records them in Notion and announces them in Discord.

**Status: v1.6.1.** Chores picks members for the day's chores at each required meeting, replaces anyone who hasn't checked in by the replacement time, records the assignments in the Notion Chore log and announces them in Discord. Admins and Operators follow the day on **Today's chores**; Reports list assignments and each member's chore days.

**Needs module SDK 1.11.0 or later** (`listLabels`, `reportingStartDate`, `baselineModule`), and Core's Notion connection and people matching. Chores keeps no Notion token of its own. Core saves it in **Settings > Integrations > Notion** and sends every Notion request; Chores names one of its bindings, the databases an Admin chooses for it. Which member is which Notion account is Core's too: Core keeps the Notion People database in step with the roster, and Chores reads the matches from Core.

| Plugin | LancerLogin Core | Module SDK | Module contract |
| --- | --- | --- | --- |
| 1.6.x | `>=2.1.0-beta.17 <3.0.0` (live Notion check from beta.18) | `^1.13.0` | 1 |
| 1.5.x | `>=2.1.0-beta.17 <3.0.0` (live Notion check from beta.18) | `^1.13.0` | 1 |
| 1.4.x | `>=2.1.0-beta.17 <3.0.0` | `^1.13.0` | 1 |
| 1.3.x | `>=2.1.0-beta.17 <3.0.0` | `^1.13.0` | 1 |
| 1.2.x | `>=2.1.0-beta.17 <3.0.0` | `^1.13.0` | 1 |
| 1.1.x | `>=2.1.0-beta.16 <3.0.0` | `^1.12.0` | 1 |
| 1.0.x | `>=2.1.0-beta.16 <3.0.0` | `^1.12.0` | 1 |
| 0.1.x | `>=2.1.0-beta.14 <3.0.0` | `^1.10.0` | 1 |

## Notion

Chores declares two bindings. Core refuses any database or operation not listed here.

| Binding | Database | Operations |
| --- | --- | --- |
| `chores` | Chores (required) | read: `retrieve`, `query` |
| `log` | Chore log (required) | `retrieve`, `query`, `pages.create`, `pages.retrieve`, `pages.update`, `pages.trash` |

It also looks up one workspace user (`users: ["retrieve"]`) for the Person-write check. It never receives email addresses.

Core's Notion connection needs these of Notion's five capabilities: **Read content**, **Insert content**, **Update content** and **Read user information** (without email addresses). It does not use Insert comments.

Each database needs the columns below, of these types. They can have any names: when you choose each database, Core's table matches them to your columns, guesses from names like these, and can create a missing column or Status option for you (LancerLogin Core 2.1.0-beta.16 or later). Other columns, such as a formula for the exit TV, are allowed and never written.

- **Chores:** Name (title), Area (select), Active (checkbox), People needed (number), Days (multi-select), Notes (rich text).
- **Chore log:** Name (title), Date (date), Chore (relation to the Chores database), Person (people), Status (select with options for Assigned, Replacement, Reassigned (not checked in) and Missed), Done (checkbox, ticked by members, never written by Chores), Assigned by (rich text).

### People

Chores has no People database of its own. Core's people matching (**Settings > Integrations > Notion**) keeps the Notion People database in step with the roster and tells plugins which member is which Notion account. Chores reads that through the module SDK's `listNotionPeopleAccounts` and never writes to People.

## Setup

1. Save the Notion token in **Settings > Integrations > Notion**, share the Chores and Chore log databases with that connection in Notion, and set up people matching there (the People database).
2. On the Chores setup screen, paste each database's link, choose **Read columns**, check the matches and choose **Save**. Chores verifies both databases as soon as both are saved.
3. Run the **Person-write check**: Chores adds one "TEST – Person write check – date" row to the Chore log with Person set to an account you choose from Core's copy of People, reads it back and moves only that row to Notion's trash. Notion notifies that person, so use a test account that has agreed to it.
4. Chores stays off until you turn it on in **Settings > Chores** (step 8).
5. Under **Schedule**, choose **When chores run**:
   - **At fixed times of day:** the assignment and replacement passes run at the same times every meeting day.
   - **Relative to the meeting's start time:** each pass runs a number of minutes before or after the start of the day's first required meeting, up to 12 hours either way.
   
   If a meeting moves after chores are assigned, the assignments stay and the replacement time follows the meeting.
6. Under **Who gets chores and how they're paired**, add the labels whose members never get chores. Pairing members from different teams is on by default: add the team labels to pair across, or turn **Pair members from different teams** off to pick by turn only.
7. Under **At the kiosk** (LancerLogin Core 2.1.0-beta.17 or later):
   - **Show members their chore when they check in** adds the chore to the kiosk's welcome screen. It is on by default.
   - **When a member checks out before their chore is Done** is **Let them check out** by default. The other choices:
     - **Remind them** checks the member out and shows a reminder.
     - **Don't let them check out** refuses the check-out until the chore is Done in Notion, or a coach taps **Release** on Today's chores. A member who leaves anyway can contest the missed check-out.

   Before the kiosk reminds or stops someone, Chores checks their Chore log row in Notion, so a member who has just ticked Done checks out on that scan (LancerLogin 2.1.0-beta.18 or later; on older versions they get out on their next scan, about a minute later). Done is also copied from Notion every 5 minutes. When that copy is older than 15 minutes, or a kiosk is offline, replaying queued scans or running an older version, members check out as usual.

8. Choose **Preview chores** on the Chores card to see who would get which chore at today's required meeting, or the next one within a week, as if every expected member were checked in. It saves nothing, writes nothing to Notion and posts nothing to Discord; **Pick again** draws again. Only the picked members are named. When the picks look right, turn **Chores is on** and choose **Save settings**.

Coaches: chores go to members checked in at a required meeting. If someone forgot to scan, check them in from the dashboard, which counts as present. An attendance correction does not count.

## Privacy

The roster includes minors. Chores sends Notion only chore, date, person and status in the Chore log. No check-in times leave LancerLogin. Logs and job results carry counts and codes, never names.

## Limits

- **One job, `chores.run`, every 5 minutes.** A pass can start up to 5 minutes after its time.
- **The Chores database is read from Notion every 3 hours,** and again before a day's pass when that copy is over 6 hours old. **Refresh from Notion** on the Chores card reads it at once, for example after ticking Active on a new chore; the card shows when it was last read. Only chores with Active ticked are used.
- **Fair picking counts from Attendance's reporting start date** (Settings > Attendance > Configuration); blank means all history. Chores has no season date of its own.
- **Only required meetings get chores.** A day without one is skipped.
- **An unclear Discord send is never repeated on its own.** Today's chores offers Retry. An unclear Chore log create is resolved by reading that day's log.
- **Members without a Notion match are still assigned**, with Person left empty; Today's chores lists them.
- **Post updated list** on Today's chores replies to the day's post with the chores as they stand after replacements and reassignments. It pings only members whose chore no earlier post or reply announced that day.
- **Missed chores:** after its day, a chore whose Done is still empty says Missed in the Chore log, within 5 minutes of local midnight. Ticking Done later still counts as credit, and Chores puts the Status back to Assigned or Replacement within 5 minutes. Only the last 30 days are marked; a row deleted from the log is skipped. Installations verified before 1.6.0 need the Missed option added to the Status column (Settings > Chores) first.
- **Reshuffle chores** on Today's chores gives every chore not yet Done to members checked in now, members without a chore first. Those chores start fresh: their Chore log rows, including earlier Reassigned ones, go to Notion's trash, everyone picked is Assigned, and Discord gets the updated list. Today only: a week crew isn't changed.

## Development

```
npm test
node scripts/verify-with-core.mjs --core <path to a LancerLogin Core checkout> --mode acceptance
```

Tests use synthetic data only and never call Notion or Discord.
