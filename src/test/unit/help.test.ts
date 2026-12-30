import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { helpFor, helpNames } from '../../help';
import { instructionHelp } from '../../instructions';
import { cFunctions } from '../../msvcrt';
import { run } from '../../processes';
import { wordAt } from '../../words';

/** The help for the word at the "|" in a line. */
function help(line: string): string {
  const word = wordAt(line.replace('|', ''), line.indexOf('|'));
  assert.ok(word, line);
  return helpFor(word) ?? '';
}

describe('helpFor', () => {
  it('explains instructions, in upper and lower case', () => {
    assert.match(help('  m|ul ebx'), /EDX:EAX = EAX \* EBX/);
    assert.match(help('  m|ul ebx'), /CF and OF/);
    assert.equal(help('  M|UL ebx'), help('  m|ul ebx'));
    assert.match(help('  l|ea eax, [ebx]'), /address/);
    assert.match(help('  r|ep movsb'), /ECX/);
  });

  it('explains every conditional jump, and the instructions like it', () => {
    assert.match(help('  j|g .x'), /greater.*with sign/s);
    assert.match(help('  j|g .x'), /ZF = 0 and SF = OF/);
    assert.match(help('  j|a .x'), /greater.*without sign/s);
    assert.match(help('  j|nae .x'), /CF = 1/);
    assert.match(help('  set|le al'), /ZF = 1 or SF ≠ OF/);
    assert.match(help('  cmov|z eax, ebx'), /ZF = 1/);
    const conditions =
      'a ae b be c e g ge l le na nae nb nbe nc ne ng nge nl nle no np ns nz o p pe po s z';
    for (const condition of conditions.split(' ')) {
      for (const start of ['j', 'set', 'cmov']) {
        assert.ok(helpNames().includes(start + condition), start + condition);
      }
    }
  });

  it('explains registers and their parts', () => {
    assert.match(help('  mov |ah, 1'), /Bits 8 to 15 of EAX/);
    assert.match(help('  mov |CX, 1'), /lower 16 bits of ECX/);
    assert.match(help('  mov |esp, 1'), /top of the stack/);
  });

  it('explains data, sizes and directives', () => {
    assert.match(help('a d|w 5'), /2 bytes/);
    assert.match(help('  mov wo|rd [a], 5'), /2 bytes/);
    assert.match(help('a times| 5 db 0'), /5 bytes/);
    assert.match(help('len equ |$ - a'), /address of this line/);
    assert.match(help('%inc|lude "a.inc"'), /file/);
    assert.match(help('segment data us|e32 class=data'), /32-bit/);
    assert.match(help('segment data use32 cl|ass=data'), /linker/);
    assert.match(help('%if|ndef DONE'), /%endif/);
  });

  it('shows how to call a C function', () => {
    const text = help('  call [prin|tf]');
    assert.match(text, /push dword format\n *call \[printf\]\n *add esp, 4 \* 2/);
    assert.match(help('  call [sca|nf]'), /address/);
    assert.match(help('  call [ex|it]'), /push dword 0\n *call \[exit\]/);
  });

  it('shows a number in every form', () => {
    const text = help('  mov al, 0F|Fh');
    assert.match(text, /Decimal \| 255/);
    assert.match(text, /Hex \| 0FFh/);
    assert.match(text, /Binary \| 1111_1111b/);
    assert.match(text, /byte with sign \| -1/i);
    assert.doesNotMatch(text, /word with sign/i);
    assert.match(help('  mov ax, 3|2768'), /word with sign \| -32768/i);
    assert.doesNotMatch(help('  mov al, |5'), /with sign|Character/);
    assert.match(help('  mov al, |65'), /Character \| 'A'/);
    assert.match(help('  mov al, |100h'), /Binary \| 1_0000_0000b/);
  });

  it('shows how a negative number is stored', () => {
    const text = help('  mov eax, -|2');
    assert.match(text, /Byte \| 0FEh/);
    assert.match(text, /Word \| 0FFFEh/);
    assert.match(text, /Dword \| 0FFFFFFFEh/);
    assert.doesNotMatch(help('  mov eax, -|200'), /Byte/);
  });

  it('shows the number behind a character', () => {
    assert.match(help("  mov al, '|a'"), /Decimal \| 97/);
    assert.match(help("  mov eax, '|ab'"), /Hex \| 6261h/);
    assert.equal(help('a db "|a long text"'), '');
  });

  it('says nothing about names that it does not know', () => {
    assert.equal(help('  my|_macro 5'), '');
    assert.equal(help('  constr|uctor'), '');
  });
});

describe('the help', () => {
  const grammar = readFileSync(join(__dirname, '../../../syntaxes/nasm.tmLanguage.json'), 'utf8');

  it('covers the instructions that programs use most', () => {
    const usual = `mov add sub mul imul div idiv inc dec neg adc sbb cbw cwd cwde cdq movzx movsx and or xor
      not test cmp shl sal shr sar rol ror rcl rcr jmp call ret loop loope loopne loopz loopnz jecxz
      jcxz push pop pushad popad pusha popa pushfd popfd pushf popf lea xchg xlatb lodsb lodsw lodsd
      stosb stosw stosd movsb movsw movsd cmpsb cmpsw cmpsd scasb scasw scasd rep repe repz repne
      repnz clc stc cmc cld std nop int int3 leave enter bt bts btr btc bsf bsr bswap lahf sahf fld
      fild fst fstp fist fistp fadd fsub fmul fdiv fsqrt finit cpuid rdtsc`;
    const missing = usual.split(/\s+/).filter((name) => !helpNames().includes(name));
    assert.deepEqual(missing, []);
  });

  it('is about instructions that have a color', () => {
    const plain = [...instructionHelp.keys()].filter(
      (name) => !new RegExp(`[^a-z0-9]${name}[^a-z0-9]`).test(grammar),
    );
    assert.deepEqual(plain, []);
  });

  const tools = process.env.ASM_TOOLS;
  (tools ? it : it.skip)('has only examples that NASM accepts', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'asm help '));
    try {
      const names = 'value other format text size address name mode file function'.split(' ');
      const externs = [...cFunctions, ...names].join(', ');
      for (const name of helpNames()) {
        const text = helpFor({ kind: 'name', text: name, start: 0, end: 0 }) ?? '';
        const examples = [...text.matchAll(/```nasm\n(.*?)```/gs)].map(([, code]) => code);
        assert.ok(examples.length > 0 || !/^[a-z]{3,}$/.test(name) || text.length < 200, name);
        for (const example of examples) {
          const wrap = /^(bits|global|extern|import|segment|section|%|struc)/m.test(example);
          const lines = `bits 32
${wrap ? '' : `extern ${externs}\nsegment code use32\nmain:`}
${example}
`;
          writeFileSync(join(folder, 'example.inc'), '');
          writeFileSync(join(folder, 'a.asm'), lines);
          const { stderr } = await run(
            join(tools ?? '', 'nasm', 'nasm.exe'),
            ['-fobj', 'a.asm'],
            folder,
          );
          assert.equal(stderr, '', `${name}:\n${lines}`);
        }
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
