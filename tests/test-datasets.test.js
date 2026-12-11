/**
 * TCV-7234: tc createTestDataset and tc linkTestDataset, against API shapes
 * recorded from a local tc-api. TCV-7247: tc updateTestDataset. TCV-7248:
 * tc getTestDataset and tc listTestDatasets. TCV-7234: tc unlinkTestDataset.
 */

import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import {
  createTestDataset,
  createTestDatasetFromFile,
  getTestDataset,
  linkTestDatasetToCase,
  listTestDatasets,
  loadTestDataset,
  loadTestDatasetList,
  readDatasetFile,
  stepParameters,
  unlinkTestDataset,
  unlinkTestDatasetFromCase,
  updateTestDataset,
  updateTestDatasetFromFile
} from '../src/commands/testDatasets.js';

const API_URL = 'http://api.test';
const TOKEN = 'dataset-cli-token';
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js');
const project = { id: 8, name: 'Ent St P2', company: 5004 };
const checkout = {
  id: 1727, project,
  steps: [{ step: '<p>Pay with {{card}} that expires {{expiry}}</p>', expected_result: 'The payment for {{Card}} is accepted' }],
  steps_parsed: [
    { step: '<p>Pay with {{card}} that expires {{expiry}}</p>', expected_result: 'The payment for {{Card}} is accepted' },
    { step: 'Send {{secrets.API_KEY}}', expected_result: null }
  ]
};
// A reusable step brings its placeholders through steps_parsed; steps only refers to it.
const refund = {
  id: 1728, project,
  steps: [{ step: '', expected_result: null, reusable_step_id: 4 }],
  steps_parsed: JSON.stringify([{ step: 'Refund {{card}}', expected_result: 'The bank asks for {{cvv}}' }])
};
const plain = { id: 1726, project, steps_parsed: [{ step: 'Open the home page', expected_result: 'It loads' }] };
// TCV-7246: the steps use a placeholder, but the datasets of these tests have no column of that name.
const contact = { id: 1729, project, steps_parsed: [{ step: 'Type {{email}}', expected_result: 'A mail goes to {{Email}}' }] };
const cards ={ id: 4, name: 'Cards', project, parameters: [{ key: 1, field: 'card', deleted: false }, { key: 2, field: 'old', deleted: true }], datarows: [{ 1: '4111' }] };
// TCV-7247: a dataset the web app's dataset page edited; it keeps a removed column as deleted.
const payments = () => ({
  id: 6, name: 'Payments', project, is_bdd_managed: false,
  parameters: [{ key: 1, field: 'card', deleted: false }, { key: 2, field: 'expiry', deleted: false }, { key: 3, field: 'cvv', deleted: true }],
  datarows: [{ 1: '4111', 2: '12/29', 3: '' }]
});

let tempDir;
let calls;
let datasets;
let links;
let createReply;
let linkReply;
let unlinkReply;

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Error', text: async () => JSON.stringify(body) };
}

const testCases = { 2: { ...checkout, id: 2 }, 1726: plain, 1727: checkout, 1728: refund, 1729: contact, 1800: { ...checkout, id: 1800, project: { id: 9 } } };

// One fake tc-api for the in-process tests and the spawned CLI.
function answer(method, url, body) {
  const id = Number(url.pathname.split('/')[2]);
  // The name lookup of createTestDataset sends name; tc listTestDatasets (TCV-7248) pages with _start.
  if (method === 'GET' && url.pathname === '/testdatasets') {
    expect(url.searchParams.get('project')).toBe('8');
    const name = url.searchParams.get('name')?.toLowerCase();
    const part = url.searchParams.get('name_contains')?.toLowerCase();
    const start = Number(url.searchParams.get('_start') || 0);
    const rows = [...datasets.values()].filter((row) => (row.project.id ?? row.project) === 8 &&
      (name === undefined || row.name.toLowerCase() === name) && (part === undefined || row.name.toLowerCase().includes(part)));
    return [200, rows.slice(start, start + Number(url.searchParams.get('_limit')))];
  }
  if (method === 'GET' && url.pathname === '/testdatasets/getLatest') {
    // tc-api's own reply for an unknown case (api/testdataset/services/Testdataset.js getLatest).
    if (!testCases[url.searchParams.get('testcase')]) return [200, { status: false, message: 'Test case not found' }];
    return [200, (links.get(Number(url.searchParams.get('testcase'))) || []).map((datasetId) => ({ ...datasets.get(datasetId), project: 8 }))];
  }
  if (method === 'GET' && url.pathname.startsWith('/testdatasets/')) {
    return datasets.has(id) ? [200, datasets.get(id)] : [404, { statusCode: 404, error: 'Not Found', message: 'Resource not found' }];
  }
  if (method === 'GET' && url.pathname.startsWith('/testcases/')) {
    return testCases[id] ? [200, testCases[id]] : [404, { statusCode: 404, error: 'Not Found', message: 'Resource not found' }];
  }
  if (method === 'POST' && url.pathname === '/testdatasets') {
    if (createReply !== undefined) return [200, createReply];
    const created = { id: 12, ...body, project, created_by: { id: 5011 }, is_bdd_managed: false };
    datasets.set(12, created);
    return [200, created];
  }
  if (method === 'POST' && url.pathname === '/testdatasets/link') {
    if (linkReply !== undefined) return [200, linkReply];
    links.set(body.testcase, body.testdataset);
    return [200, { status: true, message: 'Datasets linked' }];
  }
  // TCV-7234: tc-api removes only the links whose dataset ID is in the list (includes(), so
  // strict types), and answers success when it removes nothing.
  if (method === 'POST' && url.pathname === '/testdatasets/unlink') {
    if (unlinkReply !== undefined) return [200, unlinkReply];
    links.set(body.testcase, (links.get(body.testcase) || []).filter((datasetId) => !body.testdataset.includes(datasetId)));
    return [200, { status: true, message: 'Datasets unlinked' }];
  }
  // TCV-7247: tc-api's two refusals of an update (api/testdataset/services/Testdataset.js).
  if (method === 'PUT' && url.pathname.startsWith('/testdatasets/')) {
    const refuse = (message) => [422, { statusCode: 422, error: 'Unprocessable Entity', message }];
    if (datasets.get(id).is_bdd_managed) return refuse('This test dataset comes from a feature file in Git. Only tc sync can change or delete it.');
    if ([...datasets.values()].some((row) => row.id !== id && row.name.toLowerCase() === body.name.toLowerCase())) {
      return refuse('Dataset with same name already exists');
    }
    datasets.set(id, { ...datasets.get(id), ...body, project });
    return [200, datasets.get(id)];
  }
  return [500, { message: `Unexpected ${method} ${url.pathname}` }];
}

