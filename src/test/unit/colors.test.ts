import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma';
import { INITIAL, parseRawGrammar, Registry, type IGrammar } from 'vscode-textmate';
import { template } from '../../template';

const root = join(__dirname, '../../..');
const path = join(root, 'syntaxes', 'nasm.tmLanguage.json');

/** The words that this test uses for the scopes in the grammar. */
const kinds: Record<string, string> = {
  'comment.line.semicolon': 'comment',
  'constant.numeric': 'number',
  'constant.other.placeholder': 'placeholder',
  'entity.name.function': 'name',
  'entity.name.namespace': 'segment name',
  'keyword.control.directive': 'directive',
  'keyword.control.flow': 'jump',
  'keyword.mnemonic': 'instruction',
  'keyword.operator': 'operator',
  'storage.modifier': 'segment option',
  'storage.type': 'size',
  'string.quoted': 'string',
  'string.unquoted.library': 'string',
  'support.type.register': 'register',
  'variable.other.definition': 'variable',
  'variable.parameter.preprocessor': 'macro parameter',
};

describe('the colors', () => {
  let grammar: IGrammar;

  before(async () => {
    const wasm = readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
    await loadWASM(new Uint8Array(wasm).buffer);
    const registry = new Registry({
      onigLib: Promise.resolve({
        createOnigScanner,
        createOnigString,
      }),
      loadGrammar: () => Promise.resolve(parseRawGrammar(readFileSync(path, 'utf8'), path)),
    });
    const loaded = await registry.loadGrammar('source.nasm32');
    assert.ok(loaded);
    grammar = loaded;
  });

  /** Every colored part of the code, for example `number: 32`. */
  function colors(code: string): string[] {
    const found: string[] = [];
    let state = INITIAL;
    for (const line of code.split('\n')) {
      const { tokens, ruleStack } = grammar.tokenizeLine(line, state);
      state = ruleStack;
      for (const { startIndex, endIndex, scopes } of tokens) {
        const scope = scopes[scopes.length - 1];
        const kind = Object.keys(kinds).find((name) => scope.startsWith(name));
        if (kind && line.slice(startIndex, endIndex).trim()) {
          found.push(`${kinds[kind]}: ${line.slice(startIndex, endIndex).trim()}`);
        }
      }
    }
    return found;
  }

  it('cover a program that uses the usual parts of NASM', () => {
    const code = `bits 32 ; comment
global start
extern exit, printf
import printf msvcrt.dll
segment data use32 class=data
    a dd 0FFh
    text db "n=%d", 0
segment code use32 class=code
start:
    mov eax, [a]
    push dword text
    call [printf]
    jnz .repeat`;
    assert.deepEqual(colors(code), [
      'directive: bits',
      'number: 32',
      'comment: ; comment',
      'directive: global',
      'name: start',
      'directive: extern',
      'name: exit',
      'name: printf',
      'directive: import',
      'name: printf',
      'string: msvcrt.dll',
      'directive: segment',
      'segment name: data',
      'segment option: use32',
      'segment option: class',
      'operator: =',
      'segment name: data',
      'variable: a',
      'size: dd',
      'number: 0FFh',
      'variable: text',
      'size: db',
      'string: "',
      'string: n=',
      'placeholder: %d',
      'string: "',
      'number: 0',
      'directive: segment',
      'segment name: code',
      'segment option: use32',
      'segment option: class',
      'operator: =',
      'segment name: code',
      'name: start',
      'instruction: mov',
      'register: eax',
      'instruction: push',
      'size: dword',
      'jump: call',
      'name: printf',
      'jump: jnz',
      'name: .repeat',
    ]);
  });

  it('do not depend on upper and lower case', () => {
    assert.deepEqual(colors('  MOV Eax, DWORD [ebx]'), [
      'instruction: MOV',
      'register: Eax',
      'size: DWORD',
      'register: ebx',
    ]);
    assert.deepEqual(colors('GLOBAL start'), ['directive: GLOBAL', 'name: start']);
  });

  it('leave a misspelled instruction plain', () => {
    assert.deepEqual(colors('  mvo eax, 1'), ['register: eax', 'number: 1']);
  });

  it('do not color words inside other names', () => {
    assert.deepEqual(colors('  mov [eax_saved], al2'), ['instruction: mov']);
    assert.deepEqual(colors('add_two:'), ['name: add_two']);
    assert.deepEqual(colors('.loop:'), ['name: .loop']);
    assert.deepEqual(colors('  mov [my.add], ecx'), ['instruction: mov', 'register: ecx']);
  });

  it('do not see a register as the name of a function', () => {
    assert.deepEqual(colors('  call eax'), ['jump: call', 'register: eax']);
    assert.deepEqual(colors('  jmp [ebx]'), ['jump: jmp', 'register: ebx']);
    assert.deepEqual(colors('  jmp short done'), ['jump: jmp', 'size: short', 'name: done']);
  });

  it('know every way to write a number, and no wrong one', () => {
    const right =
      '0 12 12d 0ffh 0FFh 0xFF 0hFF $0F 1010b 0b1010 1010y 17o 17q 0o17 1_000 1.5 1.5e3';
    assert.deepEqual(
      colors(`  dd ${right.split(' ').join(', ')}`).slice(1),
      right.split(' ').map((number) => `number: ${number}`),
    );
    assert.deepEqual(colors('  mov eax, FFh'), ['instruction: mov', 'register: eax']);
    assert.deepEqual(colors('  mov eax, 0FF'), ['instruction: mov', 'register: eax']);
    assert.deepEqual(colors('  mov eax, 12b'), ['instruction: mov', 'register: eax']);
  });

  it('end a string at its own quote, or at the end of the line', () => {
    assert.deepEqual(colors(`  db "it's; no comment", 1 ; yes`), [
      'size: db',
      'string: "',
      `string: it's; no comment`,
      'string: "',
      'number: 1',
      'comment: ; yes',
    ]);
    assert.deepEqual(colors(`  db 'open\n  nop`), [
      'size: db',
      `string: '`,
      'string: open',
      'instruction: nop',
    ]);
  });

  it('cover macros and include files', () => {
    assert.deepEqual(colors('%include "io.inc"'), [
      'directive: %include',
      'string: "',
      'string: io.inc',
      'string: "',
    ]);
    assert.deepEqual(colors('%macro print 2\n  push %1\n%%end:\n%endmacro'), [
      'directive: %macro',
      'name: print',
      'number: 2',
      'instruction: push',
      'macro parameter: %1',
      'name: %%end',
      'directive: %endmacro',
    ]);
    assert.deepEqual(colors('len equ $-text'), [
      'variable: len',
      'size: equ',
      'operator: $',
      'operator: -',
    ]);
  });

  it('show that a link comment does something', () => {
    assert.deepEqual(colors('; link: double.asm'), [
      'comment: ;',
      'directive: link:',
      'comment: double.asm',
    ]);
    assert.deepEqual(colors('; see link: double.asm'), ['comment: ; see link: double.asm']);
  });

  it('leave nothing plain in the template', () => {
    const plain = template
      .split('\n')
      .flatMap((line) => line.split(/[\s,[\]=:]+/))
      .filter((word) => word && !colors(template).some((color) => color.endsWith(`: ${word}`)));
    assert.deepEqual([...new Set(plain)], []);
  });

  it('know only instructions that NASM knows', () => {
    const text = readFileSync(path, 'utf8');
    const lists = [...text.matchAll(/"match": "\(\?<!\[[^"]*\?\]\)\(*\(\?i:([a-z0-9|]{100,})\)/g)];
    const words = lists.flatMap(([, list]) => list.split('|'));
    assert.ok(words.length > 500, `only ${words.length} instructions found in the grammar`);
    assert.equal(new Set(words).size, words.length, 'an instruction is there twice');
    const folder = mkdtempSync(join(tmpdir(), 'asm-colors-'));
    try {
      writeFileSync(join(folder, 'all.asm'), words.map((word) => ` ${word} a b\n`).join(''));
      const nasm = join(process.env.ASM_TOOLS ?? '', 'nasm', 'nasm.exe');
      const { stderr } = spawnSync(nasm, ['-fobj', 'all.asm'], { cwd: folder, encoding: 'utf8' });
      const unknown = [...stderr.matchAll(/:(\d+): error: parser: instruction expected/g)];
      assert.match(stderr, /end of line expected after operand/);
      assert.deepEqual(
        unknown.map(([, line]) => words[Number(line) - 1]),
        [],
      );
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
