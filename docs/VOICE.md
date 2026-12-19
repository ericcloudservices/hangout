# Voice chat in HangoutVR

Voice is handled by `public/js/voice.js` (the `Voice` class). This page explains how it works and
what to configure when people play from outside your home network.

## How it works

- **Mesh topology.** Every player opens one direct WebRTC audio connection to every other player.
  The game server only relays the small setup messages (`{t:"signal"}` over the WebSocket). The audio
  itself goes straight from browser to browser and never passes through the laptop.
- Connections are made as soon as you join, **even if your mic is off**, so you can listen without a
  microphone. Turning the mic on/off or switching devices just swaps the outgoing track
  (`replaceTrack`); no reconnection is needed.
- Each player measures their own mic loudness locally and sends it as a `talk` message; that drives
  the avatar's **mouth movement** for everyone. Remote audio is not analysed.
- Volume falls off with distance in the game (main.js calls `setPeerVolume`).
- If a connection drops, it repairs itself: first with an ICE restart, then by rebuilding the
  connection after about 8–10 seconds.

### Practical size limit

With a mesh, each player uploads one audio stream per other player. Voice is light (~30–50 kbit/s
per stream), but CPU and Wi-Fi usage grow with every player. **About 8 people talking is a practical
limit**; more can join, but weaker phones or laptops may start to stutter. (Going beyond that would
need an SFU media server such as LiveKit or mediasoup, which this project doesn't include.)

## Why HTTPS is needed

Browsers only allow microphone access (`getUserMedia`) on **secure origins**: `https://…` or
`http://localhost`. A friend opening `http://192.168.1.50:8080` gets no mic at all (they can still
listen). That's why the server runs HTTPS on port 8443 with a self-signed certificate. Each friend
accepts the certificate warning once ("Advanced → Proceed"). If the mic won't start, the game shows the
reason, e.g. *"Microphone requires HTTPS (or localhost). Open the https:// address."*

## LAN: nothing to configure

On the same Wi-Fi/LAN, browsers find each other directly using their local addresses. **No STUN or TURN
server is needed**, so by default `ICE_SERVERS` is empty (`[]`) and everything works without internet.

## Internet play: `ICE_SERVERS`

When players are on different networks (port-forwarding, a Cloudflare Tunnel, etc.), browsers need help
discovering their public addresses. The server passes the `ICE_SERVERS` environment variable (JSON) to
the clients through `GET /api/config`.

**STUN** (free, enough for most home routers):

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"}]' npm start
```

For the systemd service, add to the unit (`sudo systemctl edit hangoutvr`):

```ini
[Service]
Environment=ICE_SERVERS=[{"urls":"stun:stun.l.google.com:19302"}]
```

**TURN** is needed when STUN alone can't connect two players: symmetric NAT, mobile/cellular networks
(CGNAT), strict corporate or school firewalls. Symptoms: players can see each other move but one or both
never hear the other (the debug state stays at `connecting`/`failed`). A TURN server relays the audio,
so the laptop then carries that traffic.

You can run **coturn** on the same laptop:

```bash
sudo apt install coturn          # Fedora: sudo dnf install coturn
```

`/etc/turnserver.conf` (minimal):

```ini
listening-port=3478
fingerprint
lt-cred-mech
user=hangout:choose-a-long-password
realm=hangoutvr
# your public IP if the laptop is behind a router:
external-ip=203.0.113.10/192.168.1.50
min-port=49160
max-port=49200
no-cli
```

Enable it (on Debian/Ubuntu set `TURNSERVER_ENABLED=1` in `/etc/default/coturn`), then
`sudo systemctl enable --now coturn`. Forward/open **3478 TCP+UDP** and **UDP 49160–49200** on your router
and firewall (`sudo ufw allow 3478 && sudo ufw allow 49160:49200/udp`). Then:

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":["turn:YOUR_PUBLIC_IP_OR_DOMAIN:3478?transport=udp","turn:YOUR_PUBLIC_IP_OR_DOMAIN:3478?transport=tcp"],"username":"hangout","credential":"choose-a-long-password"}]' npm start
```

Note: the TURN credentials are visible to anyone who can open the game (they're sent to every
browser), so use a password only for this purpose.

**Tailscale** is often the easiest option: every player on your tailnet behaves as if they're on the
same LAN, so no STUN/TURN is needed (Tailscale relays through its DERP servers if needed).

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| "Microphone requires HTTPS" | Open the `https://…:8443` address, not `http://…:8080`. |
| "Microphone permission was denied" | Click the lock icon in the address bar → allow Microphone, reload. |
| "The microphone is busy" | Another app (Zoom, Discord…) holds the mic exclusively; close it. |
| Can't hear anyone until you click | Browser autoplay policy; the Join click unlocks audio (`resumeAudio()`). |
| Over the internet, nobody hears each other | Set `ICE_SERVERS` with STUN; if still failing, add TURN. |
| Echo | Use headphones; echo cancellation is on, but laptop speakers + mic at high volume can still leak. |
