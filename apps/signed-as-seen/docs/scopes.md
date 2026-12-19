# Scopes (equals manifest.base.yml)
Runtime (every install): read:jira-work, write:jira-work (transition, comment), read:jira-user, read:servicedesk-request, write:servicedesk-request (native approval), read:cmdb-object:jira, read:cmdb-schema:jira, read:cmdb-type:jira, read:cmdb-attribute:jira (vendor bank record), storage:app (config, snapshots, receipts).
Demo-setup only (run from the admin page after a site-admin check; no trigger or poll uses them): manage:jira-project (create/delete the demo project), manage:jira-configuration (fields, screens, workflow, statuses), write:cmdb-object/schema/type/attribute:jira and delete:cmdb-object/schema:jira (demo vendors, Reset).
No scope is declared without a use (the four unused scopes were removed 2026-12-09).
No scope was added for the Mark paid gate or the changelog read (they use read:jira-work and the existing Assets read scopes). The gate is a jira:workflowValidator module, saa-paid-gate.
No remotes, no external fetch, no LLM, no containers.
MCP read tools (rovo:mcp saa-mcp: approval-state, approval-log, voided-list): no scope change. They only read with the existing read:jira-work, read:jira-user and storage:app scopes.
