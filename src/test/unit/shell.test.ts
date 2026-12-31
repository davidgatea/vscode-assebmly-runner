import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { powershell, run } from '../../processes';
import { listenToShell, shellScript } from '../../shell';

const unexpected = () => assert.fail('there is nothing to debug');

(process.platform === 'win32' ? describe : describe.skip)('the terminal', () => {
  /** What the terminal shows when programs with these exit codes ran in it. */
  async function show(explain: (code: number) => Promise<string>, codes: number[]) {
    const { pipe, close } = listenToShell(explain, unexpected);
    const programs = codes.map((code) => `cmd /c 'echo output& exit ${code}'; prompt`);
    const script = [shellScript(pipe), ...programs, 'prompt'].join('\n');
    try {
      return (await run(powershell, ['-NoProfile', '-Command', script], tmpdir())).stdout;
    } finally {
      close();
    }
  }

  it('explains a crash once, below the output of the program', async () => {
    const asked: number[] = [];
    const explain = (code: number) => {
      asked.push(code);
      return Promise.resolve('Division by zero, în main.asm:3.');
    };
    // The last prompt is like pressing Enter without a command.
    const output = await show(explain, [0, 3, 0xc0000094 | 0]);
    assert.deepEqual(asked, [0xc0000094]);
    // PowerShell can write the path of the folder in another way.
    const prompt = 'PS >';
    const rows = output.split(/\r?\n/).map((row) => row.trim().replace(/^PS .+>$/, prompt));
    assert.deepEqual(rows.slice(0, 5), ['output', prompt, 'output', prompt, 'output']);
    assert.match(rows[5], /^Division by zero, .n main\.asm:3\.$/);
    assert.equal(rows.filter((row) => row === prompt).length, 4);
  });

  it('keeps the exit code of the last program', async () => {
    const { pipe, close } = listenToShell(() => Promise.resolve('oops'), unexpected);
    const script = `${shellScript(pipe)}
cmd /c 'exit 5'; prompt; $LASTEXITCODE
cmd /c 'exit -1073741819'; prompt; $LASTEXITCODE; prompt`;
    try {
      const { stdout } = await run(powershell, ['-NoProfile', '-Command', script], tmpdir());
      const rows = stdout.split(/\r?\n/).filter((row) => row && !row.startsWith('PS '));
      assert.deepEqual(rows, ['5', 'oops', '-1073741819']);
    } finally {
      close();
    }
  });

  it('says nothing when the extension knows that it was not a crash', async () => {
    const output = await show(() => Promise.resolve(''), [0x80000000 | 0]);
    assert.doesNotMatch(output, /crashed/);
  });

  it('still says that the program crashed when nobody can explain it', async () => {
    const { pipe, close } = listenToShell(() => Promise.resolve(''), unexpected);
    close();
    const script = `${shellScript(pipe)}\ncmd /c 'exit -1073741819'; prompt`;
    const { stdout } = await run(powershell, ['-NoProfile', '-Command', script], tmpdir());
    assert.match(stdout, /^The program crashed\.\r?\nPS /);
  });

  it('says so too when the explanation fails', async () => {
    const output = await show(() => Promise.reject(new Error('oops')), [0xc0000005 | 0]);
    assert.match(output, /The program crashed\./);
  });

  it('starts a program for the debugger, says which one it is, and waits for it', async () => {
    const folder = mkdtempSync(join(tmpdir(), "asm [1] it's ș "));
    const lab = join(folder, 'lab [2]');
    mkdirSync(lab);
    copyFileSync(process.execPath, join(lab, 'main.exe'));
    let id = 0;
    const explained: number[] = [];
    const { pipe, close } = listenToShell(
      (code) => Promise.resolve(String(explained.push(code))),
      (pid) => {
        id = pid;
        return true;
      },
    );
    const env = {
      ...process.env,
      LAB: lab,
      NODE_OPTIONS: `--require "${join(__dirname, 'started.js').replaceAll('\\', '/')}"`,
    };
    const script = `${shellScript(pipe)}
Set-Location -LiteralPath $env:LAB; Debug-Program '.\\main.exe'; 'after'`;
    try {
      const args = ['-NoProfile', '-Command', script];
      const { stdout } = await run(powershell, args, tmpdir(), { env });
      const [hint, first, folderOfProgram, last] = stdout.split(/\r?\n/);
      assert.equal(hint, 'The program is open in OllyDbg. Type its input here.');
      assert.equal(first, `started ${id}`);
      assert.equal(folderOfProgram, 'in lab [2]');
      assert.equal(last, 'after');
      assert.deepEqual(explained, []);
    } finally {
      close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  /** What the terminal shows when it debugs a program that never ends, and is not wanted anymore. */
  async function refuse(before: string, path = '.\\System32\\cmd.exe') {
    let asked = 0;
    const { pipe, close } = listenToShell(
      () => Promise.resolve(''),
      (pid) => {
        // The 0 comes before the program starts.
        asked += pid ? 1 : 0;
        return pid === 0;
      },
    );
    if (before === 'close') {
      close();
    }
    const script = `
      Set-Location $env:SystemRoot
      ${before === 'close' ? '' : before}
      ${shellScript(pipe)}
      Debug-Program ${path}; 'after'`;
    try {
      const { stdout } = await run(powershell, ['-NoProfile', '-Command', script], tmpdir());
      return { asked, goesOn: /after\r?\n$/.test(stdout) };
    } finally {
      close();
    }
  }

  it('does not leave a program waiting when nobody debugs it', async () => {
    assert.deepEqual(await refuse(''), { asked: 1, goesOn: true });
    assert.deepEqual(await refuse('close'), { asked: 0, goesOn: true });
    // Stop deleted the program before the terminal came to it.
    assert.deepEqual(await refuse('', '.\\missing.exe'), { asked: 0, goesOn: true });
  });

  it('says that it is not busy before it starts the program', async () => {
    const ids: number[] = [];
    const { pipe, close } = listenToShell(
      () => Promise.resolve(''),
      (pid) => {
        ids.push(pid);
        return ids.length === 1;
      },
    );
    const script = `Set-Location $env:SystemRoot
      ${shellScript(pipe)}
      Debug-Program .\\System32\\cmd.exe; 'after'`;
    try {
      const { stdout } = await run(powershell, ['-NoProfile', '-Command', script], tmpdir());
      assert.match(stdout, /after\r?\n$/);
      assert.equal(ids.length, 2);
      assert.equal(ids[0], 0);
      assert.ok(ids[1] > 0);
    } finally {
      close();
    }
  });

  it('closes at once when it cannot start the program, so that nobody waits for it', async () => {
    const restricted = "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'";
    assert.deepEqual(await refuse(restricted), { asked: 0, goesOn: false });
    assert.deepEqual(await refuse('', '.\\win.ini'), { asked: 0, goesOn: false });
  });

  it('gets a script without double quotes, which can get lost on the way', () => {
    assert.ok(!shellScript('x').includes('"'));
  });
});
