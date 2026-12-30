import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { powershell, run } from '../../processes';
import { answerCrashes, shellScript } from '../../shell';

(process.platform === 'win32' ? describe : describe.skip)('the terminal', () => {
  /** What the terminal shows when programs with these exit codes ran in it. */
  async function show(explain: (code: number) => Promise<string>, codes: number[]) {
    const { pipe, close } = answerCrashes(explain);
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
    const { pipe, close } = answerCrashes(() => Promise.resolve('oops'));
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
    const { pipe, close } = answerCrashes(() => Promise.resolve(''));
    close();
    const script = `${shellScript(pipe)}\ncmd /c 'exit -1073741819'; prompt`;
    const { stdout } = await run(powershell, ['-NoProfile', '-Command', script], tmpdir());
    assert.match(stdout, /^The program crashed\.\r?\nPS /);
  });

  it('says so too when the explanation fails', async () => {
    const output = await show(() => Promise.reject(new Error('oops')), [0xc0000005 | 0]);
    assert.match(output, /The program crashed\./);
  });

  it('gets a script without double quotes, which can get lost on the way', () => {
    assert.ok(!shellScript('x').includes('"'));
  });
});
