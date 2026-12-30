import type { Fix } from './fixes';
import { findLine, type CodeLine } from './listing';
import type { Problem } from './messages';
import { declared, defines, sameName, type Source } from './modules';
import { cFunctions } from './msvcrt';
import { instructionOf } from './words';

/** What Windows knows about a crash. Without a module, it did not say where the crash was. */
export interface Crash {
  /** The exit code of the program, for example 0xc0000094. */
  code: number;
  /** The program itself, a .dll file, or "unknown". */
  module?: string;
  /** The address inside the module. */
  address?: number;
}

/** The files that a program was built from, and the address of their lines. */
export interface Program {
  parts: Source[];
  lines: CodeLine[];
}

export interface Explanation {
  message: string;
  /** The line that did it, if it is known. */
  file?: string;
  line?: number;
  fixes?: Fix[];
}

/** The exit codes of the usual crashes. */
const crashes = [
  0x80000003, 0xc0000005, 0xc000001d, 0xc0000094, 0xc0000095, 0xc0000096, 0xc00000fd, 0xc0000135,
  0xc0000139, 0xc0000374, 0xc0000409,
];

/**
 * Whether an exit code means a crash. A program that ends with `ret` leaves any value that was in
 * EAX, so another big number says nothing by itself.
 */
export function isCrash(code: number): boolean {
  return crashes.includes(code);
}

/** Says why a program crashed, on which line, and what to do about it. */
export function explainCrash(crash: Crash, program: Program): Explanation {
  const { message, ...place } = explain(crash, program);
  return { message: `${message} (Windows: ${crash.code.toString(16).toUpperCase()})`, ...place };
}

function explain({ code, module, address = 0 }: Crash, program: Program): Explanation {
  if (code === 0xc0000139 || code === 0xc0000135) {
    return explainImports(code, program);
  }
  const line = findLine(program.lines, address);
  if (!module || code === 0xc0000374 || code === 0xc0000409) {
    return { message: explainLine(code) };
  }
  if (/\.dll$/i.test(module) && code !== 0xc00000fd) {
    const example =
      sameName(module, 'msvcrt.dll') && code === 0xc0000005
        ? ' For example, scanf needs an address: "push dword n", not "push dword [n]".'
        : '';
    const message = `A function in ${module} got a wrong value. Check what you push before the call.`;
    return { message: message + example };
  }
  if (line && /\.exe$/i.test(module)) {
    const message = explainLine(code, line);
    return line.file ? { message, file: line.file, line: line.line } : { message };
  }
  // Without the lines of every file, this can still be a place with code.
  const isKnown = program.parts.every(({ file }) => program.lines.some((row) => row.file === file));
  return code !== 0xc00000fd && (isKnown || !/\.exe$/i.test(module))
    ? explainJump(program, /\.exe$/i.test(module) ? address : undefined)
    : { message: explainLine(code) };
}

