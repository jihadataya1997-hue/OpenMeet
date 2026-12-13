// openmeet-setup: installs, diagnoses and removes the OpenMeet server on Windows without PowerShell.
//
//	openmeet-setup.exe install  -dir C:\OpenMeet -host meet.corp.local [-port 443] [-admin admin] [-pfx file.pfx]
//	                           (admin password and pfx password are read from OM_ADMIN_PASSWORD / OM_PFX_PASSWORD)
//	openmeet-setup.exe stop     -dir C:\OpenMeet
//	openmeet-setup.exe doctor   -dir C:\OpenMeet
//	openmeet-setup.exe uninstall -dir C:\OpenMeet [-purge]
package main

import (
	"bufio"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"flag"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

var logW io.Writer = os.Stdout

func say(format string, a ...any) {
	fmt.Fprintf(logW, "[%s] %s\n", time.Now().Format("15:04:05"), fmt.Sprintf(format, a...))
}
func fail(format string, a ...any) {
	say("ERROR: "+format, a...)
	os.Exit(1)
}

func randHex(n int) string { b := make([]byte, n); rand.Read(b); return hex.EncodeToString(b) }

func run(name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// ---------------------------------------------------------------- network helpers
func primaryIP() string {
	// the address used to reach other hosts is the one clients will see
	if c, err := net.Dial("udp", "10.255.255.255:9"); err == nil {
		defer c.Close()
		if a, ok := c.LocalAddr().(*net.UDPAddr); ok && !a.IP.IsLoopback() {
			return a.IP.String()
		}
	}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLinkLocalUnicast() {
				return n.IP.String()
			}
		}
	}
	return "127.0.0.1"
}

func portFree(proto string, port int) bool {
	if proto == "tcp" {
		l, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
		if err != nil {
			return false
		}
		l.Close()
		return true
	}
	c, err := net.ListenPacket("udp", fmt.Sprintf(":%d", port))
	if err != nil {
		return false
	}
	c.Close()
	return true
}

func portOwner(port int) string {
	out, err := run("netstat", "-ano", "-p", "TCP")
	if err != nil {
		return ""
	}
	for _, l := range strings.Split(out, "\n") {
		f := strings.Fields(l)
		if len(f) >= 5 && strings.HasSuffix(f[1], fmt.Sprintf(":%d", port)) && strings.EqualFold(f[3], "LISTENING") {
			pid := f[4]
			name, _ := run("tasklist", "/FI", "PID eq "+pid, "/FO", "CSV", "/NH")
			return fmt.Sprintf("PID %s %s", pid, name)
		}
	}
	return ""
}

// ---------------------------------------------------------------- certificate
func selfSigned(dir, host, ip string) (certPath, keyPath string) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	short := strings.Split(host, ".")[0]
	tpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: host, Organization: []string{"OpenMeet"}, OrganizationalUnit: []string{"OpenMeet"}},
		NotBefore:    time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(5, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, IsCA: true,
		DNSNames:    uniq([]string{host, short, "localhost"}),
		IPAddresses: []net.IP{net.ParseIP(ip), net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		fail("certificate: %v", err)
	}
	certPath, keyPath = filepath.Join(dir, "server.crt"), filepath.Join(dir, "server.key")
	os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644)
	os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}), 0o600)
	os.WriteFile(filepath.Join(filepath.Dir(dir), "OpenMeet-Certificate.cer"), der, 0o644)
	return
}

func uniq(s []string) []string {
	m := map[string]bool{}
	var out []string
	for _, v := range s {
		if v != "" && !m[strings.ToLower(v)] {
			m[strings.ToLower(v)] = true
			out = append(out, v)
		}
	}
	return out
}