function record(method, address, rawBody) {
  const url = new URL(address, API_URL);
  expect(url.searchParams.get('token')).toBe(TOKEN);
  const body = rawBody ? JSON.parse(rawBody) : undefined;
  calls.push({ method, path: url.pathname, url, body });
  return answer(method, url, body);
}

const writes = () => calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`);

function dataFile(table) {
  const file = path.join(tempDir, `table-${calls.length}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, typeof table === 'string' ? table : JSON.stringify(table));
  return file;
}

const options = (extra) => ({ apiKey: TOKEN, apiUrl: API_URL, project: '8', ...extra });

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcv7234-cli-'));
  calls = [];
  datasets = new Map([[1, { id: 1, name: 'fff', project, parameters: [{ key: 1, field: 'user', deleted: false }] }], [4, cards], [6, payments()]]);
  links = new Map([[2, [1]]]);
  createReply = undefined;
  linkReply = undefined;
  unlinkReply = undefined;
  global.fetch = jest.fn(async (address, init = {}) => {
    const [status, body] = record(init.method || 'GET', address, init.body);
    return response(body, status);
  });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  delete global.fetch;
  jest.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('tc createTestDataset', () => {
  test('creates the dataset in the web app format and links it to a case whose steps use its columns', async () => {
    const dataFilePath = dataFile({ columns: ['card', ' expiry '], rows: [['4111 1111 1111 1111', '12/29'], [378282246310005, null], ['5555', true]] });
    const result = await createTestDatasetFromFile(options({ name: ' Cards 2 ', dataFile: dataFilePath, testCaseId: '1727' }));

    expect(result).toEqual({
      dataset: { id: 12, name: 'Cards 2', columns: ['card', 'expiry'], rowCount: 3 },
      linkedTestCaseId: 1727,
      warnings: []
    });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /testcases/1727', 'GET /testdatasets/getLatest', 'GET /testdatasets', 'POST /testdatasets', 'POST /testdatasets/link'
    ]);
    expect(calls[0].url.searchParams.get('parse_rs')).toBe('1');
    expect(calls[3].body).toEqual({
      project: 8,
      name: 'Cards 2',
      parameters: [{ key: 1, field: 'card', deleted: false }, { key: 2, field: 'expiry', deleted: false }],
      datarows: [{ 1: '4111 1111 1111 1111', 2: '12/29' }, { 1: '378282246310005', 2: '' }, { 1: '5555', 2: 'true' }]
    });
    expect(calls[4].body).toEqual({ project: 8, testcase: 1727, testdataset: [12] });
  });

  test('creates a dataset with no test case and warns about placeholders that match no column', async () => {
    const alone = await createTestDatasetFromFile(options({ name: 'Cards 3', dataFile: dataFile({ columns: ['card'], rows: [['4111']] }) }));
    expect(alone).toMatchObject({ dataset: { id: 12 }, linkedTestCaseId: null, warnings: [] });
    expect(writes()).toEqual(['POST /testdatasets']);

    datasets.delete(12);
    const partial = await createTestDatasetFromFile(options({ name: 'Cards 4', dataFile: dataFile({ columns: ['CARD'], rows: [['4111']] }), testCaseId: '1727' }));
    expect(partial.warnings).toEqual(['The steps use {{expiry}}, but the dataset has no column with that name. A run shows it as written.']);
  });

  test('refuses a name the project already has and gives that dataset ID', async () => {
    await expect(createTestDatasetFromFile(options({ name: 'CARDS', dataFile: dataFile({ columns: ['card'], rows: [['1']] }) })))
      .rejects.toThrow('Project 8 already has a test dataset named "Cards" (ID 4). Link it with tc linkTestDataset, or use another name.');
    expect(writes()).toEqual([]);
  });

  test('checks the case before it creates anything', async () => {
    const file = dataFile({ columns: ['card'], rows: [['1']] });
    await expect(createTestDatasetFromFile(options({ name: 'A', dataFile: file, testCaseId: '1726' })))
      .rejects.toThrow('Test case 1726 has no {{parameter}} in its steps');
    await expect(createTestDatasetFromFile(options({ name: 'B', dataFile: file, testCaseId: '2' })))
      .rejects.toThrow('Test case 2 already has test dataset "fff" (ID 1). A test case has one dataset; unlink that one with tc unlinkTestDataset first.');
    await expect(createTestDatasetFromFile(options({ name: 'C', dataFile: file, testCaseId: '1800' })))
      .rejects.toThrow('Test case 1800 was not found in project 8');
    await expect(createTestDatasetFromFile(options({ name: 'D', dataFile: file, testCaseId: '404' })))
      .rejects.toThrow('Test case 404 was not found in project 8');
    // TCV-7246
    await expect(createTestDatasetFromFile(options({ name: 'E', dataFile: file, testCaseId: '1729' })))
      .rejects.toThrow(
        'Test case 1729 has no {{parameter}} that matches a dataset column. Its steps use {{email}}, and the dataset has these columns: card. ' +
          'Write a dataset column into its steps as a placeholder, or use a dataset whose columns match its placeholders.'
      );
    expect(writes()).toEqual([]);
  });

  test('explains a server that does not create datasets, and names the dataset when the link fails', async () => {
    const file = dataFile({ columns: ['card'], rows: [['1']] });
    createReply = false;
    await expect(createTestDatasetFromFile(options({ name: 'Off', dataFile: file })))
      .rejects.toThrow('TestCollab did not create the test dataset; test datasets may be turned off on this server');

    createReply = undefined;
    linkReply = { status: false, message: 'Your company plan does not have this feature' };
    await expect(createTestDatasetFromFile(options({ name: 'Plan', dataFile: file, testCaseId: '1727' })))
      .rejects.toThrow('Test dataset 12 was created, but linking it to test case 1727 failed: Your company plan does not have this feature. Retry with tc linkTestDataset.');
  });

  test('checks the options and the token before any request', async () => {
    const file = dataFile({ columns: ['card'], rows: [['1']] });
    await expect(createTestDatasetFromFile(options({ project: 'x', name: 'A', dataFile: file }))).rejects.toThrow('--project must be a positive integer');
    await expect(createTestDatasetFromFile(options({ name: ' ', dataFile: file }))).rejects.toThrow('--name is required');
    await expect(createTestDatasetFromFile(options({ name: 'n'.repeat(251), dataFile: file }))).rejects.toThrow('--name can have at most 250 characters');
    await expect(createTestDatasetFromFile(options({ name: 'A', dataFile: file, testCaseId: '0' }))).rejects.toThrow('--test-case-id must be a positive integer');
    const previous = process.env.TESTCOLLAB_TOKEN;
    delete process.env.TESTCOLLAB_TOKEN;
    try {
      await expect(createTestDatasetFromFile(options({ apiKey: undefined, name: 'A', dataFile: file }))).rejects.toThrow('No API key provided');
    } finally {
      if (previous !== undefined) process.env.TESTCOLLAB_TOKEN = previous;
    }
    expect(calls).toEqual([]);
  });

  test('prints the dataset ID and the warnings, and exits 1 on an error', async () => {
    const created = await createTestDataset(options({ name: 'Cards 5', dataFile: dataFile({ columns: ['card'], rows: [['1'], ['2']] }), testCaseId: '1727' }));
    expect(created.dataset.id).toBe(12);
    expect(console.log).toHaveBeenCalledWith('✅ Test dataset "Cards 5" (ID 12) created with 2 row(s) and 1 column(s), linked to test case 1727');
    expect(console.warn).toHaveBeenCalledWith('⚠️  The steps use {{expiry}}, but the dataset has no column with that name. A run shows it as written.');
    expect(process.exitCode).toBeUndefined();

    expect(await createTestDataset(options({ name: 'Cards 5', dataFile: dataFile({ columns: ['card'], rows: [['1']] }) }))).toBeNull();
    expect(console.error).toHaveBeenCalledWith('❌ Error: Project 8 already has a test dataset named "Cards 5" (ID 12). Link it with tc linkTestDataset, or use another name.');
    expect(process.exitCode).toBe(1);
  });
});

