import {mock, test} from 'node:test';
import worker from '../workers/feedback-mail.mjs';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';

// Exercise the deployed handlers without any production credentials or network access.
const files = new Map();
const deliveries = [];
let storageOffline = false;
delete process.env.FEEDBACK_GOOGLE_FORM;
delete process.env.FEEDBACK_MAILER_URL;
delete process.env.FEEDBACK_MAILER_KEY;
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

const config = '1FAIpQLSe-test-form_only-123456:12345';
const endpoint = 'https://docs.google.com/forms/d/e/1FAIpQLSe-test-form_only-123456/formResponse';
const success = () => new Response('<div class="confirmation">DryRun receipt recorded.</div>');

function setupAlerts(t, send) {
  process.env.FEEDBACK_GOOGLE_FORM = config;
  t.after(() => { delete process.env.FEEDBACK_GOOGLE_FORM; });
  return {
    info:t.mock.method(console,'info',()=>{}),
    error:t.mock.method(console,'error',()=>{}),
    send:t.mock.method(globalThis,'fetch',send)
  };
}

test('only a new private save posts the topic and short receipt to the owner form',async t => {
  const {send,info,error} = setupAlerts(t,success);
  const submission = {...report,nonce:randomUUID(),role:'student',rating:3,includeCode:true,
    code:'OUTPUT "confidential"',message:'Do not email my message.',to:'other@example.org'};
  assert.equal((await post({...submission,category:'bad'})).status,400);
  const first = await post(submission);
  const data = await first.json();
  assert.equal(first.status,201);
  assert.deepEqual(Object.keys(data),['receipt']);
  assert.equal((await (await post(submission)).json()).receipt,data.receipt);
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),1);
  const [address,options] = send.mock.calls[0].arguments;
  assert.equal(address,endpoint);
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  const request = new Request(address,options);
  assert.match(request.headers.get('content-type'),/^application\/x-www-form-urlencoded/);
  assert.equal(request.headers.has('authorization'),false);
  assert.deepEqual([...(await request.formData())],[['entry.12345','Feature #'+data.receipt]]);
  assert.equal(first.headers.has('X-Feedback-Form'),false);
  assert.ok(!JSON.stringify(await (await read(ownerKey)).json()).includes(config.split(':')[0]));
  assert.deepEqual(info.mock.calls[0].arguments,['Feedback alert recorded for #'+data.receipt]);
  assert.equal(error.mock.callCount(),0);
});

test('all four topics produce valid receipt labels without forwarding free text',async t => {
  const {send} = setupAlerts(t,success);
  for (const [category,topic] of Object.entries({bug:'Bug',result:'Result',feature:'Feature',other:'Other'})) {
    const response = await post({...report,nonce:randomUUID(),category},{'x-real-ip':'192.0.2.4'});
    const {receipt} = await response.json();
    await Promise.all(deliveries);
    const request = new Request(...send.mock.calls.at(-1).arguments);
    assert.deepEqual([...(await request.formData())],[['entry.12345',topic+' #'+receipt]]);
  }
  assert.equal(send.mock.callCount(),4);
});

test('a form page containing the confirmation setting is not a successful notification',async t => {
  const {send,error,info} = setupAlerts(t,()=>new Response('<form action="/formResponse"></form><script>"DryRun receipt recorded."</script>'));
  const response = await post({...report,nonce:randomUUID(),category:'bug'});
  assert.equal(response.status,201);
  const {receipt} = await response.json();
  await Promise.all(deliveries);
  assert.ok([...files.keys()].some(key=>key.startsWith('feedback/v1/'+receipt)));
  assert.equal(send.mock.callCount(),1);
  assert.equal(info.mock.callCount(),0);
  assert.deepEqual(error.mock.calls[0].arguments,['Feedback alert not confirmed for #'+receipt+' (missing confirmation)']);
});

test('failed storage never notifies, and a stalled notification does not block the receipt',async t => {
  const mail = Promise.withResolvers();
  const {send,error} = setupAlerts(t,() => mail.promise);
  const submission = {...report,nonce:randomUUID(),category:'result'};
  storageOffline = true;
  try {
    assert.equal((await post(submission)).status,503);
    assert.equal(send.mock.callCount(),0);
  } finally { storageOffline = false; }
  const response = await post(submission);
  assert.equal(response.status,201);
  assert.equal(send.mock.callCount(),1);
  mail.reject(new DOMException('timed out', 'TimeoutError'));
  await Promise.all(deliveries);
  assert.equal(error.mock.callCount(),1);
  assert.match(error.mock.calls[0].arguments[0],/timeout/);
  assert.equal((await post(submission)).status,201);
  assert.equal(send.mock.callCount(),1);
});

test('a connection failure before sending retries the same receipt without writing twice',async t => {
  const size = files.size;
  const {send,info,error} = setupAlerts(t,success);
  send.mock.mockImplementationOnce(async () => { throw new Error('offline',{cause:{code:'EAI_AGAIN'}}); });
  const response = await post({...report,nonce:randomUUID(),category:'other'},{'x-real-ip':'192.0.2.1'});
  assert.equal(response.status,201);
  await Promise.all(deliveries);
  assert.equal(files.size,size+1);
  assert.equal(send.mock.callCount(),2);
  assert.equal(String(send.mock.calls[0].arguments[1].body),String(send.mock.calls[1].arguments[1].body));
  assert.equal(info.mock.callCount(),1);
  assert.equal(error.mock.callCount(),0);
});

