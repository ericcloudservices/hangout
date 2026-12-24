# Sharing Hangout with friends

In the game, click the **🔗 Invite** button in the top bar. It shows every link that works right now,
with a **Copy** button and a QR code you can scan with a phone. There are three ways to share:

| Who | Link | Changes? | Friends install |
|---|---|---|---|
| Friends on your Wi-Fi | LAN link, e.g. `https://192.168.1.20:8443` | Only if your IP changes | nothing |
| Friends anywhere, quick | `npm run share` → `https://<random-words>.trycloudflare.com` | **Every restart** | nothing |
| Friends anywhere, permanent | Tailscale Funnel → `https://<machine>.<tailnet>.ts.net` | Never | nothing |

---

## 1. Same Wi-Fi: the LAN link

Just run `npm start`. The terminal prints the LAN links, and the 🔗 Invite button shows them too.
The certificate is self-signed, so each friend clicks **Advanced → Proceed** once (that is what makes
microphones work). Friends outside your house cannot use this link.

## 2. Quick public link: `npm run share`

```bash
npm run share            # same as: TUNNEL=1 npm start      (or: npm start -- --share)
```

The server starts a free [Cloudflare quick tunnel](https://try.cloudflare.com) and prints:

```
  Send this link to friends:  https://some-random-words.trycloudflare.com/
```

- The link is **copied to your clipboard** automatically (macOS `pbcopy`; Linux `wl-copy`, `xclip` or `xsel`), and
  saved in `data/share-url.txt`. It also appears in the 🔗 Invite button, with a QR code.
- Friends install nothing and there is no certificate warning (Cloudflare has a real certificate).
- **The link changes every time you restart the server** (or if the tunnel reconnects). Send the new one.
  For a link that never changes, use section 3.
- No more second terminal: you don't need to run `cloudflared` yourself any more. The server starts it,
  restarts it if it crashes, and stops it when you press Ctrl+C.
- The LAN links keep working at the same time.

### Install cloudflared (once)

**macOS** (Homebrew):

```bash
brew install cloudflared
```

**Debian / Ubuntu / Mint / Raspberry Pi OS** (Cloudflare's apt repository):

```bash
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install cloudflared
```

**Other systems**: download it from
<https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/>
(Arch: `sudo pacman -S cloudflared`).

If cloudflared is missing, `npm run share` prints these hints and keeps running LAN-only.
If it is installed somewhere unusual, point to it: `CLOUDFLARED_PATH=/path/to/cloudflared npm run share`.
The server looks in your `PATH`, `/opt/homebrew/bin` and `/usr/local/bin`.

### On the Linux laptop (systemd service)

`scripts/install.sh` asks **"Create a public link with Cloudflare quick tunnel? [y/N]"**. Answer `y` and it
installs cloudflared (Debian/Ubuntu, with the commands above) and puts `TUNNEL=1` in `/etc/default/hangout`.
You can also run `./scripts/install.sh --tunnel` (or `--no-tunnel` to turn it off again), or edit the file by hand:

```bash
echo 'TUNNEL=1' | sudo tee -a /etc/default/hangout
sudo systemctl restart hangout
```

See the current link:

```bash
cat ~/vrgame/data/share-url.txt                       # wherever the game is installed
journalctl -u hangout | grep trycloudflare | tail -1
```

(The link changes whenever the service or the laptop restarts. The Invite button always shows the current one.)

---

## 3. A permanent link

### Option A: Tailscale Funnel (free, recommended)

Tailscale Funnel gives your computer a fixed public HTTPS address, `https://<machine>.<tailnet>.ts.net`,
with a real certificate. Friends just open it in a browser; they do **not** need Tailscale.

**1. Install Tailscale and log in**

- macOS: install the app from <https://tailscale.com/download/mac> (or `brew install --cask tailscale`), open it and log in.
- Linux:
  ```bash
  curl -fsSL https://tailscale.com/install.sh | sh
  sudo tailscale up
  ```

**2. Allow Funnel for your tailnet (once).** The first time you run the command below, it prints a link to the
Tailscale admin console where you turn on HTTPS certificates and Funnel. Click it, approve, and run the command again.

**3. Start the funnel** (it keeps running in the background, also after a reboot):

```bash
tailscale funnel --bg https+insecure://localhost:8443
```

- `https+insecure://` means "my local server uses a self-signed certificate, accept it". If you run the game with
  `HTTPS=0`, use `tailscale funnel --bg 8080` instead.
- On Linux you may need `sudo` in front (or run `sudo tailscale set --operator=$USER` once).
- On macOS, if the `tailscale` command is not found, use
  `/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --bg https+insecure://localhost:8443`.

It prints your link, for example `https://my-laptop.tail1234.ts.net/`. Check it any time with `tailscale funnel status`,
and stop it with `tailscale funnel --https=443 off` (or `tailscale funnel reset`).

**4. Tell the game about it**, so the 🔗 Invite button shows it:

```bash
PUBLIC_URL=https://my-laptop.tail1234.ts.net npm start
```

On the Linux laptop service:

```bash
echo 'PUBLIC_URL=https://my-laptop.tail1234.ts.net' | sudo tee -a /etc/default/hangout
sudo systemctl restart hangout
```

When `PUBLIC_URL` is set, the quick tunnel is not started (you don't need both).

### Option B: Cloudflare named tunnel with your own domain

If you own a domain on Cloudflare, a named tunnel gives a permanent link like `https://hangout.example.com`:

```bash
cloudflared tunnel login                                   # pick your domain in the browser
cloudflared tunnel create hangout
cloudflared tunnel route dns hangout hangout.example.com
cloudflared tunnel run --url https://localhost:8443 --no-tls-verify hangout
```

To run it as a service on Linux, see Cloudflare's guide (`sudo cloudflared service install`). Then set
`PUBLIC_URL=https://hangout.example.com` as in Option A, step 4, and leave `TUNNEL` off.

---

## 4. Safety

- **Anyone who has the link can join**, talk, chat and **upload models and maps**. Only send it to people you trust,
  and don't post it publicly.
- **Turn the public link off when you're not playing**: stop the server (Ctrl+C) or start it with plain `npm start`;
  on the laptop, set `TUNNEL=0` in `/etc/default/hangout` and `sudo systemctl restart hangout`;
  for Tailscale, `tailscale funnel reset`.
- A quick-tunnel link stops working as soon as the server stops, and the next one is different, so old links can't be reused.
- Cloudflare quick tunnels are meant for testing and small groups; they have no uptime guarantee.

## Settings reference

| Variable | Default | Meaning |
|---|---|---|
| `TUNNEL` | `0` | `1` starts a Cloudflare quick tunnel (`npm run share` and `npm start -- --share` set it) |
| `PUBLIC_URL` | – | Fixed public link shown in the Invite button (Tailscale Funnel, named tunnel). Disables the quick tunnel |
| `CLOUDFLARED_PATH` | – | Full path of the cloudflared binary if it isn't found automatically |

The link list is also available as JSON at `GET /api/share` →
`{ "public": "https://…" | null, "lan": ["https://192.168.1.20:8443/", …], "kind": "quick-tunnel" | "fixed" | null }`.
