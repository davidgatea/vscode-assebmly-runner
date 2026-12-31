/** An empty program. */
export const template = `bits 32
global start

extern exit
import exit msvcrt.dll

segment data use32 class=data


segment code use32 class=code
start:
	

	push dword 0
	call [exit]
`;

/** A program that reads a number and prints another one. */
export const example = `; Reads a number and prints it twice as large.
bits 32
global start

extern exit, printf, scanf
import exit msvcrt.dll
import printf msvcrt.dll
import scanf msvcrt.dll

segment data use32 class=data
    n        dd 0
    question db "n = ", 0
    format   db "%d", 0
    answer   db "Twice n is %d", 10, 0

segment code use32 class=code
start:
    push dword question ; the arguments go on the stack
    call [printf]
    add esp, 4

    push dword n
    push dword format
    call [scanf]
    add esp, 4 * 2

    mov eax, [n]
    add eax, eax

    push eax
    push dword answer
    call [printf]
    add esp, 4 * 2

    push dword 0
    call [exit]
`;