test('refusals and uncertain deliveries are redacted and never retried',async t => {
  const {send,error} = setupAlerts(t,()=>{throw new Error('unexpected call');});
  for (const status of [403,503]) {
    send.mock.mockImplementationOnce(()=>new Response(config,{status}));
    const response = await post({...report,nonce:randomUUID()},{'x-real-ip':'192.0.2.2'});
    assert.equal(response.status,201);
    const {receipt} = await response.json();
    await Promise.all(deliveries);
    assert.deepEqual(error.mock.calls.at(-1).arguments,['Feedback alert not confirmed for #'+receipt+' (HTTP '+status+')']);
  }
  assert.equal(send.mock.callCount(),2);
});

test('invalid or absent form settings never send, redirect or prevent an inbox save',async t => {
  const {send} = setupAlerts(t,()=>{throw new Error('unwanted request');});
  for (const invalid of ['', 'https://example.org:12345',config+'/next',config+'&entry.1234=value']) {
    process.env.FEEDBACK_GOOGLE_FORM = invalid;
    const response = await post({...report,nonce:randomUUID()},{'x-real-ip':'192.0.2.3'});
    assert.equal(response.status,201);
    assert.deepEqual(Object.keys(await response.json()),['receipt']);
  }
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),0);
});

const mailUrl = 'https://dryrun-feedback-mail.example.workers.dev';
const mailKey = randomBytes(32).toString('base64url');
const owner = 'owner@example.com';
const direct = {emailCopy:true, nonce:randomUUID(), category:'bug', includeCode:true,
  message:'My output is <b>different</b> & I expected 12.\nSecond line.',
  code:'IF A < B THEN\n    OUTPUT "A & B"\nENDIF'};

function setupMailer(t, send) {
  process.env.FEEDBACK_MAILER_URL = mailUrl;
  process.env.FEEDBACK_MAILER_KEY = mailKey;
  t.after(() => { delete process.env.FEEDBACK_MAILER_URL; delete process.env.FEEDBACK_MAILER_KEY; });
  return setupAlerts(t,send);
}

function captureMail(t) {
  const sent = [];
  const recorder = setupMailer(t,(url,options) => worker.fetch(new Request(url,options),{
    MAILER_KEY:mailKey, OWNER_EMAIL:owner,
    EMAIL:{send:async m => { sent.push(m); return {messageId:'accepted'}; }}
  }));
  return {...recorder,sent};
}

test('a new save emails the exact message and opted-in code once to the fixed owner',async t => {
  const {send,info,error,sent} = captureMail(t);
  const submission = {...direct,to:'other@example.com',subject:'ignore',files:['hidden'],inputs:'secret'};
  const headers = {'x-real-ip':'192.0.2.10'};
  const first = await post(submission,headers);
  const {receipt} = await first.json();
  assert.equal(first.status,201);
  assert.equal((await (await post(submission,headers)).json()).receipt,receipt);
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),1);
  const [url,opts] = send.mock.calls[0].arguments;
  assert.equal(url,mailUrl);
  assert.equal(opts.redirect,'error');
  assert.equal(opts.headers.Authorization,'Bearer '+mailKey);
  assert.deepEqual(JSON.parse(opts.body),{receipt,category:'bug',message:direct.message,code:direct.code});
  assert.equal(sent.length,1);
  const mail = sent[0];
  assert.equal(mail.to,owner);
  assert.equal(mail.from.email,'feedback@notify.dryruncs.com');
  assert.equal(mail.subject,'[DryRun] Bug report #'+receipt);
  assert.ok(mail.text.includes(direct.message) && mail.text.includes(direct.code));
  assert.ok(mail.html.includes('&lt;b&gt;different&lt;/b&gt;') && !mail.html.includes('<b>different'));
  assert.ok(mail.html.includes('IF A &lt; B THEN\n    OUTPUT "A &amp; B"'));
  assert.ok(!JSON.stringify(mail).includes(mailKey));
  assert.deepEqual(info.mock.calls[0].arguments,['Feedback email accepted for #'+receipt]);
  assert.equal(error.mock.callCount(),0);
});

test('Progress includes the reviewed rating without unselected code or submitted headers',async t => {
  const {send,sent} = captureMail(t);
  const message = 'More examples, please.\r\nBcc: other@example.com';
  const response = await post({...direct,nonce:randomUUID(),message,role:'teacher',rating:4,includeCode:false},
    {'x-real-ip':'192.0.2.11'});
  const {receipt} = await response.json();
  await Promise.all(deliveries);
  assert.deepEqual(JSON.parse(send.mock.calls[0].arguments[1].body),{receipt,category:'bug',message,role:'teacher',rating:4});
  assert.equal(sent.length,1);
  assert.ok(sent[0].text.includes(message) && sent[0].text.includes('teacher') && sent[0].text.includes('4/5'));
  assert.ok(!sent[0].text.includes(direct.code) && !sent[0].html.includes('Attached code'));
  assert.equal(sent[0].bcc,undefined);
  assert.ok(!sent[0].subject.includes('Bcc'));
});

