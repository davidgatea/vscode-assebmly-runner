import assert from 'node:assert/strict';
import { powershell, run } from '../processes';

/** Looks into another program from outside, as a person with a debugger does. */
const helper = `
$ProgressPreference = 'SilentlyContinue'
Add-Type @'
using System; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
public static class Debugging {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("kernel32")] static extern IntPtr OpenThread(uint access, bool inherit, int id);
  [DllImport("kernel32")] static extern int Wow64SuspendThread(IntPtr thread);
  [DllImport("kernel32")] static extern int ResumeThread(IntPtr thread);
  [DllImport("kernel32")] static extern bool Wow64GetThreadContext(IntPtr thread, byte[] context);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int id);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int size);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr key, IntPtr data);
  public static uint Next(int id) {
    IntPtr thread = OpenThread(0x1FFFFF, false, Process.GetProcessById(id).Threads[0].Id);
    byte[] context = new byte[716];
    BitConverter.GetBytes(0x10001).CopyTo(context, 0);
    Wow64SuspendThread(thread);
    bool ok = Wow64GetThreadContext(thread, context);
    ResumeThread(thread);
    CloseHandle(thread);
    return ok ? BitConverter.ToUInt32(context, 184) : 0;
  }
  public static int Press(int id, int key) {
    int count = 0;
    EnumWindows((window, data) => {
      int owner;
      GetWindowThreadProcessId(window, out owner);
      StringBuilder title = new StringBuilder(300);
      GetWindowTextW(window, title, 300);
      if (owner == id && title.ToString().StartsWith("OllyDbg")) {
        PostMessageW(window, 0x100, (IntPtr)key, (IntPtr)1);
        PostMessageW(window, 0x101, (IntPtr)key, (IntPtr)1);
        count++;
      }
      return true;
    }, IntPtr.Zero);
    return count;
  }
}
'@
`;

async function ask(command: string): Promise<string> {
  const script = Buffer.from(helper + command, 'utf16le').toString('base64');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', script];
  const { stdout, stderr } = await run(powershell, args, process.cwd());
  assert.ok(stdout.trim(), stderr);
  return stdout.trim();
}

/**
 * Starts a program that writes to this file, and returns its process id.
 *
 * It gets nothing else from this process, just like a program in a terminal. OllyDbg asks Windows for
 * the name of every open file of the program, and freezes when one is a pipe that somebody waits for.
 * GitHub's runner has such a pipe, and gives it to every process it starts.
 */
export async function startAlone(exe: string, output: string): Promise<number> {
  const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;
  const pid = await ask(`
    $line = '/c ""' + ${quote(exe)} + '" > "' + ${quote(output)} + '""'
    $shell = Start-Process cmd.exe $line -WindowStyle Hidden -PassThru
    $end = (Get-Date).AddSeconds(10)
    do {
      $program = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($shell.Id)" |
        Where-Object ExecutablePath -eq ${quote(exe)}
    } until ($program -or (Get-Date) -gt $end)
    if ($program) { $program.ProcessId } else { 'it did not start' }`);
  assert.match(pid, /^\d+$/);
  return Number(pid);
}

/**
 * Waits until a program stands at this address, and stays there. Without an address, that can be
 * anywhere in its own code.
 */
export async function waitUntilAt(pid: number, address?: number): Promise<void> {
  const isRight =
    address === undefined ? '$at -ge 0x401000 -and $at -lt 0x500000' : `$at -eq ${address}`;
  const same = await ask(`
    $same = 0
    $last = 0
    $end = (Get-Date).AddSeconds(30)
    while ($same -lt 10 -and (Get-Date) -lt $end) {
      $at = [Debugging]::Next(${pid})
      if ($at -eq $last -and ${isRight}) { $same++ } else { $same = 0 }
      $last = $at
      Start-Sleep -Milliseconds 30
    }
    if ($same -eq 10) { 'yes' } else { 'no, it is at ' + $at.ToString('x') }`);
  assert.equal(same, 'yes', `waiting for ${address?.toString(16) ?? 'the code of the program'}`);
}

/** Presses a key in the window of an OllyDbg. */
export async function press(ollydbg: number, key: 'F7' | 'F8' | 'F9'): Promise<void> {
  const code = { F7: 0x76, F8: 0x77, F9: 0x78 }[key];
  assert.equal(await ask(`[Debugging]::Press(${ollydbg}, ${code})`), '1', 'no OllyDbg window');
}
