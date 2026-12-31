import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { alink, findTools, missingTools, nasm, ollydbg } from './build';
import { powershell, run, whenFree } from './processes';

/** NASM, ALINK and OllyDbg in one file. The hash makes sure that it is the one that was tested. */
export const toolsZip = {
  url: 'https://www.cs.ubbcluj.ro/~vancea/asc/files/ASM_tools.zip',
  hash: '48d6b78ca5980e0395a0a5a3b3a46f64aa5a1637763c8d0fa327de7b3e691a38',
};

interface Options {
  signal?: AbortSignal;
  /** Called with a number from 0 to 1. */
  onProgress?: (part: number) => void;
}

/** Where `installTools` puts the tools. */
export function installedTools(storage: string): string {
  return join(storage, 'asm_tools');
}

/** Downloads the tools into a folder of the extension, and gives the place where they are. */
export async function installTools(
  storage: string,
  { url, hash } = toolsZip,
  options: Options = {},
): Promise<string> {
  const root = installedTools(storage);
  if (missingTools(root).length === 0) {
    return root;
  }
  await removeOldDownloads(storage);
  // Another window of VS Code can do the same at the same time.
  const work = join(storage, `download-${randomBytes(4).toString('hex')}`);
  await mkdir(work, { recursive: true });
  try {
    const zip = join(work, 'tools.zip');
    if ((await download(url, zip, options)) !== hash) {
      throw new Error('it is not the expected file, so it was not used');
    }
    const files = join(work, 'files');
    await unzip(zip, files, options.signal);
    const found = findTools(files) ?? join(files, 'asm_tools');
    const missing = missingTools(found);
    if (missing.length > 0) {
      throw new Error(`${missing.join(', ')} is missing. Check if your antivirus removed it`);
    }
    const ready = join(work, 'ready');
    await mkdir(ready);
    // A virus scanner can take a while with new programs.
    const patience = { wait: 30_000, signal: options.signal };
    // The zip has other programs too.
    for (const folder of new Set([nasm, alink, ollydbg].map(dirname))) {
      await whenFree(() => rename(join(found, folder), join(ready, folder)), patience);
    }
    await whenFree(async () => {
      if (missingTools(root).length === 0) {
        return;
      }
      if (existsSync(root)) {
        await rename(root, join(work, `old-${randomBytes(4).toString('hex')}`));
      }
      await rename(ready, root);
    }, patience);
    return root;
  } catch (error) {
    const isBusy = /^(EBUSY|EPERM|EACCES)$/.test((error as NodeJS.ErrnoException).code ?? '');
    throw isBusy
      ? new Error('another program uses the files. Close OllyDbg, or wait for your antivirus', {
          cause: error,
        })
      : error;
  } finally {
    // What stays is removed by a later install.
    await whenFree(() => rm(work, { recursive: true, force: true })).catch(() => undefined);
  }
}

/** Removes what is left of an install when VS Code was closed. It can still go on for an hour. */
async function removeOldDownloads(storage: string): Promise<void> {
  const names = await readdir(storage).catch(() => []);
  for (const name of names.filter((item) => item.startsWith('download-'))) {
    const folder = join(storage, name);
    try {
      if (Date.now() - (await stat(folder)).mtimeMs > 60 * 60 * 1000) {
        await rm(folder, { recursive: true, force: true });
      }
    } catch {
      // It is only a waste of space.
    }
  }
}

/** Downloads a file and gives its SHA-256 hash. */
async function download(url: string, file: string, options: Options): Promise<string> {
  const response = await request(url, options.signal);
  const total = Number(response.headers['content-length']);
  const hash = createHash('sha256');
  let done = 0;
  const count = async function* (chunks: AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      done += chunk.length;
      options.onProgress?.(total ? done / total : 0);
      yield chunk;
    }
  };
  try {
    await pipeline(response, count, createWriteStream(file));
  } catch (error) {
    const { code = '' } = error as NodeJS.ErrnoException;
    throw /^(ECONNRESET|ERR_STREAM_PREMATURE_CLOSE)$/.test(code)
      ? new Error('the connection was lost', { cause: error })
      : error;
  }
  return hash.digest('hex');
}

/** Asks for a file, also when the site sends the request to another address. */
async function request(
  url: string,
  signal?: AbortSignal,
  redirects = 5,
): Promise<http.IncomingMessage> {
  const { hostname, protocol } = new URL(url);
  // Through these modules, VS Code adds the proxy from its settings.
  const { get } = protocol === 'https:' ? https : http;
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const asked = get(url, { signal, timeout: 30_000 }, resolve);
    asked.on('timeout', () => asked.destroy(new Error('the site does not answer')));
    asked.on('error', (error: NodeJS.ErrnoException) => {
      const isOffline = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ETIMEDOUT)$/;
      reject(
        isOffline.test(error.code ?? '')
          ? new Error(`no connection to ${hostname}`, { cause: error })
          : error,
      );
    });
  });
  const { statusCode = 0, headers } = response;
  if (statusCode === 200) {
    return response;
  }
  response.resume();
  if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
    return request(new URL(headers.location, url).href, signal, redirects - 1);
  }
  throw new Error(`${hostname} answered with ${statusCode}`);
}

async function unzip(zip: string, folder: string, signal?: AbortSignal): Promise<void> {
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($env:ASM_RUNNER_ZIP, $env:ASM_RUNNER_FOLDER)`;
  const names = { ASM_RUNNER_ZIP: zip, ASM_RUNNER_FOLDER: folder };
  const { code, stderr } = await powershellWith(script, names, signal);
  if (code !== 0) {
    throw new Error(`it could not be unzipped: ${stderr.trim().split(/\r?\n/)[0]}`);
  }
}

const isPlain = /^[\x20-\x7e]+$/;

/**
 * NASM and OllyDbg cannot use a path with letters outside the Windows code page, such as ș. Windows
 * also has a short path for most folders, which only has plain letters. Some drives do not have them.
 */
export async function plainPath(path: string): Promise<string> {
  if (isPlain.test(path)) {
    return path;
  }
  const script =
    '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:ASM_RUNNER_FOLDER).ShortPath';
  const { stdout } = await powershellWith(script, { ASM_RUNNER_FOLDER: path });
  const plain = stdout.trim();
  return existsSync(plain) ? plain : path;
}

function powershellWith(script: string, names: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const args = ['-NoProfile', '-NonInteractive', '-Command', script];
  return run(powershell, args, dirname(powershell), { env: { ...process.env, ...names }, signal });
}
