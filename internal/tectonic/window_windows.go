package tectonic

import (
	"os/exec"
	"syscall"
)

// hideWindow mencegah jendela konsol berkedip tiap kompilasi (CREATE_NO_WINDOW).
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000}
}
