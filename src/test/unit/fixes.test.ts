import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixTitle, insertions, isDone, type Fix } from '../../fixes';
import { cFunctions } from '../../msvcrt';

const fix = (...add: string[]): Fix => ({ file: 'C:\\a\\main.asm', add });

/** The code with the lines in it, the way VS Code will add them. */
function addLines(code: string, lines: string[]): string | undefined {
  return insertions(code, lines)?.reduceRight(
    (text, { offset, text: added }) => text.slice(0, offset) + added + text.slice(offset),
    code,
  );
}

describe('insertions', () => {
  it('writes below the other declarations, with the same indent', () => {
    const code =
      'bits 32\n  global start\n  extern exit ; end\nsegment code\nstart:\nglobal late\n';
    assert.equal(
      addLines(code, ['import exit msvcrt.dll']),
      'bits 32\n  global start\n  extern exit ; end\n  import exit msvcrt.dll\nsegment code\nstart:\nglobal late\n',
    );
  });

  it('writes below "bits 32" if there are no declarations, and else at the top', () => {
    assert.equal(
      addLines('; my program\nbits 32\nsegment code\nstart:\n', ['global start']),
      '; my program\nbits 32\nglobal start\nsegment code\nstart:\n',
    );
    assert.equal(
      addLines('segment code\nstart:', ['global start']),
      'global start\nsegment code\nstart:',
    );
  });

  it('writes "bits 32" above everything', () => {
    assert.equal(
      addLines('; my program\nglobal start\nsegment code\n', ['bits 32']),
      'bits 32\n; my program\nglobal start\nsegment code\n',
    );
    assert.equal(addLines('[bits 32]\n', ['bits 32']), '[bits 32]\n');
  });

  it('writes only what is not there yet', () => {
    const code = 'extern exit, printf\nimport exit msvcrt.dll\n';
    assert.equal(
      addLines(code, ['extern printf', 'import printf msvcrt.dll']),
      `${code}import printf msvcrt.dll\n`,
    );
    assert.equal(addLines(code, ['extern exit', 'import exit msvcrt.dll']), code);
  });

  it('writes "start:" at the beginning of the code', () => {
    assert.equal(
      addLines('bits 32\nsegment data\na db 1\nsegment code use32 class=code\n  nop\n', [
        'global start',
        'start:',
      ]),
      'bits 32\nglobal start\nsegment data\na db 1\nsegment code use32 class=code\nstart:\n  nop\n',
    );
  });

  it('does not know where "start:" goes without exactly one code segment', () => {
    assert.equal(addLines('nop\n', ['start:']), undefined);
    assert.equal(addLines('segment code\nsegment code2\n', ['start:']), undefined);
  });

  it('keeps Windows line ends', () => {
    assert.equal(addLines('bits 32\r\nnop\r\n', ['global a']), 'bits 32\r\nglobal a\r\nnop\r\n');
  });
});

describe('fixTitle', () => {
  it('says which lines are added, and to which file if it is another one', () => {
    const lines = fix('extern printf', 'import printf msvcrt.dll');
    assert.equal(
      fixTitle(lines, 'bits 32\n', 'c:\\a\\MAIN.asm'),
      'Add "extern printf" and "import printf msvcrt.dll"',
    );
    assert.equal(
      fixTitle(lines, 'extern printf\n', 'C:\\a\\part.asm'),
      'Add "import printf msvcrt.dll" to main.asm',
    );
  });
});

describe('isDone', () => {
  it('is true when all the lines are there, however they are written', () => {
    const lines = fix('extern printf', 'import printf msvcrt.dll');
    assert.equal(isDone(lines, 'extern printf\n; import printf msvcrt.dll\n'), false);
    assert.equal(isDone(lines, 'EXTERN exit,printf\n  import printf  msvcrt.dll ; c\n'), true);
    assert.equal(isDone(fix('; link: a.asm'), ';link: "A.asm"\n'), true);
    assert.equal(isDone(fix('start:'), '  start: nop\n'), true);
  });
});

describe('cFunctions', () => {
  it('has only functions that are in the msvcrt.dll of Windows', () => {
    const windows = process.env.SystemRoot ?? 'C:\\Windows';
    const dll = readFileSync(join(windows, 'SysWOW64', 'msvcrt.dll')).toString('latin1');
    assert.ok(cFunctions.has('printf') && cFunctions.has('scanf') && cFunctions.has('exit'));
    assert.deepEqual(
      [...cFunctions].filter((name) => !dll.includes(`\0${name}\0`)),
      [],
    );
  });
});
