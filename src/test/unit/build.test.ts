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
import { build, cleanToolsPath, findTools, missingTools, ollydbg, outputFiles } from '../../build';
import { canAttach } from '../../attach';
import { explainCrash, isCrash } from '../../crashes';
import { insertions } from '../../fixes';
import { openOllyDbg, powershell, readCrash, run, stopProgram, stopTree } from '../../processes';
import { example } from '../../template';
import { press, startAlone, waitUntilAt } from '../debugging';

describe('outputFiles', () => {
  it('replaces only the last extension, whatever its length', () => {
    const names = (source: string) =>
      Object.values(outputFiles(source)).map((file: string) => file.slice('C:\\a b\\'.length));
    assert.deepEqual(names('C:\\a b\\lab.1.asm'), [
      'lab.1.lst',
      'lab.1.obj',
      'lab.1.exe',
      'lab.1.map',
    ]);
    assert.deepEqual(names('C:\\a b\\X.NASM'), ['X.lst', 'X.obj', 'X.exe', 'X.map']);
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

describe('findTools', () => {
  it('accepts the folder above or below the right one', () => {
    const top = mkdtempSync(join(tmpdir(), 'asm-tools-'));
    const root = join(top, 'asm_tools');
    try {
      for (const file of [join('nasm', 'nasm.exe'), join('ollydbg', 'ollydbg.exe')]) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), '');
      }
      mkdirSync(join(top, 'other', 'deep'), { recursive: true });
      const needed = [join('nasm', 'nasm.exe')];
      for (const picked of [root, top, join(root, 'nasm'), join(root, 'ollydbg')]) {
        assert.equal(findTools(picked, needed), root);
      }
      assert.equal(findTools(join(top, 'other', 'deep'), needed), undefined);
      assert.equal(findTools(join(top, 'missing', 'folder'), needed), undefined);
      assert.equal(findTools(root), undefined, 'ALINK is missing');
    } finally {
      rmSync(top, { recursive: true });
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

  it('builds the example program, which reads a number', async () => {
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
    assert.deepEqual(result.problems[0].fixes, [{ file: include, removeMark: true }]);
  });

  it('does not pass off another file as this one when NASM drops the diacritics', async () => {
    write('aa.asm', hello);
    const result = await build(write('ăa.asm', hello), tools, { consoleWindow: true });
    assert.equal(result.ok, existsSync(join(folder, 'ăa.exe')));
    if (!result.ok) {
      assert.match(result.problems[0].message, /rename/i);
    }
  });

  describe('programs made of several files', () => {
    /** Prints the number in eax. */
    const main = (body: string, names: string, head = '') =>
      program(
        `${body}\n  push eax\n  push dword text\n  call [printf]\n  add esp, 8`,
        `extern ${names}\n${head}`,
      );
    const part = (name: string, body: string, head = '') =>
      `bits 32\n${head}\nglobal ${name}\nsegment code use32 public code\n${name}:\n${body}\n  ret\n`;
    const options = { consoleWindow: true };
    const output = async (source: string) =>
      (await run(outputFiles(source).exe, [], folder)).stdout;

    it('links the one file that has the missing function', async () => {
      const source = write('main.asm', main('  mov eax, 21\n  call double', 'double'));
      const module = write('my part.asm', part('double', '  add eax, eax'));
      write('for include.asm', 'double:\n  ret\n');
      write('comment.asm', '; global double\n');
      write('program.asm', main('double:\n  nop', 'other'));
      write('notes.txt', 'global double\n');
      const result = await build(source, tools, options);
      assert.deepEqual(result.problems, []);
      assert.deepEqual(result.sources, [source, module]);
      assert.match(result.log, /double.*my part\.asm/);
      assert.equal(await output(source), 'Hello 42\r\n');
    });

    it('links files that need other files, also when they need each other', async () => {
      const source = write('main.asm', main('  mov eax, 1\n  call two', 'two'));
      write(
        'b.asm',
        part('two', '  cmp eax, 9\n  ja .end\n  add eax, 5\n  call three\n.end:', 'extern three'),
      );
      write('c.nasm', part('three', '  call two', 'extern two'));
      const result = await build(source, tools, options);
      assert.deepEqual(result.problems, []);
      assert.equal(result.sources.length, 3);
      assert.equal(await output(source), 'Hello 11\r\n');
    });

    it('lets the files use the data of each other', async () => {
      const source = write(
        'main.asm',
        main(
          '  mov dword [mine], 40\n  call sum\n  add eax, [theirs]',
          'sum, theirs',
          'global mine\nsegment more use32 class=data\n  mine dd 0',
        ),
      );
      write(
        'sum.asm',
        part(
          'sum',
          '  mov eax, [mine]\n  inc eax',
          'extern mine\nglobal theirs\nsegment data use32 class=data\n  theirs dd 1',
        ),
      );
      const result = await build(source, tools, options);
      assert.deepEqual(result.problems, []);
      assert.equal(await output(source), 'Hello 42\r\n');
    });

    it('does not choose between two files, but follows a link comment', async () => {
      const text = main('  mov eax, 41\n  call one', 'one');
      const source = write('main.asm', text);
      write('part - Copy.asm', part('one', '  add eax, 100'));
      const module = write('part.asm', part('one', '  add eax, 1'));
      const result = await build(source, tools, options);
      assert.equal(result.ok, false);
      assert.equal(result.problems.length, 1);
      assert.match(
        result.problems[0].message,
        /"; link: part\.asm" in main\.asm.*part\.asm, part - Copy\.asm/,
      );
      assert.equal(result.problems[0].line, 6);

      write('main.asm', `; link: PART.asm\n${text}`);
      const chosen = await build(source, tools, options);
      assert.deepEqual(chosen.problems, []);
      assert.deepEqual(chosen.sources, [source, module]);
      assert.equal(await output(source), 'Hello 42\r\n');
    });

    it('chooses the file that has all the missing names', async () => {
      const body = '  mov eax, 1\n  call b_common\n  call a_rare';
      write('old.asm', part('b_common', '  add eax, 100'));
      write(
        'new.asm',
        part('b_common', '  add eax, 1') + 'global a_rare\na_rare:\n  add eax, 40\n  ret\n',
      );
      // ALINK lists the missing names in this order.
      for (const names of ['b_common, a_rare', 'a_rare, b_common']) {
        const source = write('main.asm', main(body, names));
        const result = await build(source, tools, options);
        assert.deepEqual(result.problems, []);
        assert.equal(await output(source), 'Hello 42\r\n');
      }
    });

    it('says when the file in a link comment is not there', async () => {
      const source = write('main.asm', `bits 32\n; link: missing.asm\n${hello}`);
      const result = await build(source, tools, options);
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.problems.map(({ file, line }) => ({ file, line })),
        [{ file: source, line: 2 }],
      );
      assert.match(result.problems[0].message, /missing\.asm/);
    });

    it('reports a mistake in the other file there', async () => {
      const source = write('main.asm', main('  call one', 'one'));
      const module = write('part.asm', part('one', '  addd eax, 1'));
      const result = await build(source, tools, options);
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.problems.map(({ file, line }) => ({ file, line })),
        [{ file: module, line: 6 }],
      );
      assert.deepEqual(result.sources, [source, module]);
    });

    it('reports a missing import in the file that needs it, and nothing it could solve', async () => {
      const source = write('main.asm', main('  call one', 'one'));
      const module = write('part.asm', part('one', '  call [puts]', 'extern puts'));
      const result = await build(source, tools, options);
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.problems.map(({ file, line }) => ({ file, line })),
        [{ file: module, line: 2 }],
      );
      assert.match(result.problems[0].message, /import puts msvcrt\.dll/);
    });

    it('names the program to run when the open file is only a part of it', async () => {
      write('main.asm', main('  call one', 'one'));
      write('other.asm', hello);
      const result = await build(write('part.asm', part('one', '  inc eax')), tools, options);
      assert.equal(result.ok, false);
      assert.match(result.problems[0].message, /run main\.asm/);
    });

    it('says when the other file is a whole program', async () => {
      const source = write('main.asm', main('  call one', 'one'));
      write('program.asm', `global one\n${hello}one:\n  ret\n`);
      const result = await build(source, tools, options);
      assert.equal(result.ok, false);
      assert.match(result.problems[0].message, /"global start" from program\.asm/);
    });

    it('looks at other files only when it needs them, after they are saved', async () => {
      let saved = 0;
      const module = join(folder, 'part.asm');
      const saveOthers = () => {
        saved++;
        writeFileSync(module, part('one', '  mov eax, 42'));
        return Promise.resolve();
      };
      await build(write('single.asm', hello), tools, { ...options, saveOthers });
      assert.equal(saved, 0);
      const source = write('main.asm', main('  call one', 'one'));
      const result = await build(source, tools, { ...options, saveOthers });
      assert.deepEqual(result.problems, []);
      assert.equal(saved, 1);
    });
  });

  describe('fixes', () => {
    const options = { consoleWindow: true };

    /** Builds, uses the first fix and builds again, until nothing is wrong. */
    const fixAll = async (source: string): Promise<string[]> => {
      const added: string[] = [];
      for (let round = 0; round < 10; round++) {
        const { ok, problems } = await build(source, tools, options);
        if (ok) {
          return added;
        }
        const [{ fixes, line, message }] = problems;
        const fix = fixes?.[0];
        assert.ok(fix && !('removeMark' in fix), `no fix for: ${message}`);
        const code = readFileSync(fix.file, 'utf8');
        if ('put' in fix) {
          const lines = code.split('\n');
          lines[line - 1] = lines[line - 1].replace(fix.find, fix.put);
          writeFileSync(fix.file, lines.join('\n'));
          added.push(fix.put);
          continue;
        }
        const places = insertions(code, fix.add) ?? [];
        writeFileSync(
          fix.file,
          places.reduceRight(
            (text, { offset, text: more }) => text.slice(0, offset) + more + text.slice(offset),
            code,
          ),
        );
        added.push(...fix.add);
      }
      assert.fail(`still wrong after: ${added.join(', ')}`);
    };
    const without = (...lines: string[]) =>
      lines.reduce((code, line) => {
        assert.ok(code.includes(`${line}\n`), line);
        return code.replace(`${line}\n`, '');
      }, hello);
    const imports = ['import exit msvcrt.dll', 'import printf msvcrt.dll'];

    for (const [name, code, expected] of [
      ['the imports', without(...imports), imports],
      ['the extern line', without('extern exit, printf'), ['extern printf', 'extern exit']],
      [
        'everything about the C functions',
        without('extern exit, printf', ...imports),
        ['extern printf', imports[1], 'extern exit', imports[0]],
      ],
      ['"global start"', without('global start'), ['global start']],
      ['"bits 32"', without('bits 32'), ['bits 32']],
      ['"bits 32" and an import', without('bits 32', imports[1]), ['bits 32', imports[1]]],
      ['"start:"', without('global start', 'start:'), ['global start', 'start:']],
    ] as const) {
      it(`make a program run that lacks ${name}`, async () => {
        const source = write('main.asm', code);
        assert.deepEqual((await fixAll(source)).sort(), [...expected].sort());
        const { stdout } = await run(outputFiles(source).exe, [], folder);
        assert.equal(stdout, 'Hello 42\r\n');
      });
    }

    it('connect a program with a function in another file', async () => {
      const source = write('main.asm', hello.replace('push dword 42', 'call answer\n  push eax'));
      const module = write(
        'part.asm',
        'bits 32\nglobal answer\nsegment code use32 class=code\nanswer:\n  mov eax, [n]\n  ret\n',
      );
      write('data.asm', 'bits 32\nsegment data use32 class=data\nn dd 42\n');
      const result = await build(source, tools, options);
      assert.match(result.problems[0].message, /^Add "extern answer"\. /);
      writeFileSync(module, readFileSync(module, 'utf8').replace('global', 'extern n\nglobal'));
      assert.deepEqual(await fixAll(source), ['extern answer', 'global n']);
      const { stdout } = await run(outputFiles(source).exe, [], folder);
      assert.equal(stdout, 'Hello 42\r\n');
    });

    it('offer every file that can be linked', async () => {
      const source = write(
        'main.asm',
        hello
          .replace('push dword 42', 'call answer\n  push eax')
          .replace('extern', 'extern answer,'),
      );
      const answer = (value: number) =>
        `bits 32\nglobal answer\nsegment code use32 class=code\nanswer:\n  mov eax, ${value}\n  ret\n`;
      write('a.asm', answer(42));
      write('a - Copy.asm', answer(1));
      const { problems } = await build(source, tools, options);
      assert.deepEqual(problems[0].fixes, [
        { file: source, add: ['; link: a.asm'] },
        { file: source, add: ['; link: a - Copy.asm'] },
      ]);
      assert.deepEqual(await fixAll(source), ['; link: a.asm']);
      const { stdout } = await run(outputFiles(source).exe, [], folder);
      assert.equal(stdout, 'Hello 42\r\n');
    });

    it('add "bits 32" to the file that needs it', async () => {
      const source = write(
        'main.asm',
        hello
          .replace('push dword 42', 'call answer\n  push eax')
          .replace('extern', 'extern answer,'),
      );
      const module = write(
        'part.asm',
        'global answer\nsegment code use32 class=code\nanswer:\n  mov eax, 42\n  ret\n',
      );
      const { problems } = await build(source, tools, options);
      assert.deepEqual(
        problems.map(({ file, line, fixes }) => ({ file, line, fixes })),
        [{ file: module, line: 2, fixes: [{ file: module, add: ['bits 32'] }] }],
      );
      assert.deepEqual(await fixAll(source), ['bits 32']);
      const { stdout } = await run(outputFiles(source).exe, [], folder);
      assert.equal(stdout, 'Hello 42\r\n');
    });

    it('do not ask for "bits 32" where it is not needed', async () => {
      write('head.inc', 'bits 32\n');
      for (const head of ['[BITS 32]', '  Bits  32 ; mode', 'use32', '%include "head.inc"']) {
        const source = write('main.asm', hello.replace('bits 32', head));
        const result = await build(source, tools, options);
        assert.deepEqual(result.problems, [], head);
        const { stdout } = await run(outputFiles(source).exe, [], folder);
        assert.equal(stdout, 'Hello 42\r\n', head);
      }
      const source = write(
        'main.asm',
        hello.replace('push dword 42', 'push dword [n]').replace('extern', 'extern n,'),
      );
      write('data.asm', 'global n\nsegment data use32 class=data\nn dd 42\n');
      assert.deepEqual((await build(source, tools, options)).problems, []);
    });

    it('do not use a name from another program', async () => {
      const source = write('main.asm', hello.replace('push dword 42', 'push dword [other]'));
      write('program.asm', `global other\n${hello}other:\n  ret\n`);
      const { problems } = await build(source, tools, options);
      assert.equal(problems[0].fixes, undefined);
    });

    it('write the size that a variable has', async () => {
      write('data.asm', 'bits 32\nglobal wide\nsegment data use32 class=data\nwide dw 20\n');
      const body = `  mov [n], 20
  add [n + 0], 1
  movsx eax, [n]
  add ax, [wide]
  mov [d], eax
  inc [d]
  push [d]
  push dword text
  call [printf]
  add esp, 8`;
      const text = program(body, 'extern wide')
        .replace('segment code', '  n db 0\n  d: dd 0\nsegment code')
        .replace('start:\n', 'start:\n  mov eax, 0\n');
      const source = write('main.asm', text);
      assert.deepEqual(await fixAll(source), [
        'byte [n]',
        'byte [n + 0]',
        'byte [n]',
        'dword [d]',
        'dword [d]',
      ]);
      const { stdout } = await run(outputFiles(source).exe, [], folder);
      assert.equal(stdout, 'Hello 42\r\n');
    });

    it('offer only sizes that NASM accepts', async () => {
      const instructions = `mov [eax], 5;inc [eax];shl [eax], 1;test [eax], 1;mul [eax];not [eax]
push [eax];pop [eax];movzx ebx, [eax];movsx ebx, [eax];fld [eax];fst [eax];fstp [eax];fadd [eax]
fdivr [eax];fcom [eax];fild [eax];fist [eax];fistp [eax];fisttp [eax];fiadd [eax];ficomp [eax]`;
      const source = write('main.asm', program(instructions.replaceAll(';', '\n')));
      const { problems } = await build(source, tools, options);
      assert.equal(problems.length, 22);
      for (const { line, message, fixes = [] } of problems) {
        assert.ok(fixes.length > 1, message);
        for (const fix of fixes) {
          assert.ok('put' in fix);
          const text = readFileSync(source, 'utf8').split('\n')[line - 1];
          const fixed = write('fixed.asm', program(text.replace(fix.find, fix.put)));
          const result = await build(fixed, tools, options);
          assert.deepEqual(result.problems, [], `${text} with ${fix.put}`);
        }
      }
    });

    it('add the brackets to a call of a C function', async () => {
      const source = write('main.asm', hello.replace('call [printf]', 'call printf'));
      const { ok, problems } = await build(source, tools, options);
      assert.equal(ok, true);
      assert.equal(problems.length, 1);
      assert.equal(problems[0].severity, 'warning');
      assert.deepEqual(problems[0].fixes, [
        { file: source, find: 'call printf', put: 'call [printf]' },
      ]);
    });

    it('do not touch a name that nobody has', async () => {
      const source = write('main.asm', hello.replace('push dword 42', 'push dword [nope]'));
      const { problems } = await build(source, tools, options);
      assert.equal(problems[0].message, "symbol `nope' undefined");
      assert.equal(problems[0].fixes, undefined);
    });
  });

  describe('crashes', () => {
    /** Builds and runs a program that crashes, and explains why. */
    const crash = async (test: Mocha.Context, source: string) => {
      const { ok, problems, program: built } = await build(source, tools, { consoleWindow: true });
      assert.ok(ok && built, JSON.stringify(problems));
      const { exe } = outputFiles(source);
      const since = new Date();
      // Windows does not log the crash of a program that Node starts. From PowerShell, it does.
      const command = `& '${exe}'; exit $LASTEXITCODE`;
      const { code } = await run(powershell, ['-NoProfile', '-Command', command], folder);
      assert.equal(isCrash(code), true, `it ended with ${code}`);
      const place = await readCrash(exe, since);
      if (!place && process.env.CI) {
        test.skip();
      }
      assert.ok(place, 'the crash is not in the event log');
      return explainCrash({ code, ...place }, built);
    };

    it('are explained on the right line, in every file of a program', async function () {
      write('zero.inc', 'zero:\n  mov ecx, 0\n  div ecx\n  ret\n');
      write(
        'part.asm',
        `bits 32
%macro twice 1
  add eax, %1
  add eax, %1
%endmacro
global part
segment data use32 class=data
  x times 5 db 1
segment code use32 class=code
%include "zero.inc"
part:
  twice 4 ; two instructions
  call zero
  ret
`,
      );
      const body = '  mov eax, 7\n  call part';
      const source = write('main.asm', program(body, 'extern part'));
      const { message, file, line } = await crash(this, source);
      assert.match(message, /^Division by zero: "ecx" is 0 here\./);
      assert.equal(file, join(folder, 'zero.inc'));
      assert.equal(line, 3);
    });

    it('are explained when the program has no end', async function () {
      const text = 'bits 32\nglobal start\nsegment code use32 class=code\nstart:\n  mov eax, 1\n';
      const { message, line } = await crash(this, write('main.asm', text));
      assert.match(message, /past its last line/);
      assert.equal(line, 5);
    });

    it('are explained when a C function gets a wrong value', async function () {
      const text = program('  push dword 5\n  push dword text\n  call [printf]');
      const source = write('main.asm', text.replace('%d', '%s'));
      assert.match((await crash(this, source)).message, /function in msvcrt\.dll/);
    });

    it('are explained when a call has no brackets', async function () {
      const text = program('  push dword text\n  call printf\n  add esp, 4');
      const { message, line } = await crash(this, write('main.asm', text));
      assert.match(message, /^Write "call \[printf\]"/);
      assert.equal(text.split('\n')[(line ?? 0) - 1], '  call printf');
    });
  });

  it('uses no lines when they do not match the program', async () => {
    // The listing has the lines that NASM leaves out too, so the place of "start" is not clear.
    const text = program('  mov eax, 1\n%if 0\nstart:\n%endif\n  nop\n  nop');
    const { ok, program: built } = await build(write('main.asm', text), tools, {
      consoleWindow: true,
    });
    assert.ok(ok && built);
    assert.deepEqual(built.lines, []);
  });

  it('knows the lines of a program that uses a file from the tools folder', async () => {
    const source = write('main.asm', '%include "template.mac"\nPROG\n  PRINT "hi"\nENDPROG\n');
    const { ok, program: built } = await build(source, tools, { consoleWindow: true });
    assert.ok(ok && built);
    const rows = built.lines.filter(({ text: row }) => row === 'call [printf]');
    assert.deepEqual(
      rows.map(({ file, line }) => [file, line]),
      [[source, 3]],
    );
  });

  it('does not touch a .map file that is there already', async () => {
    const source = write('main.asm', hello);
    write('main.map', 'mine');
    const { ok, program: built } = await build(source, tools, { consoleWindow: true });
    assert.equal(ok, true);
    assert.deepEqual(built?.lines, []);
    assert.equal(readFileSync(join(folder, 'main.map'), 'utf8'), 'mine');
  });

  describe('a program that waits for a debugger', () => {
    const waiting = { consoleWindow: true, waits: true };

    /** Runs a program for a moment. Returns what it printed, and whether it ended. */
    const start = (exe: string) => {
      const { stdout, error } = spawnSync(exe, { timeout: 1000, encoding: 'utf8' });
      return { stdout, ended: !error };
    };

    /** Starts a program, and opens it in OllyDbg while it waits. */
    const debug = async (
      exe: string,
      task: (program: number, debuggerId: number, output: string) => Promise<void>,
    ) => {
      const output = `${exe}.txt`;
      const program = await startAlone(exe, output);
      const { pid, closed } = openOllyDbg(join(tools, ollydbg), exe, program);
      assert.ok(pid);
      try {
        await task(program, pid, output);
      } finally {
        await stopTree(pid);
        await closed;
        await stopProgram(exe);
      }
    };

    it('stops at "start:" when OllyDbg opens it, and then goes on as usual', async () => {
      const source = write('main.asm', hello);
      const { plain, program: built } = await build(source, tools, waiting);
      const { exe } = outputFiles(source);
      const other = write('plain.exe', '');
      writeFileSync(other, plain ?? '');
      assert.deepEqual(start(other), { stdout: 'Hello 42\r\n', ended: true });
      assert.deepEqual(start(exe), { stdout: '', ended: false });

      await debug(exe, async (program, debuggerId, output) => {
        const first = built?.lines.find(({ text }) => text === 'push dword 42');
        assert.ok(first);
        await waitUntilAt(program, 0x400000 + first.start);
        assert.equal(readFileSync(output, 'utf8'), '');
        await press(debuggerId, 'F8');
        await waitUntilAt(program, 0x400000 + first.end);
        await press(debuggerId, 'F9');
        for (let i = 0; i < 100 && readFileSync(output, 'utf8') === ''; i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert.equal(readFileSync(output, 'utf8'), 'Hello 42\r\n');
      });
    }).timeout(60_000);

    it('crashes after its last line as usual, and does not start again', async () => {
      const crash = async (segment: string, index: number) => {
        const text = `bits 32\nglobal start\n${segment}\nstart:\n  xor eax, eax\n`;
        const source = write(`main${index}.asm`, text);
        const { program: built } = await build(source, tools, waiting);
        const last = built?.lines.at(-1);
        assert.ok(last);
        await debug(outputFiles(source).exe, async (program, debuggerId) => {
          await waitUntilAt(program, 0x400000 + last.start);
          await press(debuggerId, 'F9');
          await waitUntilAt(program, 0x400000 + last.end);
        });
      };
      // Without "class=code", ALINK makes data of it, which Windows Server does not run.
      const segments = [
        'code use32 class=code',
        'code use32 class=code align=16',
        'text class=code',
      ];
      // At the same time, because a new OllyDbg first reads Windows' own files, which takes a while.
      await Promise.all(segments.map((segment, index) => crash(`segment ${segment}`, index)));
    }).timeout(60_000);

    it('can have any imports, names and files of its own', async () => {
      const none = 'bits 32\nglobal start\nsegment code use32 class=code\nstart:\n  jmp start\n';
      const own = program('  call Sleep\n  call [IsDebuggerPresent]', 'global Sleep')
        .replace('extern exit', 'extern IsDebuggerPresent, exit')
        .replace('start:', 'Sleep:\n  ret\nstart:')
        .replace('import exit', 'import IsDebuggerPresent kernel32.dll\nimport exit');
      write(
        'helper.asm',
        'bits 32\nglobal helper\nsegment code use32 class=code\nhelper:\n  ret\n',
      );
      const parts = program('  call helper').replace('extern exit', 'extern helper, exit');
      for (const [name, code] of Object.entries({ none, own, parts, 'lab.1': hello })) {
        const source = write(`${name}.asm`, code);
        const { ok, plain, problems } = await build(source, tools, waiting);
        assert.deepEqual({ ok, problems }, { ok: true, problems: [] }, name);
        assert.ok(plain, name);
        assert.deepEqual(start(outputFiles(source).exe), { stdout: '', ended: false }, name);
      }
      assert.deepEqual(
        readdirSync(folder).filter((name) => name.includes('wait')),
        [],
      );
    });

    it('starts by itself when no debugger comes', async () => {
      const source = write('main.asm', hello);
      await build(source, tools, waiting);
      const { exe } = outputFiles(source);
      const bytes = readFileSync(exe);
      // The place where it counts to 4000. In this test, it gives up much sooner.
      const count = bytes.indexOf(Buffer.from([0xbe, 0xa0, 0x0f, 0, 0]));
      assert.ok(count > 0);
      bytes.writeUInt32LE(10, count + 1);
      writeFileSync(exe, bytes);
      assert.deepEqual(start(exe), { stdout: 'Hello 42\r\n', ended: true });
    });

    it('is built without the wait when it would replace a file', async () => {
      const source = write('main.asm', hello);
      for (const name of ['main.wait.obj', 'main.wait.tmp']) {
        const mine = write(name, 'mine');
        const { ok, plain } = await build(source, tools, waiting);
        assert.deepEqual({ ok, plain }, { ok: true, plain: undefined });
        assert.deepEqual(start(outputFiles(source).exe), { stdout: 'Hello 42\r\n', ended: true });
        assert.equal(readFileSync(mine, 'utf8'), 'mine');
        rmSync(mine);
      }
    });

    it('is built without the wait when that cannot be linked', async () => {
      const code = hello.replace('global start', 'global start, asm_runner_wait');
      const source = write('main.asm', code.replace('start:', 'asm_runner_wait:\nstart:'));
      const { ok, plain } = await build(source, tools, waiting);
      assert.deepEqual({ ok, plain }, { ok: true, plain: undefined });
      assert.deepEqual(start(outputFiles(source).exe), { stdout: 'Hello 42\r\n', ended: true });
    });
  });

  it('knows which OllyDbg can open a program that runs', () => {
    assert.equal(canAttach(join(tools, ollydbg)), true);
    // Version 1 does not have it.
    assert.equal(canAttach(write('ollydbg.exe', 'OllyDbg v1.10')), false);
    assert.equal(canAttach(join(folder, 'missing.exe')), false);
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
