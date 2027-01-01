# Server Performance & SSH Latency Optimization (`amanserver`)

> **Purpose:** Diagnosis and step-by-step fix plan for the slow SSH typing and slow app loads on `amanserver-1` (`100.66.39.107`, Tailscale `amanserver`).
>
> **Baseline captured:** 2026-12-29 (all numbers below are measured, not estimated).
>
> **Scope / guardrails:**
> - All three apps (`menu-saas`, `TrackIt`, `Chowk`) and their containers **must keep running** throughout.
> - Do **not** remove application files, databases, backups, or containers. Only logs / OS-level tuning and network paths are in scope.
> - Implement **one task at a time**, run its verification check, and record the result before moving to the next.
> - Anything needing `sudo` on the server or router access is flagged explicitly.
>
> **Update 2026-12-31 — menu-saas DB moved off Supabase to the home server:** the Singapore round trip (~0.44 s on local `/api/health`, 1.8 s public) was the main remaining app-side gap. The full Supabase `public` dataset (14 MB / 25 tables) was restored into `menu-saas-postgres` (`postgres:17-alpine`, DB `menu_saas`) with exact row-count match. Local `/api/health` **0.44 s → 0.012 s**; public `https://menu.qveyra.com/api/health` **1.82 s → 0.09–0.17 s**; `/` 0.18 s; superadmin login verified. Supabase retained for rollback. F4 (Redis/query caching) is no longer needed for the Supabase round trip. **Next:** local `pg_dump` backup on server (2027-01-02) + off-site encrypted copy to Cloudflare R2 on Monday 2027-01-04 after ecom card renewal (R2 free tier, expected $0; see `Amanservermigration.md` §9).

---

## 1. Measured baseline

### 1.1 SSH / typing (user's main complaint)

| Check | Result |
|---|---|
| `tailscale ping 100.66.39.107` | `pong from amanserver via DERP(bom)` in 140–882 ms; `direct connection not established` |
| `ping -c 10 100.66.39.107` (Tailscale) | 106–187 ms, avg **133 ms** |
| Per-keystroke echo (`ssh -tt ... cat`, PTY) | **183 ms avg** (136–254 ms) |
| `ssh ... true` full command roundtrip | **2.1–3.7 s** |
| Mac `tailscale netcheck` | `UDP: true`, `IPv4: 113.199.227.216`, `MappingVariesByDestIP: true`, `PortMapping: (empty)`, nearest DERP `bom` 154 ms, `utun4` MTU 1280 |
| Server addressing | LAN `192.168.1.98`, public `27.34.65.100` (CGNAT), Tailscale `100.66.39.107` |

### 1.2 App HTTP response times

| URL | From Mac (TTFB) | On server via `127.0.0.1:18080` |
|---|---|---|
| `menu.qveyra.com/` | 2.02 s | **6 ms** |
| `menu.qveyra.com/api/health` | 1.34 s | **0.46 s** (Prisma → Supabase session pooler) |
| `trackit.qveyra.com/` | 2.08 s | **4 ms** |
| `trackit.qveyra.com/health` | 1.18 s | **75 ms** |
| `qveyra.com/` | 2.03 s | **7 ms** |
| `qveyra.com/api/v1/health` | 1.39 s | **6 ms** |

From Mac, DNS took ~0.32 s, TCP connect ~0.23–0.58 s, TLS ~0.47–1.02 s. Cloudflare trace: Mac exits at colo `BLR` (Bengaluru), server at colo `KTM` (Kathmandu). Cloudflare Tunnel (`aman-server`, `cloudflared --config /etc/cloudflared/config.yml`) forwards both hostnames to local nginx on `:18080`.

### 1.3 Host resources

| Resource | Baseline |
|---|---|
| CPU | Intel Core i3-7020U @ 2.30 GHz (2 cores / 4 threads), governor `powersave`, currently 1800 MHz, ~98.7% idle |
| Temperature | 25–51 °C (no thermal throttling) |
| Memory | 3.7 GiB total, 2.2 GiB available, **513 MiB swap used** |
| Swap | `/swap.img` 3.7G (prio -2, in use), `/swapfile` 4G (prio -3, unused), `swappiness=60` — both on HDD |
| Disk | Toshiba MQ04ABF1 **931.5 G 5400 RPM HDD**, `ROTA=1`, `mq-deadline`, 833 G free |
| Disk I/O spikes | `iostat` hit **99.2% util at ~4.8 MB/s** (474 small writes/s, queue 7.4); `/proc/pressure/io` `full avg10 = 7.30%` |
| Uptime | 54 days |
| Container usage | All 8 containers healthy; each app container uses < 2.7% RAM and < 1.2% CPU at rest |
| `/var/log` | **11 GB** total |

---

## 2. Root causes

### Cause A — SSH typing lag: Tailscale is relaying through DERP instead of connecting directly
**Impact: highest on keyboard/SSH responsiveness.**

Neither side has established a direct WireGuard path: your Mac has `MappingVariesByDestIP: true` and no UPnP/NAT-PMP port mapping (`113.199.227.216`, DERP Mumbai 154 ms); the server also has `MappingVariesByDestIP: true`, no port mapping, but does have a real public IP `27.34.65.100` and DERP Mumbai only **41.6 ms**. Tailscale therefore bounces every keystroke through its Mumbai DERP relay (`bom`), giving ~183 ms per keystroke and 140–882 ms RTT spikes. This is why typing locally on the Mac feels fine but typing in SSH feels "really really slow". It is a network-path problem, not a CPU problem — and because the server has a public IP, a direct path should be achievable with a fixed UDP port + router forward.

