# Scopes (declared in M0; frozen)

| Scope | Why |
|---|---|
| `read:jira-work` | read changes (epics), their stories, linked risks and the severity (priority) history |
| `write:jira-work` | create the sample issues, set the release gate property on the Release issue, move a change to another version, add a record comment |
| `read:jira-user` | show who decided |
| `manage:jira-project` | create the sample project GLUCO |
| `manage:jira-configuration` | create the Release issue type, the release workflow (with the gate validator) and their schemes during Seed demo |
| `storage:app` | assessments, answers and the seed ledger (Forge key-value storage; no SQL) |

No `external`, no `llm`, no containers, no remotes. Observed 403s: none during the live seed on site A.
