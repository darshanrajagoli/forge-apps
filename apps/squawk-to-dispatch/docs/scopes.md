# Scopes

- `storage:app`: Forge key-value storage holds the demo fleet, squawks, deferrals and the timeline (one document per plane plus one meta document, each with a revision number in its key; an older single-entry install is copied across the first time it is read and the old entry is left in place).
- `read:jira-work`: read the clicked issue's summary, description and creation time as the user; check the user's edit permission (`mypermissions`); receive the issue-created trigger event.

Modules: `jira:globalPage` (Fleet board), `jira:issuePanel` (Squawk Dispatch), `jira:adminPage` (seed card), `trigger` (issue created), `rovo:agent` Maintenance Controller with 8 `action` modules. No `llm`, `permissions.external`, remotes, containers or `rovo:mcp`.
Not shipped in this build: JSM portal pilot view, extension flow, sweep, Assets sync, Forge SQL (not available in the workspace).
