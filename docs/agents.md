# Agents

Agents do the work in ATAC's tasks. ATAC runs them on your server with your own subscriptions and logins, so you use the plan you already pay for.

ATAC has these agents ready to add:

- Claude Code, with your Claude plan or an Anthropic API key
- Codex, with your ChatGPT plan or an OpenAI API key
- Gemini CLI, with your Google account or a Gemini API key
- GitHub Copilot, with your Copilot plan
- OpenCode, with the model provider of your choice
- Grok Build, with your SuperGrok or X Premium plan
- Qwen Code

## Add an agent

1. Open Settings, Models.
2. Under Add an agent, choose the agent.
3. If the agent isn't installed yet, ATAC installs it and opens its sign-in. Follow the steps there.

If you picked agents in the installer, they're already installed and added. Sign in to them in Settings, Models.

You can also pick each agent's default model and reasoning level there. Every task can change them.

## Other agents

ATAC works with any agent that supports ACP, the Agent Client Protocol. To add one that isn't in the list, enter its name and the command that starts it under Add an agent, in Settings, Models.

## Connect an assistant

An assistant on another service, such as Claude or Grok, can start tasks in ATAC, follow them, and send follow-ups. Merging and discarding still happen only in ATAC.

1. Open Settings, Connections, and create a token for the assistant. Choose Read only if it should only follow tasks.
2. In the assistant, add ATAC as an MCP server at `https://<your ATAC address>/mcp`.
3. Give it the token in the header `Authorization: Bearer <token>`.
