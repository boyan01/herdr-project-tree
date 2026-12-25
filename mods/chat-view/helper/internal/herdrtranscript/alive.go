package herdrtranscript

// PidAlive is process.kill(pid, 0) succeeding, EPERM included (a process
// another user runs).
func PidAlive(pid int) bool { return pidAlive(pid) }
