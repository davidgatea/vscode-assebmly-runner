import { readFileSync } from 'node:fs';

/**
 * OllyDbg always gives a console program its own window. To keep the program in the terminal, it
 * starts there first, and OllyDbg opens it while it runs. This code comes before the program: it
 * waits for OllyDbg, and then stops at `start`.
 *
 * It sets the trap flag, so the processor stops after the next instruction, which is the jump.
 * Everything else is as if the program just started. If no debugger comes for about a minute, the
 * program starts by itself.
 *
 * It has a segment of its own, and starts with an instruction that crashes: a program that goes past
 * its last line must not come here. The names are long because they must not be in the program too.
 */
export const waitEntry = 'asm_runner_wait';
export const waitCode = `bits 32
global ${waitEntry}
extern start, asm_runner_sleep, asm_runner_debugged
import asm_runner_sleep kernel32.dll Sleep
import asm_runner_debugged kernel32.dll IsDebuggerPresent
segment asm_runner_segment use32 class=code
  ud2
${waitEntry}:
  pushfd
  pushad
  xor ebx, ebx
  mov esi, 4000
.wait:
  call [asm_runner_debugged]
  test eax, eax
  jnz .settle
  dec esi
  jz .alone
  push dword 10
  call [asm_runner_sleep]
  ; OllyDbg first makes a stop of its own. These short waits let it pass.
  mov ebx, 5
  jmp .wait
.settle:
  test ebx, ebx
  jz .go
  push dword 10
  call [asm_runner_sleep]
  dec ebx
  jmp .settle
.go:
  popad
  or dword [esp], 0x100
  popfd
  jmp start
.alone:
  popad
  popfd
  jmp start
`;

/** Whether this OllyDbg can open a program that runs already. Version 1 cannot. */
export function canAttach(ollydbg: string): boolean {
  try {
    return readFileSync(ollydbg).includes('-ATTACH', 0, 'utf16le');
  } catch {
    return false;
  }
}
