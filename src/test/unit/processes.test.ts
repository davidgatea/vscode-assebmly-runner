import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { powershell, run, stopProgram, stopTree, whenFree } from '../../processes';

const ping = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'PING.EXE');

describe('run', () => {
  it('returns the output and exit code, also when the program fails', async () => {
    const script = 'console.log("out"); console.error("err"); process.exit(3)';
    const result = await run(process.execPath, ['-e', script], tmpdir());
    assert.equal(result.code, 3);
    assert.equal(result.stdout.trim(), 'out');
    assert.equal(result.stderr.trim(), 'err');
  });

  it('passes special characters through unchanged', async () => {
    const args = ['a b', 'c&d', '%PATH%', "it's", 'x"y', 'end\\'];
    const script = 'console.log(JSON.stringify(process.argv.slice(1)))';
    const result = await run(process.execPath, ['-e', script, ...args], tmpdir());
    assert.deepEqual(JSON.parse(result.stdout), args);
  });

  it('rejects when the program does not exist', async () => {
    await assert.rejects(run(join(tmpdir(), 'no-such-program.exe'), [], tmpdir()), /ENOENT/);
  });
});

describe('whenFree', () => {
  const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));

  it('tries again while another program holds the file', async () => {
    // Windows has more than one error for it.
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      let tries = 0;
      const result = await whenFree(() => (++tries < 4 ? fail(code) : Promise.resolve('done')));
      assert.equal(result, 'done');
      assert.equal(tries, 4);
    }
  });

  it('gives up at once when waiting does not help, and else after a while', async () => {
    let tries = 0;
    await assert.rejects(
      whenFree(() => (tries++, fail('ENOENT'))),
      /ENOENT/,
    );
    assert.equal(tries, 1);
    await assert.rejects(
      whenFree(() => fail('EBUSY')),
      /EBUSY/,
    );
  });

  it('can wait longer, and stops waiting when it is cancelled', async () => {
    const start = Date.now();
    const later = () => (Date.now() - start < 1500 ? fail('EPERM') : Promise.resolve('done'));
    assert.equal(await whenFree(later, { wait: 5000 }), 'done');
    const signal = AbortSignal.timeout(200);
    await assert.rejects(
      whenFree(() => fail('EPERM'), { wait: 5000, signal }),
      { name: 'TimeoutError' },
    );
  });
});

(process.platform === 'win32' ? describe : describe.skip)('stopping programs', () => {
  let folder: string;
  let started: ChildProcess[];

  /** Starts a program that keeps running, as `<folder>/<name>/program.exe`. */
  async function start(name: string): Promise<{ exe: string; child: ChildProcess }> {
    const exe = join(folder, name, 'program.exe');
    mkdirSync(join(folder, name));
    copyFileSync(ping, exe);
    const child = spawn(exe, ['-n', '60', '127.0.0.1'], { stdio: 'ignore' });
    started.push(child);
    await once(child, 'spawn');
    return { exe, child };
  }

  beforeEach(() => {
    started = [];
    folder = mkdtempSync(join(tmpdir(), "asm runner's ș & test "));
  });

  afterEach(async () => {
    for (const child of started) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, 'exit');
      }
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  it('stops only the program at that path, not others with the same name', async () => {
    const mine = await start('mine');
    const other = await start('other');
    await stopProgram(mine.exe);
    rmSync(mine.exe);
    assert.equal(other.child.exitCode, null);
  });

  it('stops the program when its folder has another path too', async () => {
    const { exe } = await start('mine');
    symlinkSync(join(folder, 'mine'), join(folder, 'link'), 'junction');
    await stopProgram(join(folder, 'link', 'program.exe'));
    rmSync(exe);
  });

  it('closes an OllyDbg that has the program open, because it would keep the file locked', async () => {
    const exe = join(folder, 'program.exe');
    const debuggerExe = join(folder, 'ollydbg.exe');
    copyFileSync(ping, exe);
    copyFileSync(process.execPath, debuggerExe);
    const script = `require('child_process').spawn(process.argv[1], ['-n', '60', '127.0.0.1']).once('spawn', () => console.log('ready')); setInterval(() => {}, 1000)`;
    const child = spawn(debuggerExe, ['-e', script, exe]);
    started.push(child);
    await once(child.stdout, 'data');
    const exited = once(child, 'exit');
    await stopProgram(exe);
    await exited;
    rmSync(exe);
  });

  it('closes an OllyDbg that was opened for a program that runs in the terminal', async () => {
    const { exe, child } = await start('mine');
    const other = await start('other');
    const debuggerExe = join(folder, 'ollydbg.exe');
    copyFileSync(process.execPath, debuggerExe);
    const debug = (pid?: number) => {
      const args = ['-e', 'setInterval(() => {}, 1000)', '--', '-p', String(pid)];
      const process = spawn(debuggerExe, args, { stdio: 'ignore' });
      started.push(process);
      return process;
    };
    const mine = debug(child.pid);
    const others = debug(other.child.pid);
    await Promise.all([once(mine, 'spawn'), once(others, 'spawn')]);
    const exited = once(mine, 'exit');
    await stopProgram(exe);
    await exited;
    rmSync(exe);
    assert.equal(others.exitCode, null);
    assert.equal(other.child.exitCode, null);
  });

  it('stops a program that starts while it looks for it', async () => {
    const exe = join(folder, 'late', 'program.exe');
    mkdirSync(join(folder, 'late'));
    copyFileSync(ping, exe);
    // Like an antivirus program that looks at the file first: it is locked before the program runs.
    const script = `
      $file = [IO.File]::Open($env:LATE, 'Open', 'Read', 'Read')
      'locked'
      Start-Sleep 2
      $start = New-Object Diagnostics.ProcessStartInfo $env:LATE, '-n 60 127.0.0.1'
      $start.UseShellExecute = $false
      $program = [Diagnostics.Process]::Start($start)
      $file.Close()
      $program.WaitForExit()
      'exit code ' + $program.ExitCode`;
    const env = { ...process.env, LATE: exe };
    const starter = spawn(powershell, ['-NoProfile', '-Command', script], { env });
    started.push(starter);
    const closed = once(starter, 'close');
    let output = '';
    starter.stdout.on('data', (data) => (output += String(data)));
    await once(starter.stdout, 'data');
    await stopProgram(exe);
    rmSync(exe);
    await closed;
    assert.match(output, /exit code -1/);
  });

  it('does not wait long for a file that nobody can write', async () => {
    const exe = join(folder, 'read-only.exe');
    copyFileSync(ping, exe);
    chmodSync(exe, 0o444);
    const start = Date.now();
    await stopProgram(exe);
    const time = Date.now() - start;
    chmodSync(exe, 0o666);
    assert.ok(time < 4000, `it waited ${time} ms`);
  });

  it('does nothing when the program is not running or does not exist', async () => {
    await stopProgram(join(folder, 'missing.exe'));
  });

  it('stops a process by id', async () => {
    const { child, exe } = await start('tree');
    assert.ok(child.pid);
    await stopTree(child.pid);
    rmSync(exe, { maxRetries: 5 });
  });
});
