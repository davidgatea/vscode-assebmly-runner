import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

const unexplained = 'The program crashed.';

/**
 * Makes PowerShell ask the extension about a crash. A crashed program says nothing by itself: it only
 * leaves an exit code. PowerShell calls `prompt` after every command, so the program itself runs as
 * it always does. An exit code is an [int], so a [long] is one that was explained before.
 *
 * `Debug-Program` starts a program that waits for a debugger, and tells the extension its process id.
 * Before that it sends a 0, because an antivirus program can hold up the start for many seconds.
 * If it cannot start it, for example because PowerShell is restricted on this computer, it closes the
 * terminal, so that the extension knows at once.
 *
 * There are no double quotes in it, because they can get lost on the way.
 */
export function shellScript(pipe: string): string {
  return `
function Send-ToExtension($line) {
  $pipe = New-Object IO.Pipes.NamedPipeClientStream '${pipe}'
  try {
    $pipe.Connect(1000)
    $writer = New-Object IO.StreamWriter $pipe
    $writer.WriteLine($line)
    $writer.Flush()
    (New-Object IO.StreamReader $pipe).ReadToEnd()
  } finally {
    $pipe.Dispose()
  }
}
function Debug-Program($path) {
  $folder = (Get-Location).ProviderPath
  $file = Join-Path $folder $path
  if (-not (Test-Path -LiteralPath $file)) { return }
  $answer = ''
  try { $answer = Send-ToExtension 'debug 0' } catch { }
  if ($answer -eq 'no') { return }
  Write-Host 'The program is open in OllyDbg. Type its input here.' -ForegroundColor DarkGray
  try {
    $start = New-Object Diagnostics.ProcessStartInfo $file
    $start.WorkingDirectory = $folder
    $start.UseShellExecute = $false
    $program = [Diagnostics.Process]::Start($start)
  } catch {
    exit
  }
  $answer = ''
  try { $answer = Send-ToExtension ('debug ' + $program.Id) } catch { }
  if ($answer -ne 'yes') {
    try { $program.Kill() } catch { }
  }
  $program.WaitForExit()
}
function prompt {
  $code = $global:LASTEXITCODE
  if ($code -is [int] -and $code -lt -800000000) {
    $global:LASTEXITCODE = [long]$code
    $text = '${unexplained}'
    try { $text = Send-ToExtension $code } catch { }
    if ($text) {
      try { if ($Host.UI.RawUI.CursorPosition.X -gt 0) { Write-Host } } catch { }
      Write-Host $text -ForegroundColor Red
    }
  }
  'PS ' + $executionContext.SessionState.Path.CurrentLocation + '> '
}`;
}

/**
 * Waits for the terminal. When it asks about an exit code, the answer is the text to show; an empty
 * text means that it was not a crash. When it says that a program waits for the debugger, `debug`
 * gets the process id, or 0 before the program starts, and returns whether it is still wanted.
 */
export function listenToShell(
  explain: (code: number) => Promise<string>,
  debug: (pid: number) => boolean,
): { pipe: string; close: () => void } {
  const pipe = `assembly-runner-${randomUUID()}`;
  const server = createServer((socket) => {
    // PowerShell can close its side first.
    socket.on('error', () => undefined);
    socket.once('data', (data) => {
      const [, pid] = /^debug (\d+)/.exec(data.toString()) ?? [];
      if (pid) {
        socket.end(debug(Number(pid)) ? 'yes' : 'no');
        return;
      }
      // Windows counts from 0 to 0xffffffff, and PowerShell from -0x80000000.
      const code = Number(data.toString()) >>> 0;
      explain(code).then(
        (text) => socket.end(text),
        () => socket.end(unexplained),
      );
    });
  });
  server.on('error', () => undefined);
  server.listen(`\\\\.\\pipe\\${pipe}`);
  return { pipe, close: () => server.close() };
}
