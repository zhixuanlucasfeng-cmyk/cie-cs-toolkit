import { BlobPreconditionFailedError, get, put } from '@vercel/blob';

export const countFile = day => `return-visits/${day}.json`;
const empty = {new:0, returning:0, runs:0, fixes:0, solved:0, runBrowsers:0, practiceBrowsers:0};

async function readCounter(pathname) {
  const blob = await get(pathname, { access:'private', useCache:false });
  if (!blob) return null;
  const raw = await new Response(blob.stream).json();
  if (!Number.isSafeInteger(raw?.new) || !Number.isSafeInteger(raw.returning)) {
    throw new Error('Invalid daily visit counts');
  }
  const counts = {...empty, ...raw};
  if (!Object.entries(counts).every(([k,n]) => Object.hasOwn(empty,k) && Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid daily visit counts');
  }
  return {counts, etag:blob.blob.etag};
}

export async function readVisitCounts(day) {
  const counts = (await readCounter(countFile(day)))?.counts ?? {...empty};
  // The earlier daily files only measured visits. A historical zero would imply observation.
  if (day < '2026-12-29') {
    return {new:counts.new, returning:counts.returning, runs:null, fixes:null, solved:null,
      runBrowsers:null, practiceBrowsers:null};
  }
  return counts;
}

export async function recordVisit(pathname, kind, first) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const counter = await readCounter(pathname);
    const counts = counter?.counts ?? {...empty};
    if (kind === 'run' || kind === 'fix') {
      counts.runs++;
      if (kind === 'fix') counts.fixes++;
      if (first) counts.runBrowsers++;
    } else if (kind === 'solve') {
      counts.solved++;
      if (first) counts.practiceBrowsers++;
    } else if (kind === 'new' || kind === 'returning') counts[kind]++;
    else throw new Error('Unknown counter');
    try {
      // If another invocation writes first, read the new totals before retrying.
      await put(pathname, JSON.stringify(counts), {
        access:'private',
        contentType:'application/json',
        ...(counter && {ifMatch:counter.etag})
      });
      return;
    } catch (error) {
      const conflict = error instanceof BlobPreconditionFailedError ||
        (!counter && /already exists/i.test(error.message));
      if (!conflict || attempt === 4) throw error;
    }
  }
}
