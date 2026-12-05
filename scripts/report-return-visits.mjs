import { readVisitCounts } from '../lib/return-counts.mjs';

const day = process.argv[2] ?? new Date(Date.now() + 4 * 60 * 60 * 1000 - 86400000).toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Expected a date in YYYY-MM-DD format.');
console.log(JSON.stringify({day, timeZone:'Asia/Dubai', ...(await readVisitCounts(day))}));
