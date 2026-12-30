import { lineOf } from './fixes';
import { instructionHelp } from './instructions';
import type { Problem } from './messages';
import { declared, type Source } from './modules';
import { instructionOf, withoutComment } from './words';

/** The size of a value in memory, by the last letter of `dw`, `resw` and so on. */
const sizes = { b: 'byte', w: 'word', d: 'dword', q: 'qword', t: 'tword' };

/** The sizes that an instruction can use, for the ones that do not take a byte, word or dword. */
const special: [RegExp, string[]][] = [
  [/^(push|pop)$/, ['dword', 'word']],
  [/^mov[sz]x$/, ['byte', 'word']],
  [/^(fild|fistp|fisttp)$/, ['word', 'dword', 'qword']],
  [/^fi(add|subr?|mul|divr?|comp?|st)$/, ['word', 'dword']],
  [/^(fld|fstp)$/, ['dword', 'qword', 'tword']],
  [/^f(add|subr?|mul|divr?|comp?|st)$/, ['dword', 'qword']],
];

function isInstruction(name: string): boolean {
  return instructionHelp.has(name) || special.some(([names]) => names.test(name));
}

/**
 * Says which size to write in a line like `mov [a], 5`, where NASM does not know if 5 is a byte, a
 * word or a dword. The size comes from the line that defines the variable.
 */
export function explainSize(problem: Problem, source: Source, others: Source[]): Problem {
  const code = withoutComment(lineOf(source.code, problem.line));
  const address = /\[[^\]]+\]/.exec(code)?.[0];
  if (problem.message !== 'operation size not specified' || !address) {
    return problem;
  }
  const first = instructionOf(code);
  // A label can be without a colon.
  const { name } = isInstruction(first.name) ? first : instructionOf(first.operands);
  const instruction = isInstruction(name) ? name : '';
  const possible = special.find(([names]) => names.test(instruction))?.[1] ?? [
    'byte',
    'word',
    'dword',
  ];
  const variable = findVariable(address, source, others);
  const explain = (message: string) => `${message} (NASM: ${problem.message})`;

  if (/^(push|pop)$/.test(instruction) && /^(byte|word)$/.test(variable?.size ?? '')) {
    const copy =
      instruction === 'push'
        ? `"movzx eax, ${variable?.size} ${address}" and "push eax"`
        : `"pop eax" and "mov ${address}, ${variable?.size === 'byte' ? 'al' : 'ax'}"`;
    const why = 'every value on the stack should take 4 bytes';
    return { ...problem, message: explain(`Write ${copy}: ${why}.`) };
  }
  // A macro can use the address in any way.
  const isKnown = variable && instruction && possible.includes(variable.size);
  const fixes = (isKnown ? [variable.size] : possible).map((size) => ({
    file: source.file,
    find: address,
    put: `${size} ${address}`,
  }));
  const message = isKnown
    ? `Write "${fixes[0].put}": NASM needs a size, and "${variable.name}" is defined with ${variable.define}.`
    : `Write a size before "${address}": ${possible.slice(0, -1).join(', ')} or ${possible.at(-1)}.`;
  return { ...problem, message: explain(message), fixes };
}

/** Finds the first name in an address that is a variable, here or in a file that shares it. */
function findVariable(address: string, source: Source, others: Source[]) {
  for (const [name] of address.matchAll(/(?<![\w.$@?~#])[a-z_.?@][\w.$@?~#]*/gi)) {
    const shared = others.filter((other) => declared('global', other).includes(name));
    for (const { code } of [source, ...shared]) {
      const pattern = name.replace(/[^\w]/g, '\\$&');
      const define = new RegExp(
        // Names are case-sensitive, and the rest is not.
        `^[ \\t]*${pattern}(?:[ \\t]*:[ \\t]*|[ \\t]+)(?:[Tt][Ii][Mm][Ee][Ss][ \\t]+[^;\\r\\n]+?[ \\t]+)?([Dd]|[Rr][Ee][Ss])([BWDQTbwdqt])\\b`,
        'm',
      ).exec(code);
      if (define) {
        const letter = define[2].toLowerCase() as keyof typeof sizes;
        return { name, size: sizes[letter], define: `${define[1]}${letter}`.toLowerCase() };
      }
    }
  }
  return undefined;
}
