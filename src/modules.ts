import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { addText, type Fix } from './fixes';

/** An assembly file and its text. */
export interface Source {
  file: string;
  code: string;
}

/** Reads all assembly files in a folder. */
export async function readSources(folder: string): Promise<Source[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  const files = entries
    .filter((entry) => !entry.isDirectory() && /\.(asm|nasm)$/i.test(entry.name))
    .map((entry) => join(folder, entry.name));
  return Promise.all(
    // A file that cannot be read does not count.
    files.map(async (file) => ({ file, code: await readFile(file, 'utf8').catch(() => '') })),
  );
}

/** The names in the `global`, `extern` or `import` lines of a file. */
export function declared(
  kind: 'global' | 'extern' | 'import',
  { code }: Pick<Source, 'code'>,
): string[] {
  const lines = code.matchAll(
    new RegExp(`^[ \\t]*\\[?[ \\t]*${kind}[ \\t]+([^;\\]\\r\\n]+)`, 'gim'),
  );
  return [...lines].flatMap(([, names]) =>
    names.split(',').map((name) => name.trim().split(/[\s:]/)[0]),
  );
}

/** Whether a file has a label or a variable with this name. */
export function defines({ code }: Pick<Source, 'code'>, name: string): boolean {
  const pattern = name.replace(/[^\w]/g, '\\$&');
  return new RegExp(
    `^[ \\t]*${pattern}(?:[ \\t]*:|[ \\t]+(?:d[bwdqt]|res[bwdqt]|equ|times)\\b)`,
    'im',
  ).test(code);
}

/** Windows does not see a difference between A.asm and a.asm. */
export function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The files in lines like `; link: one.asm, two.asm`, which choose what to link. */
export function linkComments(code: string): { name: string; line: number }[] {
  return code.split(/\r?\n/).flatMap((text, index) => {
    const names = /^\s*;\s*link:(.+)$/i.exec(text)?.[1].split(',') ?? [];
    return names
      .map((name) => ({ name: name.trim().replace(/^"(.*)"$/, '$1'), line: index + 1 }))
      .filter(({ name }) => name);
  });
}

/** What the user can do about a problem, and the fixes that do it with one click. */
export interface Advice {
  message: string;
  fixes?: Fix[];
}

/**
 * Finds the file that has a function or variable which the linker misses. It never guesses: if no
 * file has it, or more than one, there is only advice for the user.
 */
export function findModule(
  name: string,
  main: Source,
  others: Source[],
): { module?: Source; advice?: Advice } {
  const all = others.filter((other) => declared('global', other).includes(name));
  // Two files with a "start" cannot be one program.
  const modules = all.filter((other) => !isProgram(other));
  if (modules.length === 1) {
    return { module: modules[0] };
  }
  if (modules.length > 1) {
    const names = modules
      .map(({ file }) => basename(file))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
    return {
      advice: {
        message: `Write "; link: ${names[0]}" in ${basename(main.file)} to choose a file. "${name}" is in ${names.join(', ')}.`,
        fixes: names.map((other) => ({ file: main.file, add: [`; link: ${other}`] })),
      },
    };
  }
  if (all.length > 0) {
    const program = basename(all[0].file);
    return {
      advice: { message: `Remove "global start" from ${program} to use "${name}" from it.` },
    };
  }
  const hidden = others.filter((other) => !isProgram(other) && defines(other, name));
  if (hidden.length === 1) {
    const [{ file }] = hidden;
    const add = [`global ${name}`];
    return {
      advice: { message: `${addText(add)} to ${basename(file)}.`, fixes: [{ file, add }] },
    };
  }
  return {};
}

/** Advice for a file without a "start" that is a part of a program in the same folder. */
export function findProgram(part: Source, others: Source[]): string | undefined {
  const names = declared('global', part);
  const programs = others.filter(
    (other) => isProgram(other) && declared('extern', other).some((name) => names.includes(name)),
  );
  return programs.length > 0
    ? `Open and run ${programs.map(({ file }) => basename(file)).join(' or ')}: this file is only a part of it.`
    : undefined;
}

export function isProgram(source: Source): boolean {
  return declared('global', source).includes('start');
}
