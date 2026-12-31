import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missingTools } from '../../build';
import { powershell, run } from '../../processes';
import { installTools, plainPath } from '../../setup';

const windows = process.platform === 'win32' ? describe : describe.skip;

windows('installTools', () => {
  let folder: string;
  let storage: string;
  let zip: Buffer;
  let server: Server;
  let answer: RequestListener;
  let url: string;
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

  before(async () => {
    folder = mkdtempSync(join(tmpdir(), 'asm setup ș '));
    // A small zip with the same folders as the real one.
    const tools = join(folder, 'files', 'asm_tools');
    for (const [place, name] of [
      ['nasm', 'nasm.exe'],
      ['nasm', 'ALINK.EXE'],
      ['ollydbg', 'ollydbg.exe'],
      ['npp', 'notepad++.exe'],
    ]) {
      mkdirSync(join(tools, place), { recursive: true });
      writeFileSync(join(tools, place, name), name);
    }
    await run(
      powershell,
      [
        '-NoProfile',
        '-Command',
        'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:FROM, $env:TO)',
      ],
      folder,
      { env: { ...process.env, FROM: join(folder, 'files'), TO: join(folder, 'tools.zip') } },
    );
    zip = readFileSync(join(folder, 'tools.zip'));
    server = createServer((request, response) => answer(request, response));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tools.zip`;
  });

  after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  beforeEach(() => {
    storage = mkdtempSync(join(folder, 'storage '));
    answer = (_, response) => response.writeHead(200, { 'content-length': zip.length }).end(zip);
  });

  it('downloads and unzips the tools, and leaves nothing else behind', async () => {
    const parts: number[] = [];
    const onProgress = (part: number) => parts.push(part);
    const root = await installTools(storage, { url, hash: sha256(zip) }, { onProgress });
    assert.equal(root, join(storage, 'asm_tools'));
    assert.deepEqual(missingTools(root), []);
    assert.deepEqual(readdirSync(storage), ['asm_tools']);
    assert.deepEqual(readdirSync(root).sort(), ['nasm', 'ollydbg']);
    assert.equal(parts.at(-1), 1);
  });

  it('follows the site to another address', async () => {
    const send = answer;
    answer = (request, response) =>
      request.url === '/new.zip'
        ? send(request, response)
        : response.writeHead(302, { location: '/new.zip' }).end();
    const root = await installTools(storage, { url, hash: sha256(zip) });
    assert.deepEqual(missingTools(root), []);
  });

  it('does not use a file that is not the expected one', async () => {
    const other = { url, hash: sha256(Buffer.from('another file')) };
    await assert.rejects(installTools(storage, other), /not the expected file/);
    assert.deepEqual(readdirSync(storage), []);
  });

  it('says what went wrong when the site does not work', async () => {
    const tools = { url, hash: sha256(zip) };
    answer = (_, response) => response.writeHead(404).end('no');
    await assert.rejects(installTools(storage, tools), /127\.0\.0\.1 answered with 404/);
    // The connection breaks in the middle of the file.
    answer = (_, response) => {
      response.writeHead(200, { 'content-length': zip.length });
      response.write(zip.subarray(0, 100), () => response.destroy());
    };
    await assert.rejects(installTools(storage, tools), /the connection was lost/);
    const nobody = { url: 'http://127.0.0.1:1/tools.zip', hash: '' };
    await assert.rejects(installTools(storage, nobody), /no connection to 127\.0\.0\.1/i);
    // It goes around in circles.
    answer = (_, response) => response.writeHead(302, { location: '/again' }).end();
    await assert.rejects(installTools(storage, tools), /./);
    assert.deepEqual(readdirSync(storage), []);
  });

  it('stops when the user cancels', async () => {
    const cancel = new AbortController();
    answer = (_, response) => {
      response.writeHead(200, { 'content-length': zip.length });
      response.write(zip.subarray(0, 100), () => cancel.abort());
    };
    const tools = { url, hash: sha256(zip) };
    await assert.rejects(installTools(storage, tools, { signal: cancel.signal }));
    assert.deepEqual(readdirSync(storage), []);
  });

  it('also stops when the download is done but the rest is not', async () => {
    const cancel = new AbortController();
    const onProgress = (part: number) => {
      if (part === 1) {
        setTimeout(() => cancel.abort(), 20);
      }
    };
    const tools = { url, hash: sha256(zip) };
    await assert.rejects(installTools(storage, tools, { signal: cancel.signal, onProgress }));
    assert.deepEqual(readdirSync(storage), []);
  });

  it('replaces tools that are not complete, and keeps the ones that are', async () => {
    const root = join(storage, 'asm_tools');
    mkdirSync(join(root, 'nasm'), { recursive: true });
    writeFileSync(join(root, 'nasm', 'old.txt'), '');
    await installTools(storage, { url, hash: sha256(zip) });
    assert.equal(existsSync(join(root, 'nasm', 'old.txt')), false);
    answer = (_, response) => response.writeHead(500).end();
    assert.equal(await installTools(storage, { url, hash: '' }), root);
  });

  it('works in more than one window at the same time', async () => {
    const tools = { url, hash: sha256(zip) };
    const roots = await Promise.all([1, 2, 3, 4].map(() => installTools(storage, tools)));
    assert.equal(new Set(roots).size, 1);
    assert.deepEqual(missingTools(roots[0]), []);
    assert.deepEqual(readdirSync(storage), ['asm_tools']);
  });

  it('removes what an install left behind when VS Code was closed', async () => {
    const old = join(storage, 'download-1234abcd');
    const recent = join(storage, 'download-5678abcd');
    mkdirSync(join(old, 'files'), { recursive: true });
    mkdirSync(recent);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    utimesSync(old, yesterday, yesterday);
    await installTools(storage, { url, hash: sha256(zip) });
    // The recent one can belong to another window.
    assert.deepEqual(readdirSync(storage).sort(), ['asm_tools', 'download-5678abcd']);
  });

  describe('while a program from an old install is running', () => {
    let root: string;
    let program: ChildProcess;
    const start = async (cwd: string) => {
      root = join(storage, 'asm_tools');
      mkdirSync(join(root, 'nasm'), { recursive: true });
      const exe = join(root, 'nasm', 'nasm.exe');
      copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'PING.EXE'), exe);
      program = spawn(exe, ['-n', '60', '127.0.0.1'], { stdio: 'ignore', cwd: join(root, cwd) });
      await once(program, 'spawn');
    };
    afterEach(async () => {
      program.kill();
      await once(program, 'exit');
    });

    it('puts the new files in place', async () => {
      await start('../..');
      const before = Date.now();
      await installTools(storage, { url, hash: sha256(zip) });
      assert.deepEqual(missingTools(root), []);
      assert.ok(Date.now() - before < 10_000, 'it waited for the program');
    });

    it('waits when Windows does not allow that, until the user cancels', async () => {
      await start('nasm');
      const cancel = new AbortController();
      setTimeout(() => cancel.abort(), 4000);
      const before = Date.now();
      const tools = { url, hash: sha256(zip) };
      await assert.rejects(installTools(storage, tools, { signal: cancel.signal }));
      assert.ok(Date.now() - before >= 3900, 'it did not wait');
      assert.ok(Date.now() - before < 8000, 'it did not stop');
      assert.deepEqual(readdirSync(storage), ['asm_tools']);
      assert.ok(existsSync(join(root, 'nasm', 'nasm.exe')));
    });
  });

  it('says so when a file is missing after unzipping', async () => {
    rmSync(join(folder, 'files', 'asm_tools', 'nasm', 'ALINK.EXE'));
    const to = join(folder, 'part.zip');
    const script =
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:FROM, $env:TO)';
    await run(powershell, ['-NoProfile', '-Command', script], folder, {
      env: { ...process.env, FROM: join(folder, 'files'), TO: to },
    });
    const part = readFileSync(to);
    answer = (_, response) => response.writeHead(200).end(part);
    await assert.rejects(
      installTools(storage, { url, hash: sha256(part) }),
      /nasm\\ALINK\.EXE.*antivirus/,
    );
    assert.deepEqual(readdirSync(storage), []);
  });
});

windows('plainPath', () => {
  it('gives a path that NASM and OllyDbg can read', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'Ștefan ă '));
    try {
      writeFileSync(join(folder, 'here.txt'), 'yes');
      const plain = await plainPath(folder);
      assert.match(plain, /^[\x20-\x7e]+$/);
      assert.equal(readFileSync(join(plain, 'here.txt'), 'utf8'), 'yes');
      assert.equal(await plainPath('C:\\asm tools'), 'C:\\asm tools');
      // Some drives have no short names. This takes the one of the folder away.
      const fsutil = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'fsutil.exe');
      const bare = join(folder, 'Müller');
      mkdirSync(bare);
      await run(fsutil, ['file', 'setshortname', bare, ''], folder);
      assert.ok(existsSync(await plainPath(bare)), 'it gave a path that does not exist');
      // It cannot be made shorter, for example because it is not there.
      assert.equal(await plainPath('C:\\ș nowhere'), 'C:\\ș nowhere');
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