describe('--data-file', () => {
  test.each([
    ['{"columns": ["user", "User"], "rows": [["a", "b"]]}', 'Column "User" appears more than once; column names ignore case'],
    ['{"columns": ["{{user}}"], "rows": [["a"]]}', 'Write column "{{user}}" without braces: username, not {{username}}'],
    ['{"columns": ["user", " "], "rows": [["a", "b"]]}', 'Column 2 needs a name in text'],
    ['{"columns": ["user", "pass"], "rows": [["a", "b"], ["c"]]}', 'Each row needs one value per column (2); row 2 has 1'],
    ['{"columns": ["user"], "rows": ["a"]}', 'Each row needs one value per column (1); row 1 has none'],
    ['{"columns": ["user"], "rows": [[{"a": 1}]]}', 'Row 1 has a value that is not text, a number or true/false'],
    ['{"columns": [], "rows": [["a"]]}', '--data-file must hold a JSON object with a non-empty "columns" array and a non-empty "rows" array'],
    ['{"columns": ["user"], "rows": []}', '--data-file must hold a JSON object with a non-empty "columns" array and a non-empty "rows" array'],
    ['[["user"], ["a"]]', '--data-file must hold a JSON object with a non-empty "columns" array and a non-empty "rows" array'],
    ['{"columns": ["user"],', 'Could not read --data-file:']
  ])('refuses %s', (content, message) => {
    expect(() => readDatasetFile(dataFile(content))).toThrow(message);
  });
});

