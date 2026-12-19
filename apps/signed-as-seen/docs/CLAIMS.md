# Claims (every number or claim shown to users)
| Claim | Proof |
|---|---|
| Measured on 6 ways a request can change after you looked: Jira's lock stops 3 and does not stop 3; Signed As Seen catches 2 of those 3 in the browser and the third provisionally | docs/LOCK_MATRIX.md rows 1-4, 7, 8 (measured 2026-12-09); no Automation score stated |
| A change while you read refuses your approve click and shows what changed | test/loop.test.ts "refuses a stale click"; live fingerprint change in LOCK_MATRIX row 1; browser click UI-CHECK 1 |
| A changed vendor bank account voids the approval and a new approval is created | LOCK_MATRIX row 2 (live) and test/loop.test.ts |
| Five demo requests, one vendor list of five | src/app/seed.ts REQUESTS and VENDORS |
| Zero developer-side AI cost, no egress | manifest.base.yml has no llm, remotes or permissions.external; `pnpm check:manifest signed-as-seen` |
| FBI 2025 IC3 report: BEC losses $3,046,598,558 | FBI IC3, 2025 Internet Crime Report, p. 26 "Three Year Complaint Loss Comparison", row "BEC $3,046,598,558" (2024: $2,770,151,146); definition p. 59: "BEC is a scam targeting businesses or individuals working with suppliers and/or businesses regularly performing wire transfer payments." https://www.ic3.gov/AnnualReport/Reports/2025_IC3Report.pdf (read 2026-12-18) |
| The payment file check holds any line that is not approved, no longer matches, pays a different amount or a different account, repeats a request, or is from another project, and shows account numbers as last 4 digits only | test/payfile.test.ts (8 tests); src/app/payfile.ts |
| After a void, whoever changed the amount, the vendor or the vendor's bank account (in Assets or the Vendor list) cannot give the new approval | test/engine.test.ts and src/app/guard.ts; Assets path seen live 2026-12-19 on an Assets site: the packet said "You changed the vendor's bank account after the last approval, so someone else has to approve it" (video footage take "assets") |
