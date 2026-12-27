// Command kiln supervises a guest command. Buffered executions use a trailer
// to distinguish program exit, failed launch and signal termination.
package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"syscall"

	"github.com/creack/pty"
)

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(125)
}

func stream(args []string) int {
	if len(args) < 5 {
		return 125
	}
	cmd := exec.Command(args[4], args[5:]...)
	var master *os.File
	if args[0] == "tty" {
		cols, err := strconv.ParseUint(args[2], 10, 16)
		if err != nil {
			fail(err)
		}
		rows, err := strconv.ParseUint(args[3], 10, 16)
		if err != nil {
			fail(err)
		}
		master, err = pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
		if err != nil {
			fail(err)
		}
		defer master.Close()
	} else {
		cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		if err := cmd.Start(); err != nil {
			fail(err)
		}
	}
	path := "/tmp/.kiln-" + args[1]
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		cmd.Process.Kill()
		fail(err)
	}
	defer os.Remove(path)
	_, err = fmt.Fprint(f, cmd.Process.Pid)
	f.Close()
	if err != nil {
		cmd.Process.Kill()
		fail(err)
	}
	if master != nil {
		go io.Copy(master, os.Stdin)
		io.Copy(os.Stdout, master)
	}
	cmd.Wait()
	status := cmd.ProcessState.Sys().(syscall.WaitStatus)
	if status.Signaled() {
		return 128 + int(status.Signal())
	}
	return status.ExitStatus()
}

func main() {
	if len(os.Args) < 3 {
		os.Exit(125)
	}
	if os.Args[1] == "tty" || os.Args[1] == "pipe" {
		os.Exit(stream(os.Args[1:]))
	}
	c := exec.Command(os.Args[2], os.Args[3:]...)
	c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := c.Run(); c.ProcessState == nil {
		fail(err)
	}
	s := c.ProcessState.Sys().(syscall.WaitStatus)
	sig := 0
	if s.Signaled() {
		sig = int(s.Signal())
	}
	fmt.Fprintf(os.Stderr, "\x00%s:%d:%d", os.Args[1], s.ExitStatus(), sig)
}
