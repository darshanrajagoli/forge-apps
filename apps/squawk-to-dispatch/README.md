# Squawk to Dispatch

Squawk to Dispatch lets a night-shift maintenance controller open a pilot's "landing light out" note and see on one screen whether that plane can still fly the 6 a.m. run, until when, and which plane can take the run if it can't.

5 a.m. at a small cargo airline. A pilot writes "left landing light out" in the logbook. The maintenance controller on shift has about an hour to work out, from a binder and a spreadsheet, whether the plane may fly with it broken, for how many days, and whether a second fault changes the answer. Count one day wrong and a good plane sits on the ground, or a plane that shouldn't fly takes off.

**Is software deciding whether a plane can fly?** No. It counts the days and checks the airline's approved list of what may be broken. The licensed person decides and signs. Atlassian's AI assistant, Rovo, only quotes that check and can't change a plane's status.

![The Fleet Dispatch Board for a sample cargo airline: N214QX is red, not released because a deferral expired; four planes are amber with their deadlines; three are green and can fly.](docs/img/hero.png)

## The loop
1. A pilot reports a defect (a Jira or Jira Service Management issue naming the plane).
2. The controller picks the matching item from the approved list; the plane turns amber with a deadline.
3. A second report turns it red, "Not released", with the reason.
4. Ask Rovo "can it fly the 6 a.m. run?" and it quotes the check.
5. Outcome: the controller moves the 6 a.m. run to a green plane on the Fleet board. That is a person's decision; the board only shows which planes are green.

Two terms: a **squawk** is a pilot's defect report; a **deferral** is permission to fly with a broken item for a set number of days.

## Try it (judges)
1. Install the app on a Jira site. Open Apps > **Fleet Dispatch Board**: the first screen is **Seed demo data**. Press it, then **Open Fleet board**: 8 planes, 3 green, 5 amber (N214QX turns red about 2 hours after seeding because its own deadline passes, which is correct; the **Reset demo data** section at the bottom of the board, or the admin page, re-bases it; resetting needs a Jira administrator).
2. Create a work item (in a space you made, not the sample "Demo service space") with summary `N208QX left landing light inop`. Press the **Squawk Dispatch** button under the title. The panel suggests **Landing lights (33-01)**. Type your name, tick the confirmation, **Defer**. The plane turns amber.
3. Create a second issue `N208QX right landing light out too` and defer it the same way (its card previews Red first). N208QX turns red: "Not released ... required 1, operative 0".
4. Rovo Chat > **Maintenance Controller**: "Can N208QX fly the 6 a.m. run?" The answer quotes the check.
5. On the Fleet board open N208QX, pick N224QX under **Swap this run with a green plane** and press **Move the run**. The decision is yours.
The Rovo step needs a site with Rovo turned on; everything else works on any Jira Cloud site. The plane drawer shows the same answer without Rovo.

Measured: install about 45 s and Seed to Fleet board about 8 s on a fresh site (single run, 2026-12-09); the matcher puts the right item first for 30 of 31 blind phrasings (23 of 31 and 25 of 31 for two keyword-search baselines); on 42 real FAA service difficulty reports it is first for 38 (29 and 31 for the baselines). Sources: `docs/CLAIMS.md`.

Policy pages: [privacy](https://darshanrajagoli.github.io/forge-apps-docs/squawk-to-dispatch/privacy.html), [terms](https://darshanrajagoli.github.io/forge-apps-docs/squawk-to-dispatch/terms.html), [support](https://darshanrajagoli.github.io/forge-apps-docs/squawk-to-dispatch/support.html).

## Technical implementation
```mermaid
flowchart LR
  Issue[Jira / JSM issue] --> Matcher[lexical matcher]
  Matcher --> Panel[Squawk panel: controller picks]
  Panel --> State[(Forge KVS, one key per plane)]
  State --> Engine[deterministic release check]
  Engine --> Board[Fleet board]
  Rovo[Rovo agent] --> Actions[8 Forge actions] --> Engine
```
- All expiry and release logic is plain code in `src/engine/` (pure functions of the clock and data). Neither the UI nor the agent computes a deadline. Rovo's answers come from the 8 Forge actions listed below.
- Storage is one Forge key-value document per plane plus a small meta document. Each write creates the next revision of a document with the "fail if the key exists" policy, so two editors cannot overwrite each other; `test/store.test.ts` covers it. An older single-entry install is migrated on first read.
- Zero developer-side LLM cost: no `@forge/llm`, no egress, no containers. Rovo runs on the installing site's own Rovo.
- The Rovo agent only proposes (`propose-match`, `draft-deferral`); `propose-match` is re-validated on the server (item, verbatim quote, edit permission, daily limit); `draft-deferral` checks the item, the count and edit permission and only stores a pending deferral; a person confirms in the panel.

Modules and scopes: `docs/scopes.md`. The certificated person decides. Fictional sample data modelled on the public FAA MMEL structure; not for operational use.
