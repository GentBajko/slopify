# Slopify starts again after a power cut

- On Linux, a power cut or forced restart no longer stops Slopify from starting. The lock file it left behind could name a process number the computer had since given to another program, and Slopify then said it was already running until the file was deleted by hand.
- On Linux, a power cut while subtitles were being timed can no longer leave the next subtitle timing waiting forever. Its lock file had the same weakness.
- Technical: the instance lock (`kernel/lock.ts`) also records the kernel's boot id, and a lock from an earlier boot is stale whatever its pid. The alignment worker lock (`adapters/alignment/lock.ts`) does the same. Locks without a boot id (older versions, macOS, Windows) are judged by pid as before.