test('old clients never email contents, and the receipt fallback never receives the report',async t => {
  const {send,error} = setupMailer(t,url => url===mailUrl ? new Response(null,{status:502}) : success());
  const headers = {'x-real-ip':'192.0.2.12'};
  for (const emailCopy of [undefined,'true',true]) {
    const response = await post({...direct,nonce:randomUUID(),emailCopy},headers);
    assert.equal(response.status,201);
    const {receipt} = await response.json();
    await Promise.all(deliveries);
    const [url,opts] = send.mock.calls.at(-1).arguments;
    assert.equal(url,endpoint);
    assert.deepEqual([...(await new Request(url,opts).formData())],[['entry.12345','Bug #'+receipt]]);
    assert.equal(opts.headers,undefined);
  }
  assert.deepEqual(send.mock.calls.map(c=>c.arguments[0]),[endpoint,endpoint,mailUrl,endpoint]);
  assert.equal(error.mock.callCount(),1);
  assert.ok(!JSON.stringify(error.mock.calls[0].arguments).includes(direct.message));
});

test('no email for a failed save and no report forwarded to a misconfigured mailer',async t => {
  const {send} = setupMailer(t,success);
  const headers = {'x-real-ip':'192.0.2.13'};
  const submission = {...direct,nonce:randomUUID()};
  storageOffline = true;
  try { assert.equal((await post(submission,headers)).status,503); }
  finally { storageOffline = false; }
  assert.equal(send.mock.callCount(),0);
  process.env.FEEDBACK_MAILER_URL = mailUrl + '.example.org';
  assert.equal((await post(submission,headers)).status,201);
  await Promise.all(deliveries);
  assert.equal(send.mock.callCount(),1);
  assert.equal(send.mock.calls[0].arguments[0],endpoint);
});

test('the mail worker rejects unauthenticated requests and invalid report fields',async () => {
  let count = 0;
  const env = {MAILER_KEY:mailKey,OWNER_EMAIL:owner,EMAIL:{send:async () => { count++; }}};
  const req = (data,key=mailKey) => new Request(mailUrl,{method:'POST',
    headers:{Authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify(data)});
  const valid = {...direct,receipt:'a123456789'};
  assert.equal((await worker.fetch(req(valid,'wrong'),env)).status,401);
  assert.equal((await worker.fetch(req(valid,'undefined'),{...env,MAILER_KEY:undefined})).status,401);
  for (const change of [{category:'unknown'},{receipt:'x'},{message:''},{code:'a'.repeat(16001)},{role:'unknown',rating:3}]) {
    assert.equal((await worker.fetch(req({...valid,...change}),env)).status,400);
  }
  assert.equal(count,0);
});

test('the email preserves maximum-length code and treats markup as text',async t => {
  const {sent} = captureMail(t);
  const message = '示例 <a href="https://example.org">test</a>'.padEnd(2000,'&');
  const code = 'IF A <> B THEN\n    OUTPUT "</code></pre>"\nENDIF\n'.padEnd(15996,'&')+'LAST';
  const response = await post({...direct,nonce:randomUUID(),message,code},{'x-real-ip':'192.0.2.14'});
  assert.equal(response.status,201);
  await Promise.all(deliveries);
  assert.equal(sent.length,1);
  assert.ok(sent[0].text.includes(code) && sent[0].text.includes(message));
  assert.ok(!sent[0].html.includes('<a href="https://example.org">'));
  assert.ok(sent[0].html.includes('&lt;/code&gt;&lt;/pre&gt;'));
  assert.ok(sent[0].html.includes('LAST</code>'));
  assert.ok(Buffer.byteLength(sent[0].html)<100000);
});

test('a mail binding refusal keeps the saved report and sends only its receipt to Forms',async t => {
  const {send,error} = setupMailer(t,(url,opts) => url===endpoint ? success() :
    worker.fetch(new Request(url,opts),{MAILER_KEY:mailKey,OWNER_EMAIL:owner,
      EMAIL:{send:async () => {throw new Error(direct.message);}}}));
  const result = await post({...direct,nonce:randomUUID()},{'x-real-ip':'192.0.2.15'});
  assert.equal(result.status,201);
  const {receipt} = await result.json();
  await Promise.all(deliveries);
  assert.ok([...files.keys()].some(key=>key.startsWith('feedback/v1/'+receipt)));
  assert.equal(send.mock.callCount(),2);
  assert.deepEqual(error.mock.calls[0].arguments,['Feedback email not confirmed for #'+receipt+' (HTTP 502)']);
  const [url,opts] = send.mock.calls[1].arguments;
  assert.equal(url,endpoint);
  assert.deepEqual([...(await new Request(url,opts).formData())],[['entry.12345','Bug #'+receipt]]);
});
