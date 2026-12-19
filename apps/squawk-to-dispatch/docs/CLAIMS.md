# CLAIMS: every number or claim shown to users or judges

| Claim | Where used | Proof |
|---|---|---|
| First suggestion right for 30 of 31 blind phrasings (written by a separate AI agent, not pilots), against 23 of 31 for title word search and 25 of 31 for title+keyword word search | README / Technical Implementation | See "Blind-set result" below; test `test/blind.test.ts`. |
| Builder-written phrasings (two sets, 30 and 20; not blind, keywords were written with them in view): ours 30/30 and 19/20; titles-only search 21/30 and 12/20; titles+keywords search 25/30 and 18/20 | Not used in any user-facing text | `test/match.test.ts` "EVAL (builder-written sets)". Shown only to be transparent that the gap over a keyword search that also reads our keyword lists is small. |
| Install to value: about 45 s to install on a fresh site, and about 8 s from pressing Seed demo data to the Fleet board (measured 2026-12-09, site B, fresh admin, production 2.0.0) | README, listing | Timed by hand in a browser on a fresh site, 2026-12-09. Single run, rounded; not an average. |
| Wow squawk "N208QX left landing light inop" gives Landing lights (33-01) first | Video, README | `test/match.test.ts` "wow squawk" |
| The same pilot phrase always gives the same list (deterministic, no language model in the app) | Technical Implementation | Matcher is plain code in `src/match/matcher.ts`; manifest has no `llm`, egress or containers (`pnpm check:manifest`). |
| Seed gives 3 green and 5 amber planes at any seed time | Devpost testing steps | `test/engine.test.ts` "seed" and "late-evening seed" cases (6 seed times, including 21:10 and 23:00 Chicago) |
| Loop: report -> amber with deadline -> second report -> red "required 1, operative 0" -> moving the run to a green plane | Video, README | `test/engine.test.ts` "the report-to-dispatch loop" |
| Repair intervals B 3, C 10, D 120 days; day of discovery not counted; deadline 23:59 operator-local | Docs | `test/engine.test.ts` "time and expiry". Interval values are the sample data's own, fictional and modelled on the public FAA MMEL structure (the term MMEL is used only in docs, never on the app screens); not FAA text. |
| No sourced real-world number about the problem is claimed | Anywhere | Deliberately none. Add only with URL plus exact quote. |

Honest limits: the approved list has 34 fictional items; the matcher keywords were written by the builder, not by a maintenance professional.


## Blind-set result (run once, matcher frozen at a859123, blind set committed at 9415054)
31 pilot phrasings written by a separate agent that saw only item ids and titles, never our keyword lists. First suggestion correct: **ours 30 of 31**, plain word search over titles only 23 of 31, plain word search over titles plus our keyword lists 25 of 31. Our right item was in the top 3 for 30 of 31. The one miss: "GPS2 lost sat lock, no position, shows dr" (expected 34-02, got 27-01). Test: `test/blind.test.ts` (data `test/blind.json`). Matcher was not tuned after seeing this set. The gap over the stronger baseline is 5 of 31; we report it below the headline numbers for that reason.

## Independent-set result (real maintenance write-ups, matcher not changed)
42 write-ups taken from the FAA Service Difficulty Reporting System (public query at sdrs.faa.gov, difficulty dates 2023 to 2025), each an opening statement of a defect on an item the approved list covers, written by mechanics and pilots. Every record has its Operator Control Number in `test/independent.json`, so each can be looked up. First suggestion correct: **ours 38 of 42 (90%)**, plain word search over titles only 29 of 42 (69%), plain word search over titles plus our keyword lists 31 of 42 (74%). Our right item was in the top 3 for 40 of 42. Test: `test/independent.test.ts`.

How it was built: for each covered item we searched the public query for the item's name, then took the first records, in the order the site returned them, whose opening statement was a malfunction of that item (damage, corrosion and missing-hardware reports were skipped). We chose the expected item from the text before running the matcher, and we never looked at matcher output while choosing. The matcher was not changed for this run. The four misses: "BOTH RED POS LGTS INOP" (position-light abbreviation not known), "RT GREEN NAV LIGHT MISSING COVER AND GREEN LENS" (matched GPS #2), "ON CLIMB OUT AUTO PILOT 2 INOP" (the 2 pulled it to VHF COM #2), "THE AMMETER INDICATED A DISCHARGE AND LOW VOLTAGE WARNING LIGHT ILLUMINATED" (matched the door warning light).

Limits we know about: most records are airline and business-jet reports in capitals and shorthand, not Caravan pilot notes; the set covers 21 of the 34 items (none for GPS #2, ADF, TAWS, crew oxygen, windshield anti-ice, the wheel fairings and several others); the SDR holds few reports of minor lighting defects, so the lights are thinly sampled; and the expected labels are our reading of each text.
