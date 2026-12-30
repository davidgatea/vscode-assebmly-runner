import { basename, dirname, resolve } from 'node:path';
import type { Source } from './modules';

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
 * numbers, so the line is the first one in the sources that has the name. `advice` replaces the usual
 * advice for a name.
 */
export function parseAlink(
  output: string,
  sources: Source[],
  advice = new Map<string, string>(),
): Problem[] {
  const reasons = output.split(/\r?\n/).filter((text) => !alinkProgress.test(text));
  if (reasons.length === 0) {
    reasons.push('ALINK could not create the .exe file and gave no reason.');
  }
  return reasons.map((reason) => {
    const name = /^(?:Unresolved external|Duplicate public symbol) (.+)$/.exec(reason)?.[1];
    const known = name && advice.get(name);
    return {
      ...(name && name !== 'start' ? findName(sources, name) : { file: sources[0].file, line: 1 }),
      severity: 'error',
      message: known ? `${known} (ALINK: ${reason})` : explain(reason, name),
    };
  });
}

/** The names that ALINK did not find in any file. */
export function unresolved(output: string): string[] {
  return [...output.matchAll(/^Unresolved external (.+?)\r?$/gm)].map(([, name]) => name);
}

/** Says what to do first, because VS Code cuts a long message off in its popup. */
function explain(reason: string, name: string | undefined): string {
  if (name && reason.startsWith('Duplicate')) {
    return `Rename "${name}" in one of the files: it is global in more than one. (ALINK: ${reason})`;
  }
  if (name === 'start') {
    return `Add "global start" and a "start:" label. (ALINK: ${reason})`;
  }
  if (name) {
    return `Add "import ${name} msvcrt.dll" if it is a C function, or "global ${name}" to the file that has it. (ALINK: ${reason})`;
  }
  if (reason.startsWith('Error writing to file')) {
    return `Close the program: its .exe is in use, or read-only. (ALINK: ${reason})`;
  }
  return reason;
}

/** The first line that has the name, in the first file that has it. */
function findName(sources: Source[], name: string): { file: string; line: number } {
  for (const { file, code } of sources) {
    const lines = code.split(/\r?\n/);
    const index = lines.findIndex((text) => text.split(/[^\w.$@?~#]+/).includes(name));
    if (index >= 0) {
      return { file, line: index + 1 };
    }
  }
  return { file: sources[0].file, line: 1 };
}
