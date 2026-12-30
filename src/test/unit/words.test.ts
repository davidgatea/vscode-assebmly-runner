import assert from 'node:assert/strict';
import { instructionOf, parseNumber, withoutComment, wordAt } from '../../words';

describe('withoutComment', () => {
  it('removes a comment, but not a semicolon inside a text', () => {
    assert.equal(withoutComment('mov eax, 1 ; one'), 'mov eax, 1 ');
    assert.equal(withoutComment('; all'), '');
    assert.equal(withoutComment(`a db "x;y", ';' ; "z`), `a db "x;y", ';' `);
    assert.equal(withoutComment('b db `\\`;`, 0;c'), 'b db `\\`;`, 0');
    assert.equal(withoutComment('c db "\\";d'), 'c db "\\"');
    assert.equal(withoutComment('no comment'), 'no comment');
    assert.equal(withoutComment(`d db "open ; still`), `d db "open ; still`);
  });
});

describe('instructionOf', () => {
  it('finds the instruction and its operands', () => {
    const cases: Record<string, [string, string]> = {
      '  MOV eax, [a] ; copy': ['mov', 'eax, [a]'],
      '.x: rep  movsb': ['movsb', ''],
      'start :nop': ['nop', ''],
      '  lock inc dword [n]': ['inc', 'dword [n]'],
      'only_label:': ['', ''],
      '; nothing': ['', ''],
      '%macro x 1': ['', '%macro x 1'],
    };
    for (const [line, [name, operands]] of Object.entries(cases)) {
      assert.deepEqual(instructionOf(line), { name, operands }, line);
    }
  });
});

describe('wordAt', () => {
  const at = (line: string, column = line.indexOf('|')) => {
    const word = wordAt(line.replace('|', ''), column);
    return word && [word.kind, word.text];
  };

  it('finds the name, number or text under the cursor', () => {
    assert.deepEqual(at('  m|ov eax, 5'), ['name', 'mov']);
    assert.deepEqual(at('  mov |eax, 5'), ['name', 'eax']);
    assert.deepEqual(at('  mov eax|, 5'), ['name', 'eax']);
    assert.deepEqual(at('  jmp .lo|op'), ['name', '.loop']);
    assert.deepEqual(at('  mov al, 0F|Fh'), ['number', '0FFh']);
    assert.deepEqual(at('  mov al, $0|F'), ['number', '$0F']);
    assert.deepEqual(at("  mov al, '|a'"), ['text', "'a'"]);
    assert.deepEqual(at('%inc|lude "a.inc"'), ['name', '%include']);
    assert.deepEqual(at('len equ |$ - msg'), ['name', '$']);
    assert.deepEqual(at('  add eax, %|1'), undefined);
  });

  it('sees the minus of a negative number, but not a subtraction', () => {
    assert.deepEqual(at('  mov al, -|1'), ['number', '-1']);
    assert.deepEqual(at('x: dd -|1'), ['number', '-1']);
    assert.deepEqual(at('x dd -|1'), ['number', '-1']);
    assert.deepEqual(at('x equ -|1'), ['number', '-1']);
    assert.deepEqual(at('.a: push -|1'), ['number', '-1']);
    assert.deepEqual(at('  mov al, [ebx + a -|1]'), ['number', '1']);
    assert.deepEqual(at('len equ $ - msg -|1'), ['number', '1']);
    assert.deepEqual(at('a db 3, -|5'), ['number', '-5']);
    assert.deepEqual(at('a db -|5'), ['number', '-5']);
    assert.deepEqual(at('  mov al, [a -|1]'), ['number', '1']);
    assert.deepEqual(at('b equ 7-|1'), ['number', '1']);
  });

  it('finds nothing in a comment or between words', () => {
    assert.equal(at('  mov eax, 5 ; m|ov'), undefined);
    assert.equal(at('  mov eax,  |  5'), undefined);
    assert.equal(at('|'), undefined);
  });
});

describe('parseNumber', () => {
  it('reads every way to write a number', () => {
    const cases: Record<string, bigint | undefined> = {
      '255': 255n,
      '0255d': 255n,
      '0d255': 255n,
      '0FFh': 255n,
      '0xff': 255n,
      '0hFF': 255n,
      $0ff: 255n,
      '1111_1111b': 255n,
      '0b11111111': 255n,
      '0y11': 3n,
      '377q': 255n,
      '0o377': 255n,
      '0b1h': 0xb1n,
      '0d5h': 0xd5n,
      '-1': -1n,
      '0xFFFF_FFFF_FFFF_FFFF': 0xffffffffffffffffn,
      '1.5': undefined,
      '12ab': undefined,
      '102b': undefined,
      '0x': 0n,
      '0x10b': 0x10bn,
      '08q': undefined,
      $1: 1n,
    };
    for (const [text, value] of Object.entries(cases)) {
      assert.equal(parseNumber(text), value, text);
    }
  });
});
