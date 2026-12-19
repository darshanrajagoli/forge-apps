# Lock matrix (SPEC section 4, measured 2026-12-09 on site A, development environment)

Lock = `jira.issue.editable=false` as a status property on "Ready to pay" and "Paid" (set by the seed through the workflow REST API; read back and confirmed).
Measured through REST as the app identity (the app has Administer Jira) on a real Jira Service Management company-managed project. "Reached Ready to pay" in these runs used a temporary dev-only workflow transition (the app cannot approve), so rows marked PROVISIONAL need one re-run after a real asUser approval (UI-CHECK 5). Rows needing a browser are UNMEASURED.

| # | Way a request can change after you looked | Jira's lock | Automation rule | Signed As Seen | Evidence |
|---|---|---|---|---|---|
| 1 | Edit the amount while the request is Waiting for approval | NOT stopped (status stays editable; PUT 204) | UNMEASURED | Caught: the approve click is refused and shows Amount (USD) $4,800 -> $48,000 (browser run 2026-12-09, real approver click) | Live: packet fingerprint changed $540 -> $54,000 -> $540. Test: `test/loop.test.ts` (one tab and two tabs). Browser: two tabs, banner exact |
| 2 | Vendor's bank account changed in Assets after approval | NOT stopped (Assets is not on the request; Assets PUT 200) | UNMEASURED | Caught: voided, red banner with Vendor bank account ••4417 -> ••9902, new native approval (browser run, real approver approval, shown on reload; live push after the watcher fix is re-checked in the next run) | Live via dev transition: Assets bank ••4417 -> ••9902, `verify` returned VOIDED, status back to Waiting for approval. UI-CHECK 5 |
| 3 | Edit a field by REST after approval | STOPPED: HTTP 400 "cannot be set. It is not on the appropriate screen" (amount, summary) | UNMEASURED | Not needed; not claimed | Live |
| 4 | Admin or app edit with `?overrideEditableFlag=true` after approval | NOT stopped: PUT 204, amount became 48000 in Ready to pay | UNMEASURED | PROVISIONAL: the issue-updated trigger voided it within 8 s, diff Amount $4,800 -> $48,000 | Live via dev transition, FIN-1 |
| 5 | Add a comment or entity property after approval | NOT stopped (201, 201) | UNMEASURED | Not material (not in the packet); not claimed | Live |
| 6 | App's own void transition from a locked status | n/a | n/a | Works: 204, Jira created a NEW pending approval | Live |
| 7 | Add an attachment after approval | STOPPED: REST 403 "You do not have permission to create attachments for this issue" (browser run; paperclip UI not tried) | not measured | Not needed; not claimed | Browser run, FIN-2 |
| 8 | Edit in the Jira UI after approval (inline) | STOPPED: red toast "Field 'customfield_10843' cannot be set. It is not on the appropriate screen, or unknown"; value unchanged (edit dialog not separately tried) | not measured | Not needed; not claimed | Browser run |
| 9 | Automation rule after approval | STOPPED for request fields: a rule editing the amount in Ready to pay failed (field not editable) | Measured 2026-12-20 | Caught: a manual rule on the vendor's Assets object changed the bank account; the approval on FIN2-4 was voided with Vendor bank account ••9054 -> ••9099, history shows the change by Automation for Jira | Live browser run on site A, 2026-12-20; recorded in the demo video. The void check reads values, not who made the change (src/app/guard.ts verify()) |

## Score (measured rows only)
Measured on 6 ways a request can change after you looked (rows 1 to 4, 7, 8). Jira's lock stops 3 (rows 3, 7, 8) and does not stop 3 (rows 1, 2, 4). Signed As Seen catches rows 1 and 2 (measured in the browser with a real approval) and row 4 (provisional: reached through a dev-only transition). Row 9 (automation rules) was measured once in the browser on 2026-12-20: Jira's lock stops a rule editing a request field, and a rule changing the vendor's bank account in Assets is voided by Signed As Seen.

## UI-CHECK steps
1. (row 1) Open FIN-1 as the approver in tabs A and B. B: edit "SAA Amount (USD)" to 48000, save. A: type a 10+ character reason, click Approve. Expect the red "Changed while you were reading" banner with Amount (USD) $4,800 -> $48,000; the request stays Waiting for approval.
2. (row 7) On FIN-1 after approval (Ready to pay): Attach a file in the issue view, then delete it. Record refused or allowed, and whether the packet turned red.
3. (row 8) On FIN-1 after approval: open the Amount field inline and the Edit dialog. Record refused or allowed.
4. (row 9) Project settings > Automation > create rule: trigger Manual; action Edit work item, set "SAA Amount (USD)" to 1; run it on FIN-1 after approval. Record whether it succeeds, and whether the packet voided. Then try the vendor case: a rule on Assets object updated that sends the request back to Waiting for approval, and record the result.
5. (rows 2 and 4, non-provisional) Do the real flow: approve FIN-1 in the packet, change Northwind's bank account in Assets, and confirm the packet turns red and a new approval appears.
