# HangoutVR

A small multiplayer 3D hangout that runs in the browser, a bit like VRChat. You run the server on a spare
Linux laptop. Friends open a URL, pick a name and walk around together as simple avatars. They can talk
over their microphones, and **an avatar's mouth moves when that player talks**. Anyone can **upload
models made in Blender (`.glb`)** to use as their avatar or as the shared map.

- No accounts and no installs for players: it's just a web page (desktop, phone, or a WebXR headset).
- Voice chat is peer-to-peer WebRTC with distance-based volume. Lip sync is driven by each player's own mic level.
- Works on a LAN with no internet connection: three.js is served by the laptop itself, not a CDN.
- Uploaded avatars and the current map are saved on the laptop and survive restarts.

---

## Quick start

On the laptop that will be the server (Debian/Ubuntu/Mint, Fedora or Arch):

```bash
# get the code onto the laptop (git clone, or copy the folder over with a USB stick or scp)
git clone <your-repo-url> hangoutvr      # or: scp -r vrgame/ me@laptop:~/hangoutvr
cd hangoutvr

./scripts/install.sh
```

The installer:
1. installs Node.js 20+ if it's missing (from the distro, or NodeSource on Debian/Ubuntu),
2. runs `npm ci --omit=dev`,
3. offers to open TCP ports **8443** and **8080** in `ufw` or `firewalld` if one is active,
4. offers to install a **systemd service** (`hangoutvr`) that runs as your user and starts on boot.

Run it as your normal user (it calls `sudo` when it needs to). It's safe to run again after an update.
Non-interactive: `./scripts/install.sh --yes`. To skip parts: `--no-service`, `--no-firewall`.

Prefer to run it by hand instead?

```bash
npm install
npm start          # or: npm run dev  (restarts when server files change)
```

At startup the server prints the URLs to share, for example:

```
  │    https://192.168.1.42:8443   [wlan0]
  │    https://mylaptop.local:8443   (mDNS, if your network supports it)
```

Service commands:

```bash
systemctl status hangoutvr
journalctl -u hangoutvr -f          # live logs, including the share URLs
sudo systemctl restart hangoutvr    # after pulling updates
./scripts/uninstall.sh              # remove the service and firewall rules (add --purge to delete uploads too)
```

## How friends join (same Wi-Fi)

1. Open **`https://<laptop-ip>:8443`**, using the address the server printed.
2. The browser warns that the certificate isn't trusted, because it's self-signed. Click
   **Advanced → Proceed / Accept the risk** (in Safari: *Show details → visit this website*). Each device only needs to do this once.
   **HTTPS is required for microphones**: browsers only allow mic access on `https://` pages (or `localhost`).
3. Enter a name, pick a color and an avatar, then click **Join** and allow the microphone.

`http://<laptop-ip>:8080` redirects to the HTTPS address, so it also works as a link to share.

If the laptop's IP address changes (another network, or a new DHCP lease), the server generates a new certificate
on its next start, and everyone accepts the warning once more. To avoid that, give the laptop a DHCP reservation in your router.

## Controls

| Action | Keys |
|---|---|
| Walk forward / back | **W S** or **↑ ↓** |
| Turn left / right | **← →** (the camera turns with you) |
| Step sideways | **A D** |
| Run | hold **Shift** |
| Jump | **Space** |
| Turn with the mouse | drag, or click to lock the pointer (wheel zooms the third-person camera) |
| Free look | **C** or the 🔭 button: the mouse moves only the camera; press again to lock it behind you |
| First / third person | **V** |
| Chat | **Enter** to type, Enter to send, Esc to cancel |
| Mute mic | **M**, or the mic button in the HUD |
| Phone/tablet | left on-screen joystick moves, drag on the right half to look |
| VR headset | "Enter VR" button (WebXR), left thumbstick moves |

## Uploading Blender creations

In Blender: **File → Export → glTF 2.0**, Format **glTF Binary (.glb)**. In the game, open the **Upload**
panel, pick the file and choose **Avatar** or **Map**, then click "Use as my avatar" or "Set as map for everyone".

- **Avatars** are scaled to about 1.7 m tall automatically. Model them facing the Blender **Front** view (-Y); that becomes forward in the game.
- **Lip sync**: add a **shape key named `mouthOpen`** (the mouth fully open). The game sets it from your mic level.
  A bone named `jaw` or an object whose name starts with `mouth` also works. Models with none of these get a small generated mouth.
- **Maps** are used at their real size (1 Blender unit = 1 m). Add an empty named `spawn` to choose where players appear.
- The upload limit is 100 MB (`MAX_UPLOAD_MB`). Keep models reasonably light so phones can handle them.

The step-by-step guide is in **[docs/BLENDER_GUIDE.md](docs/BLENDER_GUIDE.md)**. Voice details are in [docs/VOICE.md](docs/VOICE.md).

Uploaded files live in `uploads/avatars/` and `uploads/maps/`, named by content hash. Display names are in
`uploads/index.json`. To remove an upload, delete its `.glb` file. It then drops out of the list.

## Playing over the internet

The server is meant for a LAN. To invite friends who aren't on your Wi-Fi:

