/**
 * TCV-7234 — create a test dataset (its columns and rows) and link test datasets
 * to test cases, so an agent that writes test cases from a test plan can add
 * their test data too.
 *
 * Both commands call the existing POST /testdatasets and POST /testdatasets/link
 * endpoints with the same checks as the MCP server's create_test_dataset and
 * link_test_dataset tools. Every check runs before the first write, so a refused
 * command changes nothing.
 *
 * TCV-7247 — tc updateTestDataset renames a dataset or replaces its columns and
 * rows through the existing PUT /testdatasets/:id, as the MCP server's
 * update_test_dataset tool does.
 *
 * TCV-7248 — tc getTestDataset and tc listTestDatasets print datasets as JSON
 * through the existing GET /testdatasets/:id, GET /testdatasets/getLatest and
 * GET /testdatasets, as the MCP server's get_test_dataset and
 * list_test_datasets tools do. They only read.
 *
 * TCV-7234 — tc unlinkTestDataset unlinks a dataset from a test case through the
 * existing POST /testdatasets/unlink, as the MCP server's unlink_test_dataset
 * tool does.
 */

import fs from 'fs';
import path from 'path';

import { TcApiClient } from './report.js';

// tc-api shortens a longer name (api/testdataset/services/Testdataset.js), so a
// later lookup by the name the caller gave would miss the dataset.
const MAX_NAME_LENGTH = 250;
// The Run screen replaces {{name}} with the value of the column of that name,
// ignoring case (tc-ui-v2 TestPlans/Run/components/SideTestPanel/Steps.tsx).
const PLACEHOLDER = /\{\{([^}]+)\}\}/g;
// {{secrets.NAME}} names a project secret, not a dataset column.
const SECRET_PREFIX = 'secrets.';
// TCV-7248: tc listTestDatasets reads the project's datasets page by page.
const PAGE_SIZE = 100;

const relationId = (value) =>
  value && typeof value === 'object' ? value.id : value;

const nameKey = (name) => name.trim().toLowerCase();

