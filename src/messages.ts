import { dirname, resolve } from 'node:path';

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
        file: line ? resolve(dirname(source), file) : source,
        line: Number(line ?? 1),
        severity: severity === 'warning' ? 'warning' : 'error',
        message,
      });
    }
  }
  return problems;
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

function explain(reason: string, name: string | undefined): string {
  if (name === 'start') {
    return `${reason}: the program needs "global start" and a "start:" label where it begins.`;
  }
  if (name) {
    return `${reason}: say which library has it, for example "import ${name} msvcrt.dll".`;
  }
  if (reason.startsWith('Error writing to file')) {
    return `${reason}: the program may be still running, or the file is read-only.`;
  }
  return reason;
}

function findLine(code: string, name: string): number {
  const index = code.split(/\r?\n/).findIndex((text) => text.split(/[^\w.$@?~#]+/).includes(name));
  return Math.max(index, 0) + 1;
}
