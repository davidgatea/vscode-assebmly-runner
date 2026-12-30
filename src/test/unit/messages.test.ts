import assert from 'node:assert/strict';
import { parseAlink, parseNasm } from '../../messages';

const banner = [
  'ALINK v1.6 (C) Copyright 1998-9 Anthony A.J. Williams.',
  'All Rights Reserved',
  '',
  'Loading file main.obj',
  'matched Externs',
  'matched ComDefs',
];
const alink = (...lines: string[]) => [...banner, ...lines, ''].join('\r\n');

describe('parseNasm', () => {
  it('reads the file, line, severity and text of every message', () => {
    const output =
      'C:\\code\\main.asm:8: warning: byte data exceeds bounds [-w+number-overflow]\r\n' +
      'C:\\code\\main.asm:9: error: parser: instruction expected\r\n' +
      "C:\\code\\main.asm:12: error: symbol `x' undefined\r\n";
    assert.deepEqual(parseNasm(output, 'C:\\code\\main.asm'), [
      {
        file: 'C:\\code\\main.asm',
        line: 8,
        severity: 'warning',
        message: 'byte data exceeds bounds [-w+number-overflow]',
      },
      {
        file: 'C:\\code\\main.asm',
        line: 9,
        severity: 'error',
        message: 'parser: instruction expected',
      },
      {
        file: 'C:\\code\\main.asm',
        line: 12,
        severity: 'error',
        message: "symbol `x' undefined",
      },
    ]);
  });

  it('finds relative names next to the source file', () => {
    const [problem] = parseNasm('util.inc:3: error: oops\r\n', 'C:\\my code\\main.asm');
    assert.equal(problem.file, 'C:\\my code\\util.inc');
  });

  it('treats a fatal message as an error', () => {
    const [problem] = parseNasm(
      "main.asm:2: fatal: unable to open include file `no.inc'\r\n",
      'C:\\code\\main.asm',
    );
    assert.equal(problem.severity, 'error');
    assert.equal(problem.line, 2);
  });

  it('puts a message without a line number on the first line of the source', () => {
    assert.deepEqual(parseNasm('nasm: fatal: unable to open output file\r\n', 'C:\\a\\b.asm'), [
      {
        file: 'C:\\a\\b.asm',
        line: 1,
        severity: 'error',
        message: 'unable to open output file',
      },
    ]);
  });

  it('recognises the source when NASM garbles the accents in its name', () => {
    const output = '.\\tem\ufffd.asm:4: error: oops\r\n.\\other\ufffd.inc:5: error: oops\r\n';
    const [inSource, inOther] = parseNasm(output, 'C:\\a\\temé.asm');
    assert.equal(inSource.file, 'C:\\a\\temé.asm');
    assert.notEqual(inOther.file, 'C:\\a\\temé.asm');
  });

  it('returns nothing for clean output', () => {
    assert.deepEqual(parseNasm('', 'C:\\a\\b.asm'), []);
  });
});

describe('parseAlink', () => {
  const code = 'bits 32\nextern exit, printf\nsegment code\n  call [exit]\n';
  const sources = [{ file: 'C:\\a\\b.asm', code }];

  it('explains a missing start label', () => {
    const [problem] = parseAlink(alink('Unresolved external start'), sources);
    assert.equal(problem.line, 1);
    // The advice comes first: VS Code cuts a long message off in its popup.
    assert.match(problem.message, /^Add "global start" and a "start:" label\./);
    assert.match(problem.message, /Unresolved external start/);
  });

  it('explains every external that is not imported, on the line that names it', () => {
    const output = alink('Unresolved external exit', 'Unresolved external printf');
    const problems = parseAlink(output, sources);
    assert.deepEqual(
      problems.map((problem) => problem.line),
      [2, 2],
    );
    assert.match(problems[0].message, /import exit msvcrt\.dll/);
    // It can also be a function of the student, in a file that is not linked.
    assert.match(problems[0].message, /C function/);
    assert.match(problems[1].message, /import printf msvcrt\.dll/);
  });

  it('says why the .exe could not be written', () => {
    const output = alink('Generating PE file C:\\a\\b.exe', 'Error writing to file C:\\a\\b.exe');
    const problems = parseAlink(output, sources);
    assert.equal(problems.length, 1);
    assert.match(problems[0].message, /Error writing to file C:\\a\\b\.exe/);
    assert.match(problems[0].message, /in use/);
  });

  it('says what to do when two files have the same name', () => {
    const [problem] = parseAlink(alink('Duplicate public symbol printf'), sources);
    assert.equal(problem.line, 2);
    assert.match(problem.message, /^Rename "printf" in one of the files/);
  });

  it('passes on a message it does not know', () => {
    const [problem] = parseAlink(alink('Something odd'), sources);
    assert.match(problem.message, /Something odd/);
  });

  it('always gives a reason, even if ALINK printed none', () => {
    assert.equal(parseAlink(alink(), sources).length, 1);
  });
});