// ---------------------------------------------------------------- config
func readJSON(p string) map[string]any {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	b = []byte(strings.TrimPrefix(string(b), "\ufeff"))
	var m map[string]any
	if json.Unmarshal(b, &m) != nil {
		return nil
	}
	return m
}
func writeJSON(p string, v any) {
	b, _ := json.MarshalIndent(v, "", "  ")
	if err := os.WriteFile(p, b, 0o600); err != nil {
		fail("write %s: %v", p, err)
	}
}
func sub(m map[string]any, k string) map[string]any {
	if v, ok := m[k].(map[string]any); ok {
		return v
	}
	n := map[string]any{}
	m[k] = n
	return n
}

// ---------------------------------------------------------------- services
type svcDef struct {
	Name        string            `json:"name"`
	DisplayName string            `json:"displayName"`
	Description string            `json:"description"`
	Exec        string            `json:"exec"`
	Args        []string          `json:"args"`
	WorkDir     string            `json:"workDir"`
	LogFile     string            `json:"logFile"`
	Env         map[string]string `json:"env,omitempty"`
	DependsOn   []string          `json:"dependsOn,omitempty"`
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

func tail(p string, n int) string {
	f, err := os.Open(p)
	if err != nil {
		return "(no log file: " + p + ")"
	}
	defer f.Close()
	var lines []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		lines = append(lines, sc.Text())
		if len(lines) > n {
			lines = lines[1:]
		}
	}
	return strings.Join(lines, "\n")
}

func health(port int, wait time.Duration) error {
	cl := &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}
	deadline := time.Now().Add(wait)
	var last error
	for time.Now().Before(deadline) {
		r, err := cl.Get(fmt.Sprintf("https://127.0.0.1:%d/api/health", port))
		if err == nil {
			r.Body.Close()
			if r.StatusCode == 200 {
				return nil
			}
			err = fmt.Errorf("HTTP %d", r.StatusCode)
		}
		last = err
		time.Sleep(2 * time.Second)
	}
	return last
}

