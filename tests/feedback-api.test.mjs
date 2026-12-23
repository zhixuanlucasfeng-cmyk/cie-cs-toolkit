import {mock, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';

// Exercise the deployed handlers without any production credentials or network access.
const files = new Map();
let storageOffline = false;
delete process.env.FEEDBACK_FORM_ID;
mock.module('@vercel/blob', {namedExports:{
  async put(path, body, options) {
    if (storageOffline) throw new Error('storage unavailable');
    assert.equal(options.access, 'private');
    assert.match(path, /^feedback\/v1\/[a-f0-9]{64}\.json$/);
    if (files.has(path) && !options.allowOverwrite) throw new Error('already exists');
    files.set(path, body);
  },
  async list({prefix}) {
    assert.equal(prefix, 'feedback/v1/');
    return {blobs:[...files.keys()].map((pathname, i) => ({pathname, uploadedAt:new Date(i)}))};
  },
  async get(path, options) {
    if (storageOffline) throw new Error('storage unavailable');
    assert.equal(options.access, 'private');
    if (!files.has(path)) return null;
    return {stream:files.get(path)};
  }
}});
const {GET, POST} = await import('../api/feedback.mjs');
const site = 'https://dryruncs.com';
const url = site + '/api/feedback';
const headers = {origin:site, 'content-type':'application/json', 'sec-fetch-site':'same-origin'};
const post = (data, extra) => POST(new Request(url, {
  method:'POST', headers:{...headers,...extra}, body:JSON.stringify(data)
}));
const report = {nonce:randomUUID(), category:'feature', message:'Please add an example.', includeCode:false};
const ownerKey = randomBytes(32).toString('base64url');
const read = (key, query='') => GET(new Request(url + query, {headers:{authorization:'Bearer ' + key}}));

test('wrong origin, invalid consent and unbounded messages never reach storage', async () => {
  assert.equal((await post(report,{origin:'https://example.com'})).status,403);
  assert.equal((await post(report,{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await post(report,{'content-type':'text/plain'})).status,415);
  assert.equal((await post({...report, message:'x'.repeat(80001)})).status,413);
  for (const data of [{message:' '}, {category:'invalid'}, {message:'x'.repeat(2001)}, {includeCode:'yes'},
    {includeCode:true, code:'a'.repeat(16001)}, {role:'teacher',rating:6}, {nonce:null}]) {
    assert.equal((await post({...report,...data})).status,400);
  }
  assert.equal(files.size,0);
});

test('no access without the key, including when the server is unconfigured', async () => {
  delete process.env.FEEDBACK_KEY_SHA256;
  assert.equal((await read(ownerKey)).status,401);
  process.env.FEEDBACK_KEY_SHA256 = createHash('sha256').update(ownerKey).digest('hex');
  const denied = await read('x'.repeat(43));
  assert.equal(denied.status,401);
  assert.match(denied.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await denied.json(),{});
  assert.equal((await GET(new Request(url))).status,401);
});

test('retries keep one receipt, only allowed fields are stored and the owner can read older pages',async () => {
  const first = await post({...report,code:'private',inputs:'private',name:'private'});
  assert.equal(first.status,201);
  const {receipt} = await first.json();
  assert.equal((await (await post(report)).json()).receipt,receipt);
  assert.equal(files.size,1);
  assert.deepEqual(JSON.parse([...files.values()][0]),{category:report.category,message:report.message});
  for(let i=0;i<12;i++) {
    const response = await post({...report, nonce:randomUUID(), includeCode:true, code:'OUTPUT '+i});
    assert.equal(response.status,201);
  }
  const page = await (await read(ownerKey)).json();
  assert.equal(page.total,13);
  assert.equal(page.reports.length,12);
  assert.equal(page.reports[0].code,'OUTPUT 11');
  const older = await (await read(ownerKey,'?after='+page.next)).json();
  assert.equal(older.reports.length,1);
  assert.equal(older.reports[0].receipt,receipt);
  assert.equal(older.next,null);
  assert.equal(first.headers.get('X-Feedback-Form'),null);
});

test('only a newly stored report gets the public form alias and retry receipts stay stable', async t => {
  process.env.FEEDBACK_FORM_ID = 'a'.repeat(32);
  t.after(() => { delete process.env.FEEDBACK_FORM_ID; storageOffline=false; });
  const submission = {...report,nonce:randomUUID(),includeCode:true,code:'OUTPUT "private"',to:'other@example.org'};
  const rejected = await post({...submission,category:'bad'});
  assert.equal(rejected.status,400);
  assert.equal(rejected.headers.get('X-Feedback-Form'),null);
  storageOffline = true;
  const failed = await post(submission);
  assert.equal(failed.status,503);
  assert.equal(failed.headers.get('X-Feedback-Form'),null);
  storageOffline = false;
  const first = await post(submission);
  assert.equal(first.status,201);
  const {receipt} = await first.json();
  assert.equal(first.headers.get('X-Feedback-Form'),process.env.FEEDBACK_FORM_ID);
  const repeated = await post(submission);
  assert.equal(repeated.status,201);
  assert.deepEqual(await repeated.json(),{receipt});
  assert.equal(repeated.headers.get('X-Feedback-Form'),null);
  assert.equal((await read(ownerKey)).headers.get('X-Feedback-Form'),null);
  process.env.FEEDBACK_FORM_ID='owner@example.org';
  const misconfigured = await post({...report,nonce:randomUUID()});
  assert.equal(misconfigured.status,201);
  assert.equal(misconfigured.headers.get('X-Feedback-Form'),null);
});