### Cause B — App loads: Cloudflare Tunnel adds ~1–2 s of WAN latency
**Impact: highest on customer-facing load times.**

Local nginx + Next.js + Mongo answer in 4–75 ms (except `menu-saas` DB health at 0.46 s). From your Mac the same endpoints take 1.18–2.08 s TTFB. Requests go Mac → Cloudflare `BLR` → tunnel → Cloudflare `KTM` → `cloudflared` → nginx `:18080` → app. The server's own internet is fine (`ping 1.1.1.1` avg 7 ms), so the overhead is the tunnel/WAN leg and CDN routing, not app code.

### Cause C — 5400 RPM HDD is saturating on random writes
**Impact: periodic stalls for Mongo, Docker, logging, and swap.**

A single 2-second sample showed the disk at 99.2% utilization while writing only ~4.8 MB/s because of hundreds of tiny writes, plus 7.3% full I/O stall pressure. Mongo's two instances, Docker JSON logs, syslog/journald, and swap all compete on this one spinning disk.

### Cause D — Runaway system logging (11 GB and growing ~1.5 GB/day) **ROOT CAUSE CONFIRMED 2026-12-29**
**Impact: constant disk writes, wasted space, journald CPU, and a symptom of a real NIC/hardware fault.**

- **195,051 kernel messages in 1 hour (~54/sec)**, 99% from the Realtek Ethernet card:
  - `r8169 0000:01:00.0: PCIe Bus Error: severity=Correctable, type=Physical Layer, (Receiver ID)`
  - `r8169 0000:01:00.0:   device [10ec:8136] error status/mask=00000001/00006000`
  - `r8169 0000:01:00.0:    [ 0] RxErr (First)`
  - `pcieport 0000:00:1c.0: AER: Multiple Correctable error message received from 0000:01:00.0`
  - This is the classic `r8169` + PCIe ASPM / link-negotiation fault on RTL8111/8168. It causes packet errors, latency spikes, interrupt load, and massive log spam.
- `/var/log/journal`: 4.0 GB, 90 files of 64 MB rotating roughly **once per hour**.
- `syslog` 1.4G + 1.1G rotated, `kern.log` 1.4G + 913M rotated, `dmesg` 1010M + 1005M rotated — rsyslog is writing the same kernel stream three times.
- `systemd-journald` has accumulated 82 minutes of CPU time over 54 days.
- Fixing the NIC error storm (Task 3.0) is the highest-priority item; log caps (Task 3.1) are the safety net.

### Cause E — Swap on HDD with two competing swap files
**Impact: amplifies disk stalls whenever RAM gets tight.**

513 MiB is already swapped out with `swappiness=60`, and there are two swap areas on the HDD (`/swap.img` priority -2, `/swapfile` priority -3). Swap-in/out on a 5400 RPM disk is very slow.

### Cause F — Secondary noise (minor)
- `menu-saas-app` container logs are full of bot probes hitting `/api/auth/.env`, `/api/auth/.git/config`, `appsettings.json`, etc., each producing a multi-line stack trace.
- CPU governor is `powersave` (1.8 GHz vs 2.3 GHz max) — minor since CPU is ~99% idle.

---

## 3. Fix plan (implement one task at a time)

Each task has a verification step. Record before/after numbers in Section 4 after completing it.

### Phase 1 — Fix SSH responsiveness

- [x] **1.1 Identify the kernel log spammer + server-side NAT (`sudo` required)** — **DONE 2026-12-29**: found `r8169` / RTL810xE 10/100 Mbps PCIe AER `RxErr` storm (195,051 msgs/hr) + server netcheck (public IP `27.34.65.100`, DERP Mumbai 41.6 ms, `MappingVariesByDestIP: true`, no UPnP); router `192.168.1.254` unreachable from both Mac and server.
  - Why: needed before touching logging or expecting a direct Tailscale connection.
  - Check: `sudo tailscale netcheck`, `sudo journalctl -k --since "10 min ago" | tail -50`, `sudo tail -n 50 /var/log/kern.log`, `sudo grep -c "$(date +%b\ %e)" /var/log/syslog /var/log/kern.log`.
  - Expected: know what is generating ~1.5 GB/day of kernel messages and whether the server has a usable NAT port mapping.

- [ ] **1.2 Establish a direct Tailscale connection (removes the Mumbai DERP hop)**
  - Why: eliminates the ~183 ms/keystroke relay penalty and most 2–3 s SSH setup overhead.
  - Options, from simplest to most reliable:
    1. Enable UPnP / NAT-PMP on the router(s) for both Mac and server networks, then re-run `tailscale ping 100.66.39.107` (Mac) and `sudo tailscale netcheck` (server).
    2. If CGNAT/router blocks direct paths, add a small always-on Tailscale node with a public IP (VPS or cloud instance) as a subnet router / relay so the two nodes can connect directly instead of via DERP.
    3. When on the same LAN as the server, use `192.168.1.98` directly (1–5 ms).
  - Verify: `tailscale ping 100.66.39.107` shows `via 100.66.39.107` / direct instead of `via DERP(bom)`; keystroke echo drops below ~40 ms.
  - Risk: router/VPS config only; no app changes.

- [x] **1.3 Install Mosh for interactive SSH (optional but high comfort)** — **DONE 2026-12-29**: `mosh` installed on Mac (brew) and `mosh-server` on server; login verified (`mosh --ssh="ssh -i ~/.ssh/aman_deploy" amanserver`).
  - Why: local echo + predictive typing makes the session feel instant even if a DERP relay remains as fallback.
  - Action: install `mosh` on the server and Mac, connect via `mosh --ssh="ssh -i ~/.ssh/aman_deploy" deploy@100.66.39.107` over Tailscale (UDP port 60000–61000 needs to be allowed over Tailscale; Tailscale carries UDP fine).
  - Verify: typing in Mosh feels immediate; `mosh` reports roaming/UDP connection.
  - Risk: adds one package; OpenSSH stays available as fallback.

