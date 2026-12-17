// Downloads OpenCelliD country exports, one file per mobile country code (MCC), for the
// daily data job in .github/workflows/deploy-pages.yml.
//
// Usage: OPENCELLID_KEY=<token> node scripts/download-ocid.mjs <dir> <mcc> [<mcc> ...]
//
// Each file is saved as <dir>/<mcc>.csv.gz with a <mcc>.json note of when it was
// downloaded. A file that fails keeps its previous copy, so the site can still be built
// from yesterday's data. OpenCelliD allows each file to be downloaded twice a day.
//
// Exit codes: 0 when at least one file downloaded, 1 when none did or the token was
// refused. In GitHub Actions the step outputs `downloaded` (true/false) and `error`.
import { appendFileSync, closeSync, createReadStream, createWriteStream, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DOWNLOAD_URL = 'https://opencellid.org/ocid/downloads';
const TIMEOUT_MS = 20 * 60 * 1000;
const RETRY_DELAY_MS = 30_000;

export class DownloadError extends Error {
  /** @param {string} message @param {{ fatal?: boolean, retry?: boolean }} [opts] */
  constructor(message, opts = {}) {
    super(message);
    this.fatal = !!opts.fatal;
    this.retry = !!opts.retry;
  }
}

/** Keeps a message from OpenCelliD safe to print in logs and annotations. */
export function cleanMessage(s) {
  return String(s ?? '')
    .replace(/[^A-Za-z0-9 _.,:()/-]/g, ' ')
    .replace(/:{2,}/g, ':')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** Counts the lines of a gzip file, which also proves it is complete. */
async function countGzipLines(path) {
  let lines = 0;
  for await (const chunk of createReadStream(path).pipe(createGunzip())) {
    for (let i = 0; i < chunk.length; i++) if (chunk[i] === 10) lines++;
  }
  return lines;
}

function isGzipFile(path) {
  const head = Buffer.alloc(2);
  const fd = openSync(path, 'r');
  try {
    return readSync(fd, head, 0, 2, 0) === 2 && head[0] === 0x1f && head[1] === 0x8b;
  } finally {
    closeSync(fd);
  }
}

/** Downloads one MCC file into `dir`. Returns { file, bytes, rows }. */
export async function downloadOne({ token, mcc, dir, fetchImpl = fetch, now = () => new Date() }) {
  const file = `${mcc}.csv.gz`;
  const url = `${DOWNLOAD_URL}?token=${encodeURIComponent(token)}&type=mcc&file=${encodeURIComponent(file)}`;
  const tmp = join(dir, `.${file}.part`);
  let res;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new DownloadError(`could not reach opencellid.org (${cleanMessage(e?.cause?.code ?? e?.name ?? e?.message)})`, { retry: true });
  }
  if (!res.ok) throw new DownloadError(`HTTP ${res.status}`, { retry: res.status >= 500 || res.status === 429 });
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new DownloadError(`download interrupted (${cleanMessage(e?.code ?? e?.message)})`, { retry: true });
  }
  if (!isGzipFile(tmp)) {
    // Errors come back as a small JSON document, e.g. {"status":"error","message":"INVALID_TOKEN"}.
    const text = readFileSync(tmp, 'utf8').slice(0, 2000);
    rmSync(tmp, { force: true });
    let message = text;
    try {
      const body = JSON.parse(text);
      message = body.message ?? body.error ?? text;
    } catch {
      /* not JSON: show the start of it */
    }
    message = cleanMessage(message) || 'empty response';
    throw new DownloadError(`OpenCelliD answered "${message}"`, { fatal: /TOKEN|KEY|AUTH/i.test(message) });
  }
  let rows;
  try {
    rows = await countGzipLines(tmp);
  } catch {
    rmSync(tmp, { force: true });
    throw new DownloadError('the file was cut short', { retry: true });
  }
  const bytes = statSync(tmp).size;
  renameSync(tmp, join(dir, file));
  writeFileSync(join(dir, `${mcc}.json`), JSON.stringify({ downloaded: now().toISOString(), bytes, rows }));
  return { file, bytes, rows };
}

/**
 * Downloads every MCC file, retrying a failed transfer once. Stops at the first refused
 * token. Returns one result per MCC: { mcc, ok, file?, bytes?, rows?, error? }.
 */
export async function downloadAll({ token, mccs, dir, fetchImpl = fetch, log = () => {}, retryDelayMs = RETRY_DELAY_MS }) {
  if (!token) throw new DownloadError('No OpenCelliD token: set the OPENCELLID_KEY secret.', { fatal: true });
  mkdirSync(dir, { recursive: true });
  const results = [];
  for (const mcc of mccs) {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await downloadOne({ token, mcc, dir, fetchImpl });
        log(`${r.file}: ${(r.bytes / 1e6).toFixed(1)} MB, ${r.rows.toLocaleString('en-US')} lines`);
        results.push({ mcc, ok: true, ...r });
        break;
      } catch (e) {
        if (!(e instanceof DownloadError)) throw e;
        if (e.fatal) {
          log(`${mcc}.csv.gz: ${e.message}`);
          results.push({ mcc, ok: false, error: e.message, fatal: true });
          return results;
        }
        if (e.retry && attempt === 1) {
          log(`${mcc}.csv.gz: ${e.message}; trying once more`);
          await new Promise((r) => setTimeout(r, retryDelayMs));
          continue;
        }
        log(`${mcc}.csv.gz: ${e.message}; keeping the previous copy if there is one`);
        results.push({ mcc, ok: false, error: e.message });
        break;
      }
    }
  }
  return results;
}

// ---- command line -----------------------------------------------------------------------

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, ...mccArgs] = process.argv.slice(2);
  const mccs = mccArgs.flatMap((a) => a.split(/[\s,]+/)).filter((m) => /^\d{3}$/.test(m));
  if (!dir || !mccs.length) {
    console.error('Usage: OPENCELLID_KEY=<token> node scripts/download-ocid.mjs <dir> <mcc> [<mcc> ...]');
    process.exit(2);
  }
  const output = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
  let results;
  try {
    results = await downloadAll({ token: process.env.OPENCELLID_KEY ?? '', mccs, dir, log: (s) => console.log(s) });
  } catch (e) {
    results = [{ ok: false, error: cleanMessage(e.message), fatal: true }];
  }
  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  output('downloaded', ok.length ? 'true' : 'false');
  const fatal = failed.find((r) => r.fatal);
  const error = fatal
    ? fatal.error
    : failed.length
      ? `${failed.map((r) => `${r.mcc}.csv.gz`).join(', ')} not downloaded: ${failed[0].error}`
      : '';
  output('error', cleanMessage(error));
  for (const r of failed) console.log(`::warning::${cleanMessage(`${r.mcc ? `${r.mcc}.csv.gz: ` : ''}${r.error}`)}`);
  process.exit(fatal || !ok.length ? 1 : 0);
}