describe('tc linkTestDataset', () => {
  test('links an existing dataset to another case and reads the steps of its reusable steps', async () => {
    const result = await linkTestDatasetToCase(options({ testCaseId: '1728', testDatasetId: '4' }));
    expect(result).toEqual({
      dataset: { id: 4, name: 'Cards', columns: ['card'] },
      testCaseId: 1728,
      warnings: ['The steps use {{cvv}}, but the dataset has no column with that name. A run shows it as written.']
    });
    expect(calls.find((call) => call.method === 'POST').body).toEqual({ project: 8, testcase: 1728, testdataset: [4] });
  });

  test('links the same dataset again without an error', async () => {
    links.set(1728, [4]);
    await expect(linkTestDatasetToCase(options({ testCaseId: '1728', testDatasetId: '4' }))).resolves.toMatchObject({ testCaseId: 1728 });
  });

  test('refuses a case without placeholders, a case with another dataset, and a dataset of another project', async () => {
    await expect(linkTestDatasetToCase(options({ testCaseId: '1726', testDatasetId: '4' }))).rejects.toThrow('Test case 1726 has no {{parameter}} in its steps');
    await expect(linkTestDatasetToCase(options({ testCaseId: '2', testDatasetId: '4' }))).rejects.toThrow('already has test dataset "fff" (ID 1)');
    datasets.set(5, { id: 5, name: 'Elsewhere', project: { id: 9 }, parameters: [] });
    await expect(linkTestDatasetToCase(options({ testCaseId: '1728', testDatasetId: '5' }))).rejects.toThrow('Test dataset 5 was not found in project 8');
    await expect(linkTestDatasetToCase(options({ testCaseId: '1728', testDatasetId: '404' }))).rejects.toThrow('Test dataset 404 was not found in project 8');
    expect(writes()).toEqual([]);
  });

  // TCV-7246: the web app offers a dataset to a case only when they share a column name.
  test('refuses a dataset whose columns match none of the placeholders of the case', async () => {
    await expect(linkTestDatasetToCase(options({ testCaseId: '1729', testDatasetId: '4' }))).rejects.toThrow(
      'Test case 1729 has no {{parameter}} that matches a dataset column. Its steps use {{email}}, and the dataset has these columns: card. ' +
        'Write a dataset column into its steps as a placeholder, or use a dataset whose columns match its placeholders.'
    );
    expect(writes()).toEqual([]);
  });

  test('reports an API refusal sent as a failure envelope', async () => {
    linkReply = { status: false, message: 'Your company plan does not have this feature' };
    await expect(linkTestDatasetToCase(options({ testCaseId: '1728', testDatasetId: '4' }))).rejects.toThrow('Your company plan does not have this feature');
  });
});