/** Explains a crash that happened on a line, or on one that is not known. */
function explainLine(code: number, line?: CodeLine): string {
  // The names in a macro, such as %1, say nothing here.
  const text = line && !line.text.includes('%') ? line.text.replace(/^[\w.$@?~#]+\s*:\s*/, '') : '';
  const { name, operands } = instructionOf(text);
  const quoted = text ? `"${text}"` : 'this instruction';

  if (
    /^i?div$/.test(name) &&
    /^[abcd]h$/i.test(operands) &&
    /^c000009[45]$/.test(code.toString(16))
  ) {
    // Windows looks at the wrong register for these, so it can give the wrong reason.
    return `Either "${operands}" is 0 here, or the result does not fit in AL.`;
  }

  switch (code) {
    case 0xc0000094:
      return /^i?div$/.test(name)
        ? `Division by zero: "${operands}" is 0 here.`
        : 'Division by zero: the value after div or idiv is 0.';
    case 0xc0000095:
      return explainOverflow(name, quoted, line?.bytes ?? '');
    case 0xc0000005:
      return name === 'int'
        ? `${quoted} does not work in Windows programs. Use functions such as printf instead.`
        : `The program used memory that is not its own${isAligned.test(name) ? ', or the address is not a multiple of 16' : ''}.${explainAddress(name, text)}`;
    case 0xc0000096:
      return `Windows does not allow ${quoted} in a program.`;
    case 0xc000001d:
      return `The processor does not know ${quoted}.`;
    case 0xc00000fd:
      return 'The stack is full: a function calls itself without an end, or a loop pushes without a pop.';
    case 0x80000003:
      return `${text ? quoted : '"int3"'} works only in a debugger. Press F5 to debug the program.`;
    case 0xc0000374:
    case 0xc0000409:
      return 'The program wrote over memory that a function needs. Check that every text and array has enough room.';
    default:
      return 'Windows stopped the program.';
  }
}

/** Instructions that can only use an address that is a multiple of 16. */
const isAligned = /^(?!movu|movl|movh|v)\w+(ps|pd|dqa|ntdq)$/;

function explainAddress(name: string, text: string): string {
  const address = /\[[^\]]+\]/.exec(text)?.[0];
  const registers = [
    [/^lods[bwd]$/, 'ESI'],
    [/^(stos|scas)[bwd]$/, 'EDI'],
    [/^(movs|cmps)[bwd]$/, 'ESI and EDI'],
    [/^xlatb?$/, 'EBX and AL'],
    [/^leave$/, 'EBP'],
    [/^(push|pop|call|ret|enter)/, 'ESP'],
  ] as const;
  const used = registers.find(([pattern]) => pattern.test(name))?.[1];
  if (address) {
    return ` Check the address in "${address}".`;
  }
  return used ? ` Check ${used}.` : '';
}

/** A division puts its result in half of the registers that it divides. */
function explainOverflow(name: string, quoted: string, bytes: string): string {
  const [, before, opcode] = /^((?:66|67|2E|36|3E|26|64|65)*)(F[67])/.exec(bytes) ?? [];
  if (!opcode || !/^i?div$/.test(name)) {
    return 'The result of a division does not fit in its register.';
  }
  const [result, divided, upper, extend, bigger] =
    opcode === 'F6'
      ? ['AL', 'AX', 'ah', 'cbw', 'word']
      : before.includes('66')
        ? ['AX', 'DX:AX', 'dx', 'cwd', 'dword']
        : ['EAX', 'EDX:EAX', 'edx', 'cdq'];
  const instead = bigger ? ` If ${divided} is right, divide by a ${bigger}.` : '';
  const set = name === 'idiv' ? extend : `mov ${upper}, 0`;
  return `The result of ${quoted} does not fit in ${result}. It divides ${divided}, so set ${upper.toUpperCase()} first, usually with "${set}".${instead}`;
}

/** Explains a crash in a place that has no code. */
function explainJump({ parts, lines }: Program, address?: number): Explanation {
  // Without the brackets, the program jumps to a place in its own file.
  const wrong = address === undefined ? [] : findWrongCalls({ parts, lines });
  if (wrong.length > 0) {
    const [{ message, file, line, fixes }] = wrong;
    return wrong.length === 1 ? { message, file, line, fixes } : { message };
  }
  const last = lines
    .filter(({ file, end }) => file === parts[0].file && address !== undefined && end <= address)
    .at(-1);
  if (last && !isEnd(last, parts)) {
    return {
      message:
        'The program went past its last line. End it with "push dword 0" and "call [exit]". A function ends with "ret".',
      file: last.file,
      line: last.line,
    };
  }
  return {
    message:
      'The program jumped to a place without code. Check every "ret": the stack must be the same as when the function started.',
  };
}

/** Whether the program does not go on after a line, or the line has no instruction. */
function isEnd({ text }: CodeLine, parts: Source[]): boolean {
  const { name, operands } = instructionOf(text);
  if (/(^|\s)(d|res)[bwdqt]\s/i.test(text) || /^(jmp|ret[nf]?)$/.test(name)) {
    return true;
  }
  const [, called] = /^\[\s*([^\s\]]+)\s*\]$/.exec(operands) ?? [];
  const isImported = parts.some((part) => declared('import', part).includes(called));
  // Only some functions, such as exit and ExitProcess, do not come back.
  return name === 'call' && operands.startsWith('[') && (!isImported || /exit|abort/i.test(called));
}

/** Finds the `import` line that Windows cannot follow, if only one has a name that is not known. */
function explainImports(code: number, { parts }: Program): Explanation {
  if (code === 0xc0000135) {
    return { message: 'Windows did not find a .dll file from your "import" lines.' };
  }
  const strange = parts.flatMap(({ file, code: text }) =>
    text.split(/\r?\n/).flatMap((row, index) => {
      const [, own, dll, real] =
        /^\s*\[?\s*import\s+(\S+)\s+([^\s\];]+)(?:\s+([^\s\];]+))?/i.exec(row) ?? [];
      const name = real ?? own;
      return name && !(sameName(dll, 'msvcrt.dll') && cFunctions.has(name))
        ? [{ name, dll, file, line: index + 1 }]
        : [];
    }),
  );
  if (strange.length !== 1) {
    return { message: 'A .dll file does not have one of the names in your "import" lines.' };
  }
  const [{ name, dll, file, line }] = strange;
  return { message: `${dll} has no "${name}". Check the name.`, file, line };
}

/**
 * Finds calls such as `call printf`. An imported name is the place where Windows writes the address of
 * the function, so without brackets the program jumps to that place and crashes.
 */
export function findWrongCalls({ parts, lines }: Program): Problem[] {
  const imports = parts.flatMap((part) => declared('import', part));
  return lines.flatMap(({ file, line, text, bytes }) => {
    const [find, jump, name] = /\b(call|jmp)\s+([\w.$@?~#]+)$/i.exec(text) ?? [];
    // The machine code shows that the name does not stand for something else.
    if (!find || !imports.includes(name) || !/^E[89]\(/.test(bytes)) {
      return [];
    }
    if (parts.some((part) => defines(part, name))) {
      return [];
    }
    const put = `${jump} [${name}]`;
    const message = `Write "${put}": ${name} is imported, and without the brackets the program crashes here.`;
    return [{ file, line, severity: 'warning' as const, message, fixes: [{ file, find, put }] }];
  });
}
