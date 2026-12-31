import { basename, dirname, resolve } from 'node:path';
import { addText, insertions, isCode, missingLines, type Fix } from './fixes';
import { declared, type Advice, type Source } from './modules';
import { cFunctions } from './msvcrt';

/** One error or warning, shown in the Problems panel. */
export interface Problem {
  file: string;
  /** Counted from 1. */
  line: number;
  severity: 'error' | 'warning';
  message: string;
  fixes?: Fix[];
}

/** Reads what NASM prints, for example `main.asm:8: error: expression syntax error`. */
export function parseNasm(output: string, source: string): Problem[] {
  const problems: Problem[] = [];
  for (const text of output.split(/\r?\n/)) {
    const match = /^(.+?):(?:(\d+):)? (warning|error|fatal|panic): (.+)$/.exec(text);
    if (match) {
      const [, file, line, severity, message] = match;
      problems.push({
        file: line ? findFile(file, source) : source,
        line: Number(line ?? 1),
        severity: severity === 'warning' ? 'warning' : 'error',
        message,
      });
    }
  }
  return problems;
}

/**
 * Turns a name from NASM into a full path. NASM prints names in the Windows code page, so accents can
 * arrive as "\ufffd". Those stand for any letter when comparing with the name of the source.
 */
function findFile(name: string, source: string): string {
  const file = resolve(dirname(source), name);
  const parts = basename(file).split(/\ufffd+/);
  const pattern = parts.map((part) => part.replace(/[^\w]/g, '\\$&')).join('.+');
  return parts.length > 1 && new RegExp(`^${pattern}$`).test(basename(source)) ? source : file;
}

/** What ALINK prints even when all is well. */
const alinkProgress =
  /^(ALINK v|All Rights Reserved|Loading file|matched (Externs|ComDefs)|Generating (map|PE) file|Warning, |$)/;

/**
 * Explains why ALINK failed. ALINK prints the reason between its progress lines and gives no line
 * numbers, so the line is the first one in the sources that has the name. `advice` replaces the usual
 * advice for a name.
 */
export function parseAlink(
  output: string,
  sources: Source[],
  advice = new Map<string, Advice>(),
): Problem[] {
  const reasons = output.split(/\r?\n/).filter((text) => !alinkProgress.test(text));
  if (reasons.length === 0) {
    reasons.push('ALINK could not create the .exe file and gave no reason.');
  }
  return reasons.map((reason) => {
    const name = /^(?:Unresolved external|Duplicate public symbol) (.+)$/.exec(reason)?.[1];
    const place =
      name && name !== 'start' ? findName(sources, name) : { source: sources[0], line: 1 };
    const { message, fixes } = (name && advice.get(name)) || explain(reason, name, place.source);
    return {
      file: place.source.file,
      line: place.line,
      severity: 'error',
      message: message === reason ? reason : `${message} (ALINK: ${reason})`,
      ...(fixes && { fixes }),
    };
  });
}

/** The names that ALINK did not find in any file. */
export function unresolved(output: string): string[] {
  return [...output.matchAll(/^Unresolved external (.+?)\r?$/gm)].map(([, name]) => name);
}

/** Says what to do first, because VS Code cuts a long message off in its popup. */
function explain(reason: string, name: string | undefined, { file, code }: Source): Advice {
  if (name && reason.startsWith('Duplicate')) {
    return { message: `Rename "${name}" in one of the files: it is global in more than one.` };
  }
  if (name === 'start') {
    const add = missingLines(code, ['global start', 'start:']);
    // A file that shares something else is a part of a program, for example one in C.
    const isPart = declared('global', { code }).some((other) => other !== 'start');
    const fixes = !isPart && insertions(code, add) ? [{ file, add }] : undefined;
    return { message: `${addText(add)}.`, fixes };
  }
  if (name && cFunctions.has(name)) {
    const add = [`import ${name} msvcrt.dll`];
    return { message: `${addText(add)}.`, fixes: [{ file, add }] };
  }
  if (name) {
    return {
      message: `Add "import ${name} msvcrt.dll" if it is a C function, or "global ${name}" to the file that has it.`,
    };
  }
  if (reason.startsWith('Error writing to file')) {
    return { message: 'Close the program: its .exe is in use, or read-only.' };
  }
  return { message: reason };
}

/**
 * NASM makes 16-bit code without "bits 32", also in a segment with "use32". It says nothing about it,
 * and the program crashes when it starts. An include file can have the line too.
 */
export function findMissingBits({ file, code }: Source): Problem | undefined {
  const add = ['bits 32'];
  const line = code.split(/\r?\n/).findIndex((text) => isCode.test(text)) + 1;
  if (line === 0 || /^\s*%include\b/im.test(code) || missingLines(code, add).length === 0) {
    return undefined;
  }
  const message = `${addText(add)}: without it, the program crashes when it starts.`;
  return { file, line, severity: 'error', message, fixes: [{ file, add }] };
}

/**
 * Says how to use a name that NASM does not know in `source`, if it is a C function or if another
 * file in the folder has it.
 */
export function explainUndefined(
  problem: Problem,
  source: Source,
  isElsewhere: (name: string) => boolean,
): Problem {
  const name = /^symbol `(.+)' (?:undefined|not defined)/.exec(problem.message)?.[1];
  if (!name) {
    return problem;
  }
  const lines = [`extern ${name}`];
  if (!isElsewhere(name)) {
    if (!cFunctions.has(name)) {
      return problem;
    }
    lines.push(`import ${name} msvcrt.dll`);
  }
  const add = missingLines(source.code, lines);
  if (add.length === 0) {
    return problem;
  }
  const message = `${addText(add)}. (NASM: ${problem.message})`;
  return { ...problem, message, fixes: [{ file: source.file, add }] };
}

/** The first line that has the name, in the first file that has it. */
function findName(sources: Source[], name: string): { source: Source; line: number } {
  for (const source of sources) {
    const lines = source.code.split(/\r?\n/);
    const index = lines.findIndex((text) => text.split(/[^\w.$@?~#]+/).includes(name));
    if (index >= 0) {
      return { source, line: index + 1 };
    }
  }
  return { source: sources[0], line: 1 };
}
