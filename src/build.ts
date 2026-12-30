import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, normalize, parse } from 'node:path';
import { parseAlink, parseNasm, type Problem } from './messages';
import { run } from './processes';

export const nasm = join('nasm', 'nasm.exe');
export const alink = join('nasm', 'ALINK.EXE');
export const ollydbg = join('ollydbg', 'ollydbg.exe');

export interface BuildResult {
  ok: boolean;
  problems: Problem[];
  /** The commands and everything they printed. */
  log: string;
}

/** Tidies a folder path that was typed or pasted: no quotes and no trailing backslash. */
export function cleanToolsPath(typed: string): string {
  const path = typed.trim().replace(/^"(.*)"$/, '$1');
  return path && normalize(path).replace(/(?<!:)\\+$/, '');
}

export function missingTools(root: string, needed = [nasm, alink, ollydbg]): string[] {
  return needed.filter((tool) => !existsSync(join(root, tool)));
}

export function outputFiles(source: string) {
  const { dir, name } = parse(source);
  const base = join(dir, name);
  return { lst: `${base}.lst`, obj: `${base}.obj`, exe: `${base}.exe` };
}

/**
 * Assembles and links one file. NASM and ALINK run inside the folder of the source and only get
 * file names, because they cannot open a path with letters outside the Windows code page (ș, ț).
 */
export async function build(
  source: string,
  root: string,
  options: { consoleWindow: boolean },
): Promise<BuildResult> {
  const folder = dirname(source);
  const files = outputFiles(source);
  // ".\" keeps a name like "-x.asm" or "@x.asm" from being read as an option.
  const local = (file: string) => `.\\${basename(file)}`;
  let log = '';

  const start = async (tool: string, args: string[]) => {
    const program = join(root, tool);
    const result = await run(program, args, folder);
    log += [`> ${[program, ...args].join(' ')}`, result.stdout, result.stderr, ''].join('\n');
    return result;
  };

  const assembled = await start(nasm, [
    '-fobj',
    local(source),
    '-o',
    local(files.obj),
    '-l',
    local(files.lst),
    // NASM needs the backslash at the end.
    `-I${join(root, 'nasm')}\\`,
  ]);
  const problems = parseNasm(assembled.stderr, source);
  if (assembled.code !== 0) {
    const explained = explainName(problems, source, assembled.stderr);
    return { ok: false, problems: await Promise.all(explained.map(explainMark)), log };
  }

  const linked = await start(alink, [
    '-oPE',
    ...(options.consoleWindow ? ['-subsys', 'console'] : []),
    '-entry',
    'start',
    // Without this, ALINK links "lab.1.obj" to "lab.1" instead of "lab.1.exe".
    '-o',
    local(files.exe),
    local(files.obj),
  ]);
  if (linked.code !== 0) {
    problems.push(...parseAlink(linked.stdout, source, await readFile(source, 'utf8')));
    return { ok: false, problems, log };
  }
  if (!existsSync(files.exe)) {
    // NASM reads "ă" as "a", so it can build aa.asm when it is asked for ăa.asm.
    return { ok: false, problems: [badName(source)], log };
  }
  return { ok: true, problems, log };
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
  const start = (await readFile(problem.file)).subarray(0, 3).toString('hex');
  const message =
    'Save the file as UTF-8 without BOM: click "UTF-8 with BOM" at the bottom right of VS Code.';
  return start === 'efbbbf' ? { ...problem, message } : problem;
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
