import { BlobPreconditionFailedError, get, put } from '@vercel/blob';

export const countFile = day => `return-visits/${day}.json`;

async function readCounter(pathname) {
  const blob = await get(pathname, { access:'private', useCache:false });
  if (!blob) return null;
  const counts = await new Response(blob.stream).json();
  if (![counts.new, counts.returning].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('Invalid daily visit counts');
  }
  return {counts, etag:blob.blob.etag};
}

export async function readVisitCounts(day) {
  return (await readCounter(countFile(day)))?.counts ?? {new:0, returning:0};
}

export async function recordVisit(pathname, kind) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const counter = await readCounter(pathname);
    const counts = counter?.counts ?? {new:0, returning:0};
    counts[kind]++;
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
