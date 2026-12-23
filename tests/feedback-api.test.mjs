import {mock, test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';

// Exercise the deployed handlers without any production credentials or network access.
const files = new Map();
const deliveries = [];
let storageOffline = false;
delete process.env.FEEDBACK_NOTIFY_EMAIL;
delete process.env.RESEND_API_KEY;
mock.module('@vercel/functions', {namedExports:{
  waitUntil(task) { deliveries.push(task); }
}});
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
  assert.equal(deliveries.length,0);
});

test('only newly saved feedback notifies the owner and only with non-private metadata',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; });
  const send = t.mock.method(globalThis,'fetch', async () => Response.json({success:true,is_spam:false,email:{queued:1}}));
  const submission = {...report,nonce:randomUUID(),role:'student',rating:3,includeCode:true,
    code:'OUTPUT "confidential"',message:'Do not email my message.',to:'other@example.org'};
  assert.equal((await post({...submission,category:'bad'})).status,400);
  const first = await post(submission);
  const {receipt} = await first.json();
  assert.equal(first.status,201);
  assert.equal((await (await post(submission)).json()).receipt,receipt);
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),1);
  const [address,options] = send.mock.calls[0].arguments;
  assert.equal(address,'https://formsend.co/functions/handleSubmission');
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.match(options.headers['User-Agent'],/^DryRunCS\//);
  assert.equal(first.headers.has('X-Feedback-Form'),false);
  assert.equal(JSON.stringify(await (await read(ownerKey)).json()).includes('owner@example.com'),false);
  assert.deepEqual(JSON.parse(options.body),{
    _email:'owner@example.com', _subject:'[DryRun] Feature request #'+receipt,
    Category:'Feature request',Receipt:'#'+receipt,Inbox:site+'/feedback-inbox'
  });
  assert.equal(JSON.stringify(send.mock.calls[0].arguments).includes(submission.nonce),false);
});

test('a mail service failure never loses a saved report or exposes the destination',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; });
  const log = t.mock.method(console,'error',()=>{});
  t.mock.method(globalThis,'fetch',async () => Response.json({success:true, is_spam:false, email:{queued:0}, message:process.env.FEEDBACK_NOTIFY_EMAIL}));
  const response = await post({...report,nonce:randomUUID(),category:'bug'});
  assert.equal(response.status,201);
  const {receipt} = await response.json();
  await Promise.all(deliveries);
  assert.ok([...files.keys()].some(key=>key.startsWith('feedback/v1/'+receipt)));
  assert.equal(log.mock.callCount(),1);
  const entry = JSON.stringify(log.mock.calls[0].arguments);
  assert.match(entry,new RegExp(receipt));
  assert.match(entry,/not queued/);
  assert.ok(!entry.includes(process.env.FEEDBACK_NOTIFY_EMAIL));
});

test('failed storage never notifies, and a stalled mail server does not block the receipt',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  t.after(() => { storageOffline = false; delete process.env.FEEDBACK_NOTIFY_EMAIL; });
  const log = t.mock.method(console,'error',()=>{});
  const mail = Promise.withResolvers();
  const send = t.mock.method(globalThis,'fetch',() => mail.promise);
  const submission = {...report,nonce:randomUUID(),category:'result'};
  storageOffline = true;
  assert.equal((await post(submission)).status,503);
  assert.equal(send.mock.callCount(),0);
  storageOffline = false;
  const response = await post(submission);
  assert.equal(response.status,201);
  assert.equal(send.mock.callCount(),1);
  mail.reject(new DOMException('timed out', 'TimeoutError'));
  await Promise.all(deliveries);
  assert.equal(log.mock.callCount(),1);
  assert.match(log.mock.calls[0].arguments[0],/timeout/);
  assert.equal((await post(submission)).status,201);
  assert.equal(send.mock.callCount(),1);
});

