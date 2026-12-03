---
name: testcollab-qa
description: "Use when testing an app with the team's TestCollab test cases through the TestCollab MCP server. Runs a test plan that exists, or tests a new feature or a change in up to three rounds (the feature, what the change can affect, and the full set), and reports each result with evidence on its steps."
version: 2.0.0
author: TestCollab
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [qa, testing, browser-automation, testcollab, test-plan, evidence, mcp]
    category: software-development
    requires_toolsets: [terminal, browser]
---

# TestCollab QA

TestCollab is a test management tool. A team keeps its test cases there, runs them, and reports the results. This skill tests an app with the team's test cases through the TestCollab MCP server. It reports each result with evidence on its steps.

## Steps

1. Check that you have the TestCollab MCP tools, for example `get_project_context`. If you do not, stop. Tell the person to connect the MCP server: https://testcollab.com/integrations/mcp-server

2. Get the guide. It is the only source of the procedure, so do not work from memory. Download it with curl and read the whole file, not a summary.

   ```bash
   curl -fsSL https://testcollab.com/agents.md
   ```

3. Do the section of the guide that fits the request:
   - To run a test plan that exists: "Run a test plan with the MCP server".
   - To test a new feature or a change: "Test a change in rounds". It has up to three rounds: first the test cases of the feature, then the test cases of other features that the change can affect, then the full set.

4. Do the test steps with your own browser tool. TestCollab does not run a browser.

## Rules

- Use the MCP tools for each TestCollab action.
- Do not change a test case or an expected result to get a pass.
- Attach evidence to the step that it proves.
- If you did not see the expected result, the status is not passed.
- After 3 failed fix attempts, stop and tell the person.
- Do not ask for the API token. A person puts it into the MCP settings.
