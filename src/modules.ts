import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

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

/** The names in the `global` or the `extern` lines of a file. */
export function declared(kind: 'global' | 'extern', { code }: Source): string[] {
  const lines = code.matchAll(
    new RegExp(`^[ \\t]*\\[?[ \\t]*${kind}[ \\t]+([^;\\]\\r\\n]+)`, 'gim'),
  );
  return [...lines].flatMap(([, names]) =>
    names.split(',').map((name) => name.trim().split(/[\s:]/)[0]),
  );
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

/**
 * Finds the file that has a function or variable which the linker misses. It never guesses: if no
 * file has it, or more than one, there is only advice for the user.
 */
export function findModule(
  name: string,
  main: Source,
  others: Source[],
): { module?: Source; advice?: string } {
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
      advice: `Write "; link: ${names[0]}" in ${basename(main.file)} to choose a file. "${name}" is in ${names.join(', ')}.`,
    };
  }
  if (all.length > 0) {
    const program = basename(all[0].file);
    return { advice: `Remove "global start" from ${program} to use "${name}" from it.` };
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

function isProgram(source: Source): boolean {
  return declared('global', source).includes('start');
}