// ---------------------------------------------------------------- commands
func main() {
	if len(os.Args) < 2 {
		fmt.Println("usage: openmeet-setup install|stop|doctor|uninstall -dir C:\\OpenMeet ...")
		os.Exit(2)
	}
	cmd := os.Args[1]
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	dir := fs.String("dir", `C:\OpenMeet`, "install directory")
	host := fs.String("host", "", "DNS name clients use")
	port := fs.Int("port", 443, "HTTPS port")
	admin := fs.String("admin", "admin", "first administrator user name")
	pfx := fs.String("pfx", "", "PFX certificate from your internal CA (optional)")
	purge := fs.Bool("purge", false, "uninstall: also delete config, data and logs")
	fs.Parse(os.Args[2:])
	os.MkdirAll(filepath.Join(*dir, "logs"), 0o755)
	if lf, err := os.OpenFile(filepath.Join(*dir, "logs", "setup.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		logW = io.MultiWriter(os.Stdout, lf)
		defer lf.Close()
	}
	switch cmd {
	case "install":
		install(*dir, *host, *port, *admin, *pfx)
	case "stop":
		stopServices(*dir)
	case "doctor":
		doctor(*dir)
	case "uninstall":
		uninstall(*dir, *purge)
	default:
		fail("unknown command %s", cmd)
	}
}

var services = []string{"OpenMeet-Web", "OpenMeet-Media"}

func stopServices(dir string) {
	for _, s := range services {
		if out, err := run("sc.exe", "query", s); err == nil && strings.Contains(out, "RUNNING") {
			say("stopping %s", s)
			run("sc.exe", "stop", s)
		}
	}
	for i := 0; i < 20; i++ {
		running := false
		for _, s := range services {
			if out, _ := run("sc.exe", "query", s); strings.Contains(out, "RUNNING") || strings.Contains(out, "STOP_PENDING") {
				running = true
			}
		}
		if !running {
			break
		}
		time.Sleep(time.Second)
	}
	run("taskkill", "/F", "/IM", "livekit-server.exe")
}

func install(dir, host string, port int, adminUser, pfxPath string) {
	say("OpenMeet server setup - install dir %s", dir)
	for _, p := range []string{`bin\node.exe`, `bin\livekit-server.exe`, `server\src\index.js`, `web\index.html`, `services\openmeet-service.exe`} {
		if _, err := os.Stat(filepath.Join(dir, p)); err != nil {
			fail("missing file %s - the package was not extracted correctly", p)
		}
	}
	ip := primaryIP()
	if host == "" {
		h, _ := os.Hostname()
		host = strings.ToLower(h)
		if d := os.Getenv("USERDNSDOMAIN"); d != "" {
			host += "." + strings.ToLower(d)
		}
	}
	say("server name: %s   server IP: %s   HTTPS port: %d", host, ip, port)

	stopServices(dir)
	time.Sleep(time.Second)

	// ports
	if !portFree("tcp", port) {
		fail("TCP port %d is already used by another program (%s). Stop it (often IIS: 'iisreset /stop' or remove the 443 binding) or re-run setup with another port.", port, portOwner(port))
	}
	httpPort := 80
	if !portFree("tcp", 80) {
		say("WARNING: port 80 is used by %s - the http->https redirect will be disabled", portOwner(80))
		httpPort = 0
	}
	for _, p := range []int{7880, 7881} {
		if !portFree("tcp", p) {
			fail("TCP port %d is already in use (%s)", p, portOwner(p))
		}
	}

	cfgDir := filepath.Join(dir, "config")
	for _, d := range []string{cfgDir, filepath.Join(dir, "data"), filepath.Join(dir, "logs")} {
		os.MkdirAll(d, 0o755)
	}
	run("icacls", cfgDir, "/inheritance:r", "/grant:r", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F")
	run("icacls", filepath.Join(dir, "data"), "/inheritance:r", "/grant:r", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-18:(OI)(CI)F")

	// config.json
	cfgPath := filepath.Join(cfgDir, "config.json")
	cfg := readJSON(cfgPath)
	fresh := cfg == nil
	if fresh {
		cfg = readJSON(filepath.Join(dir, "server", "config.example.json"))
		if cfg == nil {
			fail("cannot read config.example.json")
		}
		cfg["jwtSecret"] = randHex(32)
		lk := sub(cfg, "livekit")
		lk["apiKey"] = "OM" + randHex(6)
		lk["apiSecret"] = randHex(32)
		lk["internalUrl"] = "http://127.0.0.1:7880"
		say("created new configuration")
	} else {
		say("keeping existing configuration (upgrade)")
	}
	pub := "https://" + host
	if port != 443 {
		pub += fmt.Sprintf(":%d", port)
	}
	cfg["publicUrl"] = pub
	hs := sub(cfg, "https")
	hs["enabled"], hs["port"] = true, port
	hp := sub(cfg, "http")
	hp["port"], hp["redirectToHttps"] = httpPort, httpPort != 0
	if httpPort == 0 {
		hp["port"] = 80
		hp["redirectToHttps"] = false
	}

	// certificate
	if pfxPath != "" {
		dst := filepath.Join(cfgDir, "server.pfx")
		if err := copyFile(pfxPath, dst); err != nil {
			fail("copy certificate: %v", err)
		}
		hs["pfxPath"], hs["pfxPassphrase"], hs["certPath"], hs["keyPath"] = filepath.ToSlash(dst), os.Getenv("OM_PFX_PASSWORD"), "", ""
		say("using the supplied PFX certificate")
	} else if s, _ := hs["certPath"].(string); s == "" || fresh || !fileExists(s) {
		if p, _ := hs["pfxPath"].(string); !fresh && p != "" && fileExists(p) && !strings.Contains(p, "C:/OpenMeet/certs/server.pfx") {
			say("keeping existing PFX certificate")
		} else {
			c, k := selfSigned(cfgDir, host, ip)
			hs["certPath"], hs["keyPath"], hs["pfxPath"], hs["pfxPassphrase"] = filepath.ToSlash(c), filepath.ToSlash(k), "", ""
			cer := filepath.Join(dir, "OpenMeet-Certificate.cer")
			if out, err := run("certutil", "-f", "-addstore", "Root", cer); err != nil {
				say("WARNING: could not add certificate to this server's trusted store: %s", out)
			}
			say("created a self-signed certificate for %s / %s", host, ip)
			say("  -> distribute %s to client PCs (GPO: Trusted Root Certification Authorities)", cer)
		}
	}
	writeJSON(cfgPath, cfg)

	// livekit.yaml
	lk := sub(cfg, "livekit")
	maxP := 300.0
	if m, ok := sub(cfg, "meetings")["maxParticipantsPerRoom"].(float64); ok {
		maxP = m
	}
	yaml := fmt.Sprintf(`port: 7880
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 60000
  use_external_ip: false
  node_ip: %s
turn:
  enabled: true
  udp_port: 3478
  relay_range_start: 30000
  relay_range_end: 40000
room:
  auto_create: true
  empty_timeout: 300
  departure_timeout: 20
  max_participants: %d
keys:
  %s: %s
logging:
  level: info
`, ip, int(maxP), lk["apiKey"], lk["apiSecret"])
	lkPath := filepath.Join(cfgDir, "livekit.yaml")
	os.WriteFile(lkPath, []byte(yaml), 0o600)

	// services
	svcDir := filepath.Join(dir, "services")
	defs := []svcDef{
		{Name: "OpenMeet-Media", DisplayName: "OpenMeet Media Server", Description: "OpenMeet audio/video server (LiveKit SFU)",
			Exec: filepath.Join(dir, "bin", "livekit-server.exe"), Args: []string{"--config", lkPath}, WorkDir: dir, LogFile: filepath.Join(dir, "logs", "media.log")},
		{Name: "OpenMeet-Web", DisplayName: "OpenMeet Web Server", Description: "OpenMeet web client, API, chat and scheduling",
			Exec: filepath.Join(dir, "bin", "node.exe"), Args: []string{"--no-warnings", filepath.Join(dir, "server", "src", "index.js")},
			WorkDir: filepath.Join(dir, "server"), LogFile: filepath.Join(dir, "logs", "web.log"),
			Env: map[string]string{"OM_CONFIG": cfgPath, "OM_DATA": filepath.Join(dir, "data"), "OM_WEB": filepath.Join(dir, "web"), "OM_LOGS": filepath.Join(dir, "logs"), "NODE_ENV": "production"}},
	}
	for _, d := range defs {
		exe := filepath.Join(svcDir, d.Name+".exe")
		if err := copyFile(filepath.Join(svcDir, "openmeet-service.exe"), exe); err != nil {
			fail("copy service host: %v", err)
		}
		b, _ := json.MarshalIndent(d, "", "  ")
		os.WriteFile(filepath.Join(svcDir, d.Name+".json"), b, 0o644)
		if out, _ := run("sc.exe", "query", d.Name); strings.Contains(out, "1060") || strings.Contains(strings.ToLower(out), "does not exist") {
			out, err := run(exe, "install")
			say("%s", out)
			if err != nil {
				fail("cannot register service %s", d.Name)
			}
		} else {
			say("service %s already registered", d.Name)
		}
	}

	// firewall
	say("configuring Windows Firewall")
	run("netsh", "advfirewall", "firewall", "delete", "rule", "name=OpenMeet")
	rules := [][]string{{"TCP", fmt.Sprintf("80,%d", port)}, {"TCP", "7881"}, {"UDP", "3478,30000-40000,50000-60000"}}
	for _, r := range rules {
		if out, err := run("netsh", "advfirewall", "firewall", "add", "rule", "name=OpenMeet", "dir=in", "action=allow", "protocol="+r[0], "localport="+r[1], "profile=any"); err != nil {
			say("WARNING firewall rule %v: %s", r, out)
		}
	}

	// administrator
	if pw := os.Getenv("OM_ADMIN_PASSWORD"); pw != "" {
		cmd := exec.Command(filepath.Join(dir, "bin", "node.exe"), "--no-warnings", filepath.Join(dir, "server", "src", "cli.js"), "create-admin", adminUser, pw, "Administrator")
		cmd.Env = append(os.Environ(), "OM_CONFIG="+cfgPath, "OM_DATA="+filepath.Join(dir, "data"))
		out, err := cmd.CombinedOutput()
		say("administrator '%s': %s", adminUser, strings.TrimSpace(string(out)))
		if err != nil {
			fail("could not create administrator")
		}
	}

	// start + verify
	for _, s := range []string{"OpenMeet-Media", "OpenMeet-Web"} {
		out, _ := run("sc.exe", "start", s)
		if strings.Contains(out, "FAILED") && !strings.Contains(out, "1056") {
			say("WARNING starting %s: %s", s, out)
		} else {
			say("started %s", s)
		}
		time.Sleep(2 * time.Second)
	}
	say("waiting for the web server to answer on https://127.0.0.1:%d ...", port)
	if err := health(port, 45*time.Second); err != nil {
		say("the web server did not answer: %v", err)
		say("---- last lines of web.log ----\n%s", tail(filepath.Join(dir, "logs", "web.log"), 40))
		say("---- last lines of media.log ----\n%s", tail(filepath.Join(dir, "logs", "media.log"), 15))
		fail("installation finished but the server is not running - send logs\\setup.log and logs\\web.log to support")
	}
	say("SUCCESS - OpenMeet is running")
	say("  open %s  (or https://%s%s)", pub, ip, portSuffix(port))
	say("  administrator: %s", adminUser)
}

func portSuffix(p int) string {
	if p == 443 {
		return ""
	}
	return fmt.Sprintf(":%d", p)
}

func fileExists(p string) bool { _, err := os.Stat(filepath.FromSlash(p)); return err == nil }

func doctor(dir string) {
	say("OpenMeet diagnostics")
	for _, s := range services {
		out, _ := run("sc.exe", "query", s)
		state := "NOT INSTALLED"
		for _, l := range strings.Split(out, "\n") {
			if strings.Contains(l, "STATE") {
				state = strings.TrimSpace(l)
			}
		}
		say("service %-14s %s", s, state)
	}
	cfg := readJSON(filepath.Join(dir, "config", "config.json"))
	port := 443
	if cfg != nil {
		if p, ok := sub(cfg, "https")["port"].(float64); ok {
			port = int(p)
		}
		say("public URL: %v", cfg["publicUrl"])
	}
	say("server IP: %s", primaryIP())
	var ports []string
	for _, p := range []int{port, 80, 7880, 7881} {
		st := "free (nothing listening!)"
		if !portFree("tcp", p) {
			st = "listening: " + portOwner(p)
		}
		ports = append(ports, fmt.Sprintf("  tcp %d: %s", p, st))
	}
	sort.Strings(ports)
	say("ports:\n%s", strings.Join(ports, "\n"))
	if err := health(port, 5*time.Second); err != nil {
		say("health check: FAILED (%v)", err)
	} else {
		say("health check: OK")
	}
	say("---- web.log ----\n%s", tail(filepath.Join(dir, "logs", "web.log"), 30))
	say("---- media.log ----\n%s", tail(filepath.Join(dir, "logs", "media.log"), 10))
}

func uninstall(dir string, purge bool) {
	stopServices(dir)
	for _, s := range services {
		exe := filepath.Join(dir, "services", s+".exe")
		if fileExists(exe) {
			out, _ := run(exe, "uninstall")
			say("%s", out)
		} else {
			run("sc.exe", "delete", s)
		}
	}
	run("netsh", "advfirewall", "firewall", "delete", "rule", "name=OpenMeet")
	for _, d := range []string{"bin", "server", "web", "services"} {
		os.RemoveAll(filepath.Join(dir, d))
	}
	if purge {
		for _, d := range []string{"config", "data"} {
			os.RemoveAll(filepath.Join(dir, d))
		}
	}
	say("OpenMeet removed%s", map[bool]string{true: " (including data)", false: " - data kept in " + filepath.Join(dir, "data")}[purge])
}
