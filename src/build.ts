import { existsSync, readdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, normalize, parse, resolve } from 'node:path';
import { waitCode, waitEntry } from './attach';
import { findWrongCalls, type Program } from './crashes';
import { hasMark, type Fix } from './fixes';
import { codeLines, isSameCode } from './listing';
import {
  explainUndefined,
  findMissingBits,
  parseAlink,
  parseNasm,
  unresolved,
  type Problem,
} from './messages';
import {
  declared,
  findModule,
  findProgram,
  isProgram,
  linkComments,
  readSources,
  sameName,
  type Advice,
  type Source,
} from './modules';
import { run } from './processes';
import { explainSize } from './sizes';

export const nasm = join('nasm', 'nasm.exe');
export const alink = join('nasm', 'ALINK.EXE');
export const ollydbg = join('ollydbg', 'ollydbg.exe');

export interface BuildResult {
  ok: boolean;
  problems: Problem[];
  /** The commands and everything they printed. */
  log: string;
  /** The files that the program was built from, starting with the one that was asked for. */
  sources: string[];
  /** What to know about the program to explain a crash, if the build was good. */
  program?: Program;
  /** If the program waits for a debugger, this is the .exe file without the wait. */
  plain?: Buffer;
}

/** Tidies a folder path that was typed or pasted: no quotes and no trailing backslash. */
export function cleanToolsPath(typed: string): string {
  const path = typed.trim().replace(/^"(.*)"$/, '$1');
  return path && normalize(path).replace(/(?<!:)\\+$/, '');
}

export function missingTools(root: string, needed = [nasm, alink, ollydbg]): string[] {
  return needed.filter((tool) => !existsSync(join(root, tool)));
}

/** Finds the tools in a folder that the user chose, or in the one right above or below it. */
export function findTools(picked: string, needed?: string[]): string | undefined {
  const below = existsSync(picked) ? readdirSync(picked, { withFileTypes: true }) : [];
  const folders = below
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => join(picked, name));
  return [picked, dirname(picked), ...folders].find(
    (folder) => missingTools(folder, needed).length === 0,
  );
}

export function outputFiles(source: string) {
  const { dir, name } = parse(source);
  const base = join(dir, name);
  return { lst: `${base}.lst`, obj: `${base}.obj`, exe: `${base}.exe`, map: `${base}.map` };
}

/**
 * Builds the program that starts in `source`. If the linker misses something that another file in the
 * folder has, that file is built and linked too. NASM and ALINK run inside the folder and only get
 * file names, because they cannot open a path with letters outside the Windows code page (ș, ț).
 */
