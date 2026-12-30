/** A text in quotes, also one that is not closed. Only `text` can have \` inside. */
const text = /"[^"]*(?:"|$)|'[^']*(?:'|$)|`(?:\\.|[^`\\])*(?:`|$)/;

/** The code of a line, without the comment at its end. */
export function withoutComment(line: string): string {
  const parts = new RegExp(`${text.source}|;.*`, 'g');
  return line.replace(parts, (part) => (part.startsWith(';') ? '' : part));
}

/** The instructions and directives that can be on a line alone, where another word is a label. */
const standsAlone = new Set(
  `
  aaa aad aam aas cbw cdq clac clc cld clgi cli clts clzero cmc cmpsb cmpsd cmpsw cpuid cwd cwde
  daa das emms f2xm1 fabs fadd faddp fchs fclex fcmovb fcmovbe fcmove fcmovnb fcmovnbe fcmovne
  fcmovnu fcmovu fcom fcomi fcomip fcomp fcompp fcos fdecstp fdisi fdiv fdivp fdivr fdivrp femms
  feni ffree ffreep fincstp finit fld fld1 fldl2e fldl2t fldlg2 fldln2 fldpi fldz fmul fmulp fnclex
  fndisi fneni fninit fnop fpatan fprem fprem1 fptan frndint fscale fsetpm fsin fsincos fsqrt fst
  fstp fsub fsubp fsubr fsubrp ftst fucom fucomi fucomip fucomp fucompp fwait fxam fxch fxtract
  fyl2x fyl2xp1 getsec hlt icebp insb insd insw int01 int03 int1 int3 into invd invlpga iret iretd
  iretw lahf leave lfence loadall lock lodsb lodsd lodsw mfence monitor movsb movsd movsw mwait nop
  outsb outsd outsw pause popa popad popaw popf popfd popfw pusha pushad pushaw pushf pushfd pushfw
  rdmsr rdpmc rdtsc rdtscp rep repe repne repnz repz ret retf retn rsm sahf salc scasb scasd scasw
  sfence stac stc std sti stosb stosd stosw syscall sysenter sysexit sysret ud0 ud1 ud2 vmcall
  vmlaunch vmresume vmxoff vzeroall vzeroupper wait wbinvd wrmsr xend xgetbv xlat xlatb xsetbv xtest
  endstruc iend use16 use32 __sect__
  `
    .trim()
    .split(/\s+/),
);

/** The name of a label that is on a line without a colon, if it is one. */
export function loneLabel(line: string): string | undefined {
  const name = /^\s*([a-z_.?@][\w.$@?~#]*)\s*(?:;.*)?$/i.exec(line)?.[1];
  return name && !standsAlone.has(name.toLowerCase()) ? name : undefined;
}

/** The instruction of a line and what comes after it, without the label and a prefix such as `rep`. */
export function instructionOf(line: string): { name: string; operands: string } {
  const pattern = /^\s*(?:[\w.$@?~#]+\s*:)?\s*(?:(?:rep\w*|lock)\s+)?([a-z]\w*)?\s*(.*?)\s*$/i;
  const [, name = '', operands = ''] = pattern.exec(withoutComment(line)) ?? [];
  return { name: name.toLowerCase(), operands };
}

export interface Word {
  kind: 'name' | 'number' | 'text';
  text: string;
  /** The first column, counted from 0, and the one after the last. */
  start: number;
  end: number;
}

/** Finds the name, number or text at a column of a line. Comments have none. */
export function wordAt(line: string, column: number): Word | undefined {
  const words = new RegExp(`${text.source}|[%$]?[\\w.?@~#][\\w.$?@~#]*|\\$\\$?`, 'g');
  for (const match of withoutComment(line).matchAll(words)) {
    const [found] = match;
    const end = match.index + found.length;
    if (match.index <= column && column <= end) {
      if (/^["'`]/.test(found)) {
        return { kind: 'text', text: found, start: match.index, end };
      }
      if (/^\$?\d/.test(found)) {
        // A minus after another value is a subtraction.
        const before = line.slice(0, match.index);
        const isNegative = /(?:[,([=]|(?:^|:)\s*[a-z]\w*|\s(?:d[bwdqt]|equ))\s*-$/i.test(before);
        const start = isNegative ? match.index - 1 : match.index;
        return { kind: 'number', text: line.slice(start, end), start, end };
      }
      return /^%\d/.test(found)
        ? undefined
        : { kind: 'name', text: found, start: match.index, end };
    }
  }
  return undefined;
}

/** The ways to write a number in NASM, with the digits in the first group. */
const numbers: [pattern: RegExp, prefix: string][] = [
  [/^(?:0[xh]|\$(?=\d))([\da-f]+)$/, '0x'],
  [/^(\d[\da-f]*)[hx]$/, '0x'],
  [/^0[by]([01]+)$/, '0b'],
  [/^([01]+)[by]$/, '0b'],
  [/^0[oq]([0-7]+)$/, '0o'],
  [/^([0-7]+)[oq]$/, '0o'],
  [/^0[dt](\d+)$/, ''],
  [/^(\d+)[dt]?$/, ''],
];

/** The value of a number such as `0FFh`, or undefined if it is not a whole number. */
export function parseNumber(text: string): bigint | undefined {
  const digits = text.replace(/^-/, '').replaceAll('_', '').toLowerCase();
  for (const [pattern, prefix] of numbers) {
    const match = pattern.exec(digits);
    if (match) {
      const value = BigInt(prefix + match[1]);
      return text.startsWith('-') ? -value : value;
    }
  }
  return undefined;
}