test('a temporary provider failure retries the same notification without writing twice',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; });
  const size = files.size;
  const send = t.mock.method(globalThis,'fetch',async () => Response.json({success:true,is_spam:false,email:{queued:1}}));
  send.mock.mockImplementationOnce(async () => new Response('',{status:503}));
  const response = await post({...report,nonce:randomUUID(),category:'other'},{'x-real-ip':'192.0.2.1'});
  assert.equal(response.status,201);
  await Promise.all(deliveries);
  assert.equal(files.size,size+1);
  assert.equal(send.mock.callCount(),2);
  assert.equal(send.mock.calls[0].arguments[1].body,send.mock.calls[1].arguments[1].body);
});

test('a provider refusal is redacted and never retried',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; });
  const log = t.mock.method(console,'error',()=>{});
  const send = t.mock.method(globalThis,'fetch',async () => new Response(process.env.FEEDBACK_NOTIFY_EMAIL,
    {status:403}));
  const result = await post({...report,nonce:randomUUID()},{'x-real-ip':'192.0.2.2'});
  assert.equal(result.status,201);
  const {receipt} = await result.json();
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),1);
  assert.deepEqual(log.mock.calls[0].arguments,['Feedback email not confirmed for #'+receipt+' (HTTP 403)']);
});

test('an unconfigured or malformed delivery address never sends or exposes private data',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.org, bad@example.org';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; });
  const send = t.mock.method(globalThis,'fetch',async () => {throw new Error('unwanted request');});
  const response = await post({...report,nonce:randomUUID()},{'x-real-ip':'192.0.2.3'});
  assert.equal(response.status,201);
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),0);
  assert.deepEqual(Object.keys(await response.json()),['receipt']);
});

test('a configured Resend integration is exclusive and retries with the same idempotency key',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  process.env.RESEND_API_KEY = 'unit-test-only';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; delete process.env.RESEND_API_KEY; });
  const info = t.mock.method(console,'info',()=>{});
  const send = t.mock.method(globalThis,'fetch',async () => Response.json({id:randomUUID()}));
  send.mock.mockImplementationOnce(async () => { throw new DOMException('timed out','TimeoutError'); });
  const submission = {...report,nonce:randomUUID(),includeCode:true,code:'private code',message:'private report'};
  const response = await post(submission,{'x-real-ip':'192.0.2.4'});
  assert.equal(response.status,201);
  const {receipt} = await response.json();
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),2);
  const [first,second] = send.mock.calls.map(c => c.arguments);
  assert.equal(first[0],'https://api.resend.com/emails');
  assert.equal(second[0],first[0]);
  assert.equal(first[1].headers.Authorization,'Bearer unit-test-only');
  assert.match(first[1].headers['Idempotency-Key'],/^dryrun-feedback\/[a-f0-9]{64}$/);
  assert.equal(second[1].headers['Idempotency-Key'],first[1].headers['Idempotency-Key']);
  assert.equal(first[1].body,second[1].body);
  assert.deepEqual(JSON.parse(first[1].body),{
    from:'DryRun <onboarding@resend.dev>', to:['owner@example.com'],
    subject:'[DryRun] Feature request #'+receipt,
    text:'Feature request · Receipt #'+receipt+'\n\nOpen the private inbox to read the report.\n'+site+'/feedback-inbox'
  });
  assert.deepEqual(info.mock.calls[0].arguments,['Feedback email accepted for #'+receipt]);
});

test('a rejected Resend request stays private and does not switch providers',async t => {
  process.env.FEEDBACK_NOTIFY_EMAIL = 'owner@example.com';
  process.env.RESEND_API_KEY = 'unit-test-only';
  t.after(() => { delete process.env.FEEDBACK_NOTIFY_EMAIL; delete process.env.RESEND_API_KEY; });
  const log = t.mock.method(console,'error',()=>{});
  const send = t.mock.method(globalThis,'fetch', async () => Response.json({message:process.env.FEEDBACK_NOTIFY_EMAIL},{status:403}));
  const response = await post({...report,nonce:randomUUID()},{'x-real-ip':'192.0.2.5'});
  assert.equal(response.status,201);
  const {receipt} = await response.json();
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),1);
  assert.equal(send.mock.calls[0].arguments[0],'https://api.resend.com/emails');
  assert.deepEqual(log.mock.calls[0].arguments,['Feedback email not confirmed for #'+receipt+' (HTTP 403)']);
});