- **Tailscale (recommended).** Install [Tailscale](https://tailscale.com) on the laptop and on each friend's device
  (or share the laptop to their tailnet). They open `https://<laptop-tailscale-ip>:8443` (a `100.x.y.z` address,
  which the server prints and includes in its certificate). It's encrypted, nothing is exposed to the public internet,
  and voice connects directly. This is the easiest safe option.
- **Router port forwarding.** Forward TCP **8443** to the laptop, then share `https://<your-public-ip>:8443`.
  Friends still click through the certificate warning. The cert doesn't list your public IP, so the warning is
  about the name mismatch too, but it works. Caveats: **anyone who finds the URL can join and upload files**. Voice
  might not connect for players behind strict NATs. Add a TURN server through `ICE_SERVERS` if that happens.
- **Cloudflare Tunnel.** `cloudflared tunnel --url https://localhost:8443 --no-tls-verify` gives you a public
  `https://…trycloudflare.com` URL with a **real, trusted certificate** (no warning, so mics just work). Caveats: the
  game traffic goes through Cloudflare, the URL is public, uploads are capped at 100 MB by Cloudflare's free plan,
  and WebRTC voice still has to connect peer-to-peer, so some players may need STUN/TURN in `ICE_SERVERS`, e.g.
  `ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"}]'`. (Or run the server with `HTTPS=0` and point the tunnel at
  `http://localhost:8080`.)

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8443` | HTTPS port |
| `HTTP_PORT` | `8080` | Plain HTTP port. It redirects to HTTPS, or serves the app when `HTTPS=0`. `0` turns it off |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `HTTPS` | `1` | `0` turns HTTPS off (mics then only work on `http://localhost`) |
| `HTTP_REDIRECT` | `1` | `0` makes the HTTP port serve the app instead of redirecting (useful behind a TLS proxy) |
| `TLS_CERT`, `TLS_KEY` | *(unset)* | Paths to your own certificate and key, used instead of the self-signed one |
| `MAX_PLAYERS` | `32` | Room size (voice is a peer-to-peer mesh, so roughly 10 talking players is the practical limit) |
| `MAX_UPLOAD_MB` | `100` | Upload size limit |
| `ICE_SERVERS` | Google public STUN | JSON array of WebRTC ICE servers (STUN/TURN). A LAN needs none (`'[]'`); internet play needs STUN, and TURN for strict NATs |
| `UPLOADS_DIR`, `DATA_DIR`, `CERTS_DIR` | `./uploads`, `./data`, `./certs` | Storage locations |

With the systemd service, put overrides in `/etc/default/hangoutvr` (one `KEY=value` per line), then
`sudo systemctl restart hangoutvr`. To change the ports, re-run the installer with `PORT=… HTTP_PORT=… ./scripts/install.sh`
so the firewall rules change too.

Certificates: the server makes `certs/cert.pem` and `certs/key.pem` on first start, with SANs for `localhost`, `127.0.0.1`,
the hostname, `<hostname>.local` and every LAN IPv4 address. It regenerates them when that list changes. If generation
ever fails, `./scripts/gen-cert.sh` makes the same cert with openssl.

## Troubleshooting

- **"Microphone blocked" or no mic prompt**: the page must be opened over **https://** (or `http://localhost` on the
  laptop itself). Check the browser's site permissions (the lock icon) and the OS mic privacy settings.
- **Friends can't connect at all**: check that they're on the same network, not a guest Wi-Fi with client isolation, and
  that the firewall allows 8443/8080: `sudo ufw allow 8443/tcp` or
  `sudo firewall-cmd --permanent --add-port=8443/tcp && sudo firewall-cmd --reload`. Test from the laptop with
  `curl -k https://localhost:8443/api/status`.
- **Players can see each other but can't hear each other**: someone may be on a different network or a VPN. Try Tailscale,
  or add STUN/TURN servers with `ICE_SERVERS`. Also check that nobody is muted and the tab isn't muted.
- **The server stops when the laptop lid is closed**: tell logind to ignore the lid. Edit `/etc/systemd/logind.conf`, set
  `HandleLidSwitch=ignore` and `HandleLidSwitchExternalPower=ignore`, then run `sudo systemctl restart systemd-logind`. Also turn off
  automatic suspend in the power settings (on GNOME: `gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing'`).
- **"Port 8443 is already in use"**: another copy is running, often the systemd service (`systemctl status hangoutvr`).
  Or pick another port with `PORT=9443 npm start`.
- **An uploaded model is invisible, huge, or sideways**: see docs/BLENDER_GUIDE.md (apply transforms, export as `.glb`, +Y up).
- **Changes don't show up after an update**: JS and HTML are served with `Cache-Control: no-cache`, so a normal reload is
  enough. Restart the service after pulling updates.

## Security notes

- **Anyone who can reach the URL can join, chat and upload files** (only `.glb` files that pass a format check are accepted). There
  are no accounts or passwords. Keep the server on your home LAN or behind Tailscale, and don't port-forward it permanently.
- The self-signed certificate encrypts traffic, but it can't prove the server's identity. That's fine at home. Use a real certificate
  (`TLS_CERT`/`TLS_KEY`, or a Cloudflare Tunnel) for anything public.
- The service runs as your normal user, not root. Uploads are stored under `uploads/` with hashed names, and every WebSocket
  message is size-limited (64 KB), rate-limited and validated.

## Project layout

```
server/            Node.js server (Express + ws)
  index.js           HTTP/HTTPS servers, static files, startup
  room.js            WebSocket protocol (see SPEC.md)
  assets.js          upload API, GLB validation, uploads/index.json
  certs.js           self-signed certificate generation
  config.js          environment variables
  test/              npm test: starts a throwaway server and checks the HTTP + WebSocket APIs
public/            browser app (three.js via import map, no build step)
docs/              Blender and voice guides
scripts/           install.sh, uninstall.sh, gen-cert.sh, hangoutvr.service
SPEC.md            protocol and module contract
```

Run the server tests with `npm test`. It uses ports 18443/18080 and a temporary data folder.
