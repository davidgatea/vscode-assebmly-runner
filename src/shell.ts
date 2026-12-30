import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

const unexplained = 'The program crashed.';

/**
 * Makes PowerShell ask the extension about a crash. A crashed program says nothing by itself: it only
 * leaves an exit code. PowerShell calls `prompt` after every command, so the program itself runs as
 * it always does. An exit code is an [int], so a [long] is one that was explained before. There are
 * no double quotes in it, because they can get lost on the way.
 */
export function shellScript(pipe: string): string {
  return `
function prompt {
  $code = $global:LASTEXITCODE
  if ($code -is [int] -and $code -lt -800000000) {
    $global:LASTEXITCODE = [long]$code
    $text = '${unexplained}'
    try {
      $pipe = New-Object IO.Pipes.NamedPipeClientStream '${pipe}'
      $pipe.Connect(1000)
      $writer = New-Object IO.StreamWriter $pipe
      $writer.WriteLine($code)
      $writer.Flush()
      $text = (New-Object IO.StreamReader $pipe).ReadToEnd()
      $pipe.Dispose()
    } catch { }
    if ($text) {
      try { if ($Host.UI.RawUI.CursorPosition.X -gt 0) { Write-Host } } catch { }
      Write-Host $text -ForegroundColor Red
    }
  }
  'PS ' + $executionContext.SessionState.Path.CurrentLocation + '> '
}`;
}

/**
 * Waits for the terminal to ask about an exit code, and answers with the text to show. An empty text
 * means that it was not a crash.
 */
export function answerCrashes(explain: (code: number) => Promise<string>): {
  pipe: string;
  close: () => void;
} {
  const pipe = `assembly-runner-${randomUUID()}`;
  const server = createServer((socket) => {
    // PowerShell can close its side first.
    socket.on('error', () => undefined);
    socket.once('data', (data) => {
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