- [x] **1.4 Enable SSH connection multiplexing on the Mac** — **DONE 2026-12-29**: `~/.ssh/config` updated; `ssh amanserver true` went from 2.1–3.7 s to **429–439 ms** on reused connections (`ssh -O check amanserver` → `Master running`).
  - Why: cuts the 2–3 s handshake on every new `ssh` / `scp` / deploy command.
  - Action: in `~/.ssh/config` for the `amanserver` host:
    ```
    Host amanserver
        HostName 100.66.39.107
        User deploy
        IdentityFile ~/.ssh/aman_deploy
        ControlMaster auto
        ControlPath ~/.ssh/cm-%r@%h:%p
        ControlPersist 10m
    ```
  - Verify: first `ssh amanserver 'true'` ~2 s, second within 10 min < 0.3 s.
  - Risk: none; `ssh -O exit amanserver` closes the multiplexed socket.

### Phase 2 — Fix app load latency

- [x] **2.1 Tune Cloudflare Tunnel transport + edge caching** — **CHECKED 2026-12-29**: `cloudflared 2026.12.2` has QUIC as its default transport (no `--protocol` flag exists), and static `/_next/static/*` assets already return `cf-cache-status: HIT` with `Cache-Control: public, max-age=31536000, immutable` (~0.65–0.77 s TTFB from Mac to Cloudflare `BLR` edge — that is Mac's ISP latency to Cloudflare, not origin). No tunnel config change can remove the remaining origin leg.
  - Why: reduce the ~1–2 s tunnel/edge overhead without exposing the home server.
  - Remaining dynamic TTFB breakdown: Mac → Cloudflare `BLR` 0.35–0.77 s, then `BLR` → `KTM` tunnel → home server over **100 Mb/s** Ethernet (`enp1s0`, RTL810xE) + Nepal ISP jitter; dynamic HTML/API TTFB = 1.3–3.7 s while local origin is 4–380 ms.
  - Next real fix: Task 2.2 (VPS origin proxy / direct route) or paid Cloudflare Argo Smart Routing.

- [ ] **2.2 Decide on direct port forwarding vs cloud serving (business decision)**
  - Why: a home server behind CGNAT + tunnel has a latency floor of ~1 s for customers; if the business needs < 300 ms TTFB, topology must change.
  - Options:
    - Forward router 80/443 → `192.168.1.98:18080` with Let's Encrypt (removes the Cloudflare hop; tradeoff: exposes home public IP, lose Cloudflare WAF/DDoS protection — only if router admin becomes accessible).
    - Keep the tunnel but move the serving layer (or a reverse proxy/edge node) to a small cloud VPS near your customers.
  - Verify: target TTFB from Mac < 500 ms (tunnel-optimized) or < 300 ms (direct/VPS).
  - Risk: exposure / cost — decide explicitly before implementing.

### Phase 3 — Fix disk saturation, logging, and swap

- [x] **3.0 Stop the `r8169` PCIe AER / RxErr storm (`sudo` required) — HIGHEST PRIORITY** — **DONE 2026-12-29**: `pcie_aspm=off` added to GRUB, rebooted; `RxErr` = 0 in following 5 min (was ~54/sec). Note: NIC is RTL810xE **10/100 Mbps** (`enp1s0`), so this also caps network throughput at 100 Mbps. If errors ever return, replace cable/NIC or use USB Ethernet/WiFi.
  - Why: 195,051 kernel errors/hour (~54/sec) from the Realtek NIC cause log floods, disk writes, interrupt load, and likely packet loss/latency spikes on all traffic.
  - Actions: `pcie_aspm=off` in `/etc/default/grub` + `update-grub` + reboot. Backups in `/root/perf-fix-backup-*`.

- [x] **3.1 Cap systemd journal and clean up duplicated rsyslog output (`sudo` required)** — **DONE 2026-12-29**: journald capped (`SystemMaxUse=200M`, `MaxRetentionSec=7day`, `Compress=yes`), rsyslog AER drop rule added, `/var/log/syslog` + `/var/log/kern.log` truncated (2.8 GB freed), duplicate `kern.log`/`dmesg` writing disabled, logrotate capped to 3 compressed days, Docker JSON log rotation `10m x 3`. `/var/log`: **11 GB → 1.2 GB**.
  - Why: stops ~1.5 GB/day of log writes and frees ~11 GB on the spinning disk.
  - Actions:
    - Set `/etc/systemd/journald.conf`: `SystemMaxUse=200M`, `MaxRetentionSec=7day`, `Compress=yes`; `sudo systemctl restart systemd-journald`.
    - Disable writing the same kernel stream to `dmesg`/`kern.log` in `/etc/rsyslog.conf` (keep `syslog`), enable rotation/compression (`/etc/logrotate.d/rsyslog`: `rotate 7`, `compress`, `maxsize 100M`).
    - Fix whatever Cause 1.1 identified as the kernel log spammer.
    - Clean **only** old/rotated log files (never app data or backups): `sudo journalctl --vacuum-size=200M`, and remove rotated `syslog.*`, `kern.log.*`, `dmesg.*`.
    - Set Docker log rotation in `/etc/docker/daemon.json`: `{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}` and `sudo systemctl restart docker` (restarts containers — schedule during a quiet window; no data removed).
  - Verify: `du -sh /var/log`, `journalctl --disk-usage`, `iostat -xz 2 10` — disk util stays well below 90% during normal operation; no log growth spikes.
  - Risk: log retention drops to ~7 days; fine for this setup. Docker restart briefly interrupts apps.

- [x] **3.1b Disable unused background services (no app/SSH/DNS impact)** — **DONE 2026-12-29**: disabled+stopped CasaOS stack (6 services), Samba `smbd`/`nmbd`, `rclone`, `ModemManager`, `multipathd`, `upower`. Verified no CasaOS labels on app containers, no rclone remotes/mounts, server DNS uses ISP + Tailscale (not AdGuardHome). Kept AdGuardHome (LAN DNS), `thermald`, `smartmontools`, `unattended-upgrades`, SSH, Docker, nginx, cloudflared, Tailscale, cron, rsyslog, systemd-resolved. Running services 38 → 25; RAM used 1.5 GiB → 1.2 GiB, available 2.5 GiB; rollback command in chat / `/tmp/disable-unused.sh`.
  - Risk: none to apps/SSH; CasaOS web UI is no longer available (roll back with `sudo systemctl enable --now casaos casaos-gateway casaos-message-bus casaos-local-storage casaos-user-service casaos-app-management`).

- [ ] **3.2 Reduce bot-scan log noise in `menu-saas-app`**
  - Why: continuous stack traces from scanners hitting `/api/auth/.env`, `/api/auth/.git/config`, etc. add write load and obscure real errors.
  - Actions: add nginx/WAF rules to return 404 for dotfile/sensitive-path probes on `/api/auth/`, or rate-limit with `limit_req`; optionally raise auth log level.
  - Verify: `docker logs --tail 50 menu-saas-app` no longer fills with `UnknownAction` stack traces.
  - Risk: none to real auth endpoints if rules only target dotfiles/config filenames.

- [ ] **3.3 Move Docker data / Mongo data / swap to an SSD (biggest hardware upgrade)**
  - Why: 5400 RPM HDD hits 99% util at 4.8 MB/s; an SSD removes random-write stalls and makes swap tolerable.
  - Actions: install a SATA SSD (laptop has a single 2.5" bay, so clone `/` to SSD or use an external USB SSD for `/var/lib/docker` + swap), then migrate `/var/lib/docker` with containers stopped briefly and swap moved to the SSD. Keep the old HDD as backup.
  - Verify: `lsblk -o NAME,MODEL,ROTA`, `iostat -xz 2 10`, `/proc/pressure/io` `full avg10` drops near 0; `mongodump` / backup cron jobs no longer cause system stalls.
  - Risk: physical upgrade + short downtime; do after 3.1 so log write volume is sane first.

- [ ] **3.4 Consolidate swap and lower swappiness**
  - Why: two swap files on an HDD compete; `swappiness=60` pushes pages out too eagerly with only 3.7 GB RAM.
  - Actions: remove one swap area (keep only the one on SSD, or use `zram` if RAM remains on HDD), set `vm.swappiness=10` in `/etc/sysctl.d/99-performance.conf`, `sudo sysctl -p`.
  - Verify: `swapon --show`, `cat /proc/sys/vm/swappiness`, `free -h`, swap-in/out (`vmstat 1 10` `si`/`so`) near zero during normal use.
  - Risk: with 3.7 GB RAM and 8 containers, very low swappiness plus an OOM under a build spike is possible — keep at least one swap area.

- [x] **3.5 CPU governor & uptime** — **DONE 2026-12-29**: persistent `cpu-performance.service` enabled, governor now `performance`; reboot performed as part of 3.0 (uptime cleared from 54 days).
  - Why: `powersave` caps at ~1.8 GHz of 2.3 GHz available; minor gain since CPU is mostly idle, useful during SSR/build spikes.
  - Risk: slightly higher power/heat; monitor temperatures.

### Phase 4 — App database pool (NEW, found 2026-12-29)

- [x] **4.1 Fix `menu-saas` Prisma `connection_limit=1` pool starvation** — **DONE 2026-12-29**: appended `?pgbouncer=true&connection_limit=5` to `DATABASE_URL` in `/srv/menu-saas/.env` (backup `.env.bak-perf-20261229`), recreated only `menu-saas-app` with `docker compose up -d --force-recreate --no-deps app`. `src/lib/prisma.ts` only sets `connection_limit=1` when absent, so this survives future deploys without code changes.
  - Why: `src/lib/prisma.ts` forces `connection_limit=1` (serverless default) against Supabase transaction pooler `:6543`, so concurrent requests queued up to the 10 s pool timeout (`P2024`), causing `/api/health` to take 3–10 s and admin pages to 500.
  - Verify: local `/api/health` **10.2 s → 0.38 s**; 10 parallel health requests all succeeded (0.47–1.24 s), zero `P2024` errors in logs.
  - Risk: 5 client connections (vs Supabase free pooler ~15 max) — safe.

---

## 4. Verification & scorecard

Run these **before** (baseline above) and **after each task** to log improvement here.

```bash
# From Mac: SSH typing latency (per-keystroke echo, ms)
python3 - <<'EOF'
import pty, os, select, time
cmd = ["ssh", "-tt", "-i", "~/.ssh/aman_deploy", "deploy@100.66.39.107", "cat"]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
time.sleep(2)
lat = []
for ch in "abcdefgh":
    t0 = time.monotonic()
    os.write(fd, ch.encode())
    while time.monotonic() - t0 < 5:
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            data = os.read(fd, 1024)
            if ch.encode() in data:
                lat.append((time.monotonic() - t0) * 1000)
                break
print("echo ms:", [round(x) for x in lat], "avg", round(sum(lat)/len(lat)))
os.close(fd); os.waitpid(pid, 0)
EOF

# From Mac: full SSH command roundtrip
for i in 1 2 3; do time ssh -i ~/.ssh/aman_deploy deploy@100.66.39.107 true; done

# From Mac: Tailscale relay vs direct
tailscale ping -c 5 100.66.39.107

# From Mac: external app TTFB
for u in https://menu.qveyra.com/ https://menu.qveyra.com/api/health \
         https://trackit.qveyra.com/ https://trackit.qveyra.com/health \
         https://qveyra.com/ https://qveyra.com/api/v1/health; do
  curl -sS -o /dev/null -w "$u ttfb=%{time_starttransfer} total=%{time_total} http=%{http_code}\n" "$u"
done

# On server: local app TTFB (isolates network from app)
for h in "menu.qveyra.com/api/health" "menu.qveyra.com/" \
         "trackit.qveyra.com/health" "trackit.qveyra.com/" \
         "qveyra.com/api/v1/health" "qveyra.com/"; do
  curl -sS -H "Host: ${h%%/*}" -o /dev/null \
    -w "$h ttfb=%{time_starttransfer} http=%{http_code}\n" "http://127.0.0.1:18080/${h#*/}"
done

# On server: load, I/O, logs, containers
uptime; free -h; swapon --show; df -h; du -sh /var/log
iostat -xz 2 6; vmstat 1 5; cat /proc/pressure/io
docker stats --no-stream
```

| Date | Task | SSH echo avg | SSH cmd | `tailscale ping` | External TTFB (menu / trackit / chowk) | Disk util peak | `/var/log` |
|---|---|---|---|---|---|---|---|
| 2026-12-29 | Baseline | 183 ms | 2.1–3.7 s | DERP(bom) 140–882 ms | 2.02 / 2.08 / 2.03 s | 99.2% | 11 GB |
| 2026-12-29 | 1.4 SSH multiplexing (Mac) | 183 ms | 0.43 s (reused) | DERP(bom) | unchanged | unchanged | unchanged |
| 2026-12-29 | 1.1 diagnosis: `r8169` RxErr storm confirmed | — | — | server DERP(bom) 41.6 ms | — | 99.2% | 11 GB (195k kernel msgs/hr) |
| 2026-12-29 | 3.0 ASPM off + 3.1 log caps + 1.3 Mosh + 3.5 governor | 321 ms (SSH), instant echo in Mosh | 0.52 s | DERP(bom) 203–380 ms | 1.4–1.9 s | ~23% | 1.2 GB (0 RxErr) |
| 2026-12-29 | 4.1 Prisma `connection_limit=5` | unchanged | unchanged | unchanged | 1.3–3.7 s (tunnel-dominated) | ~17% | 1.2 GB |
| 2026-12-29 | 3.1b disable unused services | 321 ms (SSH), instant in Mosh | 0.52 s | DERP(bom) | **1.09–1.68 s** | ~10% | 1.2 GB (syslog 252K/22min) |
| 2026-12-29 | Final check (5 runs each) | 321 ms (SSH), instant in Mosh | 0.52 s | DERP(bom) | menu `/` **0.79 s** median, trackit `/` **0.90 s**, qveyra `/` **0.89 s**; menu health 1.13 s | ~9% | 1.2 GB (syslog ~250K/20min) |
| 2026-12-30 | Logs cleanup + F1 edge cache (rules + Browser TTL fix), F2 skipped | 321 ms (SSH), instant in Mosh | 0.52 s | DERP(bom) | `trackit /` + `qveyra /` → `cf-cache-status: HIT` (`age: 1–10`), `cache-control: s-maxage=31536000, no-store` (`max-age=14400` removed), `menu /` + auth/API → `DYNAMIC`; absolute TTFB comparison polluted by Mac→CF edge congestion | ~9% | **255M** |
| 2026-12-30 | Menu-saas auth origin fix (`AUTH_URL`) + CI lint fix + deploy | unchanged | 0.52 s | DERP(bom) | login → `https://menu.qveyra.com/admin`, logout → `https://menu.qveyra.com/login` (no `0.0.0.0:3000`), `/api/health` 1.36 s via tunnel | ~9% | 255M |
| 2026-12-30 | **F1 clean-link 5-run check** (`cdn-cgi/trace` 0.038 s) | unchanged | 0.52 s | DERP(bom) | trackit `/` HIT median **0.48 s** (was 0.90 s), qveyra `/` HIT median **0.38 s** (was 0.89 s), menu `/` DYNAMIC median **0.64 s** (was 0.79 s) | ~9% | 255M |

**Targets:** SSH echo < 40 ms (direct Tailscale or Mosh), `tailscale ping` direct, app TTFB from Mac < 500 ms, disk util < 50% under normal load, `/var/log` < 1 GB.

---

## 5. Remaining optimization options — free vs costly (NOT implemented)

> Budget is tight right now, so **nothing below has been applied** except where explicitly marked DONE above. Each option is ranked by expected latency gain vs risk.

### 5.1 Where the remaining ~0.8–0.9 s actually goes (measured 2026-12-29)

| Hop | Measured TTFB | Note |
|---|---|---|
| Mac → Cloudflare edge (`1.1.1.1/cdn-cgi/trace`) | **0.034–0.105 s** | TCP connect 0.008 s, TLS 0.025 s (warm) |
| Mac → CF edge + **static asset edge HIT** (`cf-cache-status: HIT`, Brotli, HTTP/3) | **0.38–0.48 s** | connect 0.11–0.13 s, TLS 0.23–0.28 s; already cached |
| Mac → CF edge → tunnel → home server → **dynamic HTML** | **0.73–0.95 s** | origin renders in **4–11 ms**, so **~0.3–0.5 s is the tunnel/home leg** |
| On server via `127.0.0.1:18080` (dynamic HTML) | **0.004–0.011 s** | apps themselves are not the bottleneck |

All three root pages currently return `cf-cache-status: DYNAMIC` despite `cache-control: s-maxage=31536000`, `vary: rsc, ...`, Brotli (`content-encoding: br`), and HTTP/3 (`alt-svc: h3=":443"`). `/_next/static/*` already returns `cf-cache-status: HIT`. `menu.qveyra.com/` additionally sets `__Host-authjs.csrf-token` and `__Secure-authjs.callback-url` cookies, so it cannot be blindly cached.

### 5.2 FREE options (from our end, $0)

| # | Option | Expected gain | Significance | Risk / effort |
|---|---|---|---|---|
| **F1** | **Cloudflare edge cache rules for anonymous public HTML** (cache only `GET`, bypass when `Cookie` header is present or on `/api/*`, `/admin/*`, `/dashboard/*`, override the `s-maxage=31536000` with a short TTL e.g. 5–60 min and purge on deploy) | **~0.3–0.5 s off TTFB** for cached anonymous visitors → ~0.4–0.5 s | **HIGH** — the only free change that can remove the home-server tunnel leg | **Medium**: must not cache auth/personalized responses; must purge on deploy (existing `s-maxage=31536000` on HTML would otherwise serve stale pages for a year). Dashboard/API stays uncached. |
| **F2 — SKIPPED 2026-12-30** | **BBR TCP congestion control** (`tcp_bbr.ko` present on kernel 6.8, currently `cubic`): `modprobe tcp_bbr` + `net.ipv4.tcp_congestion_control=bbr` in `/etc/sysctl.d/99-bbr.conf` + `tcp_bbr` in `/etc/modules-load.d/bbr.conf` | **Small/uncertain** — important nuance: `cloudflared 2026.12.2` uses **QUIC over UDP** by default, so the kernel TCP congestion control does NOT govern the customer-facing tunnel leg (QUIC has its own congestion control). BBR would only affect outbound **TCP** from the server (Supabase Postgres pooler, Docker/GitHub pulls, etc.) | **Low** (corrected 2026-12-30 after verifying QUIC transport) | Low, fully reversible (`cubic` fallback). **Decided to skip — marginal benefit, keep `cubic`.** |
| **F3** | **Mosh for interactive SSH** (already installed) — `mosh --ssh="ssh -i ~/.ssh/aman_deploy" amanserver` | Instant local echo; masks the ~320 ms DERP RTT | **HIGH for typing feel** (already available) | None; OpenSSH stays as fallback. |
| **F4** | **Targeted code/cache fixes in `menu-saas`** (Redis-backed response/query cache for expensive logged-in dashboard queries; avoid `SELECT` roundtrips per widget; make `connection_limit` configurable in `src/lib/prisma.ts` instead of hardcoded `=1`; lighten `/api/health` to avoid a full Supabase roundtrip) | 0 ms on anonymous page TTFB (already 5–11 ms); **100–500 ms on DB-heavy logged-in pages** as data grows | **Medium later, low today** — do after profiling real user journeys, not as a blanket refactor | Low–medium code change + redeploy; no infrastructure cost. Redis container is already running. |
| **F5** | **nginx `proxy_cache` on the home server** | ~4–11 ms (origin render time only) | **Very low** — request still traverses the tunnel, so TTFB barely moves | Low, but adds stale-content risk; not worth it vs F1. |
| **F6** | **Bot-scan filtering on dotfile probes** (Task 3.2: nginx 404/rate-limit for `/api/auth/.env`, `.git/config`, etc.) | Minor CPU/log reduction | **Very low now** (Docker logs capped 10m×3, syslog ~250 KB/20 min) | Low; only if log noise becomes annoying. |
| **F7** | `noatime` on `/`, `ufw logging off`, zram swap, nginx keepalive tuning | ~0–10 ms; disk util ~9%, swap 0 B, 2.4 GiB RAM free | **Negligible today** | Low but unnecessary risk on a working system. |
| **F8** | **Direct router port forward** (if router admin ever becomes reachable) + Let's Encrypt on `:18080`, bypassing Cloudflare tunnel | ~0.3–0.5 s | **High**, but loses Cloudflare WAF/DDoS and exposes home IP; router `192.168.1.254` currently unreachable | Medium risk; not available right now. |

**Note on "caching in the server":** caching *on the home server* (nginx `proxy_cache` or Redis) mostly cuts the 4–11 ms app render / 150–200 ms Supabase roundtrips — helpful for logged-in DB-heavy pages (F4), but it **cannot** remove the ~0.3–0.5 s Mac↔tunnel↔home leg. To cut customer-facing TTFB for free, the cache has to live **at the Cloudflare edge** (F1), so anonymous responses never travel to the home server.

### 5.3 COSTLY options (defer until revenue)

| # | Option | Cost | Expected gain | Significance |
|---|---|---|---|---|
| **C1** | **Small VPS as origin proxy + direct Tailscale relay/subnet router** (e.g. $4–6/mo, or $0 on free-tier with capacity limits) | $4–6/mo | Dynamic TTFB 0.8–0.9 s → **~0.3–0.4 s**; SSH echo ~320 ms → **< 40 ms**, direct Tailscale without Mosh trick | **HIGHEST** — single purchase that solves both customer latency and SSH typing |
| **C2** | **Cloudflare Argo Smart Routing** | ~$5/mo | Optimizes the `BLR` ↔ `KTM` leg without moving the origin | **Medium** — cheaper to operate than C1 but less total gain |
| **C3** | **SATA SSD** (replace the 5400 RPM Toshiba MQ04ABF1; clone `/` or move `/var/lib/docker` + swap) | ~$40–80 one-time | Removes random-write stalls during Mongo checkpoints/backups | **Medium under load**, low at steady state (disk util now ~9%) |
| **C4** | **USB Gigabit Ethernet adapter** (bypass 100 Mb/s RTL810xE `enp1s0`) | ~$15 one-time | No latency gain; removes throughput ceiling >100 Mb/s | **Low for latency**, only if traffic/throughput grows |
| **C5** | **More RAM** | ~$30–60 | None now (2.4 GiB free, swap 0) | **Low** |

### 5.4 Recommendation for current budget

1. Already captured ~all meaningful free stability wins: `r8169` ASPM storm (195k msgs/hr → 0), logs 11 GB → 255M, Prisma pool fix (10 s → 0.38 s), 12 unused services disabled, Mosh + SSH multiplexing, Cloudflare edge cache for anonymous landing pages. Median page TTFB **2.0 s → 0.8–0.9 s** (with further ~0.3–0.5 s edge-cache gain on cached landing pages; re-measure on a clean link).
2. **F1 is DONE** (strict auth/cookie bypass, Browser TTL `Bypass cache`, Edge TTL 300 s + manual purge on deploy). **F2 (BBR) is SKIPPED** — QUIC tunnel means negligible customer-facing gain.
3. Do **not** spend money yet. When revenue allows, **C1 (small VPS)** is the single highest-impact purchase — it fixes both customer TTFB and SSH typing at once.
4. **Do not refactor all 3 repos chasing current TTFB**: origin answers in 4–11 ms, so a rewrite saves ~0–50 ms while risking regressions. Revisit **F4** targeted query/dashboard profiling after real user load.

---

## 6. Active task: F1 — Cloudflare edge caching for anonymous public HTML (free, IN PROGRESS)

Applied in Cloudflare dashboard (Free plan → `qveyra.com` zone → **Caching → Cache Rules**). Nothing changed on the server or in app code.

**Pre-flight finding (2026-12-30):**
| URL | `Set-Cookie` | `cf-cache-status` | Safe to edge-cache? |
|---|---|---|---|
| `https://menu.qveyra.com/` | `__Host-authjs.csrf-token`, `__Secure-authjs.callback-url` (per visitor) | `DYNAMIC` | **NO** — shared cache would leak/share CSRF tokens |
| `https://trackit.qveyra.com/` | none | `DYNAMIC` | **YES** (anonymous GET only) |
| `https://qveyra.com/` | none | `DYNAMIC` | **YES** (anonymous GET only) |
| `/api/*`, `/login`, `/admin`, `/dashboard` | varies | `DYNAMIC` | **NO** — always bypass |

**Baseline before F1 (5 runs each, from Mac):** `trackit.qveyra.com/` median **0.90 s**, `qveyra.com/` median **0.89 s**; static edge `HIT` **0.38–0.48 s**.

**Rule 1 — "Bypass cache for auth, API, and cookie-bearing requests"** (order: first):
- **Match (Custom expression):**
  ```
  (http.request.method ne "GET") or (http.request.uri.path contains "/api/") or (http.request.uri.path contains "/admin") or (http.request.uri.path contains "/dashboard") or (http.request.uri.path contains "/login") or (http.request.uri.path contains "/signin") or (http.request.uri.path contains "/settings") or (http.request.uri.path contains "/account") or (any(http.request.headers.names[*] eq "cookie"))
  ```
- **Then:** Cache eligibility → **Bypass cache**

**Rule 2 — "Cache anonymous landing pages at edge"** (order: second):
- **Match (Custom expression):**
  ```
  (http.host eq "trackit.qveyra.com" or http.host eq "qveyra.com") and (http.request.method eq "GET") and (http.request.uri.path eq "/") and not (any(http.request.headers.names[*] eq "cookie"))
  ```
- **Then:** Cache eligibility → **Eligible for cache**; **Edge TTL** → **Ignore Cache-Control header and use 300 seconds (5 min)** (critical: origin sends `s-maxage=31536000`, so respecting origin would cache HTML for a year and serve stale pages after every deploy); Browser TTL → respect origin (`s-maxage` has no browser `max-age`, so browsers don't cache HTML).

**Why 5 min TTL:** bounds staleness after a deploy to ≤5 min without needing a purge API token yet. Optional later: GitHub Action calling `POST /zones/{zone}/purge_cache` on deploy for instant invalidation.

**Verification:**
```bash
for u in https://trackit.qveyra.com/ https://qveyra.com/ https://menu.qveyra.com/; do
  for i in 1 2 3; do
    curl -sS -m 20 -o /dev/null -D /tmp/f1-headers.txt -w "$u ttfb=%{time_starttransfer} " "$u"
    grep -i '^cf-cache-status' /tmp/f1-headers.txt | tr -d '\r'
  done
done
```
Expect `cf-cache-status: HIT` (+ `age:`) on the first two, ~0.4–0.5 s TTFB, `DYNAMIC` on `menu.qveyra.com/`. Also confirm logged-in `/dashboard` / `/admin` and `/api/*` still work with cookies.

**Rollback:** pause/delete both Cache Rules in the dashboard.

- [x] **6.1 F1 applied and verified (HIT on trackit `/` and qveyra `/`, no auth breakage)** — both rules active 2026-12-30. Verified: `trackit.qveyra.com/` and `qveyra.com/` return `cf-cache-status: HIT` + `age:`; `menu.qveyra.com/` (Auth.js cookies), cookie-bearing requests, `/health`, `/api/v1/health` all remain `DYNAMIC`. Zero app/server changes (all 8 containers still Up 24 hours, origin TTFB 3–5 ms, `/var/log` 255M).
  - **Caveat 1 (measurement):** absolute TTFB could not be cleanly compared on 2026-12-30 because Mac→Cloudflare edge was congested (`1.1.1.1/cdn-cgi/trace` 0.45–0.86 s vs 0.03–0.10 s on 12-29; static edge `HIT` 1.6–4.8 s vs 0.38–0.48 s). Re-measure on a clean link to confirm the expected ~0.3–0.5 s gain.
  - **Caveat 2 (browser cache) — FIXED & VERIFIED 2026-12-30:** cached HTML initially returned `cache-control: max-age=14400, s-maxage=31536000` because Cloudflare's default Browser Cache TTL is 4 hours and origin has no `max-age`. Set **Browser TTL → Bypass cache** in Rule 2; verified `cache-control: s-maxage=31536000, no-store` (no `max-age`) on both cached landing pages.
  - **Caveat 3 (deploy staleness):** Free plan documents a **2-hour minimum Edge Cache TTL** for some settings, so the 5-minute (300 s) Edge TTL in Rule 2 may be clamped. Until confirmed, after every app deploy do a free manual **Caching → Purge cache → Purge by hostname** for `trackit.qveyra.com` and `qveyra.com`.

- [x] **6.2 F2 (BBR) SKIPPED 2026-12-30** by decision — `cloudflared` uses QUIC/UDP, so TCP BBR would not affect customer-facing latency; `tcp_congestion_control` remains `cubic`.
- [x] **6.3 F1 complete & measured on a clean link (2026-12-30)** — Mac→CF edge `cdn-cgi/trace` 0.038 s; `trackit.qveyra.com/` HIT median **0.48 s** (baseline 0.90 s, ~47% faster), `qveyra.com/` HIT median **0.38 s** (baseline 0.89 s, ~57% faster). `menu.qveyra.com/` stays `DYNAMIC` (Auth.js sets per-visitor cookies) with median 0.64 s; no auth/API regressions.

---

## 7. Menu-saas auth origin bug + blocked deploys (fixed 2026-12-30)

### 7.1 Logout redirected to `https://0.0.0.0:3000/login` and intermittent login errors
- **Root cause:** Dockerfile + `docker-compose.yml` set `HOSTNAME=0.0.0.0`, which standalone `server.js` passes to `NextServer({ hostname, port })`. In Next.js 16.4.6 (`server/lib/router-utils/resolve-routes.js`), `initURL` is built from `${protocol}://${opts.hostname}:${opts.port}${req.url}` unless `experimental.trustHostHeader` is enabled — so route handlers received `NextRequest.url = http://0.0.0.0:3000/...` regardless of the real `Host`/`X-Forwarded-Host`. Auth.js (`next-auth 5.0.0-beta.32` / `@auth/core 0.41.3`) derives `callback-url` cookie and sign-out redirect from that origin: production emitted `__Secure-authjs.callback-url=https%3A%2F%2F0.0.0.0%3A3000`, so logout went to `https://0.0.0.0:3000/login`; mismatched origins/cookies also caused intermittent "Something went wrong" on login.
- **Fix (no rebuild needed):** added `AUTH_URL=https://menu.qveyra.com` to `/srv/menu-saas/.env` (backup `.env.bak-authurl-20261230`) and recreated only `menu-saas-app` with `docker compose up -d --force-recreate --no-deps app`. `reqWithEnvURL()` rewrites the Auth.js request origin to the canonical public URL; `setEnvDefaults()` sees pathname `/` so `basePath` stays `/api/auth`.
- **Verification:** `GET /api/auth/csrf` now returns `__Secure-authjs.callback-url=https%3A%2F%2Fmenu.qveyra.com`; end-to-end credentials sign-in (`qveyra@restaurant.com`) returns `302 location: https://menu.qveyra.com/admin` with valid session; POST sign-out returns `302 location: https://menu.qveyra.com/login` and clears the session. Also verified `trackit.qveyra.com` and `qveyra.com` do not set auth cookies / were unaffected.
- **Note:** this is why superadmin / TrackIt / Chowk were fine — only menu-saas uses Auth.js behind the `HOSTNAME=0.0.0.0` standalone server.

### 7.2 Failing GitHub Actions (why friend's changes were not live)
- `menu-saas` `origin/main` had advanced from `34234b8` to `220f3c9` (registered customer QR ordering, fast availability controls, restored-session logout fix, etc.), but every `Deploy to home server` run failed at `npm run lint`:
  `src/app/admin/bookings/services/BookingServicesClient.tsx:762:47 error Error: Cannot access refs during render` (React Compiler lint on passing a function that reads `busyKeysRef.current` as a prop).
- **Fix:** replaced `busyKeysRef` (`useRef<Set<string>>`) with `busyKeys` React state (`ReadonlySet<string>` + `setBusyKeys`), eliminating ref access in render. Local `npm run lint` (0 errors), `npm run typecheck`, and `npm test` (22 files / 130 tests) all pass. This unblocks CI + GHCR image build + home-server deploy.
- **Second blocker found & fixed:** once lint passed, `Build and push` failed with `denied: permission_denied: The requested installation does not exist` because the repo was transferred from `AmanMahato2579/menu-saas` to `Qveyra/qveyra_management_saas` while `deploy.yml` still pushed to personal package `ghcr.io/amanmahato2579/menu-saas`. Changed `GHCR_OWNER` to `qveyra` in `.github/workflows/deploy.yml` (and `SERVER-SETUP.md`); server already authenticates to and can pull `ghcr.io/qveyra/*` (verified with `docker manifest inspect ghcr.io/qveyra/chowk-web:sha-935298a`).
