import { createHash, timingSafeEqual } from 'node:crypto';
import { get, list, put } from '@vercel/blob';
import { waitUntil } from '@vercel/functions';

const prefix = 'feedback/v1/';
const hash = text => createHash('sha256').update(text).digest('hex');
const reply = (status, data = {}) => Response.json(data, {status, headers:{
  'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex', 'X-Content-Type-Options':'nosniff'
}});

// Send only fixed labels, the inbox link and the receipt to the mail service.
async function notifyOwner(email, category, id) {
  const receipt = id.slice(0, 10);
  const labels = {bug:'Something broke', result:'Unexpected result', feature:'Feature request', other:'Other feedback'};
  const topic = labels[category];
  const subject = '[DryRun] ' + topic + ' #' + receipt;
  const inbox = 'https://dryruncs.com/feedback-inbox';
  // Pick one provider per report. Never fail over after a possible delivery.
  const resend = process.env.RESEND_API_KEY?.trim();
  const url = resend ? 'https://api.resend.com/emails' : 'https://formsend.co/functions/handleSubmission';
  const headers = {Accept:'application/json', 'Content-Type':'application/json',
    'User-Agent':'DryRunCS/1.0 feedback notifier (https://dryruncs.com)'};
  if (resend) {
    headers.Authorization = 'Bearer ' + resend;
    headers['Idempotency-Key'] = 'dryrun-feedback/' + hash('mail:' + id);
  }
  const body = JSON.stringify(resend ? {
    from:'DryRun <onboarding@resend.dev>', to:[email], subject,
    text:topic + ' · Receipt #' + receipt + '\n\nOpen the private inbox to read the report.\n' + inbox
  } : {
    _email:email, _subject:subject, Category:topic, Receipt:'#' + receipt, Inbox:inbox
  });
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method:'POST', headers, body, redirect:'error', signal:AbortSignal.timeout(15000)
      });
      failure = 'HTTP ' + response.status;
      if (response.ok) {
        const result = await response.json().catch(() => null);
        if (resend ? result?.id : result?.success === true && !result.is_spam && result.email?.queued > 0) {
          console.info('Feedback email ' + (resend ? 'accepted' : 'queued') + ' for #' + receipt);
          return;
        }
        failure = result ? 'not queued' : 'invalid response';
      }
      if (response.status !== 429 && response.status < 500) break;
    } catch (error) {
      // Only Resend can deduplicate a retry after an ambiguous timeout.
      const beforeSend = ['UND_ERR_CONNECT_TIMEOUT','ECONNREFUSED','EAI_AGAIN'].includes(error.cause?.code);
      failure = beforeSend ? 'connect' : error.name === 'TimeoutError' ? 'timeout' : 'network';
      if (!beforeSend && !resend) break;
    }
    if (!attempt) await new Promise(resolve => setTimeout(resolve, 1500));
  }
  console.error('Feedback email not confirmed for #' + receipt + ' (' + failure + ')');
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
  const email = process.env.FEEDBACK_NOTIFY_EMAIL?.trim();
  if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(email)) waitUntil(notifyOwner(email, report.category, id));
  return reply(201, {receipt});
}

export async function GET(request) {
  const expected = process.env.FEEDBACK_KEY_SHA256;
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token || !/^[a-f0-9]{64}$/.test(expected) ||
      !timingSafeEqual(Buffer.from(hash(token), 'hex'), Buffer.from(expected, 'hex'))) return reply(401);
  const after = new URL(request.url).searchParams.get('after');
  try {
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
