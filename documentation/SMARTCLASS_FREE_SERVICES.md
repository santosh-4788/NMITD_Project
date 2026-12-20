# NMITD Smart Class: optional free self-hosted services

Smart Class runs fully without any of these services. Each is free, open-source software that you host yourself. None of them needs a subscription or an account with a vendor.

| Service | What it adds | Licence | Status in Smart Class |
|---|---|---|---|
| coturn | Relays calls and online classes for users behind strict NAT or firewalls | BSD-3-Clause | Optional. LiveKit's built-in TURN works too |
| Ollama | Runs a local AI model for the optional assistant | MIT (each model has its own licence) | Integrated, **off by default** |
| ntfy | Phone push notifications | Apache-2.0 / GPL-2.0 | **Not integrated yet.** See the end of this page |

---

## 1. TURN for calls (coturn or LiveKit's built-in TURN)

Most users on the college LAN or Wi-Fi connect directly to LiveKit (UDP 7882, TCP 7881; see `video-server\config\livekit.dev.yaml`). Users on mobile data or strict networks may need a TURN relay.

**Option A: LiveKit's built-in TURN (simplest).** Add this to the LiveKit config and restart LiveKit:

```yaml
turn:
  enabled: true
  domain: turn.your-college.example     # DNS name that points at the LiveKit server
  tls_port: 5349                         # needs a certificate (cert_file / key_file) for TURN/TLS
  udp_port: 3478
```

Open UDP 3478 and TCP 5349 on the firewall.

**Option B: coturn on Linux** (Ubuntu: `sudo apt install coturn`). Put this in `/etc/turnserver.conf`:

```
listening-port=3478
tls-listening-port=5349
realm=turn.your-college.example
use-auth-secret
static-auth-secret=<long random secret>
cert=/etc/letsencrypt/live/turn.your-college.example/fullchain.pem
pkey=/etc/letsencrypt/live/turn.your-college.example/privkey.pem
no-multicast-peers
denied-peer-ip=10.0.0.0-10.255.255.255     # stop the relay reaching internal hosts; adjust for your LAN
```

Then point LiveKit at it in the `rtc.turn_servers` section of the LiveKit config (host, port, protocol, and the same secret). Free Let's Encrypt certificates work for TLS.

The TURN secret lives only in server config files. It is never placed in chat messages or invitations.

## 2. Ollama: the optional AI assistant

The assistant answers questions such as "where is my next lecture?" or "which rooms are free in P3?". It uses facts that Smart Class reads with fixed, read-only queries. The model never runs SQL and never sees private chats. If the assistant is off or Ollama is not running, the rest of the system works as normal.

1. Install Ollama for Windows or Linux from ollama.com (MIT licence).
2. Pull a small model: `ollama pull llama3.2`. Check the licence of the model you choose before using it in the college.
3. Add this to `backend\src\NMITD.SmartClass.Api\appsettings.json`, or to `appsettings.Production.json`:

   ```json
   "Assistant": { "Enabled": true, "OllamaUrl": "http://127.0.0.1:11434", "Model": "llama3.2" }
   ```

4. Restart the API. Users who hold the `assistant.use` permission (HOD, coordinator and faculty by default) see an **Assistant** card on *My timetable*.

Keep Ollama bound to `127.0.0.1`, or to the server's LAN address behind the firewall. Do not expose port 11434 to the internet.

## 3. ntfy: phone push notifications (not integrated yet)

Today notifications reach users in the web app: the bell, live updates over SignalR, and the browser or Android notifications that the existing chat already raises. Smart Class does **not** yet forward notifications to ntfy.

Integrating it safely needs per-user, access-controlled topics, because ntfy topic names that can be guessed would leak timetable and notice content. To add it later:

- Self-host ntfy (`ntfy serve`) with `auth-default-access: deny-all`.
- Create one ntfy user and topic for each Smart Class user.
- Add a small sender in `Academic/AcademicCore.cs` `NotifyAsync`, next to the SignalR push, that POSTs the title and body to the user's topic using an access token.

## Backups

See `SMARTCLASS_BACKUP_AND_RESTORE.md`.
