// The trampoline memprobe_darwin.go calls proc_pid_rusage through, written the way
// golang.org/x/sys/unix writes its libc trampolines (zsyscall_darwin_*.s). The same text assembles
// on arm64 and amd64.

#include "textflag.h"

TEXT libproc_proc_pid_rusage_trampoline<>(SB),NOSPLIT,$0-0
	JMP	libproc_proc_pid_rusage(SB)
GLOBL	·libprocProcPidRusageTrampolineAddr(SB), RODATA, $8
DATA	·libprocProcPidRusageTrampolineAddr(SB)/8, $libproc_proc_pid_rusage_trampoline<>(SB)
