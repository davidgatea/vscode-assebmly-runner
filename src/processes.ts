import { exec, execFile, spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';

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
  env: NodeJS.ProcessEnv = process.env,
): Promise<Result> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, windowsHide: true }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        reject(new Error(error.message, { cause: error }));
      } else {
        resolve({ code: Number(error?.code ?? 0), stdout, stderr });
      }
    });
  });
}

const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

/** Stops a process and the ones it started. */
export async function stopTree(pid: number): Promise<void> {
  await run(join(system32, 'taskkill.exe'), ['/F', '/T', '/PID', String(pid)], system32);
}

/**
 * Stops the program at this path, if it is running. It goes by the full path because the name alone
 * can belong to something else: code.asm must not close VS Code. An OllyDbg that has the program open
 * is closed too, because it keeps the file locked.
 */
export async function stopProgram(exe: string): Promise<void> {
  if (!(await isRunning(exe))) {
    return;
  }
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $programs = Get-CimInstance Win32_Process | Where-Object ExecutablePath -eq $env:ASM_RUNNER_EXE
    $debuggers = Get-Process -Id $programs.ParentProcessId | Where-Object Name -eq 'ollydbg'
    $ids = @($debuggers.Id) + @($programs.ProcessId) | Where-Object { $_ }
    Stop-Process -Force -Id $ids
    Wait-Process -Timeout 5 -Id $ids`;
  await run(
    join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    system32,
    { ...process.env, ASM_RUNNER_EXE: exe },
  );
}

/** Opens a program in OllyDbg. `closed` is done when the user or `stopTree` closes OllyDbg. */
export function openOllyDbg(ollydbg: string, exe: string): { pid?: number; closed: Promise<void> } {
  const cwd = dirname(exe);
  // Detached, so that OllyDbg stays open when VS Code reloads.
  const child = spawn(ollydbg, [exe], { cwd, detached: true, stdio: 'ignore' });
  child.unref();
  const closed = new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve());
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EACCES') {
        // OllyDbg is set to run as administrator. Only the shell can ask the user for permission.
        exec(`"${ollydbg}" "${exe}"`, { cwd }, () => resolve());
      } else {
        reject(error);
      }
    });
  });
  return { pid: child.pid, closed };
}

/** Windows does not let anyone write to the .exe file of a running program. */
async function isRunning(exe: string): Promise<boolean> {
  try {
    await (await open(exe, 'r+')).close();
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
