// openmeet-service: tiny Windows service host for OpenMeet components.
// The service definition is read from a JSON file next to the executable with the same base name
// (e.g. OpenMeet-Web.exe -> OpenMeet-Web.json).
// Usage: OpenMeet-Web.exe install | uninstall | start | stop | run
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

type Def struct {
	Name        string            `json:"name"`
	DisplayName string            `json:"displayName"`
	Description string            `json:"description"`
	Exec        string            `json:"exec"`
	Args        []string          `json:"args"`
	WorkDir     string            `json:"workDir"`
	LogFile     string            `json:"logFile"`
	Env         map[string]string `json:"env"`
	DependsOn   []string          `json:"dependsOn"`
}

func load() (Def, string) {
	exe, _ := os.Executable()
	base := strings.TrimSuffix(exe, filepath.Ext(exe))
	var d Def
	b, err := os.ReadFile(base + ".json")
	if err != nil {
		fmt.Println("cannot read", base+".json:", err)
		os.Exit(2)
	}
	if err := json.Unmarshal(b, &d); err != nil {
		fmt.Println("bad json:", err)
		os.Exit(2)
	}
	dir := filepath.Dir(exe)
	abs := func(p string) string {
		if p == "" || filepath.IsAbs(p) {
			return p
		}
		return filepath.Join(dir, p)
	}
	d.Exec, d.WorkDir, d.LogFile = abs(d.Exec), abs(d.WorkDir), abs(d.LogFile)
	if d.WorkDir == "" {
		d.WorkDir = dir
	}
	return d, exe
}

type rotWriter struct {
	mu   sync.Mutex
	path string
	f    *os.File
}

func (w *rotWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.f == nil {
		os.MkdirAll(filepath.Dir(w.path), 0o755)
		if st, err := os.Stat(w.path); err == nil && st.Size() > 20<<20 {
			os.Remove(w.path + ".1")
			os.Rename(w.path, w.path+".1")
		}
		f, err := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		if err != nil {
			return len(p), nil
		}
		w.f = f
	}
	n, err := w.f.Write(p)
	if st, e := w.f.Stat(); e == nil && st.Size() > 20<<20 {
		w.f.Close()
		w.f = nil
	}
	return n, err
}

type host struct{ d Def }

func (h *host) Execute(_ []string, r <-chan svc.ChangeRequest, s chan<- svc.Status) (bool, uint32) {
	s <- svc.Status{State: svc.StartPending}
	var out io.Writer = io.Discard
	if h.d.LogFile != "" {
		out = &rotWriter{path: h.d.LogFile}
	}
	stop := make(chan struct{})
	var cmdMu sync.Mutex
	var cmd *exec.Cmd
	done := make(chan struct{})
	go func() {
		defer close(done)
		backoff := time.Second
		for {
			c := exec.Command(h.d.Exec, h.d.Args...)
			c.Dir = h.d.WorkDir
			c.Stdout, c.Stderr = out, out
			c.Env = os.Environ()
			for k, v := range h.d.Env {
				c.Env = append(c.Env, k+"="+v)
			}
			fmt.Fprintf(out, "[service] %s starting %s %v\n", time.Now().Format(time.RFC3339), h.d.Exec, h.d.Args)
			start := time.Now()
			cmdMu.Lock()
			cmd = c
			err := c.Start()
			cmdMu.Unlock()
			if err == nil {
				err = c.Wait()
			}
			fmt.Fprintf(out, "[service] %s process exited: %v\n", time.Now().Format(time.RFC3339), err)
			select {
			case <-stop:
				return
			default:
			}
			if time.Since(start) > time.Minute {
				backoff = time.Second
			}
			select {
			case <-stop:
				return
			case <-time.After(backoff):
			}
			if backoff < 30*time.Second {
				backoff *= 2
			}
		}
	}()
	s <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for c := range r {
		switch c.Cmd {
		case svc.Interrogate:
			s <- c.CurrentStatus
		case svc.Stop, svc.Shutdown:
			s <- svc.Status{State: svc.StopPending}
			close(stop)
			cmdMu.Lock()
			if cmd != nil && cmd.Process != nil {
				cmd.Process.Kill()
			}
			cmdMu.Unlock()
			select {
			case <-done:
			case <-time.After(10 * time.Second):
			}
			return false, 0
		}
	}
	return false, 0
}

func main() {
	d, exe := load()
	isSvc, _ := svc.IsWindowsService()
	if isSvc {
		svc.Run(d.Name, &host{d})
		return
	}
	if len(os.Args) < 2 {
		fmt.Println("usage: install | uninstall | start | stop | run")
		return
	}
	m, err := mgr.Connect()
	if err != nil && os.Args[1] != "run" {
		fmt.Println("service manager:", err, "(run as Administrator)")
		os.Exit(1)
	}
	switch os.Args[1] {
	case "install":
		s, err := m.CreateService(d.Name, exe, mgr.Config{DisplayName: d.DisplayName, Description: d.Description, StartType: mgr.StartAutomatic, Dependencies: d.DependsOn, DelayedAutoStart: true})
		if err != nil {
			fmt.Println("install failed:", err)
			os.Exit(1)
		}
		s.SetRecoveryActions([]mgr.RecoveryAction{{Type: mgr.ServiceRestart, Delay: 5 * time.Second}, {Type: mgr.ServiceRestart, Delay: 15 * time.Second}, {Type: mgr.ServiceRestart, Delay: 60 * time.Second}}, 86400)
		s.Close()
		fmt.Println("installed", d.Name)
	case "uninstall":
		s, err := m.OpenService(d.Name)
		if err != nil {
			fmt.Println("not installed")
			return
		}
		s.Control(svc.Stop)
		time.Sleep(2 * time.Second)
		s.Delete()
		s.Close()
		fmt.Println("removed", d.Name)
	case "start":
		s, err := m.OpenService(d.Name)
		if err == nil {
			err = s.Start()
			s.Close()
		}
		fmt.Println("start:", errOrOK(err))
	case "stop":
		s, err := m.OpenService(d.Name)
		if err == nil {
			_, err = s.Control(svc.Stop)
			s.Close()
		}
		fmt.Println("stop:", errOrOK(err))
	case "run":
		c := exec.Command(d.Exec, d.Args...)
		c.Dir, c.Stdout, c.Stderr = d.WorkDir, os.Stdout, os.Stderr
		c.Env = os.Environ()
		for k, v := range d.Env {
			c.Env = append(c.Env, k+"="+v)
		}
		if err := c.Run(); err != nil {
			fmt.Println(err)
		}
	}
}

func errOrOK(err error) string {
	if err != nil {
		return err.Error()
	}
	return "ok"
}
