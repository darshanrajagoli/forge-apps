# Forge apps: Squawk to Dispatch, Signed As Seen, Letter to File

Source code for three Atlassian Forge apps, published so anyone can read the code and run the tests behind the numbers we quote.

### [Squawk to Dispatch](apps/squawk-to-dispatch/README.md)
For maintenance controllers at small airlines. Turns a pilot's defect note into a dispatch answer: can this plane fly the next run, until when, and which plane can take it if not.

Demo video (1:47): https://youtu.be/V0nxDFGlytk

### [Signed As Seen](apps/signed-as-seen/README.md)
For managers who approve payments in Jira Service Management. Voids an approval when the amount or the vendor's bank account changes after the approver saw it, and blocks "Mark paid" until they approve again. A changed bank account is held until a colleague calls the vendor back, and a Rovo agent, Payment Approval Checker, answers whether a request is safe to pay.

Demo video (2:34): https://youtu.be/SSnzXE9eYBU

### [Letter to File](apps/letter-to-file/README.md)
For regulatory leads at medical software companies. Answers FDA's software change questions for each change in a Jira release, quoting the team's own words, so the lead can decide what needs a new FDA review.

Demo video (2:15): https://youtu.be/uUXxEGRdhfY

Each app README starts with how to try it in a few minutes.

## Check our numbers

Each app has a page that lists every number we quote, how it was measured, and how to check it yourself:

- [Squawk to Dispatch](https://darshanrajagoli.github.io/forge-apps-docs/squawk-to-dispatch/claims.html)
- [Signed As Seen](https://darshanrajagoli.github.io/forge-apps-docs/signed-as-seen/claims.html)
- [Letter to File](https://darshanrajagoli.github.io/forge-apps-docs/letter-to-file/claims.html)

The same claims, with the test file behind each one, are in each app's `docs/CLAIMS.md`.

## Run the tests

You need Node 22.23.4 or newer (CI uses Node 24) and pnpm 12.21.

```sh
pnpm install
pnpm build
pnpm test
pnpm check:manifest --all
```

`pnpm check:manifest` checks each app's Forge manifest: the scopes it asks for, and that no app uses Forge LLMs, outside network calls or containers.

## Layout

| Folder | What is in it |
|---|---|
| `apps/squawk-to-dispatch` | The app, its tests, and the 42 FAA defect reports used for the independent test (`test/independent.json`) |
| `apps/signed-as-seen` | The app and its tests, including the lock matrix in `docs/LOCK_MATRIX.md` |
| `apps/letter-to-file` | The app, its tests, and FDA's worked examples used for the blind test (`test/blind/`) |
| `packages/core-common` | Shared Jira and Forge storage helpers |
| `packages/core-seed` | Demo data seeding that can run twice without making duplicates |
| `packages/core-agent`, `packages/core-agentkit` | Rovo action plumbing and input checks |
| `packages/core-deploy`, `packages/core-qa` | Manifest rendering, deploy scripts and manifest checks |

To deploy your own copy, register your own Forge apps and put their IDs and your site URLs in each `apps/<slug>/deploy.config.json`.

## Docs, privacy and support

App documentation, privacy policies, terms and support pages: [darshanrajagoli.github.io/forge-apps-docs](https://darshanrajagoli.github.io/forge-apps-docs/).

## License

All rights reserved. The code is published for reading and for checking our claims; see [LICENSE](LICENSE).
