import { createHash, timingSafeEqual } from 'node:crypto';
import { get, list, put } from '@vercel/blob';
import { waitUntil } from '@vercel/functions';

const prefix = 'feedback/v1/';
const hash = text => createHash('sha256').update(text).digest('hex');
const reply = (status, data = {}) => Response.json(data, {status, headers:{
  'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex', 'X-Content-Type-Options':'nosniff'
}});

// Google Forms emails its owner. Never send it the report or the student's request headers.
async function notifyReceipt(form, category, receipt) {
  const [, formId, field] = form;
  const url = 'https://docs.google.com/forms/d/e/' + formId + '/formResponse';
  const topic = {bug:'Bug', result:'Result', feature:'Feature', other:'Other'}[category];
  const body = new URLSearchParams({['entry.' + field]:topic + ' #' + receipt});
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method:'POST', body, redirect:'error', signal:AbortSignal.timeout(15000)
      });
      failure = 'HTTP ' + response.status;
      if (response.ok) {
        // A rejected response can return the form itself with HTTP 200.
        const html = await response.text();
        if (html.includes('>DryRun receipt recorded.<') && !/<form\b/i.test(html)) {
          console.info('Feedback alert recorded for #' + receipt);
          return;
        }
        failure = 'missing confirmation';
      }
      break;
    } catch (error) {
      // No idempotency key at Forms. Retry only when no request could have arrived.
      const beforeSend = ['UND_ERR_CONNECT_TIMEOUT','ECONNREFUSED','EAI_AGAIN'].includes(error.cause?.code);
      failure = beforeSend ? 'connect' : error.name === 'TimeoutError' ? 'timeout' : 'network';
      if (!beforeSend || attempt) break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  console.error('Feedback alert not confirmed for #' + receipt + ' (' + failure + ')');
}

// Only clients that displayed the email notice may forward a new report.
async function emailReport(report, receipt, form) {
  const url = process.env.FEEDBACK_MAILER_URL?.trim();
  const key = process.env.FEEDBACK_MAILER_KEY?.trim();
  let failure = 'configuration';
  if (/^https:\/\/dryrun-feedback-mail\.[a-z0-9-]+\.workers\.dev$/.test(url) && /^[A-Za-z0-9_-]{43}$/.test(key)) {
    try {
      const result = await fetch(url,{
        method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({receipt,...report})
      });
      if (result.status === 204) {
        console.info('Feedback email accepted for #' + receipt);
        return;
      }
      failure = 'HTTP ' + result.status;
    } catch { failure = 'network'; }
  }
  console.error('Feedback email not confirmed for #' + receipt + ' (' + failure + ')');
  if (form) await notifyReceipt(form, report.category, receipt);
}

// A short burst guard per warm instance. Neither addresses nor counters go into Blob.
const bursts = new Map();
let minute;
function tooMany(request) {
  const now = Math.floor(Date.now() / 60000);
  if (minute !== now) { minute = now; bursts.clear(); }
  const key = hash(request.headers.get('x-real-ip') || 'local');
  const count = bursts.get(key) || 0;
  if (count >= 20 || (!count && bursts.size >= 1000)) return true;
  bursts.set(key, count + 1);
  return false;
}

export async function POST(request) {
  const site = request.headers.get('sec-fetch-site');
  if (request.headers.get('origin') !== 'https://dryruncs.com' || (site && site !== 'same-origin')) return reply(403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(415);
  if (Number(request.headers.get('content-length')) > 80000) return reply(413);
  let data;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > 80000) return reply(413);
    data = JSON.parse(body);
  } catch { return reply(400); }
  if (typeof data?.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(data.nonce) ||
      !['bug','result','feature','other'].includes(data.category) ||
      typeof data.message !== 'string' || !data.message.trim() || data.message.length > 2000 ||
      typeof data.includeCode !== 'boolean') return reply(400);
  const report = {category:data.category, message:data.message.trim()};
  if (data.includeCode) {
    if (typeof data.code !== 'string' || !data.code.trim() || data.code.length > 16000) return reply(400);
    report.code = data.code;
  }
  if (data.role !== undefined) {
    if (!['student','teacher','other'].includes(data.role) || ![1,2,3,4,5].includes(data.rating)) return reply(400);
    report.role = data.role;
    report.rating = data.rating;
  }
  if (tooMany(request)) return reply(429);

  // Only the first successful create can trigger a notification.
  const json = JSON.stringify(report);
  const id = hash(data.nonce + json);
  const receipt = id.slice(0, 10);
  const path = prefix + id + '.json';
  try {
    await put(path, json, {
      access:'private', contentType:'application/json', allowOverwrite:false, addRandomSuffix:false
    });
  } catch {
    // A client may be retrying after losing its receipt. Verify the original write.
    const existing = await get(path, {access:'private', useCache:false}).catch(() => null);
    if (existing?.stream && await new Response(existing.stream).text().catch(() => null) === json) {
      return reply(201, {receipt});
    }
    return reply(503);
  }
  const form = /^([A-Za-z0-9_-]{20,180}):([0-9]{1,14})$/.exec(process.env.FEEDBACK_GOOGLE_FORM?.trim() || '');
  if (data.emailCopy === true) waitUntil(emailReport(report, receipt, form));
  else if (form) waitUntil(notifyReceipt(form, report.category, receipt));
  return reply(201, {receipt});
}

export async function GET(request) {
  const expected = process.env.FEEDBACK_KEY_SHA256;
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token || !/^[a-f0-9]{64}$/.test(expected) ||
      !timingSafeEqual(Buffer.from(hash(token), 'hex'), Buffer.from(expected, 'hex'))) return reply(401);
  const params = new URL(request.url).searchParams;
  const after = params.get('after');
  try {
    if (params.get('activity') === 'week') {
      const {readVisitCounts} = await import('../lib/return-counts.mjs');
      const now = Date.now() + 4 * 60 * 60 * 1000;
      const days = await Promise.all(Array.from({length:7}, async (_,i) => {
        const day = new Date(now - i * 86400000).toISOString().slice(0,10);
        return {day, ...await readVisitCounts(day)};
      }));
      return reply(200, {days});
    }
    // Sort by the storage timestamp, never by a date supplied by a browser.
    const files = [];
    let batch;
    do {
      batch = await list({prefix, cursor:batch?.cursor});
      files.push(...batch.blobs);
    } while (batch.hasMore && batch.cursor);
    files.sort((a,b) => b.uploadedAt - a.uploadedAt || a.pathname.localeCompare(b.pathname));
    const start = after ? files.findIndex(f => f.pathname === prefix + after + '.json') + 1 : 0;
    if (after && !start) return reply(400);
    const page = files.slice(start, start + 12);
    const reports = await Promise.all(page.map(async file => {
      const blob = await get(file.pathname, {access:'private', useCache:false});
      const report = await new Response(blob.stream).json();
      const id = file.pathname.slice(prefix.length, -5);
      return {...report, receipt:id.slice(0, 10), date:file.uploadedAt};
    }));
    const next = start + page.length < files.length ? page.at(-1).pathname.slice(prefix.length, -5) : null;
    return reply(200, {total:files.length, reports, next});
  } catch {
    return reply(503);
  }
}
