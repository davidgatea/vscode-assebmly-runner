import assert from 'node:assert/strict';
import { findDefinition, findLabel } from '../../symbols';

const code = `bits 32
%define SIZE 4
%macro print 1
%endmacro
global start
extern exit, half
segment data use32 class=data
  n dd 5 ; how many
; Holds the
; results.
list: times 10 dw 0
Len equ $ - list
buffer resb 16
struc point
  .x: resd 1
endstruc
segment code use32 class=code
start:
.next:
  loop .next
  mov eax, [n]
; Doubles EAX.
double:
.next: add eax, eax
  jmp .next
tail
  ret
`;
const lineOf = (text: string) => code.split('\n').indexOf(text) + 1;

describe('findLabel', () => {
  const find = (name: string, from = 1) => findLabel(code, name, from)?.line;

  it('finds variables, labels, constants and macros', () => {
    assert.equal(find('n'), lineOf('  n dd 5 ; how many'));
    assert.equal(find('list'), lineOf('list: times 10 dw 0'));
    assert.equal(find('Len'), lineOf('Len equ $ - list'));
    assert.equal(find('buffer'), lineOf('buffer resb 16'));
    assert.equal(find('double'), lineOf('double:'));
    assert.equal(find('tail'), lineOf('tail'));
    assert.equal(find('SIZE'), lineOf('%define SIZE 4'));
    assert.equal(find('print'), lineOf('%macro print 1'));
    assert.equal(find('point'), lineOf('struc point'));
  });

  it('does not take an instruction or a macro on its own line for a label', () => {
    const text = `%macro finish 0
%endmacro
start:
  je .found
  cdq
  pushad
%define SIX 6
  finish
five equ 5
six: equ 6
  loop .repeat
.found:
  nop
.repeat:
  ret
  finish`;
    for (const name of ['cdq', 'pushad', 'ret', 'nop']) {
      assert.equal(findLabel(text, name, 1), undefined, name);
    }
    assert.equal(findLabel(text, 'finish', 1)?.line, 1);
    assert.equal(findLabel(text, '.found', 4)?.line, 12);
    assert.equal(findLabel(text, '.repeat', 11)?.line, 14);
    assert.equal(findLabel(text, 'start.repeat', 1)?.line, 14);
  });

  it('does not find names that are only used, or written differently', () => {
    assert.equal(find('exit'), undefined);
    assert.equal(find('len'), undefined);
    assert.equal(find('constructor'), undefined);
  });

  it('finds the local label of the function that the cursor is in', () => {
    assert.equal(find('.next', lineOf('  loop .next')), lineOf('.next:'));
    assert.equal(find('.next', lineOf('  jmp .next')), lineOf('.next: add eax, eax'));
    assert.equal(find('.x', lineOf('  jmp .next')), undefined);
    assert.equal(find('start.next', lineOf('tail')), lineOf('.next:'));
    assert.equal(findLabel('.next:\nstart:', 'other.next', 1), undefined);
    assert.equal(find('point.x', lineOf('tail')), lineOf('  .x: resd 1'));
  });

  it('gives the line, the place of the name and the comment above', () => {
    assert.deepEqual(findLabel(code, 'list', 1), {
      line: lineOf('list: times 10 dw 0'),
      column: 0,
      text: 'list: times 10 dw 0',
      comment: ['; Holds the', '; results.'],
    });
    assert.equal(findLabel(code, 'n', 1)?.column, 2);
    assert.deepEqual(findLabel(code, 'n', 1)?.comment, []);
    assert.equal(findLabel(code.replaceAll('\n', '\r\n'), 'n', 1)?.text, 'n dd 5 ; how many');
  });
});

describe('findDefinition', () => {
  const main = { file: 'C:\\a\\main.asm', code: `%include "one.inc"\n${code}finish\n` };
  const files: Record<string, string> = {
    'C:\\a\\one.inc': '%include "deep\\two.inc"\n%include "main.asm"\nfirst equ 1\n',
    'C:\\a\\deep\\two.inc': '%include "deep\\three.inc"\nsecond equ 2\n.local: nop\n',
    'C:\\a\\deep\\three.inc': '%macro finish 0\n%endmacro\n',
    'C:\\a\\main.asm': main.code,
  };
  const others = [
    { file: 'C:\\a\\MAIN.asm', code: 'half:\nglobal half\n' },
    { file: 'C:\\a\\hidden.asm', code: 'half:\nother:\n' },
    { file: 'C:\\a\\half.asm', code: 'global half\nhalf:\n' },
  ];
  const find = async (name: string) => {
    const found = await findDefinition(name, main, 1, {
      include: (path) => {
        const file = `C:\\a\\${path}`;
        return Promise.resolve(files[file] ? { file, code: files[file] } : undefined);
      },
      others: () => Promise.resolve(others),
    });
    return found && [found.file, found.line];
  };

  it('looks in the file, in its include files and in the files that share the name', async () => {
    assert.deepEqual(await find('double'), ['C:\\a\\main.asm', lineOf('double:') + 1]);
    assert.deepEqual(await find('first'), ['C:\\a\\one.inc', 3]);
    assert.deepEqual(await find('second'), ['C:\\a\\deep\\two.inc', 2]);
    assert.deepEqual(await find('finish'), ['C:\\a\\deep\\three.inc', 1]);
    assert.deepEqual(await find('half'), ['C:\\a\\half.asm', 2]);
    assert.equal(await find('other'), undefined);
    assert.equal(await find('nothing'), undefined);
    assert.equal(await find('.local'), undefined);
  });
});
