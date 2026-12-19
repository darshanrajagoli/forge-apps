# Letter to File

Letter to File lets a regulatory lead go through every change in a Jira release with FDA's own questions already answered from the team's own words, and decide which changes need a new FDA review and which only need a note in the company's file.

**Demo video (2:15):** https://youtu.be/uUXxEGRdhfY

![Release 4.2 in Letter to File: the banner says the release can't ship yet, and the retraining change is marked "Needs 510(k) review, outside the agreed plan".](docs/img/hero.png)

**Decision support, not regulatory advice. The regulatory lead decides.** Fictional sample devices. Not an FDA-validated system; no 21 CFR Part 11 claim.

## The bad week
An insulin-dosing app is shipping an update. One of its six changes retrains the model that suggests doses, on data from three new hospitals. Before release, the regulatory lead must decide for each change: a note in the company's file, or a new FDA review? Today that is a spreadsheet filled in under release pressure. Too cautious, and a fix waits months for FDA. Too loose, and an unreviewed change to how doses are suggested reaches patients.

## Two fair questions
**Is AI deciding what goes to FDA?** No. Each answer comes with the sentence it was read from, and nothing counts until the regulatory lead has accepted or overridden it.

**How good is the automatic reading?** On FDA's own 19 worked examples our first reading agreed with FDA on 11 of 19. So it fails safe: on the rerun it let 0 of 8 real 510(k) changes through, and asks a person instead (see docs/EVAL.md). Given FDA's own answers, our copy of FDA's flowchart reaches FDA's conclusion on all 19.

## The loop
1. Release 4.2 of GlucoGuide (a fictional insulin-dosing app) shows six changes, each with a decision badge.
2. The regulatory lead opens one and sees FDA's questions answered, each with a quote checked against the source text.
3. An engineer edits another change ("Quarterly retraining of the dosing model, now adding data from 3 new hospitals."). Their coding assistant checks it through this app's tools: outside the change plan FDA already agreed to, so it likely needs a 510(k). Submitting is refused unless the assistant says the person confirmed, and nothing counts until the regulatory lead accepts.
4. Jira refuses to ship 4.2 and names the changes still waiting.
5. The lead moves those changes to 4.3, and 4.2 ships with letters to file for the rest.

510(k): a new FDA submission and review. Letter to file: a memo in the company's records saying no new submission is needed.

When the lead records a decision, the app posts a Letter to File record as a comment on that change. It has the change, the decision and who made it, each FDA question with its answer and source sentence, linked risks, linked test stories (or "None linked in Jira") and the lead's signature. The ship record on the release issue points to it.

## Try it
Needs a site with Jira (the Free plan works). A site with only Jira Service Management is not enough; the app says so and creates nothing.

1. Install the app on a Jira Cloud site, open **Apps > Regulatory release view** in any project (or Jira settings > Apps > Letter to File), press **Seed demo**, then **Open release 4.2**.
2. Open a change: read FDA's questions, the answers and the checked quotes.
3. Set the Summary of the change "Quarterly retraining of the dosing model" to `Quarterly retraining of the dosing model, now adding data from 3 new hospitals.` Reload the release view: it shows "Changed since checked" and the release is blocked. Press Re-assess: "Needs 510(k) review · outside the agreed plan".
4. Try to release the Release 4.2 issue in the sample project: Jira refuses and names the waiting changes. Use **Move to 4.3** on the waiting changes, then **Ship release 4.2**.

## For the engineer's coding assistant
The app exposes four tools over MCP (`check_change`, `list_unassessed`, `explain_decision`, `submit_assessment`). Tools only propose: they can never accept, attest FDA's extra checks, or approve, and `submit_assessment` is refused unless the assistant says the person confirmed (nothing counts until the regulatory lead accepts).

To connect (verified with a real MCP client):
1. A site admin opens admin.atlassian.com > Apps > Sites > (the site) > Connected apps > Letter to File > View app details, switches on "Expose tools to MCP-compatible apps", and presses Enable tools.
2. In a coding assistant, add an HTTP MCP server at `https://mcp.atlassian.com/forge/98c6733c-37e1-44ea-b25b-c7674d81dbb3` and accept the Atlassian consent screen.
3. The four tools appear. On a non-production install their names carry an environment suffix (for example `check_change_development`); on a production install they do not.

## How it works
Pure functions compute the outcome from answers (a decision graph of FDA's 2017 questions plus the device's agreed change plan); a transparent keyword baseline proposes answers with verbatim quotes; every quote is verified against the stored evidence; a Jira workflow validator blocks the Release transition until every change in the release has a fresh, accepted decision. $0 to run: no AI service is called by this app.

Measured: see [docs/CLAIMS.md](docs/CLAIMS.md). Scopes: [docs/scopes.md](docs/scopes.md).

License: proprietary; see the repository [LICENSE](../../LICENSE). Copyright (c) 2026 Darshan Rajagoli. All rights reserved.
