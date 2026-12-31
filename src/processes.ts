import { exec, execFile, spawn } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { sameName } from './modules';

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a program and waits for it. A failing exit code is a normal result; only a program that
 * cannot be started rejects.
 */
export function run(
  file: string,
  args: string[],
  cwd: string,
  options: { env?: NodeJS.ProcessEnv; encoding?: BufferEncoding; signal?: AbortSignal } = {},
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const all = { encoding: 'utf8' as const, ...options, cwd, windowsHide: true };
    execFile(file, args, all, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        reject(new Error(error.message, { cause: error }));
      } else {
        resolve({ code: Number(error?.code ?? 0), stdout, stderr });
      }
    });
  });
}

/** Tries again while another program, such as a virus scanner, holds a file. `wait` is in ms. */
export async function whenFree<T>(
  task: () => Promise<T>,
  { wait = 1000, signal }: { wait?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const end = Date.now() + wait;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await task();
    } catch (error) {
      const { code = '' } = error as NodeJS.ErrnoException;
      if (Date.now() > end || !/^(EBUSY|EPERM|EACCES)$/.test(code)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
export const powershell = join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** Stops a process and the ones it started. */
export async function stopTree(pid: number): Promise<void> {
  await run(join(system32, 'taskkill.exe'), ['/F', '/T', '/PID', String(pid)], system32);
}

/**
 * Stops the program at this path, if it is running. It goes by the full path because the name alone
 * can belong to something else: code.asm must not close VS Code. Windows can know the program by
 * another path to the same folder, for example without the "~1" of a short name. An OllyDbg that has
 * the program open is closed too, because it keeps the file locked. With `patience`, in ms, the
 * program gets some time to end by itself.
 */
export async function stopProgram(exe: string, patience = 0): Promise<void> {
  const end = Date.now() + patience;
  // While an antivirus program looks at a new program, its file is locked but nothing runs yet. So
  // one look is not enough. It ends, because nobody can stop a program of an administrator.
  for (
    let lock = await findLock(exe);
    lock && Date.now() < end + 5000;
    lock = await findLock(exe)
  ) {
    if (Date.now() >= end) {
      await forceStop(exe);
      if (lock !== 'EBUSY') {
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function forceStop(exe: string): Promise<void> {
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $files = New-Object -ComObject Scripting.FileSystemObject
    function Get-ShortPath($path) { try { $files.GetFile($path).ShortPath } catch { $path } }
    $paths = $env:ASM_RUNNER_EXE, $env:ASM_RUNNER_REAL | ForEach-Object { $_; Get-ShortPath $_ }
    $programs = Get-CimInstance Win32_Process | Where-Object {
      $_.Name -eq [IO.Path]::GetFileName($env:ASM_RUNNER_EXE) -and
      ($_.ExecutablePath -in $paths -or (Get-ShortPath $_.ExecutablePath) -in $paths)
    }
    $debuggers = Get-CimInstance Win32_Process -Filter "Name = 'ollydbg.exe'" | Where-Object {
      $_.ProcessId -in $programs.ParentProcessId -or
      ($_.CommandLine -match '-p (\\d+)$' -and $Matches[1] -in $programs.ProcessId)
    }
    $ids = @($debuggers.ProcessId) + @($programs.ProcessId) | Where-Object { $_ }
    Stop-Process -Force -Id $ids
    Wait-Process -Timeout 5 -Id $ids`;
  // The program can end, and its file go away, at any moment.
  const real = await realpath(exe).catch(() => exe);
  await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], system32, {
    env: { ...process.env, ASM_RUNNER_EXE: exe, ASM_RUNNER_REAL: real },
  });
}

/**
 * Where a program crashed, from the event log of Windows. There is nothing in it if error reporting
 * is turned off on this computer.
 */
export async function readCrash(
  exe: string,
  since: Date,
  tries = 10,
): Promise<{ module: string; address: number } | undefined> {
  const query = `*[System[Provider[@Name='Application Error'] and EventID=1000 and TimeCreated[@SystemTime>='${since.toISOString()}']]]`;
  const args = ['qe', 'Application', `/q:${query}`, '/rd:true', '/c:20', '/f:xml', '/uni:true'];
  // Windows writes it before the program ends, or a moment later.
  for (let i = 0; i < tries; i++) {
    const { stdout } = await run(join(system32, 'wevtutil.exe'), args, system32, {
      encoding: 'utf16le',
    });
    for (const [event] of stdout.matchAll(/<EventData>.*?<\/EventData>/gs)) {
      const values = [...event.matchAll(/<Data[^>]*>([^<]*)<\/Data>/g)].map(([, text]) => text);
      const [name, , , module, , , , address] = values.map(unescapeXml);
      if (sameName(name, basename(exe))) {
        return { module, address: parseInt(address, 16) };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return undefined;
}

function unescapeXml(text: string): string {
  const signs: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => signs[name]);
}

/**
 * Opens a program in OllyDbg, or the process with this id if the program runs already. `closed` is
 * done when the user or `stopTree` closes OllyDbg.
 */
export function openOllyDbg(
  ollydbg: string,
  exe: string,
  running?: number,
): { pid?: number; closed: Promise<void> } {
  const cwd = dirname(exe);
  const args = running === undefined ? [exe] : ['-p', String(running)];
  // Detached, so that OllyDbg stays open when VS Code reloads.
  const child = spawn(ollydbg, args, { cwd, detached: true, stdio: 'ignore' });
  child.unref();
  const closed = new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve());
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EACCES') {
        // OllyDbg is set to run as administrator. Only the shell can ask the user for permission.
        const target = running === undefined ? `"${exe}"` : args.join(' ');
        exec(`"${ollydbg}" ${target}`, { cwd }, () => resolve());
      } else {
        reject(error);
      }
    });
  });
  return { pid: child.pid, closed };
}

/** Why this file cannot be written: "EBUSY" if a program has it, something else if it is read-only. */
async function findLock(exe: string): Promise<string | undefined> {
  try {
    await (await open(exe, 'r+')).close();
    return undefined;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === 'ENOENT' ? undefined : code;
  }
}