describe('tc unlinkTestDataset', () => {
  test('unlinks the dataset of a case with numeric IDs and warns about the placeholders that remain', async () => {
    const result = await unlinkTestDatasetFromCase(options({ testCaseId: '2', testDatasetId: '1' }));
    expect(result).toEqual({
      dataset: { id: 1, name: 'fff' },
      testCaseId: 2,
      warnings: ['The steps still use {{card}}, {{expiry}}. Without a dataset, a run shows them as written. Remove them from the steps, or link another dataset with tc linkTestDataset.']
    });
    expect(calls.find((call) => call.method === 'POST').body).toEqual({ project: 8, testcase: 2, testdataset: [1] });
    expect(links.get(2)).toEqual([]);
  });

  test('keeps the other links of a case that has several datasets, and gives no warning for a case without placeholders', async () => {
    links.set(1728, [4, 6]);
    await unlinkTestDatasetFromCase(options({ testCaseId: '1728', testDatasetId: '6' }));
    expect(links.get(1728)).toEqual([4]);
    links.set(1726, [4]);
    expect((await unlinkTestDatasetFromCase(options({ testCaseId: '1726', testDatasetId: '4' }))).warnings).toEqual([]);
  });

  test('lets a case take another dataset after the unlink', async () => {
    await expect(linkTestDatasetToCase(options({ testCaseId: '2', testDatasetId: '4' }))).rejects.toThrow('unlink that one with tc unlinkTestDataset first');
    await unlinkTestDatasetFromCase(options({ testCaseId: '2', testDatasetId: '1' }));
    await linkTestDatasetToCase(options({ testCaseId: '2', testDatasetId: '4' }));
    expect(links.get(2)).toEqual([4]);
  });

  test('refuses a dataset that is not linked, a dataset of tc sync, and a case or dataset of another project before any write', async () => {
    await expect(unlinkTestDatasetFromCase(options({ testCaseId: '1727', testDatasetId: '4' }))).rejects.toThrow(
      'Test dataset 4 is not linked to test case 1727. tc getTestDataset --test-case-id gives the dataset of the case.'
    );
    datasets.set(7, { ...payments(), id: 7, name: 'Checkout outline', is_bdd_managed: 1 });
    links.set(1727, [7]);
    await expect(unlinkTestDatasetFromCase(options({ testCaseId: '1727', testDatasetId: '7' }))).rejects.toThrow('comes from a feature file in Git');
    await expect(unlinkTestDatasetFromCase(options({ testCaseId: '1800', testDatasetId: '1' }))).rejects.toThrow('Test case 1800 was not found in project 8');
    await expect(unlinkTestDatasetFromCase(options({ testCaseId: '404', testDatasetId: '1' }))).rejects.toThrow('Test case 404 was not found in project 8');
    datasets.set(5, { id: 5, name: 'Elsewhere', project: { id: 9 }, parameters: [] });
    await expect(unlinkTestDatasetFromCase(options({ testCaseId: '2', testDatasetId: '5' }))).rejects.toThrow('Test dataset 5 was not found in project 8');
    expect(writes()).toEqual([]);
  });

  test('checks the options before any request', async () => {
    await expect(unlinkTestDatasetFromCase(options({ testDatasetId: '1' }))).rejects.toThrow('--test-case-id must be a positive integer');
    await expect(unlinkTestDatasetFromCase(options({ testCaseId: '2', testDatasetId: 'x' }))).rejects.toThrow('--test-dataset-id must be a positive integer');
    expect(calls).toEqual([]);
  });

  test('prints the result, and exits 1 on an API refusal', async () => {
    await unlinkTestDataset(options({ testCaseId: '2', testDatasetId: '1' }));
    expect(console.log).toHaveBeenCalledWith('✅ Test dataset "fff" (ID 1) unlinked from test case 2');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('⚠️  The steps still use {{card}}, {{expiry}}.'));
    expect(process.exitCode).toBeUndefined();

    links.set(2, [1]);
    unlinkReply = { status: false, message: 'Testcase not found' };
    expect(await unlinkTestDataset(options({ testCaseId: '2', testDatasetId: '1' }))).toBeNull();
    expect(console.error).toHaveBeenCalledWith('❌ Error: Testcase not found');
    expect(process.exitCode).toBe(1);
  });
});

describe('tc updateTestDataset', () => {
  test('replaces the table in the web app format: a column keeps its key, a new one takes the next key, a removed one stays deleted', async () => {
    const file = dataFile({ columns: ['Holder', 'CARD', 'cvv'], rows: [['Ann', '4111', 123], ['Bob', '5555', null]] });
    const result = await updateTestDatasetFromFile(options({ testDatasetId: '6', dataFile: file }));

    expect(result).toEqual({
      dataset: { id: 6, name: 'Payments', columns: ['Holder', 'CARD', 'cvv'], rowCount: 2 },
      warnings: ['Column "expiry" was removed. Steps that still use {{expiry}} show it as written in a run.']
    });
    expect(calls.map((call) => `${call.method} ${call.path}?${call.url.searchParams.get('project')}`)).toEqual([
      'GET /testdatasets/6?8', 'PUT /testdatasets/6?null'
    ]);
    expect(calls[1].body).toEqual({
      project: 8,
      name: 'Payments',
      parameters: [
        { key: 4, field: 'Holder', deleted: false }, { key: 1, field: 'CARD', deleted: false },
        { key: 3, field: 'cvv', deleted: false }, { key: 2, field: 'expiry', deleted: true }
      ],
      datarows: [{ 4: 'Ann', 1: '4111', 3: '123' }, { 4: 'Bob', 1: '5555', 3: '' }]
    });
  });

  test('renames a dataset and sends its stored columns and rows back unchanged', async () => {
    const result = await updateTestDatasetFromFile(options({ testDatasetId: '6', name: ' Card payments ' }));
    expect(result).toEqual({ dataset: { id: 6, name: 'Card payments', columns: ['card', 'expiry'], rowCount: 1 }, warnings: [] });
    const { parameters, datarows } = payments();
    expect(calls[1].body).toEqual({ project: 8, name: 'Card payments', parameters, datarows });
  });

  test('refuses a dataset of another project and an unknown ID before any write', async () => {
    datasets.set(5, { id: 5, name: 'Elsewhere', project: { id: 9 }, parameters: [], datarows: [] });
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '5', name: 'Mine now' }))).rejects.toThrow('Test dataset 5 was not found in project 8');
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '404', name: 'Missing' }))).rejects.toThrow('Test dataset 404 was not found in project 8');
    expect(writes()).toEqual([]);
  });

  test('checks the options and the data file before any request', async () => {
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '6' }))).rejects.toThrow('Give --name, --data-file or both');
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '6', name: ' ' }))).rejects.toThrow('--name cannot be empty');
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '6', name: 'n'.repeat(251) }))).rejects.toThrow('--name can have at most 250 characters');
    await expect(updateTestDatasetFromFile(options({ testDatasetId: 'x', name: 'A' }))).rejects.toThrow('--test-dataset-id must be a positive integer');
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '6', dataFile: dataFile({ columns: ['card', 'Card'], rows: [['1', '2']] }) })))
      .rejects.toThrow('Column "Card" appears more than once; column names ignore case');
    expect(calls).toEqual([]);
  });

  test('passes on the refusal of a dataset synced from a feature file and of a taken name, and exits 1', async () => {
    datasets.set(7, { ...payments(), id: 7, name: 'Checkout outline', is_bdd_managed: true });
    await expect(updateTestDatasetFromFile(options({ testDatasetId: '7', dataFile: dataFile({ columns: ['card'], rows: [['4111']] }) })))
      .rejects.toThrow('This test dataset comes from a feature file in Git. Only tc sync can change or delete it.');

    expect(await updateTestDataset(options({ testDatasetId: '6', name: 'cards' }))).toBeNull();
    expect(console.error).toHaveBeenCalledWith('❌ Error: Dataset with same name already exists');
    expect(process.exitCode).toBe(1);
    expect(datasets.get(6)).toEqual(payments());
  });

  test('prints the new size of the dataset and the removed columns', async () => {
    const result = await updateTestDataset(options({ testDatasetId: '6', name: 'Payments 2', dataFile: dataFile({ columns: ['card'], rows: [['4111'], ['5555']] }) }));
    expect(result.dataset).toEqual({ id: 6, name: 'Payments 2', columns: ['card'], rowCount: 2 });
    expect(console.log).toHaveBeenCalledWith('✅ Test dataset "Payments 2" (ID 6) updated: 2 row(s) and 1 column(s)');
    expect(console.warn).toHaveBeenCalledWith('⚠️  Column "expiry" was removed. Steps that still use {{expiry}} show it as written in a run.');
    expect(process.exitCode).toBeUndefined();
  });
});

