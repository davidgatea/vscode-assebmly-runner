import assert from 'node:assert/strict';
import { explainCrash, findWrongCalls, isCrash } from '../../crashes';
import type { CodeLine } from '../../listing';

const file = 'C:\\lab\\main.asm';

/** A program whose code is at 0x2000, with one byte for each line, or the given code. */
function program(...texts: (string | [text: string, bytes: string])[]) {
  const lines = texts.map((item, index): CodeLine => {
    const [text, bytes] = typeof item === 'string' ? [item, '90'] : item;
    return { file, line: index + 1, text, bytes, start: 0x2000 + index, end: 0x2001 + index };
  });
  const code = texts.map((item) => (typeof item === 'string' ? item : item[0])).join('\n');
  return { parts: [{ file, code }], lines };
}

/** Explains a crash at a line of a program, counted from 1. */
function crashAt(line: number, code: number, texts: Parameters<typeof program>) {
  return explainCrash({ code, module: 'main.exe', address: 0x1fff + line }, program(...texts));
}

describe('isCrash', () => {
  it('knows a crash from a normal end, a stopped program and Ctrl+C', () => {
    for (const code of [
      0x80000003, 0xc0000005, 0xc000001d, 0xc0000094, 0xc0000095, 0xc0000096, 0xc00000fd,
      0xc0000135, 0xc0000139, 0xc0000374, 0xc0000409,
    ]) {
      assert.equal(isCrash(code), true, code.toString(16));
    }
    // A program that ends with "ret" leaves any value that was in EAX.
    for (const code of [0, 1, 3, 0xffffffff, 0xc000013a, 0x80000000, 0xc0000000]) {
      assert.equal(isCrash(code), false, code.toString(16));
    }
  });
});

