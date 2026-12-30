import assert from 'node:assert/strict';
import { explainSize } from '../../sizes';

const file = 'C:\\a\\main.asm';
const data = `A db 1
a dw 5
b db 1, 2
c: dd 1
q DQ 1.0
t dt 1.0
list times 4 dw 0
space resd 3
h db 0
%define LEN 4
`;
const others = [
  { file: 'C:\\a\\other.asm', code: 'global shared\nshared db 1\nhidden db 1\n' },
  { file, code: '' },
];

/** What the user reads and can choose for a line that NASM needs a size for. */
function explain(text: string) {
  const code = `${data}${text}\n`;
  const line = code.split('\n').length - 1;
  const message = 'operation size not specified';
  const problem = { file, line, severity: 'error' as const, message };
  const { message: explained, fixes } = explainSize(problem, { file, code }, others);
  return {
    message: explained,
    find: fixes?.map((fix) => 'find' in fix && fix.find)[0],
    put: fixes?.map((fix) => 'put' in fix && fix.put),
  };
}

describe('explainSize', () => {
  it('uses the size that the variable has', () => {
    const { message, find, put } = explain('mov [a], 5');
    assert.equal(find, '[a]');
    assert.deepEqual(put, ['word [a]']);
    assert.equal(
      message,
      'Write "word [a]": NASM needs a size, and "a" is defined with dw. (NASM: operation size not specified)',
    );
    assert.deepEqual(explain('.x: inc [ b + ecx ] ; [a]').put, ['byte [ b + ecx ]']);
    assert.deepEqual(explain('push [c]').put, ['dword [c]']);
    assert.deepEqual(explain('again push [c]').put, ['dword [c]']);
    assert.deepEqual(explain('neg [list + eax * 2]').put, ['word [list + eax * 2]']);
    assert.deepEqual(explain('pop [es:space+LEN]').put, ['dword [es:space+LEN]']);
    assert.deepEqual(explain('fld [q]').put, ['qword [q]']);
    assert.deepEqual(explain('fstp [t]').put, ['tword [t]']);
    assert.deepEqual(explain('movzx eax, [b]').put, ['byte [b]']);
  });

  it('finds the size of a variable that another file shares', () => {
    assert.deepEqual(explain('mov [shared], 1').put, ['byte [shared]']);
    assert.equal(explain('mov [hidden], 1').put?.length, 3);
  });

  it('gives the sizes to choose from when the address does not say it', () => {
    const { message, put } = explain('cmp [eax], 5');
    assert.deepEqual(put, ['byte [eax]', 'word [eax]', 'dword [eax]']);
    assert.match(message, /^Write a size before "\[eax\]": byte, word or dword\. \(NASM/);
    assert.deepEqual(explain('push [esi]').put, ['dword [esi]', 'word [esi]']);
    assert.deepEqual(explain('movsx eax, [esi]').put, ['byte [esi]', 'word [esi]']);
    assert.deepEqual(explain('fadd [esi]').put, ['dword [esi]', 'qword [esi]']);
    assert.deepEqual(explain('fild [esi]').put, ['word [esi]', 'dword [esi]', 'qword [esi]']);
  });

  it('gives the choice too when the instruction cannot use the size of the variable', () => {
    assert.deepEqual(explain('mov [q], 5').put, ['byte [q]', 'word [q]', 'dword [q]']);
    assert.deepEqual(explain('movzx eax, [c]').put, ['byte [c]', 'word [c]']);
  });

  it('says how to push and pop a byte or a word, which would break the stack', () => {
    for (const [text, advice] of [
      ['push [b]', '"movzx eax, byte [b]" and "push eax"'],
      ['push [a]', '"movzx eax, word [a]" and "push eax"'],
      ['pop [b]', '"pop eax" and "mov [b], al"'],
      ['again: pop [a]', '"pop eax" and "mov [a], ax"'],
    ]) {
      const { message, put } = explain(text);
      assert.equal(put, undefined);
      assert.ok(message.startsWith(`Write ${advice}: `), message);
    }
  });

  it('does not guess for a macro, or from the letters of a number', () => {
    assert.equal(explain('my_macro [b]').put?.length, 3);
    assert.equal(explain('mov [ebx + 1b], 5').put?.length, 3);
    assert.equal(explain('mov [ebx + 0Ah], 5').put?.length, 3);
  });

  it('leaves other messages, and lines without an address, as they are', () => {
    assert.equal(explain('my_macro 5').message, 'operation size not specified');
    const other = { file, line: 1, severity: 'error' as const, message: 'something else' };
    assert.equal(explainSize(other, { file, code: 'mov [a], 5' }, []), other);
  });
});