// TCV-7248: reads only; the table comes back in the shape of --data-file.
describe('tc getTestDataset', () => {
  test('returns the columns and rows of a dataset by ID, without its removed column', async () => {
    expect(await loadTestDataset(options({ testDatasetId: '6' }))).toEqual({
      id: 6, name: 'Payments', isBddManaged: false, columns: ['card', 'expiry'], rowCount: 1, rows: [['4111', '12/29']]
    });
    expect(calls.map((call) => `${call.method} ${call.path}?${call.url.searchParams.get('project')}`)).toEqual(['GET /testdatasets/6?8']);
  });

  test('gives every value as text, an empty cell as an empty string, and leaves out row keys that are not columns', async () => {
    // A dataset tc sync made: JSON text, the Examples index under its own keys, a number from the API.
    datasets.set(8, {
      id: 8, name: 'Checkout outline', project, is_bdd_managed: 1,
      parameters: JSON.stringify([{ key: 1, field: 'card' }, { key: 2, field: 'cvv', deleted: true }, { key: 3, field: 'amount' }]),
      datarows: JSON.stringify([{ 1: '4111', 2: '123', 3: 25, bdd_example_index: '1.1', bdd_example_name: 'Cards' }, { 1: null }])
    });
    expect(await loadTestDataset(options({ testDatasetId: '8' }))).toEqual({
      id: 8, name: 'Checkout outline', isBddManaged: true, columns: ['card', 'amount'], rowCount: 2, rows: [['4111', '25'], ['', '']]
    });
  });

  test('returns the dataset linked to a test case', async () => {
    links.set(1727, [6]);
    expect(await loadTestDataset(options({ testCaseId: '1727' }))).toMatchObject({ id: 6, name: 'Payments', rows: [['4111', '12/29']] });
    expect(calls.map((call) => `${call.method} ${call.path}?${call.url.searchParams.get('project')}&${call.url.searchParams.get('testcase')}`))
      .toEqual(['GET /testdatasets/getLatest?8&1727']);
  });

  test('refuses a dataset of another project, an unknown dataset or case, and a case with no dataset or several', async () => {
    datasets.set(5, { id: 5, name: 'Elsewhere', project: { id: 9 }, parameters: [], datarows: [] });
    await expect(loadTestDataset(options({ testDatasetId: '5' }))).rejects.toThrow('Test dataset 5 was not found in project 8');
    await expect(loadTestDataset(options({ testDatasetId: '404' }))).rejects.toThrow('Test dataset 404 was not found in project 8');
    await expect(loadTestDataset(options({ testCaseId: '404' }))).rejects.toThrow('Test case not found');
    await expect(loadTestDataset(options({ testCaseId: '1727' }))).rejects.toThrow(
      'Test case 1727 has no test dataset. Create one with tc createTestDataset --test-case-id, or link one with tc linkTestDataset.'
    );
    links.set(1728, [4, 6]);
    await expect(loadTestDataset(options({ testCaseId: '1728' }))).rejects.toThrow(
      'Test case 1728 has 2 test datasets: "Cards" (ID 4), "Payments" (ID 6). Get one with --test-dataset-id.'
    );
    expect(writes()).toEqual([]);
  });

  test('checks the options before any request', async () => {
    await expect(loadTestDataset(options({}))).rejects.toThrow('Give either --test-dataset-id or --test-case-id');
    await expect(loadTestDataset(options({ testDatasetId: '6', testCaseId: '1727' }))).rejects.toThrow('Give either --test-dataset-id or --test-case-id');
    await expect(loadTestDataset(options({ testDatasetId: 'x' }))).rejects.toThrow('--test-dataset-id must be a positive integer');
    await expect(loadTestDataset(options({ testCaseId: '-1' }))).rejects.toThrow('--test-case-id must be a positive integer');
    await expect(loadTestDataset(options({ project: '0', testDatasetId: '6' }))).rejects.toThrow('--project must be a positive integer');
    expect(calls).toEqual([]);
  });

  test('prints the JSON on stdout or writes it to --output, and exits 1 on an error', async () => {
    const dataset = await getTestDataset(options({ testDatasetId: '6' }));
    expect(console.log).toHaveBeenCalledWith(JSON.stringify(dataset, null, 2));
    expect(console.error).toHaveBeenCalledWith('✅ Test dataset "Payments" (ID 6): 1 row(s) and 2 column(s)');

    const file = path.join(tempDir, 'payments.json');
    console.log.mockClear();
    await getTestDataset(options({ testDatasetId: '6', output: file }));
    expect(console.log).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(dataset);
    expect(console.error).toHaveBeenCalledWith(`✅ Test dataset "Payments" (ID 6): 1 row(s) and 2 column(s), written to ${file}`);
    expect(process.exitCode).toBeUndefined();

    expect(await getTestDataset(options({ testCaseId: '1727' }))).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('❌ Error: Test case 1727 has no test dataset.'));
    expect(process.exitCode).toBe(1);
  });
});

