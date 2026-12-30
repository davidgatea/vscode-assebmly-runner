import { basename } from 'node:path';
import { declared, defines, linkComments, sameName } from './modules';

/**
 * What one click does: add lines to a file, replace a part of the line with the problem, or remove
 * the hidden mark at the start of the file.
 */
export type Fix =
  | { file: string; add: string[] }
  | { file: string; find: string; put: string }
  | { file: string; removeMark: true };

/** The line that begins the code of a program. */
export const isCode = /^\s*\[?\s*(segment|section)\s+\.?(code|text)/i;

/** The lines that are not in the code yet. */
export function missingLines(code: string, lines: string[]): string[] {
  return lines.filter((line) => !hasLine(code, line));
}

function hasLine(code: string, line: string): boolean {
  if (line === 'start:') {
    return defines({ code }, 'start');
  }
  if (line === 'bits 32') {
    return /^\s*\[?\s*(bits\s+\d+|use16|use32)\b/im.test(code);
  }
  const [link] = linkComments(line);
  if (link) {
    return linkComments(code).some(({ name }) => sameName(name, link.name));
  }
  const [kind, name] = line.split(' ');
  return declared(kind as 'global' | 'extern' | 'import', { code }).includes(name);
}

/**
 * Where to put the lines that are missing: "bits 32" above everything, "start:" at the beginning of
 * the code, and the rest with the other declarations at the top. Returns undefined if there is no clear place for "start:".
 */
export function insertions(
  code: string,
  lines: string[],
): { offset: number; text: string }[] | undefined {
  const end = code.includes('\r\n') ? '\r\n' : '\n';
  const texts = code.split(/\r?\n/);
  const last = (pattern: RegExp, before = texts.length) =>
    texts
      .slice(0, before)
      .map((text) => pattern.test(text))
      .lastIndexOf(true);

  /** Adds lines below a line, or at the top for -1. */
  const below = (index: number, added: string[]) => {
    if (index < 0) {
      return { offset: 0, text: added.map((line) => line + end).join('') };
    }
    const offset = texts.slice(0, index + 1).join(end).length;
    const indent = /^\s*/.exec(texts[index])?.[0] ?? '';
    return { offset, text: added.map((line) => end + indent + line).join('') };
  };

  const missing = missingLines(code, lines);
  const result = [];
  if (missing.includes('bits 32')) {
    result.push(below(-1, ['bits 32']));
  }
  const declarations = missing.filter((line) => line !== 'bits 32' && line !== 'start:');
  if (declarations.length > 0) {
    const segment = texts.findIndex((text) => /^\s*\[?\s*(segment|section)\b/i.test(text));
    const top = segment < 0 ? texts.length : segment;
    const place = last(/^\s*\[?\s*(global|extern|import)\b/i, top);
    result.push(below(place < 0 ? last(/^\s*\[?\s*bits\b/i, top) : place, declarations));
  }
  if (missing.includes('start:')) {
    const place = last(isCode);
    if (texts.filter((text) => isCode.test(text)).length !== 1) {
      return undefined;
    }
    result.push(below(place, ['start:']));
  }
  return result;
}

/** For example `Add "extern printf" and "import printf msvcrt.dll"`. */
export function addText(lines: string[]): string {
  return `Add ${lines.map((line) => `"${line}"`).join(' and ')}`;
}

/** The name of a fix in the lightbulb menu of the file `shownIn`. `code` is the file it changes. */
export function fixTitle(fix: Fix, code: string, shownIn: string): string {
  if ('removeMark' in fix) {
    return 'Save as UTF-8 without BOM';
  }
  if ('put' in fix) {
    return `Write "${fix.put}"`;
  }
  const place = sameName(fix.file, shownIn) ? '' : ` to ${basename(fix.file)}`;
  return addText(missingLines(code, fix.add)) + place;
}

/** Whether the code already has what the fix writes. `line` is the line of the problem. */
export function isDone(fix: Fix, code: string, line: number): boolean {
  if ('put' in fix) {
    return lineOf(code, line).includes(fix.put);
  }
  return 'add' in fix && missingLines(code, fix.add).length === 0;
}

/** The columns of the text to replace, if the line of the problem still has it. */
export function replacement(
  { find }: { find: string },
  code: string,
  line: number,
): { from: number; to: number } | undefined {
  const from = lineOf(code, line).indexOf(find);
  return from < 0 ? undefined : { from, to: from + find.length };
}

/** One line of the code, counted from 1. */
export function lineOf(code: string, line: number): string {
  return code.split(/\r?\n/)[line - 1] ?? '';
}

/** Whether a file starts with the hidden mark of "UTF-8 with BOM", which NASM cannot read. */
export function hasMark(bytes: Buffer): boolean {
  return bytes.subarray(0, 3).toString('hex') === 'efbbbf';
}
