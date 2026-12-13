<div align="center">

<img src="web/assets/logo-full.png" width="220" alt="OpenMeet">

### Self-hosted video meetings, calls and team chat — Arabic & English

Run your own meetings platform on a single Windows Server, sign in with Active Directory, keep every call, chat and recording inside your network.

[**Download**](https://github.com/jihadataya1997-hue/OpenMeet/releases/latest) · [Admin guide (Arabic)](docs/ADMIN-GUIDE.md) · [العربية](#بالعربية)

</div>

![Home](docs/screenshots/home.png)

## Features

- **Video & audio meetings** — instant or scheduled, meeting ID + link, screen sharing with system audio, raise hand, in-meeting chat, grid and speaker views.
- **Direct calls** — ring a colleague, missed calls, call history.
- **Team chat** — direct and group conversations, files and images, typing and unread indicators, presence.
- **Scheduling** — Outlook-friendly bilingual email invitations with an `.ics` calendar file, updates, cancellations and reminders.
- **Recording** — the organizer or a co-organizer records audio + video to MP4; files are stored on your server and can be downloaded any time.
- **AI noise suppression** — RNNoise runs in the browser to remove keyboard, AC and street noise.
- **Co-organizers** — let an invitee manage and record the meeting when the organizer is absent.
- **Active Directory / LDAP** sign-in (plus local accounts), group-based access and admin rights, scheduled directory sync.
- **Full admin console** — dashboard, live rooms, users, AD and SMTP setup with step-by-step tests, security policies, feature toggles, **branding**, HTTPS certificate upload (applied without restart), logs, backup and audit trail.
- **Arabic (RTL) and English** throughout.
- **Clients** — any modern browser, plus a lightweight Windows 10/11 app (WebView2).

## Make it yours

Everything that identifies an organization is configurable from **Admin → Branding**, no rebuild needed:

| Setting | Where |
|---|---|
| Logos (light, dark, square mark, email header) | Admin → Branding → upload PNG/SVG |
| Organization name (Arabic / English), product name | Admin → Branding |
| Primary and accent colours | Admin → Branding |
| Sign-in headline, email footer | Admin → Branding |

Default logos live in [`web/assets/`](web/assets) if you prefer to replace the files directly.

| | |
|---|---|
| ![Meetings](docs/screenshots/meetings.png) | ![Chat](docs/screenshots/chat.png) |
| ![Admin dashboard](docs/screenshots/admin-dashboard.png) | ![Branding](docs/screenshots/admin-branding.png) |

## Quick start (Windows Server)

1. Download `OpenMeet-Server-Setup-<version>.exe` from [Releases](https://github.com/jihadataya1997-hue/OpenMeet/releases/latest).
2. Run it as administrator. Enter the server name, HTTPS port (pick 8443 if IIS already uses 443) and the first admin account.
3. Open `https://<server-name>` and sign in. Configure Active Directory and email under **Admin**.
4. Optional: give staff `OpenMeet-Setup-<version>.exe` (silent install: `/S /SERVER=https://meet.corp.local`). It is also offered on the sign-in page.

The installer bundles Node.js and the LiveKit media server, creates the Windows services, opens the firewall ports and generates a self-signed certificate. Upload a certificate from your internal CA under **Admin → HTTPS certificate** so browsers trust the site. Start menu → **Diagnostics** checks the installation.

**Ports** (opened by the installer): 80 and 443/TCP (web), 7881/TCP and 50000–60000/UDP (media), 3478/UDP and 30000–40000/UDP (TURN).

Developed and tested on Windows Server 2025; the Windows client needs Windows 10/11 with WebView2 (built in).

## Try it on Linux / macOS (development)

```bash
# 1) media server: https://docs.livekit.io/home/self-hosting/local/
livekit-server --dev --bind 127.0.0.1          # devkey / secret

# 2) web server
cd server && npm install
cat > config.json <<'EOF'
{ "publicUrl": "http://localhost:8080", "http": { "port": 8080, "redirectToHttps": false }, "https": { "enabled": false },
  "jwtSecret": "change-me-to-a-long-random-string", "livekit": { "apiKey": "devkey", "apiSecret": "secret" } }
EOF
node src/cli.js create-admin admin 'YourPassw0rd'
node src/index.js                               # http://localhost:8080
```

Camera and microphone work on `localhost` over HTTP; anywhere else browsers require HTTPS.

## Build the Windows installers

```bash
# needs Go 1.26+, Node 22, NSIS (makensis), mingw-w64 windres
cd desktop-win && x86_64-w64-mingw32-windres --preprocessor=cpp app.rc -O coff -o rsrc_windows_amd64.syso \
  && GOOS=windows GOARCH=amd64 go build -ldflags "-s -w -H windowsgui" -o build/OpenMeet.exe .
cd ../deploy/installers && makensis -DSRC=../../desktop-win/build -DOUTDIR=../../release client.nsi
cd ../.. && bash tools/package.sh                # server zip, setup and update installers in release/
```

## Architecture

```
Browser / Windows app ──HTTPS──▶ OpenMeet-Web (Node.js 22: Express, Socket.IO, SQLite, LDAP, SMTP)
        │                              │  /rtc signalling proxy
        └────────WebRTC (UDP/TCP)────▶ OpenMeet-Media (LiveKit SFU + TURN)
```

| Path | Contents |
|---|---|
| `server/` | API, realtime, auth (AD/local), meetings, chat, recordings, mailer, admin |
| `web/` | Web client — plain ES modules, no build step |
| `desktop-win/` | Windows client (Go + WebView2) |
| `deploy/` | NSIS installers, setup/diagnostics helper, service wrapper, PowerShell scripts |
| `tools/package.sh` | Release build |

## Third-party software

[LiveKit](https://github.com/livekit/livekit) and livekit-client (Apache-2.0), [RNNoise](https://github.com/xiph/rnnoise) via [web-noise-suppressor](https://github.com/sapphi-red/web-noise-suppressor) (BSD / MIT), [go-webview2](https://github.com/jchv/go-webview2) (MIT), [Lucide](https://lucide.dev) icons (ISC), IBM Plex Sans Arabic (OFL), and the npm packages listed in `server/package.json`.

## License

[MIT](LICENSE)

---

## بالعربية

**OpenMeet** منصة اجتماعات مرئية ومكالمات ومحادثات تعمل بالكامل على خوادمك (On-Premises)، بواجهة عربية وإنكليزية، وتسجيل دخول بحسابات Active Directory.

- اجتماعات فيديو وصوت فورية ومجدولة مع مشاركة الشاشة، ومكالمات مباشرة بين الزملاء.
- محادثات فردية وجماعية مع الملفات.
- دعوات بالبريد متوافقة مع Outlook مع ملف تقويم وتذكير.
- تسجيل الاجتماعات وحفظها على الخادم، ومساعد منظّم.
- عزل الضجيج عن المايك بالذكاء الاصطناعي.
- لوحة إدارة كاملة، ومنها **الهوية البصرية**: ارفع شعار مؤسستك واختر الاسم والألوان من الإدارة ← الهوية البصرية، بدون أي تعديل على الكود.

**التثبيت:** نزّل `OpenMeet-Server-Setup` من صفحة [Releases](https://github.com/jihadataya1997-hue/OpenMeet/releases/latest) وشغّله كمسؤول على Windows Server، ثم افتح `https://اسم-الخادم`. الدليل الكامل: [docs/ADMIN-GUIDE.md](docs/ADMIN-GUIDE.md).

![الرئيسية](docs/screenshots/home-ar.png)
