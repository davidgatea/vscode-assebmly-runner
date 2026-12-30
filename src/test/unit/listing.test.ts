import assert from 'node:assert/strict';
import { codeLines, findLine, isSameCode, type CodeLine } from '../../listing';

const map = `SEGMENT data PUBLIC USE32 BYTE 'data'
  at 00000000, length 00000007
SEGMENT code PUBLIC USE32 BYTE 'code'
  at 00001000, length 0000004D

publics:
half at code:00000034
start at code:00000000
twice at code:00000019

 1 imports:
exit=msvcrt.dll:exit(0)
`.replaceAll('\n', '\r\n');

const main = {
  file: 'C:\\lab\\main.asm',
  code: 'global start\nextern exit, twice, half\n',
  listing: `     7                                  segment code use32 class=code
     8                                  start:
     9 00000000 FF35[00000000]            push dword [v]
    10 00000006 E8(00000000)              call twice
    11 0000000B E8(00000000)              call half
    12 00000010 6A00                      push dword 0
    13 00000012 FF15[00000000]            call [exit]
`,
};
const one = {
  file: 'C:\\lab\\one.asm',
  code: 'global twice\n',
  listing: `     3                                  segment data use32 class=data
     9 00000000 01                      w db 1
    10 00000001 <res 00000002>          resb 2
    11                                  segment code use32 class=code
    12 00000000 C3                      helper: ret
    13 00000001 8B442404                twice: mov eax, [esp+4]
    14                                    three 7
    14 00000005 83C007              <1>  add eax, %1
    14 00000008 90                  <1>  nop
    15 0000000C 90<rept>                  times 3 nop
    16 0000000F 01C0                      add eax, eax
    17 00000011 C20400                    ret 4
`,
};
const two = {
  file: 'C:\\lab\\two.asm',
  code: 'global half\n',
  listing: `     3                                  segment code public code use32
     4                                  %include "inc.inc"
     1                              <1> half2:
     2 00000000 B900000000          <1>   mov ecx, 0
     3 00000005 F7F1                <1>   div ecx
     4 00000007 C3                  <1>   ret
     7                                  %if 0
     8                                   mov eax, 9
     9                                  %endif
    10                                  half:
    11 00000008 90                        nop ; comment
    16 00000013 010203040506070809-       db 1,2,3,4,5,6,7,8,9,10,11,12,13
    16 0000001C 0A0B0C0D${'           '}
    17 00000020 C3                        ret
`,
};

const place = (lines: CodeLine[], offset: number) => {
  const found = findLine(lines, offset);
  return found && [found.file.slice('C:\\lab\\'.length), found.line, found.text];
};

