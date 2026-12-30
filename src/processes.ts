import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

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
 * can belong to something else: code.asm must not close VS Code.
 */
export async function stopProgram(exe: string): Promise<void> {
  if (!(await isRunning(exe))) {
    return;
  }
  const script =
    'Get-Process | Where-Object Path -eq $env:ASM_RUNNER_EXE | ' +
    'ForEach-Object { Stop-Process -Force -InputObject $_; $_.WaitForExit(5000) }';
  await run(
    join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    system32,
    { ...process.env, ASM_RUNNER_EXE: exe },
  );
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
