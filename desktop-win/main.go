//go:build windows

// OpenMeet desktop client for Windows 10/11.
// A native window hosting Microsoft Edge WebView2 (built into Windows 11 and current Windows 10),
// pointed at your OpenMeet server.
package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"unsafe"

	webview2 "openmeet-desktop/webview"
)

type config struct {
	ServerURL string `json:"serverUrl"`
}

func exeDir() string { e, _ := os.Executable(); return filepath.Dir(e) }
func userDir() string {
	d := os.Getenv("LOCALAPPDATA")
	if d == "" {
		d = os.TempDir()
	}
	return filepath.Join(d, "OpenMeet")
}

func readCfg(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	var c config
	if json.Unmarshal(b, &c) != nil {
		return ""
	}
	return strings.TrimRight(c.ServerURL, "/")
}

// priority: OPENMEET_URL (GPO) > per-user choice > config.json written by the installer
func serverURL() string {
	if v := os.Getenv("OPENMEET_URL"); v != "" {
		return strings.TrimRight(v, "/")
	}
	if v := readCfg(filepath.Join(userDir(), "config.json")); v != "" {
		return v
	}
	return readCfg(filepath.Join(exeDir(), "config.json"))
}

func saveServer(u string) error {
	p, err := url.Parse(strings.TrimSpace(u))
	if err != nil || (p.Scheme != "https" && p.Scheme != "http") || p.Host == "" {
		return fmt.Errorf("invalid")
	}
	os.MkdirAll(userDir(), 0o755)
	b, _ := json.MarshalIndent(config{ServerURL: p.Scheme + "://" + p.Host}, "", "  ")
	return os.WriteFile(filepath.Join(userDir(), "config.json"), b, 0o644)
}

var codeRe = regexp.MustCompile(`(\d{3}-\d{3}-\d{3})`)

func deepLink() string {
	for _, a := range os.Args[1:] {
		if strings.HasPrefix(strings.ToLower(a), "openmeet:") {
			if m := codeRe.FindString(a); m != "" {
				return m
			}
		}
	}
	return ""
}

func messageBox(title, text string) {
	p := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	t, _ := syscall.UTF16PtrFromString(text)
	c, _ := syscall.UTF16PtrFromString(title)
	p.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), 0x40)
}

func openBrowser(u string) { exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start() }

func htmlEsc(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;").Replace(s)
}

func main() {
	os.MkdirAll(userDir(), 0o755)
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     os.Getenv("OPENMEET_DEBUG") == "1",
		AutoFocus: true,
		DataPath:  filepath.Join(userDir(), "WebView2"),
		WindowOptions: webview2.WindowOptions{
			Title: "OpenMeet", Width: 1360, Height: 860, IconId: 1, Center: true,
		},
	})
	if w == nil {
		messageBox("OpenMeet", "Microsoft Edge WebView2 Runtime is required.\nيتطلب البرنامج Microsoft Edge WebView2 Runtime.\n\nhttps://go.microsoft.com/fwlink/p/?LinkId=2124703")
		openBrowser("https://go.microsoft.com/fwlink/p/?LinkId=2124703")
		return
	}
	defer w.Destroy()
	w.SetSize(980, 640, webview2.HintMin)

	showSetup := func(errText string) {
		html := strings.Replace(setupHTML, "{{URL}}", htmlEsc(serverURL()), 1)
		w.SetHtml(strings.Replace(html, "{{ERR}}", htmlEsc(errText), 1))
	}
	load := func() {
		s := serverURL()
		if s == "" {
			showSetup("")
			return
		}
		if c := deepLink(); c != "" {
			w.Navigate(s + "/join/" + c)
		} else {
			w.Navigate(s)
		}
	}
	w.Bind("absSaveServer", func(u string) bool {
		if saveServer(u) != nil {
			return false
		}
		w.Dispatch(load)
		return true
	})
	w.Bind("absChangeServer", func() { w.Dispatch(func() { showSetup("") }) })
	// Ctrl+Shift+S -> change server address
	w.Init(`window.absDesktop={isDesktop:true};
document.addEventListener('keydown',function(e){if(e.ctrlKey&&e.shiftKey&&(e.key==='S'||e.key==='s')){e.preventDefault();window.absChangeServer();}});`)
	load()
	w.Run()
}

const setupHTML = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>OpenMeet</title><style>
body{margin:0;height:100vh;display:grid;place-items:center;font-family:'Segoe UI',Tahoma,sans-serif;background:linear-gradient(160deg,#0B3A6E,#061F3D);color:#142033}
.card{background:#fff;border-radius:16px;padding:34px;width:440px;box-shadow:0 20px 50px rgba(0,0,0,.3)}h1{margin:0 0 4px;font-size:22px;color:#0B3A6E}
p{color:#6E7B8D;margin:0 0 22px;font-size:13.5px;line-height:1.7}label{font-weight:600;font-size:13px}
input{width:100%;box-sizing:border-box;height:42px;border:1px solid #D3DAE4;border-radius:8px;padding:0 12px;font-size:14px;margin:6px 0 16px;direction:ltr}
button{width:100%;height:44px;border:0;border-radius:8px;background:#0B3A6E;color:#fff;font-weight:700;font-size:15px;cursor:pointer}
.err{background:#FDECEA;color:#8E1F19;padding:10px;border-radius:8px;font-size:13px;margin-bottom:14px}.err:empty{display:none}
.mark{width:56px;height:56px;border-radius:14px;background:#0B3A6E;display:grid;place-items:center;margin-bottom:16px;color:#fff;font:800 28px 'Segoe UI';border-bottom:4px solid #C9A227}
</style></head><body><form class="card" id="f"><div class="mark">A</div><h1>OpenMeet</h1>
<p>أدخل عنوان خادم الاجتماعات الخاص بمؤسستك<br>Enter your OpenMeet server address</p>
<div class="err" id="e">{{ERR}}</div><label for="u">Server / الخادم</label>
<input id="u" value="{{URL}}" placeholder="https://meet.example.local" required autofocus>
<button>متابعة · Continue</button></form>
<script>document.getElementById('f').onsubmit=function(ev){ev.preventDefault();
window.absSaveServer(document.getElementById('u').value.trim()).then(function(ok){if(!ok)document.getElementById('e').textContent='عنوان غير صالح · Invalid address';});};</script>
</body></html>`
