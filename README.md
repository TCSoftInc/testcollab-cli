# TestCollab CLI

Command-line tools for syncing Gherkin feature files, running test plans, and uploading results to [TestCollab](https://testcollab.com).

```
npm install -g @testcollab/cli
```

## Quick Start

Upload test results to TestCollab from your CI pipeline — no setup required:

```bash
export TESTCOLLAB_TOKEN=your_token_here

# Run your tests, then upload results (auto-creates everything in TestCollab)
tc report --project 123 --format junit --result-file ./results.xml --auto-create
```

That's it. The `--auto-create` flag creates the tag, suites, test cases, and test plan for you.

For more control, you can pre-create a test plan and map results by ID:

```bash
# Step 1: Create a test plan with your CI-tagged cases
tc createTestPlan --project 123 --ci-tag-id 456 --assignee-id 789

# Step 2: After running your tests, upload results
tc report --project 123 --test-plan-id 555 --format junit --result-file ./results.xml
```

Or sync BDD feature files to TestCollab:

```bash
tc sync --project 123
```

## Commands

| Command | What it does |
|---------|-------------|
| [`tc createBuild`](#tc-createbuild) | Record the build your pipeline just produced or deployed |
| [`tc createTestPlan`](#tc-createtestplan) | Create a test plan and assign tagged cases |
| [`tc getTestPlan`](#tc-gettestplan) | Fetch a test plan as JSON for agent-driven execution |
| [`tc reportCase`](#tc-reportcase) | Report one assigned execution immediately |
| [`tc createTestDataset`](#tc-createtestdataset) | Create a test dataset (columns and rows) and optionally link it to a test case |
| [`tc linkTestDataset`](#tc-linktestdataset) | Link an existing test dataset to a test case |
| [`tc unlinkTestDataset`](#tc-unlinktestdataset) | Unlink a test dataset from a test case |
| [`tc updateTestDataset`](#tc-updatetestdataset) | Rename a test dataset or replace its columns and rows |
| [`tc getTestDataset`](#tc-gettestdataset) | Print a test dataset's columns and rows as JSON, by ID or through its test case |
| [`tc listTestDatasets`](#tc-listtestdatasets) | Print a project's test datasets (ID, name, columns, number of rows) as JSON |
| [`tc report`](#tc-report) | Upload Mochawesome or JUnit results (with `--auto-create` or to an existing plan) |
| [`tc gate`](#tc-gate) | Fail the CI build unless a Test Plan's results meet the quality gate |
| [`tc sync`](#tc-sync) | Sync `.feature` files from Git to TestCollab (designed for CI/CD, works locally too) |

The simplest workflow is **run your tests → `report --auto-create`**. For more control, use **createTestPlan → run your tests → report**. For agent-driven execution of human-curated test plans, see the [Agentic QA Guide](docs/agentic-qa.md). To use [Hermes Agent](https://github.com/NousResearch/hermes-agent) as your QA executor with browser automation, see the [Hermes Agent Integration](docs/hermes-agent.md).

---

### `tc createBuild`

Records the version your pipeline just built or deployed as a **build** in TestCollab, so the version under test is captured at deploy time and results stay traceable to it. Run it as one step in whichever pipeline does the deploy — Azure DevOps, GitLab CI, Jenkins and GitHub Actions all work the same way, and TestCollab needs no access to your DevOps environment.

```bash
tc createBuild \
  --project <id> \
  --version <version> \
  [--environment <name>] \
  [--deployment-url <url>] \
  [--commit <sha>] \
  [--notes <text>] \
  [--api-key <key>] \
  [--api-url <url>]
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--version <version>` | Yes | Version that was built or deployed (e.g. `2026.8.6-rc1`) |
| `--environment <name>` | No | Environment it was deployed to (e.g. `staging`) |
| `--deployment-url <url>` | No | Link back to the pipeline run — shown as the deployment link on the build |
| `--commit <sha>` | No | Commit SHA the build was produced from |
| `--notes <text>` | No | Free-text note about the build |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN` env var) |
| `--api-url <url>` | No | API base URL (default: `https://api.testcollab.io`). Use `https://api-eu.testcollab.io` for EU region. |

**Output:** Writes the build ID to `tmp/tc_build` as `TESTCOLLAB_BUILD_ID=<id>`, so later steps can reference it (the same way `createTestPlan` writes `tmp/tc_test_plan`).

- The build is **matched on version first and only created when it is missing**, so a re-run of the pipeline — or several jobs of the same run — never records the same version twice. A leading `v` is ignored when matching, so `v2.14.0` and `2.14.0` are one build.
- An existing build is **reused as-is**: a later stage never overwrites what the deploy stage recorded. Anything you pass that differs is reported and left unapplied.
- If the version matches a **release**'s version pattern, TestCollab attaches the build to that release. The CLI never creates a release.

#### Every value is a standard CI variable

The command is a one-liner in a pipeline file because each option maps to a variable the pipeline already has:

| Option | Azure DevOps | GitLab CI | GitHub Actions | Jenkins |
|--------|--------------|-----------|----------------|---------|
| `--version` | `$(Build.BuildNumber)` | `$CI_COMMIT_TAG` / `$CI_PIPELINE_IID` | `${{ github.run_number }}` | `$BUILD_NUMBER` |
| `--environment` | `$(Environment.Name)` | `$CI_ENVIRONMENT_NAME` | `${{ github.event.deployment.environment }}` | `$DEPLOY_ENV` |
| `--deployment-url` | `$(System.CollectionUri)$(System.TeamProject)/_build/results?buildId=$(Build.BuildId)` | `$CI_PIPELINE_URL` | `${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}` | `$BUILD_URL` |
| `--commit` | `$(Build.SourceVersion)` | `$CI_COMMIT_SHA` | `${{ github.sha }}` | `$GIT_COMMIT` |

```yaml
# Azure DevOps — after the deploy step
- script: |
    npx @testcollab/cli createBuild \
      --project $(TC_PROJECT_ID) \
      --version "$(Build.BuildNumber)" \
      --environment "$(Environment.Name)" \
      --commit "$(Build.SourceVersion)" \
      --deployment-url "$(System.CollectionUri)$(System.TeamProject)/_build/results?buildId=$(Build.BuildId)"
  env:
    TESTCOLLAB_TOKEN: $(TESTCOLLAB_TOKEN)
  displayName: Record build in TestCollab
```

Then run the tests against it, referencing the same version:

```bash
tc createTestPlan --project 45 --ci-tag-id 12 --assignee-id 7 --build "$(Build.BuildNumber)"
```

---

### `tc createTestPlan`

Creates a test plan, adds all test cases matching a CI tag, and assigns it to a user. Designed for CI pipelines where you want to automatically create a plan before running tests.

```bash
tc createTestPlan \
  --project <id> \
  --ci-tag-id <id> \
  --assignee-id <id> \
  [--build <idOrVersion>] \
  [--release <id>] \
  [--override-assignees] \
  [--api-key <key>] \
  [--api-url <url>]
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--ci-tag-id <id>` | Yes | Tag ID — test cases with this tag are added to the plan |
| `--assignee-id <id>` | Yes | User ID to assign the plan execution to |
| `--build <idOrVersion>` | No | Build the plan is executed against — a build ID or a version string (e.g. `2026.8.6-rc1`). Results are then traceable to that build. |
| `--release <id>` | No | Release ID the plan belongs to |
| `--override-assignees` | No | Assign **every** test case to `--assignee-id`, replacing the default assignees the test cases carry. Off by default. |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN` env var) |
| `--api-url <url>` | No | API base URL (default: `https://api.testcollab.io`). Use `https://api-eu.testcollab.io` for EU region. |

**Output:** Writes the created plan ID to `tmp/tc_test_plan` as `TESTCOLLAB_TEST_PLAN_ID=<id>`. You can source this file in subsequent CI steps.

#### Who the test cases are assigned to

A test case in TestCollab can carry a **default assignee** — the person who normally executes it. When the command adds the tagged cases to the new plan, each case brings its default assignee with it.

```bash
# default: the test cases keep their own default assignee,
# and user 7 gets only the cases that have none
tc createTestPlan --project 45 --ci-tag-id 12 --assignee-id 7

# override: every case in the plan goes to user 7
tc createTestPlan --project 45 --ci-tag-id 12 --assignee-id 7 --override-assignees
```

- Without the flag the command matches the app, where the assignment rules only fill in what is still unassigned.
- With the flag it matches the app's "Apply assignment rules to all test cases" checkbox.
- If every case already carries a default assignee and the flag is off, nothing is reassigned. The command says so in its output.

#### Tying the plan to the version it tests

A pipeline that has just deployed a build can create its plan against that build in the same run, so the results carry the deployment context through to the build traceability views and release readiness:

```bash
# the version your pipeline just deployed — no need to look up a build ID first
tc createTestPlan --project 45 --ci-tag-id 12 --assignee-id 7 --build "$APP_VERSION"
```

- `--build` accepts either a **build ID** or a **version string**. A numeric value is looked up as an ID first and retried as a version, so a numeric version (e.g. a build number) works too.
- The build must already exist in TestCollab. If nothing matches, the command **fails with a clear message and creates no plan**, rather than leaving an unlinked plan behind — record the build first with [`tc createBuild`](#tc-createbuild) (or in the app under Test plans → Builds) and re-run.
- If several builds share the version, the command asks you to pass the build ID instead.
- Passing only `--build` is enough when the build belongs to a release: TestCollab fills the plan's release in from the build. Passing only `--release` links the release with no build attached.

---

### `tc getTestPlan`

Fetches a test plan and its test cases as structured JSON, designed to be consumed by AI coding agents (Claude Code, Cursor, Codex, etc.) that execute the cases against a running app via browser automation (e.g. Playwright MCP).

```bash
tc getTestPlan \
  --project <id> \
  --test-plan-id <id> \
  [--test-plan-run-id <id>] \
  [--api-key <key>] \
  [--api-url <url>] \
  [--output <path>]
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-plan-id <id>` | Yes | Test plan ID to fetch |
| `--test-plan-run-id <id>` | No | Include exact execution rows assigned to the authenticated caller in this run |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN` env var) |
| `--api-url <url>` | No | API base URL (default: `https://api.testcollab.io`). Use `https://api-eu.testcollab.io` for EU region. |
| `--output <path>` | No | Write JSON to file instead of stdout |

**Output shape** (HTML is stripped from step text and descriptions):

```json
{
  "testPlan": {
    "id": 555,
    "title": "Sprint 12 Regression",
    "status": "ready",
    "description": "Regression tests for sprint 12 release",
    "priority": "normal",
    "totalCases": 15
  },
  "testCases": [
    {
      "id": 42,
      "testPlanTestCaseId": 789,
      "title": "Regular user cannot access admin settings",
      "description": "Verify that a non-admin user is blocked from the admin panel",
      "priority": "high",
      "suite": "Permissions",
      "status": "unexecuted",
      "steps": [
        { "step": "Log in as testuser@example.com", "expectedResult": "Dashboard is displayed" },
        { "step": "Navigate to /admin/settings", "expectedResult": "403 page is shown" }
      ]
    }
  ]
}
```

The output also includes the project's active `statuses`, with the `systemName`
that result commands accept. When `--test-plan-run-id` is supplied, it includes
an `executions` array with the exact `id`, test case, configuration, assignee,
and current status for every execution assigned to the caller in that run.

If the plan has configurations (e.g. Browser × OS matrix), each test case also includes a `configResults` array with per-configuration status.

**Piping:** progress messages go to stderr so stdout stays clean.

```bash
# Pipe to jq
tc getTestPlan --project 16 --test-plan-id 555 2>/dev/null | jq '.testCases | length'

# Write to file for an agent to consume
tc getTestPlan --project 16 --test-plan-id 555 --output /tmp/plan.json
```

For the full agent-driven QA workflow that combines this with `tc reportCase`, see the [Agentic QA Guide](docs/agentic-qa.md).

---

### `tc reportCase`

Reports one assigned execution as soon as it finishes. It uses the same
Executed Test Case update as TestCollab's Run screen; the API token determines
the reporter, so there is no reporter-id option.

```bash
tc reportCase \
  --project 16 \
  --test-plan-run-id 88 \
  --executed-test-case-id 17922 \
  --status passed \
  --time-taken 42 \
  --attachment ./screenshots/checkout.png
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-plan-run-id <id>` | Yes | Exact Test Plan run/regression ID |
| `--executed-test-case-id <id>` | Yes | Exact execution ID returned by `tc getTestPlan --test-plan-run-id` |
| `--status <system-name>` | Yes | Active system or custom status `systemName` |
| `--comment <text>` | No | Execution comment |
| `--time-taken <seconds>` | No | Seconds spent on this execution |
| `--step-results-file <path>` | No | JSON array of step-wise result records |
| `--attachment <path>` | No | File to attach; repeat the option for multiple files |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

The command verifies that the execution belongs to the requested run before it
writes anything. With an Agent run token, the backend also enforces the run,
plan, project, and assignee scope. A failed status, time, or attachment write
exits non-zero.

---

### `tc createTestDataset`

Creates a test dataset (a table of test data) and can link it to a test case. A
test case with a dataset runs once per row, and each `{{column}}` placeholder in
its steps and expected results shows the value of that row. Use it when an agent
moves a written test plan and its test data into TestCollab.

Write the table to a JSON file: `columns` holds the column names (without braces),
and each row holds one value per column, in column order:

```json
{
  "columns": ["username", "password"],
  "rows": [["alice", "secret-1"], ["bob", "secret-2"]]
}
```

```bash
tc createTestDataset \
  --project 16 \
  --name "Sign-in users" \
  --data-file ./sign-in-users.json \
  --test-case-id 1724
# ✅ Test dataset "Sign-in users" (ID 12) created with 2 row(s) and 2 column(s), linked to test case 1724
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--name <name>` | Yes | Dataset name, unique in the project (up to 250 characters) |
| `--data-file <path>` | Yes | JSON file with `columns` and `rows` |
| `--test-case-id <id>` | No | Link the new dataset to this test case |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

Values are stored as text; `null` is stored as an empty value.

### `tc linkTestDataset`

Links an existing dataset to a test case, for example to give a second test case
the same data.

```bash
tc linkTestDataset --project 16 --test-case-id 1725 --test-dataset-id 12
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-case-id <id>` | Yes | Test case ID |
| `--test-dataset-id <id>` | Yes | Test dataset ID, as printed by `tc createTestDataset` |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

Both commands check everything before they write, and exit non-zero when they
refuse:

- A dataset name is unique in a project. A name that exists is refused, and the
  error gives the ID of the dataset that has it, so you can link that dataset.
- A test case has one dataset. A case that already has another dataset is refused.
  To replace it, run `tc unlinkTestDataset` first.
- The steps of the test case must use at least one `{{placeholder}}`. TestCollab
  removes the dataset from a case whose steps have no placeholder when the case is
  saved.
- At least one placeholder must match a dataset column. A case whose placeholders
  match none of the columns is refused, and the error lists the placeholders and the
  columns.
- Any other placeholder that matches no column prints a warning; the link is still
  made. Column names match the placeholders without regard to case.

### `tc unlinkTestDataset`

Unlinks a dataset from a test case. The dataset stays in the project, and other
test cases keep it.

```bash
tc unlinkTestDataset --project 16 --test-case-id 1725 --test-dataset-id 12
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-case-id <id>` | Yes | Test case ID |
| `--test-dataset-id <id>` | Yes | ID of the test dataset that is linked to the test case |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

The command refuses, and exits non-zero, for a dataset that is not linked to the
case and for a dataset that `tc sync` made from a feature file (change the
Examples table instead). It prints a warning that lists the `{{placeholders}}` the
steps still use: without a dataset, a run shows them as written. A run that already
exists keeps its rows.

### `tc updateTestDataset`

Renames a dataset, replaces its columns and rows, or both. The data file has the
same shape as for `tc createTestDataset` and holds the whole new table: its rows
replace every stored row, and a column that the file leaves out is removed. The
linked test cases keep the dataset.

```bash
tc updateTestDataset --project 16 --test-dataset-id 12 --data-file ./sign-in-users.json
# ✅ Test dataset "Sign-in users" (ID 12) updated: 3 row(s) and 2 column(s)
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-dataset-id <id>` | Yes | Test dataset ID, as printed by `tc createTestDataset` |
| `--name <name>` | No | New dataset name, unique in the project |
| `--data-file <path>` | No | JSON file with the whole new table (`columns` and `rows`) |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

Give `--name`, `--data-file` or both. A removed column prints a warning, because
steps that still use it show its placeholder as written. `tc sync` owns the
datasets it makes from the Examples tables of a feature file; change those in the
feature file.

### `tc getTestDataset`

Prints a dataset as JSON: its columns and rows, by its ID or through the test case it
is linked to. `columns` and `rows` have the shape of the `--data-file` of
`tc createTestDataset` and `tc updateTestDataset`, so you can save a dataset with
`--output`, edit the file and send it back:

```bash
tc getTestDataset --project 16 --test-dataset-id 12 --output ./sign-in-users.json
# ✅ Test dataset "Sign-in users" (ID 12): 2 row(s) and 2 column(s), written to ./sign-in-users.json
tc updateTestDataset --project 16 --test-dataset-id 12 --data-file ./sign-in-users.json
```

```json
{
  "id": 12,
  "name": "Sign-in users",
  "isBddManaged": false,
  "columns": ["username", "password"],
  "rowCount": 2,
  "rows": [["alice", "secret-1"], ["bob", "secret-2"]]
}
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-dataset-id <id>` | One of the two | Test dataset ID |
| `--test-case-id <id>` | One of the two | Get the dataset linked to this test case |
| `--output <path>` | No | Write the JSON to this file instead of stdout |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

Every value is text. A removed column is not shown. `isBddManaged` is true for a
dataset that `tc sync` made from a feature file. A test case with no dataset exits
non-zero.

### `tc listTestDatasets`

Prints the datasets of a project as JSON: the ID, name, `isBddManaged`, columns and
number of rows of each. Use `tc getTestDataset` for the rows.

```bash
tc listTestDatasets --project 16 --name-contains sign-in
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--name-contains <text>` | No | Only datasets whose name contains this text; case is ignored |
| `--output <path>` | No | Write the JSON to this file instead of stdout |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | API base URL override |

Both commands only read. They print the status line on stderr, so stdout holds only
the JSON. Any member of the project can run them.

Test datasets must be included in your TestCollab plan. The MCP server has the same
five operations: `create_test_dataset`, `link_test_dataset`, `update_test_dataset`,
`get_test_dataset` and `list_test_datasets`.

---

### `tc report`

Parses a test result file (Mochawesome JSON or JUnit XML) and uploads results to a TestCollab test plan.

```bash
# Auto-create mode (zero setup)
tc report --project <id> --format <mochawesome|junit> --result-file <path> --auto-create

# Existing plan mode
tc report --project <id> --test-plan-id <id> --format <mochawesome|junit> --result-file <path>
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | Project ID |
| `--test-plan-id <id>` | * | Test plan to attach results to (required unless `--auto-create`) |
| `--format <type>` | Yes | `mochawesome` or `junit` |
| `--result-file <path>` | Yes | Path to the result file |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN` env var) |
| `--api-url <url>` | No | API base URL override (default: `https://api.testcollab.io`). Use `https://api-eu.testcollab.io` for EU region. |
| `--skip-missing` | No | Mark test cases in the test plan but not in the result file as **skipped** |
| `--auto-create` | * | Auto-create tag, suites, test cases, folder, and test plan from result file |
| `--build <idOrVersion>` | No | Build the results were run against, by id or version. A version with no build yet is created as one. Requires `--auto-create`. |
| `--environment <name>` | No | Environment recorded on the build when `--build` creates it (e.g. `Staging`) |
| `--custom-field <name=value>` | No | Set a **test-plan** custom field; repeat for multiple fields. Accepts the field's system name, ID, or unique label. Works in both modes. |

> \* Either `--test-plan-id` or `--auto-create` is required (they are mutually exclusive).

**Output:** Writes the resolved test plan id to `tmp/tc_test_plan` as `TESTCOLLAB_TEST_PLAN_ID=<id>` for both modes (the `--auto-create` plan or the `--test-plan-id` you passed). A later CI step can source it, so `tc report --auto-create` can be followed by `tc gate` without hardcoding the plan id.

#### Test-plan custom fields

Set existing custom fields on the plan receiving the results:

```bash
tc report --project 123 --format junit --result-file results.xml --auto-create \
  --custom-field 'Environment=Staging' \
  --custom-field 'Pipeline URL=https://ci.example.com/runs/456'

# Update fields on an existing plan while preserving fields you did not supply
tc report --project 123 --test-plan-id 555 --format junit --result-file results.xml \
  --custom-field 'Environment=Staging'
```

The fields must already be configured for **Test Plans** in the project. Use a
field's label, system name, or ID (for example, `--custom-field '42=Staging'`).
Dropdown values accept an option label or system value. Multiple-select and
configuration dropdown fields accept a JSON array, such as
`--custom-field 'Browsers=["Chrome","Firefox"]'`, or a single option.
Dates use `YYYY-MM-DD`; URL fields accept HTTP, HTTPS and FTP; user fields take a project member's user ID. An empty
value clears an optional field (`--custom-field 'Notes='`). Quote values that
contain spaces, shell characters, or JSON; `=` inside a value is preserved.

Unknown fields, invalid values, duplicate fields and missing required fields
fail before any resources or results are written. An existing plan retains
unspecified custom fields. An update failure stops the upload. These values
apply only to the test plan; they are not applied to test cases or executions.

#### `--auto-create`

The zero-setup option for CI pipelines. When `--auto-create` is passed instead of `--test-plan-id`, the CLI parses your result file and automatically creates everything needed in TestCollab:

```bash
tc report \
  --project 123 \
  --format junit \
  --result-file ./results.xml \
  --auto-create
```

**What it creates (only if missing):**

| Resource | Name | Created once or every run? |
|----------|------|---------------------------|
| Tag | `CI Imported` | Once (reused on subsequent runs) |
| Test suites | Humanized from classname/describe block | Once per unique name |
| Test cases | From test names in result file | Once (matched by ID or title on subsequent runs) |
| Test plan folder | `CI` | Once |
| Test plan | `CI Run: DD-MM-YYYY HH:MM` | Every run |
| Build | From `--build <version>` | Once per version (reused on later runs) |

**How test matching works:**

- If a test name contains a TC ID (e.g., `[TC-42] should login`) — matched by ID
- If no TC ID — matched by normalized title within the same suite (case-insensitive, whitespace-collapsed)
- If no match at all — a new test case is created

Both modes can coexist in the same result file. Some tests can have IDs while others rely on title matching.

**Suite name cleanup:** Raw suite names from test runners are automatically humanized:

| Raw (from test runner) | Becomes |
|------------------------|---------|
| `com.app.LoginTests` | `Login` |
| `tests/auth/login.spec.ts` | `Login` |
| `UserProfileTests` | `User Profile` |
| `user_profile_spec` | `User Profile` |

**Required permissions:** The API key must have permissions to create tags, suites, test cases, test plans, test plan folders, and assign test plans. Typically the **Admin** or **Lead** role. See [docs/auto-create.md](docs/auto-create.md) for the full list.

#### `--build` — tie the results to the version that was deployed

Pass the version your pipeline just deployed and the auto-created plan is linked to that build, so the results show up in the build's traceability view and in release readiness:

```bash
tc report \
  --project 123 \
  --format junit \
  --result-file ./results.xml \
  --auto-create \
  --build "$BUILD_VERSION" \
  --environment Staging
```

- `--build` takes a **build id or a version string**, the same as [`tc createTestPlan`](#tc-createtestplan). A numeric value is looked up as an id first and retried as a version, so numeric versions and build numbers work too.
- A build is simply a record of a version that was deployed, so if no build in the project has that version yet it is **created** from the version (and `--environment`, when given). An existing build is reused, and `--environment` is then ignored — the build already says which environment it is.
- If several builds in the project share the version, the command stops and asks for an id rather than guessing which one the results belong to. An id belonging to another project also stops the run, rather than being recorded as a new version.
- A **release is never created**. The plan picks up a release when one of the project's releases has a version pattern matching the build (for example pattern `2.14.*` and build `2.14.9`); otherwise the plan simply has no release. Releases stay a planning decision someone makes in TestCollab.
- `--build` requires `--auto-create`. A plan passed with `--test-plan-id` keeps whatever build it was already given.

#### `--skip-missing`

By default, test cases in the test plan that don't appear in the result file are left untouched. When `--skip-missing` is passed, these unmatched cases are automatically marked as **skipped**. This is useful when your result file only contains the tests that actually ran, and you want the full test plan status to reflect that anything not executed was skipped.

```bash
tc report \
  --project 123 \
  --test-plan-id 555 \
  --format junit \
  --result-file ./results.xml \
  --skip-missing
```

#### Mapping test cases

TestCollab ID markers take precedence over title matching in either reporting mode. Any of these patterns work:

```
[TC-123] Login should succeed          ← bracketed
TC-123 Login should succeed            ← prefix
Login should succeed id-123            ← id- prefix
Login should succeed testcase-123      ← testcase- prefix
checkout-42                            ← whole name is a slug ending in the ID
```

A marker always wins over the trailing-number form, so `[TC-1730] ... and UTF-8` matches case
**1730**, not 8. The trailing-number form only applies when the *entire* name is a slug
(`checkout-42`, `login-flow-123`); a name that merely ends in a hyphenated number, such as
`Digest uses SHA-256`, carries no ID and needs an explicit marker.

Without IDs, results match existing cases by suite and scenario title. `--test-plan-id` only reports to cases already assigned in that plan. `--auto-create` can create unmatched cases outside synced BDD features.

#### BDD: results from synced `.feature` files

If your Gherkin feature files are synced into TestCollab with [`tc sync`](#tc-sync), your scenarios need **no ID at all**. A Cucumber report already names the feature and the scenario it ran, and that is the pair `tc sync` stored — the feature as a test suite, the scenario as a test case under it. `tc report` resolves a result with no ID marker against those cases:

```xml
<testcase classname="User login" name="Valid password signs in" />
             ↑ the Feature: title        ↑ the Scenario: title
```

- An ID marker wins first. Otherwise the raw JUnit `classname` must exactly equal a synced feature title, including case and spacing. Scenario titles ignore case and extra spacing. Directory containers created by sync are not feature suites.
- If a feature is synced but a scenario is not, the summary lists it as unmatched and creates nothing. Run `tc sync` on the same commit that ran the tests before reporting.
- Duplicate feature titles or ambiguous scenario matches produce a warning and are skipped. The command still exits successfully so a later `tc gate` can run.
- With `--auto-create`, a matched scenario is added to the generated plan as it is: nothing is tagged, no suite tree is copied, and no second case is created.
- Other classnames use the normal humanized suite/title matching and, with `--auto-create`, creation. A project can contain both synced Cucumber features and other tests.
- If every auto-create result is unmatched or ambiguous, no empty plan is created. A lookup error stops reporting before it can create duplicate cases.

**Scenario Outlines:** expanded row names and the current Cucumber JS/JVM `Outline - Examples - #table.row` form match the outline, including titles containing `{{parameter}}` after sync. Each Examples row gets its own result: `tc sync` stores the `#table.row` of each row in the outline's test dataset, and `tc report` sets the iteration of the row with the same number. Rows that are not in the report keep their result, so a run of one tagged Examples table changes only its rows. The case gets the result of its rows that ranks highest in the project's status order, as the Run screen does (with the default order, Skipped ranks above Failed). Durations are summed and failure details and attachments are retained on the case. A result with no `#table.row` in its name, or an outline whose dataset was synced by an older CLI, gives every row the case result instead: any failure makes it failed, otherwise a skipped row makes it skipped. Such a dataset gets the numbers the next time its `.feature` file changes and is synced.

A renamed feature file still matches after syncing because the feature title identifies it. Archived cases are excluded from title matching and from auto-created plans.

#### Configuration-specific runs

If your test plan uses multiple configurations, include the config ID in your test names:

- **Mochawesome:** Use `config-id-<id>` as a top-level suite title
- **JUnit:** Include `config-id-<id>` or `config-<id>` in the test case name or classname

#### Test artefacts (screenshots, logs, traces)

A failed automated result is only as useful as the evidence behind it. If a test names the files it produced, `tc report` uploads them and attaches them to that test case's execution — the same place a manual tester's screenshots go.

Name each file on its own line in the test's `<system-out>`, using the marker the Jenkins JUnit Attachments plugin introduced (Azure DevOps reads the same one):

```xml
<testcase name="[TC-124] should reject invalid password" time="0.43">
  <failure message="Expected 401 but got 200">AssertionError</failure>
  <system-out>
[[ATTACHMENT|test-results/login-failure.png]]
[[ATTACHMENT|test-results/browser.log|{"name":"console output"}]]
  </system-out>
</testcase>
```

- **JUnit XML only**, and per test case — the files land on that case's execution.
- The marker must be **alone on its line**, so a log line that merely mentions the syntax is not mistaken for one. The optional third part (`|{...}`) is accepted and ignored.
- Paths may be **absolute**, or relative to the directory you run `tc report` from, or relative to the directory holding `--result-file`. All three are tried, which covers both the runners that write working-directory-relative paths (Playwright) and the JUnit convention of report-relative ones.
- **Guardrails:** up to **10 files per test case**, each up to **10 MB**. Anything larger, missing, or rejected by the server is reported as a warning — `tc report` still exits **0**, so a flaky artefact never blocks the `tc gate` step that follows it.

See the [Framework Setup Guide](docs/frameworks.md#attaching-test-artefacts) for how to emit the marker from your runner.

#### Sample files

See `samples/reports/` for example Mochawesome and JUnit files you can reference.

#### Supported frameworks

Any framework that can produce **Mochawesome JSON** or **JUnit XML** works with `tc report`. Here's how popular frameworks generate compatible output:

| Framework | How to get compatible output | `--format` |
|-----------|------------------------------|------------|
| **Cypress** | `mochawesome` reporter (built-in plugin) | `mochawesome` |
| **Playwright** | `--reporter=junit` | `junit` |
| **Jest** | `jest-junit` package | `junit` |
| **Pytest** | `--junitxml=results.xml` (built-in) | `junit` |
| **TestNG** | Generates JUnit-compatible XML | `junit` |
| **JUnit 4/5** | Native JUnit XML output | `junit` |
| **Robot Framework** | `--xunit output.xml` | `junit` |
| **PHPUnit** | `--log-junit results.xml` (built-in) | `junit` |
| **Cucumber.js** | JUnit formatter plugin | `junit` |
| **Cucumber JVM** | JUnit XML via built-in plugin | `junit` |
| **WebDriverIO** | `@wdio/junit-reporter` | `junit` |
| **TestCafe** | `testcafe-reporter-junit` | `junit` |
| **Newman (Postman)** | `newman-reporter-junit` | `junit` |
| **Behave** | `--junit` flag (built-in) | `junit` |
| **Go (`go test`)** | `go-junit-report` | `junit` |
| **Kaspresso / Kotlin** | JUnit XML (inherits from JUnit runner) | `junit` |

For detailed setup instructions per framework, see [Framework Setup Guide](docs/frameworks.md).

---

### `tc gate`

Turn a TestCollab Test Plan into a **quality gate** for your pipeline. `tc gate` reads the plan's latest run results via the API and **exits non-zero when the gate is not met**, which fails the surrounding CI step (Azure DevOps, Jenkins, GitLab CI, Ansible, …).

```bash
tc gate --project <id> --test-plan-id <id> [--fail-on <statuses>] [options]
```

The minimum gate — any failing test case fails the build:

```bash
tc gate --project 45 --test-plan-id 123 --fail-on failed
```

| Option | Required | Default | Description |
|--------|----------|---------|-------------|
| `--project <id>` | Yes | — | TestCollab project ID |
| `--test-plan-id <id>` | Yes | — | Test Plan to evaluate |
| `--fail-on <statuses>` | No | `failed` | Comma-separated statuses that fail the gate (e.g. `failed,blocked`). User-defined statuses are supported. |
| `--max-failed <n>` | No | `0` | Tolerate up to N cases in `--fail-on` statuses before failing |
| `--min-pass-rate <pct>` | No | — | Fail if the pass rate (`passed / executed`) is below this percent |
| `--require-complete` | No | off | Fail if any case in the run is still unexecuted |
| `--config <id>` | No | — | Evaluate a single Test Plan configuration |
| `--regression <id>` | No | latest | Evaluate a specific run/regression |
| `--wait <seconds>` | No | `0` | Poll until the run has no unexecuted cases, up to this many seconds (for "hold the deploy until QA finishes") |
| `--poll-interval <seconds>` | No | `15` | Seconds between polls when `--wait` is set |
| `--api-key <key>` | No | — | API key (or set `TESTCOLLAB_TOKEN`) |
| `--api-url <url>` | No | `https://api.testcollab.io` | API base URL (use `https://api-eu.testcollab.io` for EU) |

**Exit codes:** `0` gate passed · `1` gate failed · `2` usage / API error.

Results are read **live** from the executed test cases of the plan's latest run, so the gate is correct immediately after a `tc report` upload in the same pipeline.

#### Example output

```
ℹ️  Test plan #123 "Checkout flow" — run #7
   unexecuted: 0 · passed: 10 · failed: 2 · skipped: 1 · blocked: 0  (13 total)
❌ Quality gate FAILED
   - 2 case(s) with status [failed]
```

#### Typical pipeline: run tests → report → gate

```bash
# 1. run your automated tests → JUnit/xUnit results
npx playwright test --reporter=junit

# 2. push the results into a TestCollab plan
tc report --project 45 --test-plan-id 123 --format junit --result-file results.xml

# 3. gate the build on the plan's results
tc gate --project 45 --test-plan-id 123 --fail-on failed --require-complete
```

See the [Azure DevOps quality gate guide](docs/azure-devops-quality-gate.md) for a full pipeline and an Ansible Tower example.

---

### `tc sync`

Synchronizes Gherkin `.feature` files from your Git repository with TestCollab. Features become test suites, scenarios become test cases. Designed to run in CI/CD pipelines (on push to main), but works locally too — it uses Git commit hashes to track what's already been synced.

```bash
tc sync --project <id> [--api-key <key>] [--api-url <url>]
```

| Option | Required | Description |
|--------|----------|-------------|
| `--project <id>` | Yes | TestCollab project ID |
| `--api-key <key>` | No | TestCollab API key (or set `TESTCOLLAB_TOKEN` env var) |
| `--api-url <url>` | No | API base URL (default: `https://api.testcollab.io`). Use `https://api-eu.testcollab.io` for EU region. |

#### How it works

1. Detects which `.feature` files changed since the last sync (using `git diff`)
2. Parses the Gherkin and calculates content hashes
3. Sends only the changes to TestCollab (creates, updates, renames, archives or restores)

Only **committed** files are synced. Uncommitted changes are ignored (with a warning).

A step's data table or doc string is synced with the step: the table shows as a table and the text block as a preformatted block, under the step or expected result that line belongs to. A background table appears on every case of the feature. A case synced by an older CLI gets its tables the next time its `.feature` file changes.

A `Scenario Outline` becomes one test case with a linked **test dataset** built from its `Examples:` table, so a test plan runs it once per example row. Each `<name>` in its title and steps becomes `{{name}}`, and a test run fills the steps in from the dataset row. Several `Examples:` blocks go into one dataset, and each row keeps the `#table.row` number Cucumber gives it in a report and the name of its `Examples:` table, so `tc report` can give each row its own result. The dataset belongs to the sync: TestCollab shows it read-only, and only `tc sync` changes or deletes it. Change the `Examples:` table in the `.feature` file. Test datasets need the Elite or Enterprise plan; on other plans the outline is synced without one and the sync reports a warning. An outline synced by an older CLI gets its dataset the next time its `.feature` file changes.

A scenario removed from its `.feature` file archives its test case instead of deleting it. The case leaves the test case list and cannot be added to a new test plan, but it keeps its revisions, runs and results, and TestCollab marks it **Removed from repository**. A deleted `.feature` file archives the cases of all its scenarios, and its suite stays to hold them. When a scenario comes back with the same steps in the same file, the next sync restores the same test case instead of creating a new one; this also works for a deleted file that comes back. A scenario that comes back with other steps is a new scenario and gets a new test case. The repository owns these cases, so they cannot be restored or deleted by hand.

Each scenario is its own test case, also when two scenarios of one file have the same steps: a rename, an edit or a removal changes only that scenario's case, with its own title, tags, examples and history. Scenarios with the same steps **and** the same title can only be told apart by their order, so each keeps the case of its position in the file, and the sync prints a warning. Give them different titles, or moving one above the other swaps their test cases.

Scenarios under a `Rule:` heading sync into the feature's suite like any other scenario; a rule adds no suite. Their steps start with the feature background, then the rule's background. They inherit the rule's tags, and their description names the rule (`Rule: <rule text>`). A feature synced by an older CLI gets its rule scenarios the next time its `.feature` file changes.

Once a feature is synced, the results of running it report straight back into the same test cases — no TestCollab ID in the `.feature` file. See [BDD: results from synced `.feature` files](#bdd-results-from-synced-feature-files).

#### Example output

```
🔍 Fetching sync state from TestCollab...
📊 Last synced commit: a1b2c3d4
📊 Current HEAD commit: e5f6g7h8
📄 Found 3 change(s)
🚀 Syncing with TestCollab...

📊 Synchronization Results:
✨ Created 1 test case(s)
🔄 Updated 2 test case(s)
🔄 Renamed 1 suite(s)

✅ Synchronization completed successfully
```

#### Try it with a sample project

Fork [testcollab-bdd-demo-v2](https://github.com/TCSoftInc/testcollab-bdd-demo-v2) to see `tc sync`, Cucumber and `tc report --auto-create` run together in one GitHub Actions job before integrating with your own project.

---

## Authentication

All commands authenticate the same way. Provide your API key using **either** method:

1. **`--api-key` flag** (takes precedence)
2. **`TESTCOLLAB_TOKEN` environment variable** (recommended for CI/CD)

**Getting your API token:** Go to TestCollab → Account Settings → API Tokens.

**EU region:** If your TestCollab account is hosted in the EU, pass `--api-url https://api-eu.testcollab.io` to all commands.

### Setting the token

```bash
# macOS / Linux
export TESTCOLLAB_TOKEN=your_token_here

# Windows (Command Prompt)
set TESTCOLLAB_TOKEN=your_token_here

# Windows (PowerShell)
$env:TESTCOLLAB_TOKEN = "your_token_here"
```

---

## CI/CD Integration

The most common use case is uploading test results from CI. The simplest approach uses `--auto-create`:

### GitHub Actions

#### Upload test results (auto-create — recommended)

```yaml
name: Test Pipeline
on:
  push:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    env:
      TESTCOLLAB_TOKEN: ${{ secrets.TESTCOLLAB_TOKEN }}
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '22'

      - run: npm install -g @testcollab/cli && npm ci

      # Run your tests (example: Playwright with JUnit output)
      - run: PLAYWRIGHT_JUNIT_OUTPUT_NAME=results.xml npx playwright test --reporter=junit

      # Upload results — auto-creates everything in TestCollab
      # --build ties the plan to the version that was tested (drop it if you
      # don't track builds)
      - run: |
          tc report \
            --project ${{ secrets.TC_PROJECT_ID }} \
            --format junit \
            --result-file results.xml \
            --auto-create \
            --build ${{ github.sha }}
```

#### Upload test results (manual plan — for full control)

If you need to control exactly which test cases go into the plan (via a CI tag), use the two-step `createTestPlan` + `report` workflow:

```yaml
name: Test Pipeline
on:
  push:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    env:
      TESTCOLLAB_TOKEN: ${{ secrets.TESTCOLLAB_TOKEN }}
      APP_VERSION: ${{ github.ref_name }}   # the version you just deployed
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '22'

      - run: npm install -g @testcollab/cli && npm ci

      # Step 1: Create test plan with CI-tagged cases, tied to the deployed build
      #         (--build takes a build ID or a version string; drop it if you
      #          don't track builds, or use --release <id> on its own)
      - run: |
          tc createTestPlan \
            --project ${{ secrets.TC_PROJECT_ID }} \
            --ci-tag-id ${{ secrets.TC_CI_TAG_ID }} \
            --assignee-id ${{ secrets.TC_ASSIGNEE_ID }} \
            --build ${{ env.APP_VERSION }}

      # Step 2: Read the created test plan ID
      - run: cat tmp/tc_test_plan >> $GITHUB_ENV

      # Step 3: Run your tests (example: Cypress)
      - run: npx cypress run --reporter mochawesome

      # Step 4: Upload results to TestCollab
      - run: |
          tc report \
            --project ${{ secrets.TC_PROJECT_ID }} \
            --test-plan-id $TESTCOLLAB_TEST_PLAN_ID \
            --format mochawesome \
            --result-file ./mochawesome-report/mochawesome.json
```

#### Sync feature files (on .feature file changes)

If you use BDD and want to keep TestCollab in sync with your `.feature` files:

```yaml
name: Sync Feature Files
on:
  push:
    branches: [main]
    paths: ['**/*.feature']

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0  # Full history required for accurate diffs

      - uses: actions/setup-node@v4
        with:
          node-version: '22'

      - run: npm install -g @testcollab/cli

      - run: tc sync --project ${{ secrets.TC_PROJECT_ID }}
        env:
          TESTCOLLAB_TOKEN: ${{ secrets.TESTCOLLAB_TOKEN }}
```

> **Important:** `tc sync` requires `fetch-depth: 0` so it can compute accurate diffs against the last synced commit.

### GitLab CI

#### Upload test results (auto-create)

```yaml
test-and-report:
  stage: test
  image: node:22
  variables:
    TESTCOLLAB_TOKEN: $TESTCOLLAB_TOKEN
  before_script:
    - npm install -g @testcollab/cli && npm ci
  script:
    - PLAYWRIGHT_JUNIT_OUTPUT_NAME=results.xml npx playwright test --reporter=junit
    - tc report --project $TC_PROJECT_ID --format junit --result-file results.xml --auto-create --build "$CI_COMMIT_SHORT_SHA" --environment Staging
```

#### Upload test results (manual plan)

```yaml
test-and-report:
  stage: test
  image: node:22
  variables:
    TESTCOLLAB_TOKEN: $TESTCOLLAB_TOKEN
  before_script:
    - npm install -g @testcollab/cli && npm ci
  script:
    # --build ties the plan to the version this pipeline deployed (build ID or version
    # string; it must already exist as a build in TestCollab). Omit it, or use
    # --release <id> instead, if you don't track builds.
    - tc createTestPlan --project $TC_PROJECT_ID --ci-tag-id $TC_CI_TAG_ID --assignee-id $TC_ASSIGNEE_ID --build $APP_VERSION
    - export $(cat tmp/tc_test_plan)
    - npx cypress run --reporter mochawesome
    - tc report --project $TC_PROJECT_ID --test-plan-id $TESTCOLLAB_TEST_PLAN_ID --format mochawesome --result-file ./mochawesome-report/mochawesome.json
```

#### Sync feature files

```yaml
sync-features:
  stage: test
  image: node:22
  before_script:
    - npm install -g @testcollab/cli
  script:
    - tc sync --project $TC_PROJECT_ID
  variables:
    TESTCOLLAB_TOKEN: $TESTCOLLAB_TOKEN
  only:
    changes:
      - "**/*.feature"
```

### Azure DevOps

Use TestCollab as a **quality gate** in an Azure Pipelines YAML pipeline: report your automated results, then gate the build on the plan's outcome. Because `tc gate` returns a non-zero exit code when the gate fails, Azure DevOps fails the step automatically — no extra configuration needed.

```yaml
trigger:
  branches: { include: [main] }

pool:
  vmImage: ubuntu-latest

variables:
  - group: testcollab        # variable group holding TESTCOLLAB_TOKEN (mark it secret)
  - name: TC_PROJECT
    value: '45'
  - name: TC_PLAN
    value: '123'

steps:
  - task: NodeTool@0
    inputs: { versionSpec: '22.x' }

  - script: npm install -g @testcollab/cli && npm ci
    displayName: Install CLI & deps

  # run your tests → JUnit results
  - script: npx playwright test --reporter=junit
    displayName: Run tests

  # push results into the TestCollab plan
  - script: >
      tc report --project $(TC_PROJECT) --test-plan-id $(TC_PLAN)
      --format junit --result-file results.xml
    displayName: Report results to TestCollab
    env: { TESTCOLLAB_TOKEN: $(TESTCOLLAB_TOKEN) }

  # the quality gate — fails the pipeline if the plan has any failing case
  - script: >
      tc gate --project $(TC_PROJECT) --test-plan-id $(TC_PLAN)
      --fail-on failed --require-complete
    displayName: TestCollab quality gate
    env: { TESTCOLLAB_TOKEN: $(TESTCOLLAB_TOKEN) }
```

Store `TESTCOLLAB_TOKEN` as a **secret** variable (a variable group or Azure Key Vault). For a deployment gate ("hold the release until manual QA is green"), add `--wait <seconds>` so the gate polls until the plan's run is complete before evaluating.

See the [Azure DevOps quality gate guide](docs/azure-devops-quality-gate.md) for the full walkthrough, granular gate criteria, and an **Ansible Tower** example.

---

## Troubleshooting

### Common errors

| Error | Cause | Fix |
|-------|-------|-----|
| `TESTCOLLAB_TOKEN environment variable is not set` | Missing token | Set the env var (see [Authentication](#authentication)) |
| `Not in a Git repository` | CLI run outside a Git repo | Run from inside a Git repository |
| `Failed to fetch sync state: 404` | Wrong project ID | Check the project ID in TestCollab |
| `409 Conflict` | Repo state changed since last sync | `git pull` and retry |
| `Could not process features/x.feature` | Gherkin syntax error | Fix the `.feature` file syntax |

### Tips

- **Commit before syncing** — Only committed `.feature` files are synced
- **Sync often** — Smaller changesets are easier to review
- **Use CI** — Automate sync on push so your test cases are always current
- **Test first** — Try sync on a dev project before pointing at production
- **Large repos** — The CLI only processes changed files, so performance scales with changes, not repo size. Keep individual syncs under 6MB.

---

## Requirements

- Node.js 18.0.0 or higher
- Git 2.0 or higher

## Installation options

```bash
# Global (recommended)
npm install -g @testcollab/cli
tc sync --project 123

# Local (per-project)
npm install @testcollab/cli --save-dev
npx tc sync --project 123
```

## Links

- [TestCollab](https://testcollab.com)
- [Documentation](https://help.testcollab.com)
- [Sample BDD project](https://github.com/TCSoftInc/testcollab-bdd-demo-v2)
- [Report a bug](https://github.com/TCSoftInc/testcollab-cli/issues)
- [Support](mailto:support@testcollab.com)

## License

MIT
