import { basename, dirname, resolve } from 'node:path';

/** One error or warning, shown in the Problems panel. */
export interface Problem {
  file: string;
  /** Counted from 1. */
  line: number;
  severity: 'error' | 'warning';
  message: string;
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
  /^(ALINK v|All Rights Reserved|Loading file|matched (Externs|ComDefs)|Generating PE file|Warning, |$)/;

/**
 * Explains why ALINK failed. ALINK prints the reason between its progress lines and gives no line
 * numbers, so the line is the first one in the source that has the name.
 */
export function parseAlink(output: string, source: string, code: string): Problem[] {
  const reasons = output.split(/\r?\n/).filter((text) => !alinkProgress.test(text));
  if (reasons.length === 0) {
    reasons.push('ALINK could not create the .exe file and gave no reason.');
  }
  return reasons.map((reason) => {
    const name = /^Unresolved external (.+)$/.exec(reason)?.[1];
    return {
      file: source,
      line: name && name !== 'start' ? findLine(code, name) : 1,
      severity: 'error',
      message: explain(reason, name),
    };
  });
}

/** Says what to do first, because VS Code cuts a long message off in its popup. */
function explain(reason: string, name: string | undefined): string {
  if (name === 'start') {
    return `Add "global start" and a "start:" label. (ALINK: ${reason})`;
  }
  if (name) {
    return `Add "import ${name} msvcrt.dll" if it is a C function. (ALINK: ${reason})`;
  }
  if (reason.startsWith('Error writing to file')) {
    return `Close the program: its .exe is in use, or read-only. (ALINK: ${reason})`;
  }
  return reason;
}

function findLine(code: string, name: string): number {
  const index = code.split(/\r?\n/).findIndex((text) => text.split(/[^\w.$@?~#]+/).includes(name));
  return Math.max(index, 0) + 1;
}
