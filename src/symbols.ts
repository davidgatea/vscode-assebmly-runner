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

type Kind = 'label' | 'variable' | 'structure' | 'constant' | 'macro';

/** A name in the outline of a file. */
export interface Item {
  name: string;
  kind: Kind;
  /** Counted from 1. */
  line: number;
  last: number;
  /** The names that begin with a dot after it. */
  children: Item[];
}

const name = '[a-z_.?@][\\w.$@?~#]*';
const isMacro = new RegExp(
  `^\\s*%(?:i?x?define|i?assign|i?r?macro|i?defstr|i?deftok)\\s+(${name})`,
  'i',
);
const isConstant = new RegExp(`^\\s*(${name})\\s*(?::|\\s)\\s*equ\\b`, 'i');
const isStructure = new RegExp(`^\\s*struc\\s+(${name})`, 'i');
const isVariable = new RegExp(
  `^\\s*(${name})\\s*(?::|\\s)\\s*(?:d[bwdqt]|res[bwdqt]|times)\\b`,
  'i',
);
const isLabel = new RegExp(`^\\s*(${name})\\s*:`, 'i');
const isSegment = /^\s*\[?\s*(?:segment|section)\b/i;

export function macrosIn(code: string): string[] {
  return code.split(/\r?\n/).flatMap((line) => isMacro.exec(line)?.[1] ?? []);
}

/** The name that a line defines. `macros` can be on a line alone without being a label. */
function definedIn(line: string, macros: string[]): { name: string; kind: Kind } | undefined {
  const patterns: [RegExp, Kind][] = [
    [isMacro, /^\s*%i?r?macro\b/i.test(line) ? 'macro' : 'constant'],
    [isConstant, 'constant'],
    [isStructure, 'structure'],
    [isVariable, 'variable'],
    [isLabel, 'label'],
  ];
  for (const [pattern, kind] of patterns) {
    const found = pattern.exec(line)?.[1];
    if (found) {
      return { name: found, kind };
    }
  }
  const lone = loneLabel(line);
  return lone && !macros.includes(lone) ? { name: lone, kind: 'label' } : undefined;
}

/** Whether the names that begin with a dot after this one belong to it. */
function isParent(found: { name: string; kind: Kind } | undefined): boolean {
  return (
    found !== undefined &&
    !found.name.startsWith('.') &&
    ['label', 'variable', 'structure'].includes(found.kind)
  );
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
  const found = lines.map((line) => definedIn(line, macros));
  const names = found.map((item) => item?.name);

  let first = 0;
  let local = wanted;
  const [, parent, rest] = /^([^.]+)(\..+)$/.exec(wanted) ?? [];
  if (parent) {
    first = names.indexOf(parent) + 1;
    local = rest;
  } else if (wanted.startsWith('.')) {
    first = Math.min(from, lines.length);
    while (first > 0 && !isParent(found[first - 1])) {
      first--;
    }
  }
  let last = lines.length;
  if (local.startsWith('.')) {
    last = first;
    while (last < lines.length && !isParent(found[last])) {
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

/** Everything that a file defines, in the order of its lines. `macros` is as in `findLabel`. */
export function outline(code: string, macros = macrosIn(code)): Item[] {
  const lines = code.split(/\r?\n/);
  const items: Item[] = [];
  /** The names that go on until the next one, such as a label and the code after it. */
  let open: Item[] = [];
  let macro: Item | undefined;
  const close = (end: number) => {
    let last = end;
    while (last > 0 && /^\s*(;.*)?$/.test(lines[last - 1])) {
      last--;
    }
    open.forEach((item) => (item.last = last));
    open = [];
  };
  lines.forEach((text, index) => {
    const found = definedIn(text, macros);
    const [parent] = open;
    if (isSegment.test(text)) {
      close(index);
    } else if (/^\s*endstruc\b/i.test(text)) {
      close(index + 1);
    } else if (macro && /^\s*%endm(acro)?\b/i.test(text)) {
      macro.last = index + 1;
      macro = undefined;
    }
    if (!found) {
      return;
    }
    const item: Item = { ...found, line: index + 1, last: index + 1, children: [] };
    if (found.name.startsWith('.') && parent) {
      parent.children.push(item);
      return;
    }
    if (isParent(found)) {
      close(index);
      open = [item];
    }
    if (found.kind === 'macro') {
      macro = item;
    }
    items.push(item);
  });
  close(lines.length);
  return items;
}

/** A file and all the files that it includes. `read` gets the path of an `%include` line. */
export async function withIncludes(
  source: Source,
  read: (path: string) => Promise<Source | undefined>,
): Promise<Source[]> {
  const included = [source];
  // The list grows while the include files are read.
  for (const { code } of included) {
    for (const [, , path] of code.matchAll(/^[ \t]*%include[ \t]+(["'`])(.+?)\1/gim)) {
      const next = await read(path);
      if (next && !included.some(({ file }) => sameName(file, next.file))) {
        included.push(next);
      }
    }
  }
  return included;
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
  const included = await withIncludes(source, files.include);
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
