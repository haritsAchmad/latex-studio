//go:build !windows

package tectonic

import "os/exec"

func hideWindow(*exec.Cmd) {}
