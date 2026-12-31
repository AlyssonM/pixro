# Pixro gateway on Raspberry Pi (Tailscale + PC serial relay)

Topology:

```
[Browser / extension on PC] --Tailscale--> [gateway container on Pi :8788]
                                                    |
                                         PIXRO_SERIAL_URL=tcp://...
                                                    |
                                            [serial-relay on PC]
                                                    |
                                              COM8 → LilyGO T-Display
```

The board stays plugged into the Windows PC. The Pi never needs USB. Signing still requires the physical button on the T-Display.

## Prerequisites

- Pi: Raspberry Pi OS 64-bit (`alyssonpi4`), Docker + Compose plugin, Tailscale (`100.93.136.8`)
- PC: Windows, Tailscale, Node 22+, board on `COM8`, already paired USB profile
- Disk: keep ~1 GB free; the updater retains only current + previous images

## 1. Pairing (once, on the PC)

Pairing is unchanged and must run on the PC that holds the USB cable:

```powershell
.\tools\owner-setup.ps1 pair -Port COM8
```

This writes the serial PSK to `%LOCALAPPDATA%\Pixro-TDisplay\serial.dpapi` (DPAPI). Export a copy for the Pi (hex only, never commit):

```powershell
. .\tools\owner-setup.ps1 connect -Port COM8
# $env:WALLET_SERIAL_PSK_HEX is set in this shell — copy it into the Pi secret file, then:
Remove-Item Env:WALLET_SERIAL_PSK_HEX
```

On the Pi, store that hex in `deploy/rpi/secrets/wallet_serial_psk` with mode `600`.

## 2. PC serial relay

Generate a relay token (distinct from the serial PSK and bridge token):

```powershell
$relay = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })
New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA\Pixro-TDisplay" | Out-Null
Set-Content -NoNewline -Encoding ASCII -Path "$env:LOCALAPPDATA\Pixro-TDisplay\relay.token" -Value $relay
```

Start the relay bound **only** to the PC Tailscale IP (replace IPs):

```powershell
.\tools\start-serial-relay.ps1 -Port COM8 -Bind <PC_TAILSCALE_IP> -Allowlist 100.93.136.8 -ListenPort 28788
```

Optional: register a logon Scheduled Task:

```powershell
.\tools\start-serial-relay.ps1 -Port COM8 -Bind <PC_TAILSCALE_IP> -Allowlist 100.93.136.8 -RegisterLogonTask
```

Copy the same relay token into `deploy/rpi/secrets/pixro_relay_token` on the Pi.

## 3. Bridge bearer token

```powershell
$bridge = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })
```

Put it in `deploy/rpi/secrets/pixro_bridge_token` on the Pi. Clients (extension / curl) send `Authorization: Bearer <token>` for every endpoint except unauthenticated liveness `GET /health` → `{ "ok": true }`.

## 4. Pi setup

```bash
sudo mkdir -p /opt/pixro
sudo chown "$USER:$USER" /opt/pixro
cd /opt/pixro
git clone https://github.com/AlyssonM/pixro.git .
cd deploy/rpi
cp env.example .env
# edit .env: PIXRO_TAILSCALE_IP, PIXRO_SERIAL_URL=tcp://<PC_TAILSCALE_IP>:28788, PIXRO_CHAIN

mkdir -p secrets
chmod 700 secrets
# create the three secret files (no trailing newline required; trim is fine):
#   secrets/wallet_serial_psk
#   secrets/pixro_relay_token
#   secrets/pixro_bridge_token
chmod 600 secrets/*

# GHCR: if the package is private, login once:
#   echo YOUR_GHCR_PAT | docker login ghcr.io -u AlyssonM --password-stdin
# The PAT needs read:packages. Public packages need no login.

docker compose pull
docker compose up -d
curl -fsS "http://${PIXRO_TAILSCALE_IP}:8788/health"   # → {"ok":true}
curl -fsS -H "Authorization: Bearer $BRIDGE_TOKEN" "http://${PIXRO_TAILSCALE_IP}:8788/health"
```

Full authenticated `/health` includes `board: "ok"` or `board: "unavailable"` when the PC/relay/board is offline. The container stays up either way.

### Auto-update with rollback

```bash
sudo cp pixro-gateway-update.service pixro-gateway-update.timer /etc/systemd/system/
# If the checkout is not /opt/pixro, edit WorkingDirectory / ExecStart in the service unit.
sudo chmod +x /opt/pixro/deploy/rpi/update-gateway.sh
sudo systemctl daemon-reload
sudo systemctl enable --now pixro-gateway-update.timer
sudo systemctl start pixro-gateway-update.service   # dry run once
```

Every 15 minutes the timer:

1. Resolves `ghcr.io/alyssonm/pixro-gateway:main` digest
2. Pulls it if new
3. Recreates the container
4. Waits for `/health` OK
5. On failure, restores the previous digest and restarts
6. Prunes older `pixro-gateway` images (keeps current + previous only)

## 5. Extension / clients on the PC

Point the Pixro extension at the Pi Tailscale IP and paste the bridge bearer token (popup → host / port / token). Localhost without a token remains the default for a bridge running on the same PC.

Example:

```bash
curl -sS -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H "content-type: application/json" \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' \
  "http://100.93.136.8:8788/rpc"
```

## GHCR visibility

CI pushes to `ghcr.io/alyssonm/pixro-gateway` with tags `main` and `<git-sha>`.

- If the GitHub package is **public**, the Pi can `docker pull` without credentials.
- If **private**, create a classic PAT (or fine-grained token) with `read:packages`, run `docker login ghcr.io` on the Pi, and store credentials for the root/user that runs Compose and the updater.

## Security notes

- Relay binds only to the PC Tailscale IP and allowlists the Pi IP; auth is challenge-response with `PIXRO_RELAY_TOKEN`.
- Board protocol still uses `WALLET_SERIAL_PSK_HEX` (pairing secret). Relay token ≠ PSK ≠ bridge token.
- Non-loopback bridge binds require `PIXRO_BRIDGE_TOKEN`. Unauthenticated `/health` is liveness only.
- Physical button confirmation on the T-Display is unchanged. This stack does not alter firmware, NVS, or vault policy.
- Autonomous mode still needs a separate `PIXRO_AGENT_TOKEN` and rejects browser Origins.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `/health` → `board: unavailable` | PC relay running? Tailscale up? COM8 free? Allowlist IP correct? |
| `401` on `/rpc` | Send `Authorization: Bearer <PIXRO_BRIDGE_TOKEN>` |
| Updater rolls back | `journalctl -u pixro-gateway-update.service`, `docker logs pixro-gateway` |
| Disk full | `docker system df`; updater already prunes old gateway tags |
