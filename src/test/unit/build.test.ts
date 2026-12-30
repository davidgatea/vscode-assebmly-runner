import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build, cleanToolsPath, missingTools, outputFiles } from '../../build';
import { run } from '../../processes';

describe('outputFiles', () => {
  it('replaces only the last extension, whatever its length', () => {
    const names = (source: string) =>
      Object.values(outputFiles(source)).map((file: string) => file.slice('C:\\a b\\'.length));
    assert.deepEqual(names('C:\\a b\\lab.1.asm'), ['lab.1.lst', 'lab.1.obj', 'lab.1.exe']);
    assert.deepEqual(names('C:\\a b\\X.NASM'), ['X.lst', 'X.obj', 'X.exe']);
  });
});

describe('cleanToolsPath', () => {
  it('accepts a path copied with quotes, spaces or a trailing backslash', () => {
    for (const typed of [
      'C:\\asm tools',
      ' "C:\\asm tools" ',
      'C:\\asm tools\\',
      'C:/asm tools/',
    ]) {
      assert.equal(cleanToolsPath(typed), 'C:\\asm tools');
    }
    assert.equal(cleanToolsPath('  '), '');
  });
});

describe('missingTools', () => {
  it('names the files that are not there', () => {
    const root = mkdtempSync(join(tmpdir(), 'asm-tools-'));
    try {
      mkdirSync(join(root, 'nasm'));
      writeFileSync(join(root, 'nasm', 'nasm.exe'), '');
      assert.deepEqual(missingTools(root), ['nasm\\ALINK.EXE', 'ollydbg\\ollydbg.exe']);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

const tools = process.env.ASM_TOOLS ?? '';
if (!tools && process.env.CI) {
  throw new Error('ASM_TOOLS is not set, so the tests with the real NASM and ALINK cannot run.');
}

const program = (body: string, head = '') => `bits 32
global start
extern exit, printf
import exit msvcrt.dll
import printf msvcrt.dll
${head}
segment data use32 class=data
  text db "Hello %d", 10, 0
segment code use32 class=code
start:
${body}
  push dword 7
  call [exit]
`;
const hello = program('  push dword 42\n  push dword text\n  call [printf]\n  add esp, 8');

(tools ? describe : describe.skip)('build, with the real NASM and ALINK', () => {
  let folder: string;

  const write = (name: string, text: string) => {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asm runner '));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  for (const name of [
    'main.asm',
    'UPPER.ASM',
    'lab.1.asm',
    'my program.asm',
    '-dash.asm',
    '@at.asm',
    'teme (ș, ț, ă) & 100% %OS%\\main.asm',
  ]) {
    it(`builds a program that runs: ${name}`, async () => {
      const source = write(name, hello);
      const result = await build(source, tools, { consoleWindow: true });
      assert.deepEqual(result.problems, []);
      assert.equal(result.ok, true);
      const { code, stdout } = await run(outputFiles(source).exe, [], folder);
      assert.equal(stdout, 'Hello 42\r\n');
      assert.equal(code, 7);
    });
  }

  it('finds include files next to the source and in the tools folder', async () => {
    write('mine.inc', '%define ANSWER 42\n');
    const source = write('main.asm', `%include "template.mac"\n%include "mine.inc"\n${hello}`);
    const result = await build(source, tools, { consoleWindow: true });
    assert.deepEqual(result.problems, []);
    assert.equal(result.ok, true);
  });

  it('reports every NASM error with its line', async () => {
    const source = write('main.asm', program('  mov eax,\n  mov ebx,'));
    const result = await build(source, tools, { consoleWindow: true });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.problems.map(({ file, line, severity }) => ({ file, line, severity })),
      [
        { file: source, line: 11, severity: 'error' },
        { file: source, line: 12, severity: 'error' },
      ],
    );
    assert.equal(existsSync(outputFiles(source).exe), false);
  });

  it('reports an error in an include file in that file', async () => {
    const include = write('parts\\deep.inc', 'nop\nmov al, ebx\n');
    const source = write('main.asm', program('%include "parts/deep.inc"'));
    const result = await build(source, tools, { consoleWindow: true });
    assert.equal(result.problems[0].file, include);
    assert.equal(result.problems[0].line, 2);
  });

  it('keeps warnings when the build works', async () => {
    const source = write('main.asm', program('  mov al, 300'));
    const result = await build(source, tools, { consoleWindow: true });
    assert.equal(result.ok, true);
    assert.ok(result.problems.length > 0);
    assert.ok(result.problems.every((problem) => problem.severity === 'warning'));
  });

  it('says why linking failed', async () => {
    const source = write(
      'main.asm',
      'bits 32\nextern exit\nsegment code\n_start:\n  call [exit]\n',
    );
    const result = await build(source, tools, { consoleWindow: true });
    assert.equal(result.ok, false);
    const text = result.problems.map((problem) => problem.message).join('\n');
    assert.match(text, /Unresolved external start/);
    assert.match(text, /import exit msvcrt\.dll/);
    assert.match(result.log, /ALINK\.EXE.*\n[^]*Unresolved external start/);
  });

  it('suggests a new name when NASM cannot open the file because of its letters', async () => {
    const source = write('șir.asm', hello);
    const result = await build(source, tools, { consoleWindow: true });
    assert.equal(result.ok, false);
    assert.match(result.problems[0].message, /rename/i);
  });

  it('builds the example from the README, which reads a number', async () => {
    const readme = readFileSync(join(__dirname, '../../../README.md'), 'utf8');
    const example = /```nasm\r?\n([^]*?)```/.exec(readme)?.[1] ?? '';
    const source = write('main.asm', example);
    const result = await build(source, tools, { consoleWindow: true });
    assert.deepEqual(result.problems, []);
    const { stdout } = spawnSync(outputFiles(source).exe, { input: '21\r\n', encoding: 'utf8' });
    assert.match(stdout, /Twice n is 42/);
  });

  it('says how to save a file that starts with a byte order mark', async () => {
    const include = write('part.asm', '\ufeff%define ANSWER 42\n');
    const source = write('main.asm', `%include "part.asm"\n${hello}`);
    const result = await build(source, tools, { consoleWindow: true });
    assert.equal(result.ok, false);
    assert.equal(result.problems[0].file, include);
    assert.match(result.problems[0].message, /UTF-8 without BOM/);
  });

  it('does not pass off another file as this one when NASM drops the diacritics', async () => {
    write('aa.asm', hello);
    const result = await build(write('ăa.asm', hello), tools, { consoleWindow: true });
    assert.equal(result.ok, existsSync(join(folder, 'ăa.exe')));
    if (!result.ok) {
      assert.match(result.problems[0].message, /rename/i);
    }
  });

  it('leaves no unexpected files behind', async () => {
    const source = write('lab.1.asm', hello);
    await build(source, tools, { consoleWindow: false });
    assert.deepEqual(readdirSync(folder).sort(), [
      'lab.1.asm',
      'lab.1.exe',
      'lab.1.lst',
      'lab.1.obj',
    ]);
  });
});
