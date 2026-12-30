import { declared, sameName, type Source } from './modules';
import { loneLabel } from './words';

/** The line that defines a name. */
export interface Label {
  /** Counted from 1. */
  line: number;
  /** Counted from 0. */
  column: number;
  text: string;
  /** The comment lines right above it. */
  comment: string[];
}

const name = '[a-z_.?@][\\w.$@?~#]*';
const isMacro = new RegExp(
  `^\\s*%(?:i?x?define|i?assign|i?r?macro|i?defstr|i?deftok)\\s+(${name})`,
  'i',
);
const isConstant = new RegExp(`^\\s*(${name})\\s*(?::|\\s)\\s*equ\\b`, 'i');
/** A structure, a label, or a variable. The names that begin with a dot after it belong to it. */
const parents = [
  new RegExp(`^\\s*struc\\s+(${name})`, 'i'),
  new RegExp(`^\\s*(${name})\\s*:`, 'i'),
  new RegExp(`^\\s*(${name})\\s+(?:d[bwdqt]|res[bwdqt]|times)\\b`, 'i'),
];

function macrosIn(code: string): string[] {
  return code.split(/\r?\n/).flatMap((line) => isMacro.exec(line)?.[1] ?? []);
}

/**
 * Finds the line that defines a name. A local label such as `.next` belongs to the label above it, so
 * it is searched around the line `from`, counted from 1. `main.next` is its full name. `macros` are
 * the names that can be on a line alone without being a label.
 */
export function findLabel(
  code: string,
  wanted: string,
  from: number,
  macros = macrosIn(code),
): Label | undefined {
  const lines = code.split(/\r?\n/);
  const labels = lines.map((line) => {
    const lone = loneLabel(line);
    return (
      parents.map((pattern) => pattern.exec(line)?.[1]).find((found) => found) ??
      (lone && !macros.includes(lone) ? lone : undefined)
    );
  });
  const names = lines.map(
    (line, index) => isMacro.exec(line)?.[1] ?? isConstant.exec(line)?.[1] ?? labels[index],
  );
  const isParent = (index: number) =>
    names[index] !== undefined &&
    names[index] === labels[index] &&
    !isConstant.test(lines[index]) &&
    !names[index]?.startsWith('.');

  let first = 0;
  let local = wanted;
  const [, parent, rest] = /^([^.]+)(\..+)$/.exec(wanted) ?? [];
  if (parent) {
    first = names.indexOf(parent) + 1;
    local = rest;
  } else if (wanted.startsWith('.')) {
    first = Math.min(from, lines.length);
    while (first > 0 && !isParent(first - 1)) {
      first--;
    }
  }
  let last = lines.length;
  if (local.startsWith('.')) {
    last = first;
    while (last < lines.length && !isParent(last)) {
      last++;
    }
  }
  const index = names.indexOf(local, first);
  if (index < 0 || index >= last || (parent && first === 0)) {
    return undefined;
  }
  let above = index;
  while (above > 0 && /^\s*;/.test(lines[above - 1])) {
    above--;
  }
  return {
    line: index + 1,
    column: lines[index].indexOf(local),
    text: lines[index].trim(),
    comment: lines.slice(above, index).map((line) => line.trim()),
  };
}

/** Finds a name in a file, in the files that it includes, or in a file that shares it. */
export async function findDefinition(
  wanted: string,
  source: Source,
  from: number,
  files: {
    /** Reads the file of an `%include` line. */
    include: (path: string) => Promise<Source | undefined>;
    /** The assembly files in the same folder. */
    others: () => Promise<Source[]>;
  },
): Promise<(Label & { file: string }) | undefined> {
  const included = [source];
  // The list grows while the include files are read.
  for (const { code } of included) {
    for (const [, , path] of code.matchAll(/^[ \t]*%include[ \t]+(["'`])(.+?)\1/gim)) {
      const next = await files.include(path);
      if (next && !included.some(({ file }) => sameName(file, next.file))) {
        included.push(next);
      }
    }
  }
  const macros = included.flatMap(({ code }) => macrosIn(code));
  for (const { file, code } of included) {
    // A local label belongs to a label in its own file.
    const isHere = file === source.file || !wanted.startsWith('.');
    const found = isHere ? findLabel(code, wanted, from, macros) : undefined;
    if (found) {
      return { ...found, file };
    }
  }
  for (const { file, code } of await files.others()) {
    const isShared = !sameName(file, source.file) && declared('global', { code }).includes(wanted);
    const found = isShared ? findLabel(code, wanted, 1) : undefined;
    if (found) {
      return { ...found, file };
    }
  }
  return undefined;
}
