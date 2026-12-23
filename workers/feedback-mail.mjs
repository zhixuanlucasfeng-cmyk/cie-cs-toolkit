import { timingSafeEqual } from 'node:crypto';

const topics = {bug:'Bug report', result:'Unexpected result', feature:'Feature request', other:'Other feedback'};
const escape = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response(null,{status:405});
    const key = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!key || !/^[A-Za-z0-9_-]{43}$/.test(env.MAILER_KEY) ||
        !timingSafeEqual(Buffer.from(key),Buffer.from(env.MAILER_KEY))) return new Response(null,{status:401});

    const {receipt,category,message,code,role,rating} = await request.json().catch(() => null) || {};
    if (typeof receipt !== 'string' || !/^[a-f0-9]{10}$/.test(receipt) ||
        typeof category !== 'string' || !Object.hasOwn(topics,category) ||
        typeof message !== 'string' || !message.trim() || message.length > 2000 ||
        (code !== undefined && (typeof code !== 'string' || !code.trim() || code.length > 16000)) ||
        (role !== undefined && (!['student','teacher','other'].includes(role) || ![1,2,3,4,5].includes(rating)))) {
      return new Response(null,{status:400});
    }

    const topic = topics[category];
    const detail = role ? ' · ' + role + ' · ' + rating + '/5' : '';
    const inbox = 'https://dryruncs.com/feedback-inbox';
    const text = topic + ' #' + receipt + detail + '\n\n' + message +
      (code ? '\n\nAttached code\n' + code : '') + '\n\nPrivate inbox: ' + inbox;
    const html = `<div style="max-width:650px;margin:auto;font:16px/1.55 Arial,sans-serif">
      <p style="font-size:13px;color:#596570">DryRunCS · #${receipt}${detail}</p>
      <h2 style="font-size:20px;margin:0 0 12px">${topic}</h2>
      <div style="overflow-wrap:anywhere;white-space:pre-wrap">${escape(message)}</div>
      ${code ? `<h3 style="font-size:14px;margin:24px 0 8px">Attached code</h3>
      <pre style="white-space:pre-wrap;overflow-wrap:anywhere;background:#161b22;color:#f1f5f9;padding:16px;border-radius:6px;font:14px/1.5 monospace"><code>${escape(code)}</code></pre>` : ''}
      <p style="margin-top:24px;font-size:13px"><a href="${inbox}">Open private inbox</a></p>
    </div>`;

    // Both sender and destination are independent of the submitted fields.
    try {
      const result = await env.EMAIL.send({
        from:{email:'feedback@notify.dryruncs.com',name:'DryRunCS'}, to:env.OWNER_EMAIL,
        subject:'[DryRun] ' + topic + ' #' + receipt, text, html
      });
      if (result?.messageId) return new Response(null,{status:204});
    } catch (error) {
      if (/^E_[A-Z_]+$/.test(error?.code)) console.error('DryRun email error',error.code);
    }
    return new Response(null,{status:502});
  }
};