export async function build(
  source: string,
  root: string,
  options: {
    consoleWindow: boolean;
    /** Makes the program wait for a debugger, if that is possible. */
    waits?: boolean;
    /** Called once, before the other files in the folder are read. */
    saveOthers?: () => Promise<void>;
  },
): Promise<BuildResult> {
  const folder = dirname(source);
  // ".\" keeps a name like "-x.asm" or "@x.asm" from being read as an option.
  const local = (file: string) => `.\\${basename(file)}`;
  const main = { file: source, code: await readFile(source, 'utf8') };
  const linked: Source[] = [];
  const problems: Problem[] = [];
  /** The assembly files in the folder, when they are needed. */
  let files: Source[] | undefined;
  let log = '';

  const result = (ok: boolean) => ({ ok, problems, log, sources: linked.map(({ file }) => file) });

  const start = async (tool: string, args: string[]) => {
    const program = join(root, tool);
    const { code, stdout, stderr } = await run(program, args, folder);
    log += [`> ${[program, ...args].join(' ')}`, stdout, stderr, ''].join('\n');
    return { code, stdout, stderr };
  };

  /** Assembles a file and adds it to the ones to link. */
  const assemble = async (part: Source): Promise<boolean> => {
    linked.push(part);
    const { obj, lst } = outputFiles(part.file);
    const { code, stderr } = await start(nasm, [
      '-fobj',
      local(part.file),
      '-o',
      local(obj),
      '-l',
      local(lst),
      // NASM needs the backslash at the end.
      `-I${join(root, 'nasm')}\\`,
    ]);
    const found = parseNasm(stderr, part.file);
    const missingBits = [findMissingBits(part)].filter((problem) => problem !== undefined);
    if (code !== 0) {
      const all = files ?? (await readSources(folder));
      const isElsewhere = (name: string) =>
        all.some((other) => !isProgram(other) && declared('global', other).includes(name));
      const explained = explainName(found, part.file, stderr)
        .map((problem) => explainUndefined(problem, part, isElsewhere))
        .map((problem) =>
          sameName(problem.file, part.file) ? explainSize(problem, part, all) : problem,
        )
        .map(explainMark);
      problems.push(...(await Promise.all(explained)), ...missingBits);
      return false;
    }
    problems.push(...found, ...missingBits);
    if (!existsSync(obj)) {
      // NASM reads "ă" as "a", so it can build aa.asm when it is asked for ăa.asm.
      problems.push(badName(part.file));
      return false;
    }
    return missingBits.length === 0;
  };

  const { exe, map } = outputFiles(source);
  // It says where the code of every file is. A file with this name can belong to the user.
  const hasMap = !existsSync(map);

  const link = (entry = 'start', extra: string[] = []) =>
    start(alink, [
      '-oPE',
      ...(hasMap ? ['-m'] : []),
      ...(options.consoleWindow ? ['-subsys', 'console'] : []),
      '-entry',
      entry,
      // Without this, ALINK links "lab.1.obj" to "lab.1" instead of "lab.1.exe".
      '-o',
      local(exe),
      ...linked.map(({ file }) => local(outputFiles(file).obj)),
      ...extra,
    ]);

  /** Links the program again, with the code that waits for a debugger. Returns the one without. */
  const linkWaiting = async (): Promise<Buffer | undefined> => {
    const files = ['tmp', 'obj'].map((kind) => exe.replace(/exe$/, `wait.${kind}`));
    if (files.some(existsSync)) {
      return undefined;
    }
    const plain = await readFile(exe);
    const [code, obj] = files.map(local);
    try {
      await writeFile(files[0], waitCode);
      await start(nasm, ['-fobj', code, '-o', obj]);
      if ((await link(waitEntry, [obj])).code === 0) {
        return plain;
      }
    } finally {
      await Promise.all(files.map((file) => rm(file, { force: true, maxRetries: 10 })));
    }
    await writeFile(exe, plain);
    return undefined;
  };

  /** The other files in the folder that are not linked yet. */
  const readOthers = async (): Promise<Source[]> => {
    if (!files) {
      await options.saveOthers?.();
      files = await readSources(folder);
    }
    return files.filter(({ file }) => !linked.some((part) => sameName(part.file, file)));
  };

  /** Reads what is needed to explain a crash, while the files of NASM and ALINK are there. */
  const describe = async (): Promise<Program> => {
    const listings = linked.map(async (part) => ({
      ...part,
      listing: await readFile(outputFiles(part.file).lst, 'utf8'),
    }));
    // NASM looks next to the main file, and then in its own folder.
    const include = (path: string) =>
      [folder, join(root, 'nasm')].map((place) => resolve(place, path)).find(existsSync) ?? '';
    const text = hasMap ? await readFile(map, 'utf8') : '';
    const lines = codeLines(await Promise.all(listings), text, include);
    return { parts: linked, lines: isSameCode(lines, await readFile(exe)) ? lines : [] };
  };

  if (!(await assemble(main))) {
    return result(false);
  }

  for (const { name, line } of linkComments(main.code)) {
    const part = (await readOthers()).find(({ file }) => sameName(basename(file), name));
    if (part) {
      if (!(await assemble(part))) {
        return result(false);
      }
    } else if (!linked.some(({ file }) => sameName(basename(file), name))) {
      const message = `There is no file "${name}" in this folder.`;
      problems.push({ file: source, line, severity: 'error', message });
      return result(false);
    }
  }

  // Every round links at least one more file, or ends.
  for (;;) {
    const { code, stdout } = await link();
    // Without the lines, a crash can still be explained.
    const program =
      code === 0 ? await describe().catch(() => ({ parts: linked, lines: [] })) : undefined;
    const plain = program && options.waits ? await linkWaiting() : undefined;
    if (hasMap) {
      await rm(map, { force: true });
    }
    if (program) {
      problems.push(...findWrongCalls(program));
      return { ...result(true), program, plain };
    }
    const missing = unresolved(stdout);
    const advice = new Map<string, Advice>();
    const before = linked.length;
    if (missing.includes('start')) {
      const program = findProgram(main, await readOthers());
      if (program) {
        advice.set('start', { message: program });
      }
    } else {
      for (const name of missing) {
        // A file that was just added can have more than one of the names.
        if (linked.slice(before).some((part) => declared('global', part).includes(name))) {
          continue;
        }
        const found = findModule(name, main, await readOthers());
        if (found.module) {
          log += `"${name}" is in ${basename(found.module.file)}, so that file is linked too.\n\n`;
          if (!(await assemble(found.module))) {
            return result(false);
          }
        } else if (found.advice) {
          advice.set(name, found.advice);
        }
      }
    }
    if (linked.length === before) {
      problems.push(...parseAlink(stdout, linked, advice));
      return result(false);
    }
  }
}

function badName(source: string): Problem {
  const message = `Rename the file without diacritics: NASM cannot open "${basename(source)}".`;
  return { file: source, line: 1, severity: 'error', message };
}

/** NASM reads the hidden mark at the start of a "UTF-8 with BOM" file as code. */
async function explainMark(problem: Problem): Promise<Problem> {
  if (problem.line !== 1 || !existsSync(problem.file)) {
    return problem;
  }
  const isMarked = hasMark(await readFile(problem.file));
  const message =
    'Save the file as UTF-8 without BOM: click "UTF-8 with BOM" at the bottom right of VS Code.';
  const fixes: Fix[] = [{ file: problem.file, removeMark: true }];
  return isMarked ? { ...problem, message, fixes } : problem;
}

function explainName(problems: Problem[], source: string, output: string): Problem[] {
  if (/unable to open (in|out)put file/.test(output) && /[^\x20-\x7e]/.test(basename(source))) {
    return [badName(source)];
  }
  if (problems.length === 0) {
    const message = output.trim() || 'NASM failed and gave no reason.';
    return [{ file: source, line: 1, severity: 'error', message }];
  }
  return problems;
}
