
#include "textflag.h"

TEXT libproc_proc_pid_rusage_trampoline<>(SB),NOSPLIT,$0-0
	JMP	libproc_proc_pid_rusage(SB)
GLOBL	·libprocProcPidRusageTrampolineAddr(SB), RODATA, $8
DATA	·libprocProcPidRusageTrampolineAddr(SB)/8, $libproc_proc_pid_rusage_trampoline<>(SB)