describe('codeLines', () => {
  const include = (path: string) => (path === 'none.inc' ? '' : `C:\\lab\\${path}`);
  const lines = codeLines([main, one, two], map, include);
  /** The lines of one file whose code has only `start` for the linker. */
  const read = (listing: string, segment = 'code') =>
    codeLines([{ ...main, code: '', listing }], map.replaceAll(/\bcode\b/g, segment), include);

  it('finds the line of an address in the program', () => {
    assert.deepEqual(place(lines, 0x2000), ['main.asm', 9, 'push dword [v]']);
    assert.deepEqual(place(lines, 0x2012), ['main.asm', 13, 'call [exit]']);
  });

  it('knows where the code of the other files begins', () => {
    assert.deepEqual(place(lines, 0x2018), ['one.asm', 12, 'helper: ret']);
    assert.deepEqual(place(lines, 0x2018 + 0xf), ['one.asm', 16, 'add eax, eax']);
    assert.deepEqual(place(lines, 0x202c + 0x20), ['two.asm', 17, 'ret']);
  });

  it('uses the line that calls a macro, and the line inside an include file', () => {
    assert.deepEqual(place(lines, 0x2018 + 0x8), ['one.asm', 14, 'nop']);
    assert.deepEqual(place(lines, 0x202c + 0x5), ['inc.inc', 3, 'div ecx']);
    assert.deepEqual(place(lines, 0x202c + 0x8), ['two.asm', 11, 'nop']);
  });

  it('finds an address in the middle of a line that takes more space', () => {
    assert.deepEqual(place(lines, 0x2018 + 0xe), ['one.asm', 15, 'times 3 nop']);
    assert.deepEqual(place(lines, 0x202c + 0x1d)?.slice(0, 2), ['two.asm', 16]);
  });

  it('finds nothing for an address without code', () => {
    assert.equal(findLine(lines, 0x204d), undefined);
    assert.equal(findLine(lines, 0x3048), undefined);
    assert.equal(findLine(lines, 0), undefined);
  });

  it('is not confused by a segment that the program does not use', () => {
    const listing = `     1                                  %ifndef OTHER
     2                                  segment code use32 class=code
     3                                  %else
     4                                  section .text
     5                                  %endif
     6                                  %macro text 1
     7                                    [section data]
     8                                    start: db %1
     9                                    __SECT__
    10                                  %endmacro
    11                                  start:
    12 00000000 90                        nop
    13                                    text 5
    13                              <1>  [section data]
    13 00000000 05                  <1>  db %1
    13                              <1>  __SECT__
    14 00000001 C3                        ret
`;
    const found = codeLines([{ ...main, listing }], map, include);
    assert.deepEqual(place(found, 0x2000), ['main.asm', 12, 'nop']);
    assert.deepEqual(place(found, 0x2001), ['main.asm', 14, 'ret']);
  });

  it('does not mix up a file with its include files when NASM warns there', () => {
    const found = read(`     1                                  global start
     2                                  segment code
     3                                  %include "a.inc"
     1                              <1> half
     1          ******************  <1>  warning: label alone on a line without a colon
     2 00000000 F7F1                <1>   div ecx
     4                                  start:
     4          ******************       warning: something else
     5 00000002 90                        nop
`);
    assert.deepEqual(place(found, 0x1ffe), ['a.inc', 2, 'div ecx']);
    assert.deepEqual(place(found, 0x2000), ['main.asm', 5, 'nop']);
  });

  it('does not take the fields of a structure for code', () => {
    const found = read(`     1                                  global start
     2                                  segment code use32
     3                                  start:
     4 00000000 90                        nop
     5                                  struc point
     6 00000000 <res 00000004>          .x: resd 1
     7                                  endstruc
     8 00000001 F7F1                      div ecx
     9                                  absolute 0
    10 00000000 <res 00000004>          y resd 1
`);
    assert.deepEqual(
      found.map(({ line }) => line),
      [4, 8],
    );
  });

  it('finds "start" without a colon, in an include file and in a macro', () => {
    for (const row of [
      '     3                                  start',
      '     3                                  start: ; here',
      '     3                              <1>  start:',
    ]) {
      const found = read(`     1                              <1> global start
     2                                  segment code
${row}
     4 00000005 90                        nop
`);
      assert.deepEqual(place(found, 0x2000), ['main.asm', 4, 'nop'], row);
    }
    const found = read(`     1                                  global start
     2                                  segment code
     3 00000005 90                      start nop
`);
    assert.deepEqual(place(found, 0x2000), ['main.asm', 3, 'start nop']);
  });

  it('knows a segment with a dot, and the one that a file has without a segment line', () => {
    const rows = `     3                                  start:
     4 00000000 90                        nop
`;
    const start = '     1                                  global start\n';
    const text = `${start}     2                                  section .text\n${rows}`;
    assert.deepEqual(place(read(text, 'text'), 0x2000), ['main.asm', 4, 'nop']);
    const none = read(start + rows, '__NASMDEFSEG');
    assert.deepEqual(place(none, 0x2000), ['main.asm', 4, 'nop']);
  });

  it('finds the line inside a %rep', () => {
    const found = read(`     1                                  global start
     2                                  segment code
     3                                  start:
     4                                  %rep 2
     5                                    nop
     6                                    twice eax
     7                                  %endrep
     7 00000000 90                  <1>  nop
     7                              <1>  twice eax
     7 00000001 01C0                <2>  add %1, %1
     7 00000003 90                  <1>  nop
     8 00000004 C3                        ret
`);
    assert.deepEqual(place(found, 0x2000), ['main.asm', 5, 'nop']);
    assert.deepEqual(place(found, 0x2001), ['main.asm', 6, 'add %1, %1']);
    assert.deepEqual(place(found, 0x2003), ['main.asm', 5, 'nop']);
    assert.deepEqual(place(found, 0x2004), ['main.asm', 8, 'ret']);
  });

  it('does not guess the name of an include file', () => {
    for (const name of ['LIB', '"none.inc"']) {
      const found = read(`     1                                  global start
     2                                  segment code
     3                                  start:
     4                                  %include ${name}
     9 00000000 F7F1                <1>   div ecx
     5 00000002 90                        nop
`);
      assert.equal(findLine(found, 0x2000)?.file, '');
      assert.deepEqual(place(found, 0x2002), ['main.asm', 5, 'nop']);
    }
  });

  it('leaves out a file that hides a part of its listing', () => {
    const hidden = `${main.listing}    14                                  [list -]\n`;
    assert.deepEqual(codeLines([{ ...main, listing: hidden }], map, include), []);
  });

  it('leaves out a file when it is not clear where its code is', () => {
    const twice = map.replace(
      /publics:/,
      "SEGMENT code PUBLIC USE32 BYTE 'x'\r\n  at 00002000\r\n$&",
    );
    assert.deepEqual(codeLines([main], twice, include), []);
    assert.deepEqual(codeLines([{ ...main, code: '' }], map, include), []);
    assert.deepEqual(codeLines([main], '', include), []);
  });
});

describe('isSameCode', () => {
  it('compares the bytes of the lines with the ones in the .exe', () => {
    // A header with one section: the bytes at 0x200 of the file are at 0x1000 of the program.
    const exe = Buffer.alloc(0x210);
    exe.writeUInt32LE(0x40, 0x3c);
    exe.writeUInt16LE(1, 0x46);
    exe.writeUInt16LE(0xe0, 0x54);
    exe.writeUInt32LE(0x1000, 0x138 + 12);
    exe.writeUInt32LE(0x10, 0x138 + 16);
    exe.writeUInt32LE(0x200, 0x138 + 20);
    exe.write('90ff3500104000c3', 0x200, 'hex');
    const line = (start: number, bytes: string) => ({
      file: 'a.asm',
      line: 1,
      text: '',
      bytes,
      start,
      end: start + 1,
    });
    const right = [line(0x1000, '90'), line(0x1001, 'FF35[00000000]'), line(0x1007, 'C3')];
    assert.equal(isSameCode(right, exe), true);
    assert.equal(isSameCode([...right, line(0x1008, '<res 00000004>')], exe), true);
    assert.equal(isSameCode([...right, line(0x1006, 'C3')], exe), false);
    assert.equal(isSameCode([line(0x5000, '90')], exe), false);
    assert.equal(isSameCode([line(0x1000, '90')], Buffer.from('no exe')), false);
  });
});
