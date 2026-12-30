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
import { build, cleanToolsPath, findTools, missingTools, outputFiles } from '../../build';
import { insertions } from '../../fixes';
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
        const [fix] = problems[0].fixes ?? [];
        assert.ok(fix && 'add' in fix, `no fix for: ${problems[0].message}`);
        const code = readFileSync(fix.file, 'utf8');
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

    it('do not touch a name that nobody has', async () => {
      const source = write('main.asm', hello.replace('push dword 42', 'push dword [nope]'));
      const { problems } = await build(source, tools, options);
      assert.equal(problems[0].message, "symbol `nope' undefined");
      assert.equal(problems[0].fixes, undefined);
    });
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
