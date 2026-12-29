import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const records = new Map();
class Conflict extends Error {}
let conflict = false;
mock.module('@vercel/blob', { namedExports:{
  BlobPreconditionFailedError:Conflict,
  get:async (path, options) => {
    assert.deepEqual(options,{access:'private',useCache:false});
    const value = records.get(path);
    return value && {stream:value,blob:{etag:'test-etag'}};
  },
  list:async () => { throw Error('Should not read feedback'); },
  put:async (path, body, options) => {
    assert.equal(options.access,'private');
    assert.match(path,/^return-visits\/\d{4}-\d\d-\d\d\.json$/);
    if (records.has(path)) assert.equal(options.ifMatch,'test-etag');
    if (conflict) {
      conflict = false;
      const concurrent = JSON.parse(records.get(path));
      concurrent.returning++;
      records.set(path, JSON.stringify(concurrent));
      throw new Conflict();
    }
    records.set(path, body);
  }
}});
const {POST} = await import('../api/return-visit.mjs');
const {GET} = await import('../api/feedback.mjs');
const {readVisitCounts,countFile} = await import('../lib/return-counts.mjs');
const origin = 'https://dryruncs.com';
const day = new Date(Date.now()+14400000).toISOString().slice(0,10);
const post = (data, headers={}) => POST(new Request(origin+'/api/return-visit',{
  method:'POST', headers:{origin,'content-type':'application/json',...headers},
  body:JSON.stringify({day,...data})
})).then(r=>r.status);

test('reject foreign traffic, unrecognised fields, dates and event kinds',async()=>{
  assert.equal(await post({kind:'run',first:true},{origin:'https://example.org'}),403);
  for(const body of [{kind:'new',code:'x'},{kind:'returning',first:true},{kind:'solve',first:42},
    {kind:'run'},{kind:'fix',first:false,answer:'x'},{kind:'run',day:'2021-05-01',first:true},
    {kind:'__proto__'},{kind:'attempt'},{kind:'run',first:false,who:'x'}]){
    assert.equal(await post(body),400);
  }
  assert.equal(records.size,0);
});

test('merge old counters, preserve concurrent increments and never save browser data',async()=>{
  records.set(countFile(day),JSON.stringify({new:2,returning:3}));
  conflict = true;
  assert.equal(await post({kind:'run',first:true}),204);
  assert.equal(await post({kind:'fix',first:false}),204);
  assert.equal(await post({kind:'solve',first:true}),204);
  assert.equal(await post({kind:'new'}),204);
  assert.equal(await post({kind:'returning'}),204);
  assert.deepEqual(await readVisitCounts(day),{new:3,returning:5,runs:2,fixes:1,solved:1,runBrowsers:1,practiceBrowsers:1});
  assert.equal(records.size,1);
});

test('only the inbox owner can read the last seven days of counts, including today',async()=>{
  const secret=randomBytes(32).toString('base64url');
  process.env.FEEDBACK_KEY_SHA256=createHash('sha256').update(secret).digest('hex');
  const read = token=>GET(new Request(origin+'/api/feedback?activity=week',{headers:{authorization:'Bearer '+token}}));
  assert.equal((await read('no')).status,401);
  const res=await read(secret);
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control'),/no-store/);
  const data=await res.json();
  assert.equal(data.days.length,7);
  assert.deepEqual(data.days[0],{day,...await readVisitCounts(day)});
  assert.equal(data.reports,undefined);
});

test('old visit reports do not imply learning was measured before launch',async()=>{
  records.set(countFile('2026-12-20'),JSON.stringify({new:3,returning:1}));
  assert.deepEqual(await readVisitCounts('2026-12-20'),{new:3,returning:1,runs:null,fixes:null,
    solved:null,runBrowsers:null,practiceBrowsers:null});
});