function positiveInteger(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function apiClient(options, projectId) {
  const apiKey = options.apiKey || process.env.TESTCOLLAB_TOKEN;
  if (!apiKey) {
    throw new Error('No API key provided. Pass --api-key or set TESTCOLLAB_TOKEN.');
  }
  return new TcApiClient({ accessToken: apiKey, projectId, testPlanId: 0, baseApiUrl: options.apiUrl });
}

// Some endpoints answer HTTP 200 with { status: false, message } instead of an error.
async function request(client, endpoint, options) {
  const data = await client.request(endpoint, options);
  if (data && typeof data === 'object' && data.status === false) {
    throw new Error(String(data.message || `Request to ${endpoint} failed`));
  }
  return data;
}

// tc-api answers 404 for an ID that does not exist or that the caller cannot see.
async function getRecord(client, endpoint, notFound) {
  try {
    return await request(client, endpoint);
  } catch (error) {
    if (error && error.status === 404) throw new Error(notFound);
    throw error;
  }
}

// Steps and dataset columns are stored as JSON, sometimes as JSON text.
function jsonList(raw) {
  let value = raw;
  for (let i = 0; i < 2 && typeof value === 'string'; i++) {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

/**
 * Read and check the --data-file table: { "columns": [...], "rows": [[...], ...] },
 * one value per column in each row. Values are stored as text, as the web app
 * stores them (null as an empty string).
 */
export function readDatasetFile(filePath) {
  let table;
  try {
    table = JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8'));
  } catch (error) {
    throw new Error(`Could not read --data-file: ${error.message}`);
  }
  const columns = table && Array.isArray(table.columns) ? table.columns : null;
  const rows = table && Array.isArray(table.rows) ? table.rows : null;
  if (!columns || !columns.length || !rows || !rows.length) {
    throw new Error('--data-file must hold a JSON object with a non-empty "columns" array and a non-empty "rows" array');
  }
  const names = columns.map((column) => (typeof column === 'string' ? column.trim() : ''));
  names.forEach((name, index) => {
    if (!name) throw new Error(`Column ${index + 1} needs a name in text`);
    if (/[{}]/.test(name)) throw new Error(`Write column "${name}" without braces: username, not {{username}}`);
    if (names.findIndex((other) => nameKey(other) === nameKey(name)) !== index) {
      throw new Error(`Column "${name}" appears more than once; column names ignore case`);
    }
  });
  const values = rows.map((row, index) => {
    if (!Array.isArray(row) || row.length !== names.length) {
      throw new Error(`Each row needs one value per column (${names.length}); row ${index + 1} has ${Array.isArray(row) ? row.length : 'none'}`);
    }
    return row.map((value) => {
      if (value === null) return '';
      if (['string', 'number', 'boolean'].includes(typeof value)) return String(value);
      throw new Error(`Row ${index + 1} has a value that is not text, a number or true/false`);
    });
  });
  return { columns: names, rows: values };
}

/**
 * The {{parameters}} of a case's steps and expected results, once per name.
 * steps_parsed holds the steps of its reusable steps too.
 */
export function stepParameters(testCase) {
  const parsed = jsonList(testCase && testCase.steps_parsed);
  const steps = parsed.length ? parsed : jsonList(testCase && testCase.steps);
  const names = new Map();
  steps.forEach((step) => {
    [step && step.step, step && (step.expected_result ?? step.expectedResult)].forEach((text) => {
      if (typeof text !== 'string') return;
      for (const match of text.matchAll(PLACEHOLDER)) {
        const name = match[1].trim();
        if (name && !nameKey(name).startsWith(SECRET_PREFIX) && !names.has(nameKey(name))) {
          names.set(nameKey(name), name);
        }
      }
    });
  });
  return [...names.values()];
}

export function unmatchedWarnings(parameters, columns) {
  const known = new Set(columns.map(nameKey));
  return parameters
    .filter((name) => !known.has(nameKey(name)))
    .map((name) => `The steps use {{${name}}}, but the dataset has no column with that name. A run shows it as written.`);
}

// TCV-7234: a test case of another project counts as missing.
async function getTestCase(client, projectId, testCaseId) {
  const notFound = `Test case ${testCaseId} was not found in project ${projectId}`;
  const testCase = await getRecord(client, `/testcases/${testCaseId}?project=${projectId}&parse_rs=1`, notFound);
  if (Number(testCase && testCase.id) !== testCaseId || Number(relationId(testCase.project)) !== projectId) {
    throw new Error(notFound);
  }
  return testCase;
}

/**
 * The web app links a dataset only to a case whose steps use a {{parameter}},
 * and tc-api unlinks every dataset from a case saved without one
 * (autoUnlinkStaleDatasets). The link endpoint cannot replace a linked dataset
 * either: it fails while deleting the old link. At least one parameter must
 * match one of the dataset's columns. Returns the case's parameters.
 */
export async function checkTestCase(client, projectId, testCaseId, columns, datasetId) {
  const parameters = stepParameters(await getTestCase(client, projectId, testCaseId));
  if (!parameters.length) {
    throw new Error(
      `Test case ${testCaseId} has no {{parameter}} in its steps. Write the dataset columns into its steps ` +
        'as placeholders, for example {{username}}, then link the dataset.'
    );
  }
  const linked = await request(client, `/testdatasets/getLatest?project=${projectId}&testcase=${testCaseId}`);
  const other = (Array.isArray(linked) ? linked : []).find((dataset) => dataset && Number(dataset.id) !== datasetId);
  if (other) {
    throw new Error(
      `Test case ${testCaseId} already has test dataset "${other.name}" (ID ${other.id}). ` +
        'A test case has one dataset; unlink that one with tc unlinkTestDataset first.'
    );
  }
  // TCV-7246: the web app offers a dataset to a case only when they share a column
  // name (tc-ui-v2 TestDatasets/TestDatasetSelector.js). A run shows a placeholder
  // with no column as written, so a dataset that matches none adds no test data.
  const known = new Set(columns.map(nameKey));
  if (!parameters.some((name) => known.has(nameKey(name)))) {
    throw new Error(
      `Test case ${testCaseId} has no {{parameter}} that matches a dataset column. ` +
        `Its steps use ${parameters.map((name) => `{{${name}}}`).join(', ')}, ` +
        `and the dataset has these columns: ${columns.join(', ') || 'none'}. ` +
        'Write a dataset column into its steps as a placeholder, or use a dataset whose columns match its placeholders.'
    );
  }
  return parameters;
}

// TCV-7247: a dataset of another project counts as missing.
async function getDataset(client, projectId, datasetId) {
  const notFound = `Test dataset ${datasetId} was not found in project ${projectId}`;
  const dataset = await getRecord(client, `/testdatasets/${datasetId}?project=${projectId}`, notFound);
  if (Number(dataset && dataset.id) !== datasetId || Number(relationId(dataset.project)) !== projectId) {
    throw new Error(notFound);
  }
  return dataset;
}

async function linkDataset(client, projectId, testCaseId, datasetId) {
  await request(client, '/testdatasets/link', {
    method: 'POST',
    body: { project: projectId, testcase: testCaseId, testdataset: [datasetId] }
  });
}

/**
 * Throwing implementation of tc createTestDataset, used by tests.
 */
export async function createTestDatasetFromFile(options) {
  const projectId = positiveInteger(options.project, '--project');
  const name = String(options.name || '').trim();
  if (!name) throw new Error('--name is required');
  if (name.length > MAX_NAME_LENGTH) throw new Error(`--name can have at most ${MAX_NAME_LENGTH} characters`);
  const testCaseId = options.testCaseId === undefined ? null : positiveInteger(options.testCaseId, '--test-case-id');
  const { columns, rows } = readDatasetFile(options.dataFile);
  const client = apiClient(options, projectId);

  // Check the case before the dataset exists, so a refused link leaves nothing behind.
  const parameters = testCaseId ? await checkTestCase(client, projectId, testCaseId, columns) : [];
  const query = new URLSearchParams({ project: String(projectId), name, _limit: '1' });
  const found = await request(client, `/testdatasets?${query.toString()}`);
  const existing = Array.isArray(found) ? found[0] : null;
  if (existing) {
    throw new Error(
      `Project ${projectId} already has a test dataset named "${existing.name}" (ID ${existing.id}). ` +
        'Link it with tc linkTestDataset, or use another name.'
    );
  }

  // The web app's format: each column has a numeric key, and a row maps the keys to text.
  const dataset = await request(client, '/testdatasets', {
    method: 'POST',
    body: {
      project: projectId,
      name,
      parameters: columns.map((field, index) => ({ key: index + 1, field, deleted: false })),
      datarows: rows.map((row) => Object.fromEntries(row.map((value, index) => [index + 1, value])))
    }
  });
  // tc-api answers `false` when test datasets are turned off on the server.
  if (!Number(dataset && dataset.id)) {
    throw new Error('TestCollab did not create the test dataset; test datasets may be turned off on this server');
  }
  if (testCaseId) {
    try {
      await linkDataset(client, projectId, testCaseId, Number(dataset.id));
    } catch (error) {
      throw new Error(
        `Test dataset ${dataset.id} was created, but linking it to test case ${testCaseId} failed: ` +
          `${error?.message || String(error)}. Retry with tc linkTestDataset.`
      );
    }
  }
  return {
    dataset: { id: Number(dataset.id), name: dataset.name, columns, rowCount: rows.length },
    linkedTestCaseId: testCaseId,
    warnings: unmatchedWarnings(parameters, columns)
  };
}

/**
 * Throwing implementation of tc linkTestDataset, used by tests.
 */
export async function linkTestDatasetToCase(options) {
  const projectId = positiveInteger(options.project, '--project');
  const testCaseId = positiveInteger(options.testCaseId, '--test-case-id');
  const datasetId = positiveInteger(options.testDatasetId, '--test-dataset-id');
  const client = apiClient(options, projectId);

  const dataset = await getDataset(client, projectId, datasetId);
  const columns = jsonList(dataset.parameters).filter((column) => !column.deleted).map((column) => String(column.field));
  const parameters = await checkTestCase(client, projectId, testCaseId, columns, datasetId);
  await linkDataset(client, projectId, testCaseId, datasetId);
  return {
    dataset: { id: datasetId, name: dataset.name, columns },
    testCaseId,
    warnings: unmatchedWarnings(parameters, columns)
  };
}

/**
 * TCV-7234: throwing implementation of tc unlinkTestDataset, used by tests.
 * Every check runs before the write, so a refused unlink changes nothing.
 */
export async function unlinkTestDatasetFromCase(options) {
  const projectId = positiveInteger(options.project, '--project');
  const testCaseId = positiveInteger(options.testCaseId, '--test-case-id');
  const datasetId = positiveInteger(options.testDatasetId, '--test-dataset-id');
  const client = apiClient(options, projectId);

  const dataset = await getDataset(client, projectId, datasetId);
  // tc sync links the datasets of its Scenario Outlines again on the next sync
  // (tc-api api/bdd/services/Bdd.js).
  if (Number(dataset.is_bdd_managed) === 1) {
    throw new Error(
      `Test dataset ${datasetId} comes from a feature file in Git. Only tc sync can change its links: ` +
        'remove the Examples table from the Scenario Outline instead.'
    );
  }
  const testCase = await getTestCase(client, projectId, testCaseId);
  // getLatest also refuses a case in the Trash, as the unlink endpoint does.
  const linked = await request(client, `/testdatasets/getLatest?project=${projectId}&testcase=${testCaseId}`);
  // tc-api answers success when it removes nothing, so a dataset that is not linked is refused here.
  if (!(Array.isArray(linked) ? linked : []).some((row) => Number(row && row.id) === datasetId)) {
    throw new Error(
      `Test dataset ${datasetId} is not linked to test case ${testCaseId}. ` +
        'tc getTestDataset --test-case-id gives the dataset of the case.'
    );
  }
  // tc-api matches the links with includes(), so the IDs go as numbers.
  await request(client, '/testdatasets/unlink', {
    method: 'POST',
    body: { project: projectId, testcase: testCaseId, testdataset: [datasetId] }
  });
  const parameters = stepParameters(testCase);
  return {
    dataset: { id: datasetId, name: dataset.name },
    testCaseId,
    warnings: parameters.length
      ? [
          `The steps still use ${parameters.map((name) => `{{${name}}}`).join(', ')}. Without a dataset, a run ` +
            'shows them as written. Remove them from the steps, or link another dataset with tc linkTestDataset.'
        ]
      : []
  };
}

/**
 * TCV-7247: the format of the web app's dataset page (tc-ui-v2 TestDatasets/common.js):
 * a column keeps its key, a new column takes the next free key, and a removed column
 * stays with deleted: true. The rows replace every stored row.
 */
function replaceTable(stored, columns, rows) {
  let lastKey = Math.max(0, ...stored.map((column) => Number(column.key) || 0));
  const kept = new Set();
  const active = columns.map((field) => {
    const column = stored.find((candidate) => nameKey(String(candidate.field)) === nameKey(field));
    if (!column) {
      lastKey += 1;
      return { key: lastKey, field, deleted: false };
    }
    kept.add(column);
    return { ...column, field, deleted: false };
  });
  const removed = stored.filter((column) => !kept.has(column));
  return {
    parameters: [...active, ...removed.map((column) => ({ ...column, deleted: true }))],
    datarows: rows.map((row) => Object.fromEntries(row.map((value, index) => [active[index].key, value]))),
    removed: removed.filter((column) => !column.deleted).map((column) => String(column.field))
  };
}

/**
 * Throwing implementation of tc updateTestDataset, used by tests.
 */
export async function updateTestDatasetFromFile(options) {
  const projectId = positiveInteger(options.project, '--project');
  const datasetId = positiveInteger(options.testDatasetId, '--test-dataset-id');
  const newName = options.name === undefined ? null : String(options.name).trim();
  if (newName === '') throw new Error('--name cannot be empty');
  if (newName && newName.length > MAX_NAME_LENGTH) throw new Error(`--name can have at most ${MAX_NAME_LENGTH} characters`);
  if (!newName && !options.dataFile) throw new Error('Give --name, --data-file or both');
  const table = options.dataFile ? readDatasetFile(options.dataFile) : null;
  const client = apiClient(options, projectId);

  const dataset = await getDataset(client, projectId, datasetId);
  const name = newName || String(dataset.name);
  // tc-api needs the columns and rows in every update, so a rename sends the stored ones back.
  const stored = jsonList(dataset.parameters);
  const update = table
    ? replaceTable(stored, table.columns, table.rows)
    : { parameters: stored, datarows: jsonList(dataset.datarows), removed: [] };
  // tc-api writes the project of the body to the dataset, so it must stay the dataset's project.
  await request(client, `/testdatasets/${datasetId}`, {
    method: 'PUT',
    body: { project: projectId, name, parameters: update.parameters, datarows: update.datarows }
  });
  return {
    dataset: {
      id: datasetId,
      name,
      columns: update.parameters.filter((column) => !column.deleted).map((column) => String(column.field)),
      rowCount: update.datarows.length
    },
    warnings: update.removed.map(
      (field) => `Column "${field}" was removed. Steps that still use {{${field}}} show it as written in a run.`
    )
  };
}

/**
 * TCV-7248: the columns and rows as the web app's dataset page shows them: a
 * removed column (deleted: true) is left out, and a row gives the value of each
 * column key as text. Other keys of a row are not columns (tc sync keeps the
 * Examples index there). columns and rows have the shape of --data-file.
 */
export function describeDataset(dataset) {
  const columns = jsonList(dataset.parameters).filter((column) => column && !column.deleted);
  const rows = jsonList(dataset.datarows).map((row) =>
    columns.map((column) => {
      const value = row ? row[column.key] : undefined;
      return value === null || value === undefined ? '' : String(value);
    })
  );
  return {
    id: Number(dataset.id),
    name: dataset.name,
    isBddManaged: Number(dataset.is_bdd_managed) === 1,
    columns: columns.map((column) => String(column.field)),
    rowCount: rows.length,
    rows
  };
}

// tc-api answers { status: false } for a case that is missing, in the Trash or in
// another project, and [] when the company plan has no test datasets.
async function getLinkedDataset(client, projectId, testCaseId) {
  const linked = await request(client, `/testdatasets/getLatest?project=${projectId}&testcase=${testCaseId}`);
  const datasets = (Array.isArray(linked) ? linked : []).filter(Boolean);
  if (!datasets.length) {
    throw new Error(
      `Test case ${testCaseId} has no test dataset. ` +
        'Create one with tc createTestDataset --test-case-id, or link one with tc linkTestDataset.'
    );
  }
  // The link endpoint keeps one dataset per case, but older links can hold more.
  if (datasets.length > 1) {
    throw new Error(
      `Test case ${testCaseId} has ${datasets.length} test datasets: ` +
        `${datasets.map((dataset) => `"${dataset.name}" (ID ${dataset.id})`).join(', ')}. Get one with --test-dataset-id.`
    );
  }
  return datasets[0];
}

/**
 * Throwing implementation of tc getTestDataset, used by tests.
 */
export async function loadTestDataset(options) {
  const projectId = positiveInteger(options.project, '--project');
  if ((options.testDatasetId === undefined) === (options.testCaseId === undefined)) {
    throw new Error('Give either --test-dataset-id or --test-case-id');
  }
  const datasetId = options.testDatasetId === undefined ? null : positiveInteger(options.testDatasetId, '--test-dataset-id');
  const testCaseId = options.testCaseId === undefined ? null : positiveInteger(options.testCaseId, '--test-case-id');
  const client = apiClient(options, projectId);

  const dataset = datasetId
    ? await getDataset(client, projectId, datasetId)
    : await getLinkedDataset(client, projectId, testCaseId);
  return describeDataset(dataset);
}

/**
 * Throwing implementation of tc listTestDatasets, used by tests.
 */
export async function loadTestDatasetList(options) {
  const projectId = positiveInteger(options.project, '--project');
  const nameContains = options.nameContains === undefined ? null : String(options.nameContains).trim();
  if (nameContains === '') throw new Error('--name-contains cannot be empty');
  const client = apiClient(options, projectId);

  const datasets = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    const query = new URLSearchParams({ project: String(projectId), _limit: String(PAGE_SIZE), _start: String(start), _sort: 'id:ASC' });
    if (nameContains) query.set('name_contains', nameContains);
    const page = await request(client, `/testdatasets?${query.toString()}`);
    if (!Array.isArray(page)) throw new Error('TestCollab did not return a list of test datasets');
    datasets.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return datasets.map((dataset) => {
    const { id, name, isBddManaged, columns, rowCount } = describeDataset(dataset);
    return { id, name, isBddManaged, columns, rowCount };
  });
}

function fail(error) {
  console.error(`❌ Error: ${error?.message || String(error)}`);
  process.exitCode = 1;
  return null;
}

export async function createTestDataset(options) {
  try {
    const result = await createTestDatasetFromFile(options);
    const { dataset } = result;
    console.log(
      `✅ Test dataset "${dataset.name}" (ID ${dataset.id}) created with ${dataset.rowCount} row(s) and ` +
        `${dataset.columns.length} column(s)` +
        (result.linkedTestCaseId ? `, linked to test case ${result.linkedTestCaseId}` : '')
    );
    result.warnings.forEach((warning) => console.warn(`⚠️  ${warning}`));
    return result;
  } catch (error) {
    return fail(error);
  }
}

export async function linkTestDataset(options) {
  try {
    const result = await linkTestDatasetToCase(options);
    console.log(`✅ Test dataset "${result.dataset.name}" (ID ${result.dataset.id}) linked to test case ${result.testCaseId}`);
    result.warnings.forEach((warning) => console.warn(`⚠️  ${warning}`));
    return result;
  } catch (error) {
    return fail(error);
  }
}

// TCV-7234
export async function unlinkTestDataset(options) {
  try {
    const result = await unlinkTestDatasetFromCase(options);
    console.log(`✅ Test dataset "${result.dataset.name}" (ID ${result.dataset.id}) unlinked from test case ${result.testCaseId}`);
    result.warnings.forEach((warning) => console.warn(`⚠️  ${warning}`));
    return result;
  } catch (error) {
    return fail(error);
  }
}

export async function updateTestDataset(options) {
  try {
    const result = await updateTestDatasetFromFile(options);
    const { dataset } = result;
    console.log(
      `✅ Test dataset "${dataset.name}" (ID ${dataset.id}) updated: ${dataset.rowCount} row(s) and ` +
        `${dataset.columns.length} column(s)`
    );
    result.warnings.forEach((warning) => console.warn(`⚠️  ${warning}`));
    return result;
  } catch (error) {
    return fail(error);
  }
}

// TCV-7248: the JSON goes to stdout or to --output, and the status line to stderr,
// as tc getTestPlan does, so stdout holds only the JSON.
function printJson(value, output, summary) {
  const json = JSON.stringify(value, null, 2);
  if (output) {
    fs.writeFileSync(path.resolve(output), `${json}\n`);
    console.error(`✅ ${summary}, written to ${output}`);
  } else {
    console.log(json);
    console.error(`✅ ${summary}`);
  }
}

export async function getTestDataset(options) {
  try {
    const dataset = await loadTestDataset(options);
    printJson(
      dataset,
      options.output,
      `Test dataset "${dataset.name}" (ID ${dataset.id}): ${dataset.rowCount} row(s) and ${dataset.columns.length} column(s)`
    );
    return dataset;
  } catch (error) {
    return fail(error);
  }
}

export async function listTestDatasets(options) {
  try {
    const datasets = await loadTestDatasetList(options);
    printJson(datasets, options.output, `${datasets.length} test dataset(s) in project ${Number(options.project)}`);
    return datasets;
  } catch (error) {
    return fail(error);
  }
}