describe('tc listTestDatasets', () => {
  test('lists the datasets of the project with their columns and number of rows, without the rows', async () => {
    expect(await loadTestDatasetList(options({}))).toEqual([
      { id: 1, name: 'fff', isBddManaged: false, columns: ['user'], rowCount: 0 },
      { id: 4, name: 'Cards', isBddManaged: false, columns: ['card'], rowCount: 1 },
      { id: 6, name: 'Payments', isBddManaged: false, columns: ['card', 'expiry'], rowCount: 1 }
    ]);
    expect(calls.map((call) => `${call.method} ${call.path}?${call.url.searchParams}`)).toEqual([
      `GET /testdatasets?project=8&_limit=100&_start=0&_sort=id%3AASC&token=${TOKEN}`
    ]);
  });

  test('passes the name filter to the API and reads every page', async () => {
    expect((await loadTestDatasetList(options({ nameContains: ' CARD ' }))).map((row) => row.name)).toEqual(['Cards']);
    expect(calls[0].url.searchParams.get('name_contains')).toBe('CARD');

    calls = [];
    for (let id = 100; id < 250; id++) {
      datasets.set(id, { id, name: `Batch ${id}`, project, parameters: [{ key: 1, field: 'n' }], datarows: [{ 1: String(id) }] });
    }
    const all = await loadTestDatasetList(options({ nameContains: 'batch' }));
    expect(all).toHaveLength(150);
    expect(all[149]).toEqual({ id: 249, name: 'Batch 249', isBddManaged: false, columns: ['n'], rowCount: 1 });
    expect(calls.map((call) => call.url.searchParams.get('_start'))).toEqual(['0', '100']);
    expect(writes()).toEqual([]);
  });

  test('checks the options before any request, and prints the JSON on stdout or to --output', async () => {
    await expect(loadTestDatasetList(options({ nameContains: ' ' }))).rejects.toThrow('--name-contains cannot be empty');
    await expect(loadTestDatasetList(options({ project: 'x' }))).rejects.toThrow('--project must be a positive integer');
    expect(calls).toEqual([]);

    const listed = await listTestDatasets(options({ nameContains: 'pay' }));
    expect(console.log).toHaveBeenCalledWith(JSON.stringify(listed, null, 2));
    expect(console.error).toHaveBeenCalledWith('✅ 1 test dataset(s) in project 8');
    const file = path.join(tempDir, 'datasets.json');
    await listTestDatasets(options({ output: file }));
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((row) => row.id)).toEqual([1, 4, 6]);
    expect(console.error).toHaveBeenCalledWith(`✅ 3 test dataset(s) in project 8, written to ${file}`);
    expect(process.exitCode).toBeUndefined();
  });
});

test('reads step parameters once per name, ignoring case and secrets', () => {
  expect(stepParameters(checkout)).toEqual(['card', 'expiry']);
  expect(stepParameters({ steps_parsed: 'not json', steps: [{ step: '{{ a }} {{b}}', expectedResult: '{{c}}' }] })).toEqual(['a', 'b', 'c']);
  expect(stepParameters({})).toEqual([]);
});