describe('explainCrash', () => {
  it('says what is 0 in a division by zero, and where', () => {
    const { message, line } = crashAt(2, 0xc0000094, ['nop', 'div dword [z]']);
    assert.equal(message, 'Division by zero: "dword [z]" is 0 here. (Windows: C0000094)');
    assert.equal(line, 2);
  });

  it('says which register to set when the result of a division does not fit', () => {
    const explain = (text: string, bytes: string) =>
      crashAt(1, 0xc0000095, [[text, bytes]]).message;
    assert.match(explain('div ebx', 'F7F3'), /does not fit in EAX.*EDX:EAX.*"mov edx, 0"/);
    assert.match(explain('idiv ebx', 'F7FB'), /does not fit in EAX.*EDX:EAX.*"cdq"/);
    assert.match(explain('div word [a]', '66F735[00000000]'), /fit in AX.*DX:AX.*"mov dx, 0"/);
    assert.match(explain('idiv cx', '66F7F9'), /fit in AX.*DX:AX.*"cwd"/);
    assert.match(explain('div bl', 'F6F3'), /fit in AL.*divides AX.*"mov ah, 0"/);
    assert.match(explain('div bl', 'F6F3'), /If AX is right, divide by a word\./);
    assert.match(explain('div bx', '66F7F3'), /If DX:AX is right, divide by a dword\./);
    assert.doesNotMatch(explain('div ebx', 'F7F3'), /is right/);
    assert.match(explain('idiv byte [es:b]', '26F63D[00000000]'), /fit in AL.*divides AX.*"cbw"/);
  });

  it('does not trust Windows about AH, BH, CH and DH', () => {
    for (const code of [0xc0000094, 0xc0000095]) {
      const { message } = crashAt(1, code, [['div ch', 'F6F5']]);
      assert.match(message, /^Either "ch" is 0 here, or the result does not fit in AL\. \(/);
    }
    assert.match(crashAt(1, 0xc0000094, ['div cl']).message, /^Division by zero: "cl"/);
  });

  it('names the address or the register that points to the wrong memory', () => {
    const explain = (text: string) => crashAt(1, 0xc0000005, [text]).message;
    assert.match(explain('mov [eax + 4], ebx'), /not its own.*"\[eax \+ 4\]"/);
    assert.match(explain('.a: LODSD'), /not its own.*ESI\./);
    assert.match(explain('rep stosb'), /not its own.*EDI\./);
    assert.match(explain('movsb'), /not its own.*ESI and EDI\./);
    assert.match(explain('push eax'), /not its own.*ESP\./);
    assert.match(explain('leave'), /not its own.*EBP\./);
    assert.match(explain('movaps xmm0, [a]'), /not its own, or.*multiple of 16.*"\[a\]"/);
    assert.match(explain('addps xmm0, [a]'), /multiple of 16/);
    assert.doesNotMatch(explain('movups xmm0, [a]'), /multiple of 16/);
    assert.match(explain('nop'), /not its own\. \(/);
  });

  it('explains instructions that a Windows program cannot use', () => {
    assert.match(crashAt(1, 0xc0000005, ['int 21h']).message, /"int 21h" does not work.*printf/);
    assert.match(crashAt(1, 0xc0000096, ['cli']).message, /does not allow "cli"/);
    assert.match(crashAt(1, 0x80000003, ['int3']).message, /"int3".*debugger/);
    assert.match(crashAt(1, 0xc000001d, ['ud2']).message, /processor.*"ud2"/);
  });

  it('does not repeat the names inside a macro', () => {
    const { message, line } = crashAt(1, 0xc0000094, ['div dword [%1]']);
    assert.match(message, /^Division by zero: the value after div/);
    assert.equal(line, 1);
  });

  it('explains a full stack', () => {
    const { message, line } = crashAt(1, 0xc00000fd, ['f: call f']);
    assert.match(message, /stack is full/);
    assert.equal(line, 1);
  });

  it('knows a program without an end', () => {
    const unfinished = program('mov eax, 1', 'add eax, 2');
    for (const address of [0x2002, 0x3000, 0x3010]) {
      const crash = { code: 0xc0000005, module: 'MAIN.EXE', address };
      const { message, line } = explainCrash(crash, unfinished);
      assert.match(message, /past its last line.*"call \[exit\]".*"ret"/);
      assert.equal(line, 2);
    }
  });

  it('knows that a call to an own function does not end the program', () => {
    const crash = { code: 0xc0000005, module: 'main.exe', address: 0x2002 };
    assert.match(explainCrash(crash, program('nop', 'call half')).message, /past its last line/);
  });

  it('gives only the reason when the lines of a file are not known', () => {
    const { parts, lines } = program('nop', 'div ecx');
    const other = { file: 'C:\\lab\\other.asm', code: 'div ecx' };
    const crash = { code: 0xc0000094, module: 'main.exe', address: 0x2009 };
    for (const known of [
      { parts, lines: [] },
      { parts: [...parts, other], lines },
    ]) {
      const { message, line } = explainCrash(crash, known);
      assert.match(message, /^Division by zero: the value after div/);
      assert.equal(line, undefined);
    }
  });

  it('knows that printf does not end the program', () => {
    const crash = { code: 0xc0000005, module: 'main.exe', address: 0x2002 };
    const text = program('import printf msvcrt.dll', 'call [printf]');
    const { message, line } = explainCrash(crash, text);
    assert.match(message, /past its last line/);
    assert.equal(line, 2);
  });

  it('does not blame a variable for a missing end', () => {
    for (const last of ['count dd 5', 'a: resb 4', 'times 5 db 0', 'dd 5']) {
      const crash = { code: 0xc0000005, module: 'main.exe', address: 0x3010 };
      const { message, line } = explainCrash(crash, program('nop', last));
      assert.match(message, /jumped to a place without code/, last);
      assert.equal(line, undefined);
    }
  });

  it('gives no line when the name of its file is not known', () => {
    const { parts, lines } = program('nop', 'div ecx');
    const known = {
      parts,
      lines: lines.map((row) => (row.line === 2 ? { ...row, file: '' } : row)),
    };
    const crash = { code: 0xc0000094, module: 'main.exe', address: 0x2001 };
    const { message, file: found, line } = explainCrash(crash, known);
    assert.match(message, /^Division by zero: "ecx"/);
    assert.deepEqual([found, line], [undefined, undefined]);
  });

  it('does not say that when the last line does end the program', () => {
    for (const end of [
      'call [exit]',
      'ret',
      '.x: jmp .x',
      'ret 4',
      'CALL [exit]',
      'call [ExitProcess]',
      'call [ebx]',
      'call [table + 4]',
    ]) {
      const crash = { code: 0xc0000005, module: 'main.exe', address: 0x3010 };
      const { message, line } = explainCrash(crash, program('nop', end));
      assert.match(message, /jumped to a place without code.*"ret"/, end);
      assert.equal(line, undefined);
    }
  });

  it('finds the call without brackets that jumped out of the code', () => {
    const wrong = program('import printf msvcrt.dll', ['call printf', 'E8(00000000)'], 'ret');
    const crash = { code: 0xc000001d, module: 'main.exe', address: 0x3048 };
    const { message, line, fixes } = explainCrash(crash, wrong);
    assert.match(message, /^Write "call \[printf\]"/);
    assert.equal(line, 2);
    assert.deepEqual(fixes, [{ file, find: 'call printf', put: 'call [printf]' }]);
  });

  it('does not choose a line when there are more calls without brackets', () => {
    const call: [string, string] = ['call printf', 'E8(00000000)'];
    const crash = { code: 0xc000001d, module: 'main.exe', address: 0x3048 };
    const found = explainCrash(crash, program('import printf msvcrt.dll', call, call));
    assert.match(found.message, /^Write "call \[printf\]"/);
    assert.equal(found.line, undefined);
    assert.equal(found.fixes, undefined);
  });

  it('does not blame such a call for a jump out of the program', () => {
    const wrong = program('import printf msvcrt.dll', ['call printf', 'E8(00000000)'], 'ret');
    const crash = { code: 0xc0000005, module: 'unknown', address: 0 };
    const { message, line } = explainCrash(crash, wrong);
    assert.match(message, /jumped to a place without code/);
    assert.equal(line, undefined);
  });

  it('gives the reason for other crashes in a .dll file', () => {
    const explain = (code: number, module: string) =>
      explainCrash({ code, module, address: 5 }, program('nop')).message;
    assert.match(explain(0xc00000fd, 'ntdll.dll'), /^The stack is full/);
    assert.match(explain(0xc0000094, 'msvcrt.dll'), /msvcrt\.dll got a wrong value/);
    assert.doesNotMatch(explain(0xc0000094, 'msvcrt.dll'), /scanf/);
  });

  it('explains a crash inside a C function', () => {
    const crash = { code: 0xc0000005, module: 'msvcrt.dll', address: 0x7ee84 };
    const { message, line } = explainCrash(crash, program('nop'));
    assert.match(message, /msvcrt\.dll.*wrong value.*"push dword n".*"push dword \[n\]"/);
    assert.equal(line, undefined);
  });

  it('explains a jump into nowhere', () => {
    const crash = { code: 0xc0000096, module: 'unknown', address: 0x1affcc };
    assert.match(explainCrash(crash, program('ret')).message, /jumped to a place without code/);
  });

  it('names the import that Windows cannot find', () => {
    const imports = program('import printf msvcrt.dll', 'import prntf msvcrt.dll', 'nop');
    const { message, line } = explainCrash({ code: 0xc0000139 }, imports);
    assert.match(message, /msvcrt\.dll has no "prntf"/);
    assert.equal(line, 2);
    const known = explainCrash({ code: 0xc0000139 }, program('import printf msvcrt.dll'));
    assert.match(known.message, /names in your "import" lines/);
    assert.equal(known.line, undefined);
    const real = 'import my_printf msvcrt.dll printf ; mine';
    const box = explainCrash({ code: 0xc0000139 }, program(real, 'import MsgBox user32.dll'));
    assert.match(box.message, /^user32\.dll has no "MsgBox"/);
    assert.equal(box.line, 2);
    const two = program('import _itoa msvcrt.dll', 'import MsgBox user32.dll');
    assert.match(explainCrash({ code: 0xc0000139 }, two).message, /names in your "import" lines/);
    const other = explainCrash({ code: 0xc0000135 }, program('import f mscvrt.dll', 'nop'));
    assert.match(other.message, /\.dll file.*"import" lines/);
  });

  it('gives the reason when Windows did not say where', () => {
    const explain = (code: number) => explainCrash({ code }, program('nop'));
    assert.match(explain(0xc0000094).message, /^Division by zero: .*div or idiv/);
    assert.match(explain(0xc0000095).message, /does not fit/);
    assert.match(explain(0xc0000005).message, /memory that is not its own/);
    assert.match(explain(0xc0000374).message, /wrote over memory/);
    assert.match(explain(0xc0000420).message, /^Windows stopped the program\. .*C0000420/);
    assert.equal(explain(0xc0000094).line, undefined);
  });
});

describe('findWrongCalls', () => {
  const find = (...texts: Parameters<typeof program>) => findWrongCalls(program(...texts));

  it('warns about a C function that is called without brackets', () => {
    const [problem, ...others] = find(
      'import printf msvcrt.dll',
      ['.a: call  printf', 'E8(00000000)'],
      ['call [printf]', 'FF15[00000000]'],
    );
    assert.deepEqual(others, []);
    assert.equal(problem.line, 2);
    assert.equal(problem.severity, 'warning');
    assert.match(problem.message, /^Write "call \[printf\]"/);
    assert.deepEqual(problem.fixes, [{ file, find: 'call  printf', put: 'call [printf]' }]);
  });

  it('says nothing about other calls, or when the name stands for something else', () => {
    assert.deepEqual(find('import printf msvcrt.dll', ['call half', 'E8(00000000)']), []);
    const own: [string, string] = ['call printf', 'E8(00000000)'];
    assert.deepEqual(find('import printf msvcrt.dll', own, 'printf: ret'), []);
    assert.deepEqual(find('import printf msvcrt.dll', ['call printf', 'FF15[00000000]']), []);
  });
});
