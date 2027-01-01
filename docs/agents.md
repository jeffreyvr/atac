# Agents

Agents do the work in ATAC's tasks. ATAC runs them on your server with your own subscriptions and logins, so you use the plan you already pay for.

ATAC has these agents ready to add:

- Claude Code, with your Claude plan or an Anthropic API key
- Codex, with your ChatGPT plan or an OpenAI API key
- Antigravity (`agy`), with your Google account or an API key
- OpenCode, with the model provider of your choice
- Grok Build, with your SuperGrok or X Premium plan

## Add an agent

1. Open Settings, Models.
2. Choose Add next to the agent.
3. If the agent isn't installed yet, ATAC installs it and opens its sign-in. Follow the steps there.

If you picked agents in the installer, they're already installed and added. To sign in to one, open its actions menu and choose Sign in.

To pick an agent's default model and reasoning level, open its actions menu and choose Edit. Every task can change them.

## Update an agent

1. Open Settings, Models.
2. Open the agent's actions menu and choose Update.
3. Wait for the terminal to finish, then choose Done. ATAC checks the agent again.

Claude Code has no Update item. It updates with ATAC.

## Other agents

ATAC works with any agent that supports ACP, the Agent Client Protocol. To add one that isn't in the list, choose Add a custom command in Settings, Models, then enter its name and the command that starts it.

## Connect an assistant

An assistant on another service, such as Claude or Grok, can start tasks in ATAC, follow them, and send follow-ups. Merging and discarding still happen only in ATAC.

1. Open Settings, Connections, and create a token for the assistant. Choose Read only if it should only follow tasks.
2. In the assistant, add ATAC as an MCP server at `https://<your ATAC address>/mcp`.
3. Give it the token in the header `Authorization: Bearer <token>`.