// The real tc entry point, its option names and fetch, against a local fake tc-api.
test('the tc binary creates, links, unlinks and updates datasets through the API', async () => {
  delete global.fetch;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const [status, data] = record(req.method, req.url, body);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, '--api-url', apiUrl], { env: { ...process.env, TESTCOLLAB_TOKEN: TOKEN } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  try {
    const file = dataFile({ columns: ['card', 'expiry'], rows: [['4111', '12/29'], ['5555', '01/30']] });
    const created = await run(['createTestDataset', '--project', '8', '--name', 'Cards 6', '--data-file', file, '--test-case-id', '1727']);
    expect(created).toMatchObject({ code: 0, stderr: '' });
    expect(created.stdout).toContain('✅ Test dataset "Cards 6" (ID 12) created with 2 row(s) and 2 column(s), linked to test case 1727');

    const linked = await run(['linkTestDataset', '--project', '8', '--test-case-id', '1728', '--test-dataset-id', '12']);
    expect(linked.code).toBe(0);
    expect(linked.stdout).toContain('✅ Test dataset "Cards 6" (ID 12) linked to test case 1728');
    expect(linked.stderr).toContain('⚠️  The steps use {{cvv}}');

    const refused = await run(['linkTestDataset', '--project', '8', '--test-case-id', '2', '--test-dataset-id', '12']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('❌ Error: Test case 2 already has test dataset "fff" (ID 1)');
    // TCV-7246
    const unmatched = await run(['linkTestDataset', '--project', '8', '--test-case-id', '1729', '--test-dataset-id', '12']);
    expect(unmatched).toMatchObject({ code: 1, stdout: '' });
    expect(unmatched.stderr).toContain(
      '❌ Error: Test case 1729 has no {{parameter}} that matches a dataset column. Its steps use {{email}}, and the dataset has these columns: card, expiry.'
    );

    // TCV-7234: unlink the dataset of case 2, then link the new one.
    const unlinked = await run(['unlinkTestDataset', '--project', '8', '--test-case-id', '2', '--test-dataset-id', '1']);
    expect(unlinked.code).toBe(0);
    expect(unlinked.stdout).toContain('✅ Test dataset "fff" (ID 1) unlinked from test case 2');
    expect(unlinked.stderr).toContain('⚠️  The steps still use {{card}}, {{expiry}}.');
    expect((await run(['linkTestDataset', '--project', '8', '--test-case-id', '2', '--test-dataset-id', '12'])).code).toBe(0);

    // TCV-7247
    const table = dataFile({ columns: ['card', 'cvv'], rows: [['4111', '123']] });
    const updated = await run(['updateTestDataset', '--project', '8', '--test-dataset-id', '12', '--name', 'Cards 7', '--data-file', table]);
    expect(updated.code).toBe(0);
    expect(updated.stdout).toContain('✅ Test dataset "Cards 7" (ID 12) updated: 1 row(s) and 2 column(s)');
    expect(updated.stderr).toContain('⚠️  Column "expiry" was removed.');
    expect(calls[calls.length - 1].body).toMatchObject({ project: 8, name: 'Cards 7', datarows: [{ 1: '4111', 3: '123' }] });
    expect(`${created.stdout}${linked.stdout}${refused.stderr}${unlinked.stdout}${unlinked.stderr}${updated.stdout}${updated.stderr}`).not.toContain(TOKEN);
    expect(writes()).toEqual([
      'POST /testdatasets', 'POST /testdatasets/link', 'POST /testdatasets/link',
      'POST /testdatasets/unlink', 'POST /testdatasets/link', 'PUT /testdatasets/12'
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}, 20000);

// TCV-7248: the real tc entry point reads datasets, and a file that
// tc getTestDataset --output writes is a --data-file for tc updateTestDataset.
test('the tc binary lists and gets datasets, and its output file is a data file for updateTestDataset', async () => {
  delete global.fetch;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const [status, data] = record(req.method, req.url, body);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, '--api-url', apiUrl], { env: { ...process.env, TESTCOLLAB_TOKEN: TOKEN } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  try {
    const listed = await run(['listTestDatasets', '--project', '8', '--name-contains', 'pay']);
    expect(listed.code).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual([{ id: 6, name: 'Payments', isBddManaged: false, columns: ['card', 'expiry'], rowCount: 1 }]);
    expect(listed.stderr).toContain('✅ 1 test dataset(s) in project 8');

    links.set(1727, [6]);
    const byCase = await run(['getTestDataset', '--project', '8', '--test-case-id', '1727']);
    expect(byCase.code).toBe(0);
    expect(JSON.parse(byCase.stdout)).toEqual({ id: 6, name: 'Payments', isBddManaged: false, columns: ['card', 'expiry'], rowCount: 1, rows: [['4111', '12/29']] });

    const file = path.join(tempDir, 'payments.json');
    const saved = await run(['getTestDataset', '--project', '8', '--test-dataset-id', '6', '--output', file]);
    expect(saved).toMatchObject({ code: 0, stdout: '' });
    const updated = await run(['updateTestDataset', '--project', '8', '--test-dataset-id', '6', '--data-file', file]);
    expect(updated.code).toBe(0);
    // The same columns keep their keys; the removed column stays removed.
    expect(calls[calls.length - 1].body).toEqual({ project: 8, name: 'Payments', parameters: payments().parameters, datarows: [{ 1: '4111', 2: '12/29' }] });

    const missing = await run(['getTestDataset', '--project', '8', '--test-case-id', '1726']);
    expect(missing).toMatchObject({ code: 1, stdout: '' });
    expect(missing.stderr).toContain('❌ Error: Test case 1726 has no test dataset.');
    expect(`${listed.stdout}${listed.stderr}${byCase.stdout}${byCase.stderr}${saved.stderr}${missing.stderr}`).not.toContain(TOKEN);
    expect(writes()).toEqual(['PUT /testdatasets/6']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}, 20000);
