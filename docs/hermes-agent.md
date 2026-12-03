# Agentic QA Testing

Use an AI agent to run TestCollab test plans against a running web app. This page covers [Hermes Agent](https://github.com/NousResearch/hermes-agent), [Claude Code](https://docs.anthropic.com/en/docs/claude-code), and [Codex](https://openai.com/index/codex/).

> **The `testcollab-qa` skill moved.** It is now in [TCSoftInc/testcollab-agent-skills](https://github.com/TCSoftInc/testcollab-agent-skills), and it uses the TestCollab MCP server in place of the CLI. The skill folders in this repository stay only so that old install links work.

## How it works

```
A person chooses the test cases (TestCollab app)
         │
         ▼
The agent reads the test plan through the MCP server
         │
         ▼
The agent does each step in a browser
         │
         ▼
The agent reports each result, with evidence on its steps
```

People decide **what** to test. The agent **executes** it.

## Setup

### 1. Connect the TestCollab MCP server

The skill needs version 1.6.0 or later. The setup page has the steps for each agent and for the API token: https://testcollab.com/integrations/mcp-server

### 2. Install the skill

Hermes Agent:

```bash
curl -fsSL https://raw.githubusercontent.com/TCSoftInc/testcollab-agent-skills/main/install.sh | bash -s -- hermes
```

Claude Code:

```bash
curl -fsSL https://raw.githubusercontent.com/TCSoftInc/testcollab-agent-skills/main/install.sh | bash -s -- claude-code
```

Codex:

```bash
curl -fsSL https://raw.githubusercontent.com/TCSoftInc/testcollab-agent-skills/main/install.sh | bash -s -- codex
```

The installer copies one file, `SKILL.md`, into the skills folder of the agent: `~/.hermes/skills/software-development/testcollab-qa/`, `~/.claude/skills/testcollab-qa/` or `~/.codex/skills/testcollab-qa/`. Restart Codex after the install.

### 3. Give the agent a browser tool

TestCollab does not run a browser. Hermes Agent has its own browser tools. For Claude Code and Codex, use a browser tool that your agent supports, for example the Playwright MCP server.

## Usage

Start the agent in the folder of your app, not in `testcollab-cli`, and ask in plain words:

> Run the test plan "Nightly regression" against http://localhost:3000.
> Log in as user@example.com with the password password123.

The agent then:

1. Finds the test plan and reads its test cases through the MCP server.
2. Does each step in the browser and compares what it sees with the expected result.
3. Reports each test case when it is finished, with a file on each step as evidence.

For a new feature or a change, ask the agent to test it in rounds: first the test cases of the feature, then the test cases of other features that the change can affect, then the full set if you want it. The procedure for both requests is in the guide for agents: https://testcollab.com/agents.md

### Non-interactive runs

Pass the same request on the command line:

```bash
hermes -z "Run the test plan \"Nightly regression\" against http://localhost:3000. Login: user@example.com / pass123." --accept-hooks
```

```bash
claude -p "Run the test plan \"Nightly regression\" against http://staging.example.com. Login: ..."
```

```bash
codex exec "Run the test plan \"Nightly regression\" against http://staging.example.com. Login: ..."
```

## Tips

- **Keep test plans small.** 10 to 30 test cases in a plan work best. With a larger plan, the agent can lose track.
- **Write concrete expected results.** "Page loads correctly" is not clear. "The URL changes to /dashboard and the heading 'Welcome' is visible" is testable.
- **Give the test login in the request.** Then the agent does not stop at the login page. Use a test account, not a real one.
- **Use a staging or local environment, not production.** A test run by an agent can change data.

**Codex sandbox note:** the default sandbox of Codex blocks new listening sockets. If your browser tool is `playwright-cli`, it needs one to start a browser. Run Codex with `--full-auto`, or with the flag of your Codex version that lifts this limit.

## Related

- [The skills repository](https://github.com/TCSoftInc/testcollab-agent-skills): the skill, the installer, and the block for a Claude Code verify skill
- [Agentic QA Guide](agentic-qa.md): the CLI route, for a script or a pipeline that has a shell and no MCP connection
