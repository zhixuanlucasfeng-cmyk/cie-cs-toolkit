import { countFile, recordVisit } from '../lib/return-counts.mjs';

export async function POST(request) {
  const reply = status => new Response(null, {status, headers:{'Cache-Control':'no-store'}});
  const site = request.headers.get('sec-fetch-site');
  if (request.headers.get('origin') !== 'https://dryruncs.com' || (site && site !== 'same-origin')) {
    return reply(403);
  }
  if (request.headers.get('content-type') !== 'application/json') return reply(415);

  const body = await request.text();
  if (body.length > 64) return reply(413);
  let visit;
  try { visit = JSON.parse(body); } catch { return reply(400); }
  const today = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (visit?.day !== today) return reply(400);
  const fields = Object.keys(visit).length;
  const isVisit = ['new', 'returning'].includes(visit.kind) && fields === 2;
  const isAction = ['run', 'fix', 'solve'].includes(visit.kind) &&
    typeof visit.first === 'boolean' && fields === 3;
  if (!isVisit && !isAction) return reply(400);

  try {
    await recordVisit(countFile(today), visit.kind, visit.first);
    return reply(204);
  } catch (error) {
    console.error('Could not write daily visit counts:', error.name);
    return reply(503);
  }
}
