# Aman Server Migration Plan — menu-saas + TrackIt

> **Goal:** Move **both** apps off Vercel and host them on Aman's Ubuntu server (`amanserver-1`), with a reproducible GitHub Actions → GHCR → SSH CI/CD pipeline for each.
>
> **Status:** In progress — **menu-saas is live** at `https://menu.qveyra.com`; TrackIt and final cutover remain.
> Last updated: **2026-12-26**.
>
> **Repos:**
> - `menu-saas`: `/Users/nobeldhakal/Desktop/menu-saas` (`github.com/AmanMahato2579/menu-saas`, branch `dev`/`main`)
> - `TrackIt`: `/Users/nobeldhakal/Desktop/TrackIt` (`github.com/aarogyaojha/TrackIt`, branch `main`)
>
> **Server:** Aman's Ubuntu machine `amanserver-1` — LAN `192.168.1.98`, Tailscale `100.66.39.107`, public IPv4 `27.34.65.100`.
>
> **Live domain:** `qveyra.com` (Cloudflare DNS, SSL/TLS **Flexible**), subdomains `menu.qveyra.com` and `trackit.qveyra.com`.
> **Tunnel:** `aman-server`, ID `d84022d2-e92c-40de-8b1f-360de56c2320`, both CNAMEs → `http://127.0.0.1:18080`.

---

## Progress snapshot (2026-12-26)

| Area | Status | Notes |
|---|---|---|
| Domain + Cloudflare Tunnel + nginx (`18080`) | ✅ Done | CableOS/CasaOS owns `:8080`, so local nginx listens on `18080` |
| Ubuntu prep (deploy user, Docker, UFW, GHCR login) | ✅ Done | `deploy` user in `docker` group; swap file not verified |
| Tailscale in GitHub Actions | ✅ Done | `tailscale/github-action@v4` + OAuth client (`tag:ci`) + ACL `tag:ci → 100.66.39.107:22` |
| `menu-saas` CI/CD → GHCR → home server | ✅ Done | `sha-ad25d10` live; `https://menu.qveyra.com/api/health` → `200 {"ok":true,"db":"up"}` |
| Prisma migrations from container | ✅ Done | Full `node_modules` in runtime image; `scripts/deploy-server.sh` passes `DIRECT_URL` to `prisma migrate deploy` before replacing the app |
| `menu-saas` daily-reset cron | ✅ Done | `/srv/menu-saas/run-daily-reset.sh` in `deploy`'s crontab (`CRON_TZ=UTC`, `15 19 * * *`); tested OK; Vercel cron disabled `2026-12-27T14:05Z` |
| TrackIt repo Dockerfiles + CI/CD | ✅ Done | `6fbb269` on `dev`, merged to `main` via PR #1 (`1105a91`); production `main` deploy `52120279603` passed |
| TrackIt server stack + Mongo replica set | ✅ Done | `mongo` + `rs0` (fresh DB approved by TrackIt owner — no data migration), `trackit-api`, `trackit-web` live at `https://trackit.qveyra.com` (`/health` 200, `/` 200); superadmin seeded |
| **menu-saas Postgres → home server (2026-12-31)** | ✅ Done | Full Supabase `public` dump (14 MB / 25 tables) restored into local `postgres:17-alpine` (`menu-saas-postgres`, DB `menu_saas`); exact row-count match, login verified; Supabase kept as rollback |
| Daily backups | ✅ Done (Mongo) / ⬜ **Tomorrow** (Postgres) | Mongo `mongodump` + 14-day retention at 18:30 UTC; local Postgres backup + off-server copy is tomorrow's task (see §9) |
| Vercel cutover + mobile-data check | ✅ Done | Phone mobile-data check passed for both domains; `menu-saas` Vercel cron disabled (`disabledAt` set), no Vercel custom domains; TrackIt's Vercel data not needed (fresh DB approved) |
| Final optional hardening | ⬜ Deferred / future changes | Real Resend key, copy backups off-server, required reviewers on `home-server`, disconnect Vercel auto-deploys; QR URLs generated on the fly (no stored Vercel URLs to fix) |

**Everything in the migration plan is done.** Both apps are live on Aman's server with CI/CD, cron, backups, and Vercel cron disabled; the remaining items are optional future improvements kept in this plan.
>
> **This document replaces the old `CICD-PLAN.md`.** The old plan covered `menu-saas` only and said "no automatic migrations" (§9); the current `scripts/deploy-server.sh` applies committed Prisma migrations automatically before replacing the app. This plan follows the **current code**, not the old draft.

---

## 0. Ground rules and target architecture

1. **Images are built once in GitHub Actions and pushed to GHCR.** Aman's server never runs `npm ci`, `npm run build`, or `docker build`. It only pulls immutable `sha-<commit>` tags.
2. **All runtime secrets live on the server** in `chmod 600` env files. Only public `NEXT_PUBLIC_*` values and GitHub/SSH credentials live in GitHub repository variables/secrets.
3. **Decide the final public domain BEFORE the first production launch.** Both apps store generated QR-code URLs in their databases:
   - `menu-saas` uses `NEXT_PUBLIC_APP_URL` (baked into the browser bundle at build time).
   - `TrackIt` uses `CORS_ORIGIN` to build check-in and ticket QR URLs (`apps/api/src/modules/organizations/organization.service.ts:339`, `apps/api/src/modules/tickets/ticket.response.ts`).
   
   If you launch on a temporary IP/Tailscale URL and change to a real domain later, previously generated QR codes will point to the old address.
4. **One domain, two hostnames** (cheapest and simplest): e.g. buy `qveyra.com` and use:
   - `https://menu.qveyra.com` → menu-saas
   - `https://trackit.qveyra.com` → TrackIt

```
Internet / customers
        │
        │  HTTPS (Cloudflare Tunnel OR router 80/443 forward)
        ▼
┌───────────────────────────────────────────────────────────────────┐
│ Aman's Ubuntu server                                              │
│                                                                   │
│  nginx (local reverse proxy, one TLS cert)                         │
│   ├─ menu.qveyra.com    ──► 127.0.0.1:3000  menu-saas-app      │
│   │                                             + menu-saas-redis  │
│   │                                             + Postgres (Supabase or local profile)
│   └─ trackit.qveyra.com ──► 127.0.0.1:3001  trackit-web        │
│         ├─ /api/v1/*        ──► 127.0.0.1:4000  trackit-api        │
│         └─ /health          ──► 127.0.0.1:4000  trackit-api        │
│                                             + mongo (replSet rs0)  │
│                                             + mongo-init           │
└───────────────────────────────────────────────────────────────────┘
        ▲
        │  SSH (GitHub Actions)
   GitHub Actions ──► GHCR (private images)
```

**Why proxy TrackIt's `/api/v1` through the same hostname?** `apps/web/src/lib/api/client.ts` sets `baseURL = ${NEXT_PUBLIC_API_URL}/api/v1` with `withCredentials: true`. Setting `NEXT_PUBLIC_API_URL=https://trackit.qveyra.com` makes all API calls and refresh-cookie requests **same-origin** — no cross-site cookie/CORS headaches. `CORS_ORIGIN` on the API is still set to the exact web origin because QR URLs are built from it.

**GHCR namespaces:** GitHub Actions can push with the automatic `GITHUB_TOKEN` only into the namespace that owns the repo. So:
- `ghcr.io/amanmahato2579/menu-saas` (owner: `amanmahato2579`)
- `ghcr.io/aarogyaojha/trackit-api` and `ghcr.io/aarogyaojha/trackit-web` (owner: `aarogyaojha`)

Aman's server needs a read-only `read:packages` PAT that can read **both** namespaces (easiest: make the Aman-owned package accessible to the `aarogyaojha` account, or generate the pull token from an account with access to both, or make images public if your license allows — note TrackIt's `LICENSE` is viewing/evaluation-only).

---

## 1. Buy and connect domains

### 1.1 Buy the domain
1. Buy `qveyra.com` at any registrar (Namecheap, Cloudflare Registrar, Porkbun, GoDaddy) — ~$10–15/year.
2. If you choose Cloudflare Tunnel (recommended below), transfer/use Cloudflare for DNS (free) so `cloudflared` can auto-create DNS records.

### 1.2 Make the server reachable from the public internet
Pick **one** option. **Option A is recommended for a home/laptop Ubuntu server** because it needs no router port-forwarding and works even if the ISP changes the public IP.

#### Option A — Cloudflare Tunnel (no open ports on the router) ✅ **CHOSEN & DEPLOYED**
Actual values used:
- Tunnel: `aman-server` (`d84022d2-e92c-40de-8b1f-360de56c2320`)
- Cloudflare DNS: CNAME `menu.qveyra.com` and `trackit.qveyra.com` → `<id>.cfargotunnel.com`
- Encryption mode: **Flexible** (nginx is HTTP-only locally)
- Local nginx listens on **`18080`**, not `8080` (CasaOS `docker-proxy` owns `192.168.1.98:8080`)

> Note: direct public-IP SSH forwarding (`27.34.65.100:22 → 192.168.1.98:22`) was attempted first but abandoned because the router admin page (`192.168.1.254`) was inaccessible. GitHub Actions reaches the server over **Tailscale** instead.

Original setup steps (for reference):
1. On the server:
   ```bash
   sudo apt update && sudo apt install -y curl
   curl -L --output cloudflared.deb https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
   # If the server is ARM64 (check `uname -m`): use cloudflared-linux-arm64.deb
   sudo dpkg -i cloudflared.deb
   cloudflared tunnel login          # opens a browser; log in to Cloudflare, pick qveyra.com
   cloudflared tunnel create aman-server
   ```
   Note the tunnel ID and the generated credentials file path from the output.
2. Create `/etc/cloudflared/config.yml`:
   ```yaml
   tunnel: <TUNNEL_ID>
   credentials-file: /root/.cloudflared/<TUNNEL_ID>.json
   ingress:
     - hostname: menu.qveyra.com
       service: http://127.0.0.1:18080
     - hostname: trackit.qveyra.com
       service: http://127.0.0.1:18080
     - service: http_status:404
   ```
   (Port `18080` is local nginx — see §2.4. Cloudflare handles HTTPS; nginx only serves HTTP on localhost.)
3. Create DNS records and install the tunnel as a service:
   ```bash
   cloudflared tunnel route dns aman-server menu.qveyra.com
   cloudflared tunnel route dns aman-server trackit.qveyra.com
   sudo cloudflared service install
   sudo systemctl enable --now cloudflared
   sudo systemctl status cloudflared
   ```
4. In Cloudflare Dashboard → SSL/TLS → Overview, set encryption mode to **Full** (or **Flexible** if nginx has no cert yet; with local nginx HTTP-only on 18080, use **Flexible**). Never leave it on "Off".

#### Option B — Direct port forwarding + Let's Encrypt (if you have a public IP and can access the router)
1. Reserve a static local IP for the Ubuntu machine in your router's DHCP settings (e.g. `192.168.1.50`).
2. Forward router ports **80** and **443** → `192.168.1.50:80` and `:443`. Do **not** forward 3000, 3001, 4000, 27017, 5432, or 6379.
3. At your registrar/DNS, create two `A` records pointing `@`/`menu` and `trackit` to your public IP (find it with `curl ifconfig.me`). If your ISP IP changes, configure DDNS (Cloudflare DDNS or `ddclient`).
4. Install certbot and get a cert after nginx is configured (§2.4):
   ```bash
   sudo apt install -y certbot python3-certbot-nginx
   sudo certbot --nginx -d menu.qveyra.com -d trackit.qveyra.com
   sudo certbot renew --dry-run
   ```
   Certbot edits the nginx files automatically to enable HTTPS and port 443.

> **Check before going further:** `curl -I https://menu.qveyra.com` and `curl -I https://trackit.qveyra.com` should eventually return a response from nginx (502 until the app containers are up is fine). Also test from a phone on **mobile data** — not just over Tailscale/Wi-Fi.

---

## 2. One-time Ubuntu server preparation

Run these on Aman's machine as a sudo-capable user.

### 2.1 Bring the machine online and set up a deploy user
```bash
# From your Mac, confirm Tailscale sees the server online:
tailscale status

# On the server: create a non-root deploy user with Docker access
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker,sudo deploy
```
Generate an SSH keypair on your Mac (or on GitHub Actions) and add the **public** key to `/home/deploy/.ssh/authorized_keys` on the server:
```bash
ssh-keygen -t ed25519 -C "github-actions-deploy" -f ~/.ssh/aman_deploy
ssh-copy-id -i ~/.ssh/aman_deploy.pub deploy@amanserver-1.taildb35a5.ts.net
```
Use this key (or the Tailscale IP `100.98.133.23` / LAN IP) as `SERVER_HOST` in GitHub secrets. Key-only auth, no passwords.

### 2.2 Install Docker Engine and Compose
```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
docker --version && docker compose version

# Apply the new docker group to your current shell
newgrp docker
docker run hello-world
```

### 2.3 Firewall and directories
```bash
sudo apt install -y nginx ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
# Option A (Cloudflare Tunnel): no web ports need to be opened.
# Option B (direct): sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
sudo ufw enable

sudo install -d -o deploy -g deploy -m 700 /srv/menu-saas /srv/trackit
```
If this is an old laptop with little RAM, add a swap file (e.g. `sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile` and add to `/etc/fstab`) — Next.js builds and MongoDB together can be memory-hungry.

### 2.4 nginx local reverse proxy
Create `/etc/nginx/sites-available/apps`:
```nginx
server {
    listen 18080 default_server;
    server_name _;

    client_max_body_size 10m;

    location / {
        return 404;
    }
}

server {
    listen 18080;
    server_name menu.qveyra.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 120s;
    }
}

server {
    listen 18080;
    server_name trackit.qveyra.com;

    client_max_body_size 1m;   # API body parser limit is 100kb

    location /api/v1/ {
        proxy_pass http://127.0.0.1:4000/api/v1/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
    }

    location = /health {
        proxy_pass http://127.0.0.1:4000/health;
        proxy_set_header Host $host;
    }

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
        proxy_read_timeout 120s;
    }
}
```
Enable it:
```bash
sudo rm -f /etc/nginx/sites-enabled/default
sudo ln -s /etc/nginx/sites-available/apps /etc/nginx/sites-enabled/apps
sudo nginx -t && sudo systemctl reload nginx
```
> With **Option B** (certbot), nginx listens on `80` instead of `18080`, and Cloudflare Tunnel is not used. Adjust `listen 80;` and let certbot add the 443 blocks. In that case `X-Forwarded-Proto $scheme` is correct; with Cloudflare Tunnel pass `$http_x_forwarded_proto`.

### 2.5 GHCR pull authentication on the server
Create a **read-only** Personal Access Token (`read:packages` only) on GitHub from an account that has read access to both GHCR namespaces:
```bash
read -rs GHCR_TOKEN
printf '%s' "$GHCR_TOKEN" | sudo docker login ghcr.io --username '<github-username>' --password-stdin
unset GHCR_TOKEN
sudo chmod 600 /root/.docker/config.json
```
Also do it as the `deploy` user if CI runs commands as `deploy`:
```bash
sudo -u deploy docker login ghcr.io --username '<github-username>' --password-stdin
```

---

## 3. App 1 — menu-saas

### 3.1 What already exists in the repo (no new Dockerfile needed) ✅
- `Dockerfile` — Node 22 Alpine, 3-stage, `output: "standalone"`, carries **full `node_modules`** so `prisma migrate deploy` has all transitive deps (`@prisma/config` → `effect`), healthcheck on `/api/health`.
- `docker-compose.yml` — `app` on `127.0.0.1:3000`, private `redis:7-alpine` (atomic login throttling), `postgres:17-alpine` (`menu-saas-postgres`, `127.0.0.1:5432`, volume `postgres_data`); `app` depends on `postgres` health.
- `scripts/deploy-server.sh` — sources `.env` + `deploy.env`, pulls image, runs `prisma migrate deploy` **from the pulled image** using `DIRECT_URL`, replaces app, polls `/api/health` (30×2s), prunes dangling images. Delivered to the server as base64 over SSH by CI (avoids `appleboy/scp-action` container issues).
- `.github/workflows/ci.yml` — lint, typecheck, `npm test`, build, Docker build validation.
- `.github/workflows/deploy.yml` — builds & pushes `sha-<commit>` to GHCR, connects to Tailscale, `actions/checkout@v4`, then SSH-deploys via `deploy-server.sh`.

### 3.2 GitHub configuration for `menu-saas` ✅
**Settings → Environments:** `home-server-dev` and `home-server` created. (No required reviewers configured on `home-server` yet — set them if you want manual approval for `main`.)

**Settings → Secrets and variables → Actions → Variables:**
| Variable | Value |
|---|---|
| `NEXT_PUBLIC_APP_URL` | `https://menu.qveyra.com` |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | `BFJk0JcIl_mYlSVKf9OF4ympYDo3m37wlIKibv6j_VnmppH9uIIaHyrq94jfnc8-FWWww6Dvxp1O_RExfH74R7M` (reused from Vercel) |
| `SERVER_APP_DIR` | `/srv/menu-saas` |

**Secrets:**
| Secret | Value |
|---|---|
| `SERVER_HOST` | `100.66.39.107` (Tailscale IP) |
| `SERVER_USER` | `deploy` |
| `SERVER_SSH_KEY` | Contents of the private `aman_deploy` key |
| `SERVER_PORT` | `22` |
| `TS_OAUTH_CLIENT_ID` | Tailscale OAuth client ID (scope `auth_keys` write, tag `tag:ci`) |
| `TS_OAUTH_SECRET` | Tailscale OAuth client secret |

**Tailscale ACL** (`https://login.tailscale.com/admin/acls/file`):
```jsonc
"tagOwners": { "tag:ci": ["autogroup:admin"] },
"grants": [ ..., { "src": ["tag:ci"], "dst": ["100.66.39.107"], "ip": ["tcp:22"] } ]
```
**CI step** (in `deploy` job, before SSH):
```yaml
- name: Connect to Tailscale
  uses: tailscale/github-action@v4
  with:
    oauth-client-id: ${{ secrets.TS_OAUTH_CLIENT_ID }}
    oauth-secret: ${{ secrets.TS_OAUTH_SECRET }}
    tags: tag:ci
    ping: ${{ secrets.SERVER_HOST }}
```

`GITHUB_TOKEN` is automatic and pushes to `ghcr.io/amanmahato2579/menu-saas`. Private package visibility can be set in GHCR.

### 3.3 Generate secrets and write the server `.env`
On your Mac or the server:
```bash
openssl rand -base64 32     # AUTH_SECRET
openssl rand -base64 32     # CRON_SECRET
npx web-push generate-vapid-keys   # ONLY if you do not already have VAPID keys
```
On the server, create `/srv/menu-saas/.env` (`chmod 600`):
```dotenv
# Database: local Postgres on amanserver (see 3.4); Supabase saved in .env.supabase.rollback
DATABASE_URL=postgresql://postgres:<POSTGRES_PASSWORD>@postgres:5432/menu_saas?connection_limit=5
DIRECT_URL=postgresql://postgres:<POSTGRES_PASSWORD>@postgres:5432/menu_saas
POSTGRES_USER=postgres
POSTGRES_PASSWORD=<strong hex password>
POSTGRES_DB=menu_saas

AUTH_SECRET=<openssl rand -base64 32>
TRUST_PROXY=true
REDIS_URL=redis://redis:6379/0
CRON_SECRET=<openssl rand -base64 32>

VAPID_PRIVATE_KEY=<existing production private key>
VAPID_SUBJECT=mailto:admin@qveyra.com

# Optional: Google reviewer OAuth. Update the callback URL at Google Cloud Console to:
#   https://menu.qveyra.com/api/reviews/google/callback
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
NEXT_PUBLIC_GOOGLE_REVIEW_URL=
```
```bash
sudo install -o deploy -g deploy -m 600 /dev/null /srv/menu-saas/.env
sudo nano /srv/menu-saas/.env
```
Also copy the Compose file and deploy script once:
```bash
cp ./docker-compose.yml /srv/menu-saas/docker-compose.yml
cp ./scripts/deploy-server.sh /srv/menu-saas/deploy-server.sh
chmod +x /srv/menu-saas/deploy-server.sh
printf 'GHCR_OWNER=amanmahato2579\nIMAGE_TAG=sha-local\n' > /srv/menu-saas/deploy.env
chmod 600 /srv/menu-saas/deploy.env
```
`deploy.env` is rewritten by CI on every deploy.

### 3.4 Database choice ✅ (migrated to home server on 2026-12-31)
- **Local Postgres is now active:** `menu-saas-postgres` (`postgres:17-alpine`, matching the Supabase 17.6 source), DB `menu_saas`, persistent volume `menu-saas_postgres_data`, bound to `127.0.0.1:5432` on the host; app connects over the Compose network at `postgres:5432`. `app` has `depends_on: postgres: service_healthy`. No `local-db` profile or Supabase pooler needed anymore.
- **Migration performed (zero data loss):** with the app briefly stopped, `pg_dump -Fc --no-owner --no-privileges -n public "$SUPABASE_DIRECT_URL"` → `pg_restore --clean --if-exists` into local Postgres; all 25 `public` tables matched row-for-row (e.g. `User` 9, `Restaurant` 8, `MenuItem` 224, `Order` 2, `_prisma_migrations` 23), `prisma migrate deploy` reported "No pending migrations to apply", and superadmin login (`admin@menusaas.com`) + public pages verified.
- **Performance result:** local `/api/health` **0.44 s → 0.012 s**, public `https://menu.qveyra.com/api/health` **1.82 s → 0.09–0.17 s**. Same latency class as TrackIt/Chowk now; remaining delay is the Cloudflare tunnel leg.
- **Rollback:** Supabase project `yqwuswzrgatbkfymgejl` is untouched and its credentials are preserved in `/srv/menu-saas/.env.supabase.rollback` (mode `600`) plus `.env.bak-supabase-cutover-*`. To roll back, restore those `DATABASE_URL`/`DIRECT_URL` lines into `.env` and `docker compose up -d --force-recreate --no-deps app`.
- **Tradeoff:** DB now shares the home server's fate with TrackIt/Chowk, so **local Postgres backups are mandatory** — scheduled as tomorrow's task (§9).

### 3.5 Rehome the Vercel cron ✅
`vercel.json` schedules `GET /api/cron/daily-reset` at `15 19 * * *`. Installed on the server at the same UTC time:
- `/srv/menu-saas/run-daily-reset.sh` (owned `deploy:deploy`, mode `750`) sources `.env` and calls `https://menu.qveyra.com/api/cron/daily-reset` with `Authorization: Bearer ${CRON_SECRET}`.
- Verified manually: `{"ok":true,"result":{"staleSessionsClosed":0,"oldSessionsDeleted":18,"ordersDeleted":27,"notificationsDeleted":77,"bookingsDeleted":0}}`.
- Crontab (`CRON_TZ=UTC`):
  ```
  15 19 * * * /srv/menu-saas/run-daily-reset.sh >> /srv/menu-saas/cron.log 2>&1
  ```
- ✅ Vercel cron disabled on `2026-12-27T14:05Z` via Project → Observability → Schedules → **Cron Jobs → Disable Cron Jobs** (API `crons.disabledAt` confirmed), so the job no longer runs twice.

### 3.6 Deploy procedure (menu-saas) ✅
1. Push to `dev` → automatic build + deploy; push to `main` → automatic build + deploy (no required reviewers configured on `home-server` yet — add them if you want manual approval).
2. On the server, watch:
   ```bash
   cd /srv/menu-saas
   docker compose ps
   curl -fsS http://127.0.0.1:3000/api/health
   ```
   Expect `{"ok":true,"service":"menu-saas","db":"up",...}`.
3. Test through the public domain: `curl -fsS https://menu.qveyra.com/api/health`, then log in, check a `/r/[slug]` public page, a table QR code, and an order.
4. **Rollback:**
   ```bash
   cd /srv/menu-saas
   sudo bash ./deploy-server.sh sha-<previous-7-char-commit>
   ```
   Or Actions → *Deploy to home server* → Run workflow → enter `image_tag`.
   Remember: image rollback does **not** undo a Prisma migration — restore from a DB backup if schema/data changed destructively.
5. **Migration safety:** review new `prisma/migrations/*/migration.sql` and take a DB backup before approving a release. Never use `prisma db push --accept-data-loss` or `prisma migrate resolve` to bypass a failed migration.

---

## 4. App 2 — TrackIt (new Dockerfiles + CI/CD) ✅

TrackIt is a Turborepo monorepo with two deployable apps and a shared `@trackit/types` package that must be built first. All deployment files were added on branch `dev` (`6fbb269`) in `aarogyaojha/TrackIt`; `main` stays untouched until final cutover. Build `52114833313` pushed `sha-6fbb269` to GHCR and deployed successfully.

### 4.1 Code changes required in the TrackIt repo ✅

**1. Enable standalone output in `apps/web/next.config.ts`** (keep all existing security headers):
```ts
import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  async headers() { /* ... keep existing securityHeaders ... */ },
};
export default nextConfig;
```
`outputFileTracingRoot` ensures the standalone bundle includes workspace packages deterministically.

**2. Add `.dockerignore` at the repo root:**
```gitignore
node_modules
**/node_modules
.next
**/.next
dist
**/dist
.git
.env
.env.*
!.env.example
*.log
.turbo
coverage
```

**3. Create `Dockerfile.api` at the repo root** (build context = repo root):
```dockerfile
FROM node:22-bookworm-slim AS builder
WORKDIR /app
# bcrypt is a native addon; build tools are needed during npm ci.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/config/package.json ./packages/config/
COPY packages/types/package.json ./packages/types/
RUN npm ci
COPY apps/api ./apps/api
COPY packages ./packages
RUN npm run build --workspace=@trackit/types \
  && npm run build --workspace=api

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=4000
RUN apt-get update && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs trackit
# Copying the builder's node_modules preserves native bcrypt and workspace symlinks.
COPY --from=builder --chown=trackit:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=trackit:nodejs /app/package.json ./package.json
COPY --from=builder --chown=trackit:nodejs /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=trackit:nodejs /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=trackit:nodejs /app/packages/types/package.json ./packages/types/package.json
COPY --from=builder --chown=trackit:nodejs /app/packages/types/dist ./packages/types/dist
USER trackit
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4000/health >/dev/null 2>&1 || exit 1
CMD ["node", "apps/api/dist/main.js"]
```
> `nest build` outputs `apps/api/dist/main.js` (from `apps/api/tsconfig.build.json`). Swagger is automatically disabled in `NODE_ENV=production`.

**4. Create `Dockerfile.web` at the repo root:**
```dockerfile
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/config/package.json ./packages/config/
COPY packages/types/package.json ./packages/types/
RUN npm ci
COPY apps/web ./apps/web
COPY packages ./packages
RUN npm run build --workspace=@trackit/types

# Baked into the browser bundle at build time — cannot be changed at runtime.
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build --workspace=web \
  && test -f apps/web/.next/standalone/apps/web/server.js

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs trackit
COPY --from=builder --chown=trackit:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=trackit:nodejs /app/apps/web/.next/static ./apps/web/.next/static
# Note: apps/web/public does not exist in this repo; if you add static files later,
# also add: COPY --from=builder --chown=trackit:nodejs /app/apps/web/public ./apps/web/public
USER trackit
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/ >/dev/null 2>&1 || exit 1
CMD ["node", "apps/web/server.js"]
```

**5. Add `.github/workflows/ci.yml` (PR validation):**
```yaml
name: CI
on:
  pull_request:
    branches: [main]
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci
      - run: npm run lint
      - run: npm test
      - run: npm run build --workspace=@trackit/types
      - run: npm run build --workspace=api
      - name: Build web
        env:
          NEXT_PUBLIC_API_URL: http://localhost:3000
          NEXT_TELEMETRY_DISABLED: "1"
        run: npm run build --workspace=web
```
> Note: `apps/web/package.json` does not declare `jest`/`@swc/jest`/`@types/jest` directly (they are hoisted from `apps/api`), and `turbo.json`'s `dev` lacks `dependsOn: ["^build"]`. Always run `npm run build --workspace=@trackit/types` before building either app.

### 4.2 GitHub configuration for `TrackIt` ✅
**Auth:** `Nobel-hub` was granted collaborator (write) access to `aarogyaojha/TrackIt`; its GitHub CLI token was refreshed with the `workflow` scope (`gh auth refresh --user Nobel-hub --scopes workflow`) to push `.github/workflows/*`.

**Settings → Environments:** `home-server-dev` and `home-server` (auto-created on first run; required reviewers on `main` not configured — admin rights needed).

**Variables:**
| Variable | Value |
|---|---|
| `NEXT_PUBLIC_API_URL` | `https://trackit.qveyra.com` (same-origin; baked into web bundle) |
| `GHCR_OWNER` | `aarogyaojha` (or your GHCR namespace) |
| `SERVER_APP_DIR` | `/srv/trackit` |

**Secrets:** `SERVER_HOST`, `SERVER_USER`, `SERVER_SSH_KEY`, `SERVER_PORT` (same values as menu-saas).

**Create `.github/workflows/deploy.yml`:**
```yaml
name: Deploy TrackIt to home server
on:
  push:
    branches: [main, dev]
  workflow_dispatch:
    inputs:
      api_tag:
        description: "Existing API tag to deploy (blank = build new)"
        required: false
      web_tag:
        description: "Existing WEB tag to deploy (blank = build new)"
        required: false
permissions:
  contents: read
concurrency:
  group: deploy-trackit-home-server
  cancel-in-progress: false
env:
  GHCR_OWNER: aarogyaojha
  NEXT_PUBLIC_API_URL: ${{ vars.NEXT_PUBLIC_API_URL }}
jobs:
  build-push:
    if: ${{ github.event_name != 'workflow_dispatch' || github.event.inputs.api_tag == '' || github.event.inputs.web_tag == '' }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    outputs:
      api_tag: ${{ steps.vars.outputs.api_tag }}
      web_tag: ${{ steps.vars.outputs.web_tag }}
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - name: Resolve tags
        id: vars
        run: |
          echo "api_tag=sha-${GITHUB_SHA::7}" >> "$GITHUB_OUTPUT"
          echo "web_tag=sha-${GITHUB_SHA::7}" >> "$GITHUB_OUTPUT"
      - name: Build and push API
        uses: docker/build-push-action@v6
        with:
          context: .
          file: ./Dockerfile.api
          push: true
          platforms: linux/amd64,linux/arm64   # remove amd64 if server is x86_64 only
          tags: |
            ghcr.io/${{ env.GHCR_OWNER }}/trackit-api:${{ steps.vars.outputs.api_tag }}
            ghcr.io/${{ env.GHCR_OWNER }}/trackit-api:${{ github.ref_name }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
      - name: Build and push web
        uses: docker/build-push-action@v6
        with:
          context: .
          file: ./Dockerfile.web
          push: true
          platforms: linux/amd64,linux/arm64
          build-args: |
            NEXT_PUBLIC_API_URL=${{ env.NEXT_PUBLIC_API_URL }}
          tags: |
            ghcr.io/${{ env.GHCR_OWNER }}/trackit-web:${{ steps.vars.outputs.web_tag }}
            ghcr.io/${{ env.GHCR_OWNER }}/trackit-web:${{ github.ref_name }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
  deploy:
    needs: build-push
    if: ${{ !cancelled() && (needs.build-push.result == 'success' || needs.build-push.result == 'skipped') }}
    runs-on: ubuntu-latest
    environment:
      name: ${{ github.ref_name == 'main' && 'home-server' || 'home-server-dev' }}
    steps:
      - uses: appleboy/scp-action@v0.1.7
        with:
          host: ${{ secrets.SERVER_HOST }}
          username: ${{ secrets.SERVER_USER }}
          key: ${{ secrets.SERVER_SSH_KEY }}
          port: ${{ secrets.SERVER_PORT || '22' }}
          source: deploy-trackit.sh
          target: ${{ vars.SERVER_APP_DIR || '/srv/trackit' }}
          strip_components: 1
          overwrite: true
      - uses: appleboy/ssh-action@v1
        env:
          API_TAG: ${{ github.event.inputs.api_tag || needs.build-push.outputs.api_tag }}
          WEB_TAG: ${{ github.event.inputs.web_tag || needs.build-push.outputs.web_tag }}
          GHCR_OWNER: ${{ env.GHCR_OWNER }}
          APP_DIR: ${{ vars.SERVER_APP_DIR || '/srv/trackit' }}
        with:
          host: ${{ secrets.SERVER_HOST }}
          username: ${{ secrets.SERVER_USER }}
          key: ${{ secrets.SERVER_SSH_KEY }}
          port: ${{ secrets.SERVER_PORT || '22' }}
          envs: API_TAG,WEB_TAG,GHCR_OWNER,APP_DIR
          script_stop: true
          script: |
            set -euo pipefail
            cd "$APP_DIR"
            umask 077
            printf 'GHCR_OWNER=%s\nAPI_TAG=%s\nWEB_TAG=%s\n' "$GHCR_OWNER" "$API_TAG" "$WEB_TAG" > deploy.env
            bash ./deploy-trackit.sh
```
> **Actual workflow (`dev` branch):** based on menu-saas learnings — `platforms: linux/amd64`, `actions/checkout@v4` in `deploy`, `tailscale/github-action@v4` (`tag:ci`, `ping: $SERVER_HOST`), and base64-over-SSH delivery of `scripts/deploy-trackit.sh` (instead of `appleboy/scp-action`, whose container failed on menu-saas). `deploy` runs when `build-push` succeeds **or is skipped**, so `workflow_dispatch` with manual `api_tag`/`web_tag` works. Secrets set: `SERVER_HOST=100.66.39.107`, `SERVER_USER=deploy`, `SERVER_PORT=22`, `SERVER_SSH_KEY`, `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET`; variables: `NEXT_PUBLIC_API_URL=https://trackit.qveyra.com`, `GHCR_OWNER=aarogyaojha`, `SERVER_APP_DIR=/srv/trackit`.

### 4.3 Server Compose file for TrackIt ✅
Create `/srv/trackit/docker-compose.yml`:
```yaml
services:
  mongo:
    image: mongo:7
    container_name: trackit-mongo
    command: ['--replSet', 'rs0', '--bind_ip_all']
    volumes:
      - mongo-data:/data/db
    restart: unless-stopped
    healthcheck:
      test: ['CMD-SHELL', 'mongosh --eval "db.runCommand({ ping: 1 })" --quiet']
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 10s
    # No published host port — only other containers on this Compose network reach Mongo.

  # IMPORTANT: the repo's docker-compose.yml registers the replica member as
  # "localhost:27017", which fails for containers connecting via "mongo:27017".
  # Here the member host matches the Compose service name.
  mongo-init:
    image: mongo:7
    container_name: trackit-mongo-init
    depends_on:
      mongo:
        condition: service_healthy
    restart: 'no'
    command: >
      mongosh --host mongo:27017 --eval '
        try {
          rs.status();
          console.log("Replica set already initialized");
        } catch (err) {
          rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "mongo:27017" }] });
          console.log("Replica set rs0 initialized");
        }
      '

  api:
    image: ghcr.io/${GHCR_OWNER:-aarogyaojha}/trackit-api:${API_TAG:-sha-local}
    container_name: trackit-api
    restart: unless-stopped
    env_file:
      - api.env
    environment:
      NODE_ENV: production
      PORT: 4000
    depends_on:
      mongo:
        condition: service_healthy
      mongo-init:
        condition: service_completed_successfully
    ports:
      - "127.0.0.1:4000:4000"
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

  web:
    image: ghcr.io/${GHCR_OWNER:-aarogyaojha}/trackit-web:${WEB_TAG:-sha-local}
    container_name: trackit-web
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 3000
      HOSTNAME: 0.0.0.0
    depends_on:
      - api
    ports:
      - "127.0.0.1:3001:3000"
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

```
> **Actual server Compose:** the `tools` build service was **not needed** — `nest build` compiles `src/scripts/seed-superadmin.ts` into `apps/api/dist/scripts/seed-superadmin.js` in the GHCR API image, so seeding runs directly with `docker run` on `trackit_default` (see §4.6). No repo checkout or `docker build` on the server.

### 4.4 TrackIt API secrets (`/srv/trackit/api.env`, chmod 600)
```dotenv
NODE_ENV=production
PORT=4000
MONGODB_URI=mongodb://mongo:27017/trackit?replicaSet=rs0
# Must equal the exact public web origin — used for BOTH CORS and QR URLs.
CORS_ORIGIN=https://trackit.qveyra.com

# Generate each with `openssl rand -base64 48` (min 32 chars in production, must differ)
JWT_ACCESS_SECRET=<random-48-chars>
JWT_REFRESH_SECRET=<different-random-48-chars>
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d

# Email: Resend (recommended for production) OR Gmail SMTP (dev/pilots only)
EMAIL_PROVIDER=resend
RESEND_API_KEY=re_...
EMAIL_FROM_ADDRESS=noreply@qveyra.com
EMAIL_FROM_NAME=TrackIt
# EMAIL_REPLY_TO=support@qveyra.com
```
If you use Gmail SMTP instead: set `EMAIL_PROVIDER=smtp`, `SMTP_USER`, `SMTP_PASS` (16-char App Password), and `EMAIL_FROM="TrackIt <your-gmail@gmail.com>"` — all three are **required** by `apps/api/src/config/env.validation.ts`. Gmail's 500/day limit makes it unsuitable for production.

> Do **not** set `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` permanently in `api.env`; pass them only for the one-time seed command and unset afterwards.

### 4.5 Deploy script (`scripts/deploy-trackit.sh` in repo → delivered to `/srv/trackit/deploy-trackit.sh` by CI) ✅
```bash
#!/usr/bin/env bash
# Pull GHCR images and replace running TrackIt containers.
set -euo pipefail
APP_DIR="${APP_DIR:-/srv/trackit}"
cd "$APP_DIR"

for f in api.env deploy.env docker-compose.yml; do
  [[ -f "$f" ]] || { echo "Missing $APP_DIR/$f" >&2; exit 1; }
done
set -a
# shellcheck disable=SC1091
source api.env
# shellcheck disable=SC1091
source deploy.env
set +a
: "${API_TAG:?API_TAG must be set in deploy.env}"
: "${WEB_TAG:?WEB_TAG must be set in deploy.env}"
: "${GHCR_OWNER:?GHCR_OWNER must be set in deploy.env}"

docker compose config --quiet
docker compose pull api web
docker compose up -d --no-deps api
docker compose up -d --no-deps web

check() {
  local url="$1"
  for _ in $(seq 1 30); do
    curl -fsS "$url" >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}
check http://127.0.0.1:4000/health || { docker compose logs --tail=100 api; exit 1; }
check http://127.0.0.1:3001/ || { docker compose logs --tail=100 web; exit 1; }
echo "Deployed trackit-api:${API_TAG} and trackit-web:${WEB_TAG} — health OK"
docker image prune -f >/dev/null
```
```bash
chmod +x /srv/trackit/deploy-trackit.sh
printf 'GHCR_OWNER=aarogyaojha\nAPI_TAG=sha-local\nWEB_TAG=sha-local\n' > /srv/trackit/deploy.env
chmod 600 /srv/trackit/deploy.env
```

### 4.6 One-time TrackIt bootstrap ✅
```bash
# 1. Start MongoDB + rs0 init (server)
sudo -u deploy docker compose -f /srv/trackit/docker-compose.yml up -d mongo mongo-init

# 2. Deploy API + web via CI (build 52114833313, sha-6fbb269)

# 3. Seed superadmin using the compiled script inside the GHCR API image
sudo -u deploy docker run --rm --network trackit_default \
  --env-file /srv/trackit/api.env \
  -e SUPERADMIN_EMAIL='admin@qveyra.com' \
  -e SUPERADMIN_PASSWORD='<strong-password>' \
  --entrypoint node \
  ghcr.io/aarogyaojha/trackit-api:sha-6fbb269 \
  apps/api/dist/scripts/seed-superadmin.js

# 4. Smoke check
curl -fsS https://trackit.qveyra.com/health
curl -fsS -I https://trackit.qveyra.com/
```
Optional demo data (only for a test environment, **never** on production):
`docker compose --profile tools run --rm tools seed:users --workspace=api`, `seed:tickets`, `seed:analytics` (the last requires `ANALYTICS_SEED_DB_ALLOWLIST` and `--confirm`).
No Prisma-style migrations exist: Mongoose schemas are code-defined, and `backfill:workflows --workspace=api` is the idempotent migration script when upgrading older data.

### 4.7 TrackIt deploy & rollback procedure
1. Push to `main` (or `dev`) → CI builds both images → GHCR → SSH → `deploy-trackit.sh` → health checks.
2. Verify through the public domain: login, create a ticket, check the QR link on a phone over mobile data, check `/api/v1/platform-settings/public` and `/health`.
3. **Rollback:** Actions → *Deploy TrackIt to home server* → Run workflow → enter previous `api_tag` / `web_tag`, or on the server:
   ```bash
   cd /srv/trackit
   printf 'GHCR_OWNER=aarogyaojha\nAPI_TAG=sha-<old>\nWEB_TAG=sha-<old>\n' > deploy.env
   ./deploy-trackit.sh
   ```

---

## 5. Cutover from Vercel (do this last)

For **both** apps, in order:
1. Deploy on Aman's server and verify locally (`curl -H 'Host: menu.qveyra.com' http://127.0.0.1:18080/...`), then verify through the tunnel/domain from a phone on mobile data.
2. **Data:**
   - `menu-saas`: Postgres was migrated from Supabase to `menu-saas-postgres` on the home server (2026-12-31); Vercel is no longer connected to production data.
   - `TrackIt`: ✅ **Fresh DB approved by the TrackIt owner** — no migration from Aarogya's Vercel (`aarogyaojhas-projects/track-it-web`) needed. (Reference if ever needed: `mongodump --uri="<source-uri>" --out=/tmp/trackit-dump` + `mongorestore --uri="mongodb://mongo:27017/trackit?replicaSet=rs0" /tmp/trackit-dump/trackit`.)
3. **DNS cutover:** point `menu.qveyra.com` and `trackit.qveyra.com` to the tunnel/public IP. Keep Vercel running for a short soak period; you can set Vercel's domain to redirect to the new domain so old links/QRs don't die.
4. ✅ **Vercel cron disabled** (`aman-mahatos-projects/menu-saas`, `2026-12-27T14:05Z`, persists across deploys/rollbacks); auto-deploys still enabled (optional to disconnect). No custom domains on Vercel, so no DNS/redirect cleanup needed.
5. **Update external integrations:** Google OAuth callback URL (`https://menu.qveyra.com/api/reviews/google/callback`), email `EMAIL_FROM`/`EMAIL_REPLY_TO` domain, `VAPID_SUBJECT`, and any `NEXT_PUBLIC_GOOGLE_REVIEW_URL`.
6. **Regenerate QR codes** created before cutover if they contain Vercel URLs (table QRs in menu-saas; counter/ticket QRs in TrackIt).

---

## 6. Backups, security, and operations

- **Daily Postgres backup (menu-saas) — ⬜ TOMORROW'S TASK (2027-01-01):** local Postgres is now production, so Supabase no longer handles backups. Add `/srv/menu-saas/backup-postgres.sh` (`750 deploy:deploy`) using `docker exec menu-saas-postgres pg_dump -U postgres -Fc menu_saas`, 14-day retention, cron in `deploy`'s crontab, verify restore into a disposable DB, and copy encrypted dumps off-server. `scripts/backup-db.mjs` and `scripts/restore-db.mjs` in the repo already implement the same custom-format pattern.
- **Daily Mongo backup (TrackIt) ✅** — `/srv/trackit/backup-mongo.sh` (owned `deploy:deploy`, mode `750`, starts with `cd /srv/trackit`) runs `mongodump` inside `trackit-mongo`, `docker cp`s it to `/srv/trackit/backups`, tars it, and deletes archives older than 14 days. Tested OK (2.0K `.tar.gz`). Scheduled in **`deploy`'s crontab** at `30 18 * * *` (`CRON_TZ=UTC`).
  > Both cron jobs (daily reset at `15 19 * * *` and Mongo backup at `30 18 * * *`, `CRON_TZ=UTC`) live in **`deploy`'s crontab** — the earlier daily-reset entry in `amanserver`'s crontab was removed because the script is `750 deploy:deploy` and would have failed as `amanserver`.
  > TODO: copy backups off-server (e.g. encrypted to cloud storage) and periodically test `mongorestore` into a disposable DB.
- **Back up before every migration/recovery**, and keep at least 14 daily copies.
- **Secrets hygiene:** all `*.env` files `chmod 600`, no secrets in git, rotate the GHCR read-only PAT and SSH keys periodically.
- **Network:** UFW default deny incoming; only SSH (and 80/443 for Option B); never expose `3000`, `3001`, `4000`, `27017`, `5432`, `6379`.
- **Disk/log hygiene:** `docker image prune -f` runs in both deploy scripts; watch `df -h` and `docker system df` monthly (old laptop disks fill up fast with images and Mongo journal).
- **Health endpoints:** `menu-saas` → `GET /api/health` (200 `db: up`, 503 on DB failure); `TrackIt` → `GET /health` (unversioned, Mongoose ping). Both are polled by their deploy scripts.

---

## 7. Gotchas / troubleshooting checklist

| Symptom | Likely cause | Fix |
|---|---|---|
| `tailscale status` shows `amanserver-1` offline | Server powered off / Tailscale down | Start server, `sudo systemctl restart tailscaled`, re-check status |
| GHCR pull `401 unauthorized` on server for TrackIt images | PAT lacks `read:packages` for `aarogyaojha` namespace | Use a token with access to both namespaces, or make packages public; re-run `docker login ghcr.io` |
| `next/font` or client fetches fail on TrackIt | `NEXT_PUBLIC_API_URL` baked at build time | Set it to `https://trackit.qveyra.com` as a GitHub **variable**, then rebuild (never a mutable runtime env) |
| TrackIt refresh cookie not sent / 401 loops | Cross-origin cookie blocked | Keep `/api/v1` proxied on the same host via nginx, set `CORS_ORIGIN=https://trackit.qveyra.com` (no trailing slash) |
| TrackIt `registerOrganization` transaction error | Mongo replica set misconfigured | Check `rs.status()`; replica member host must be `mongo:27017` and `MONGODB_URI` must include `?replicaSet=rs0` |
| `bcrypt` / Prisma native engine errors in container | Architecture mismatch (ARM64 server vs amd64 image) | Run `uname -m`; build multi-arch (`linux/amd64,linux/arm64`), add `binaryTargets` to `prisma/schema.prisma` if needed |
| TrackIt `Dockerfile.web` fails `test -f .../apps/web/server.js` | `outputFileTracingRoot` not set | Set it to repo root in `apps/web/next.config.ts` and inspect `apps/web/.next/standalone` after a build |
| menu-saas QR links point to Vercel | `NEXT_PUBLIC_APP_URL` still old | Set repo variable to `https://menu.qveyra.com`, rebuild, regenerate stored QR codes |
| menu-saas rate-limit sees proxy IP for everyone | `TRUST_PROXY` missing | Set `TRUST_PROXY=true` in `/srv/menu-saas/.env` and ensure nginx sets `X-Forwarded-For` |
| `prisma migrate deploy` fails | Schema drift in target DB | Stop; take backup; reconcile explicitly. **Never** use `db push` or `migrate resolve` to bypass |
| `apps/api/package.json` `"deploy": "nest deploy"` | Unused legacy script | Ignore; deploys go through GHCR + Compose |
| Stale TrackIt docs (`ARCHITECTURE.md` says 0 frontend tests, no team invites) | Docs lag code | Trust the code; update docs separately |

---

## 8. Execution order (quick checklist) — updated 2026-12-26

1. [x] Bring `amanserver-1` online; set up `deploy` user, SSH key access, and Tailscale CI access (`100.66.39.107`, `tag:ci`).
2. [x] Buy `qveyra.com`; Cloudflare Tunnel `aman-server` (`d84022d2-…`), CNAMEs `menu`/`trackit`, SSL **Flexible**.
3. [x] Ubuntu prep: Docker + Compose, nginx on `18080`, UFW, GHCR login as `deploy`. (Swap file unverified.)
4. [x] menu-saas CI/CD: GitHub vars/secrets + environments, `/srv/menu-saas/.env` & `deploy.env`, Compose + deploy script, fixed lint/Tailscale/GHCR/Prisma issues, **live at `https://menu.qveyra.com/api/health` → 200 `db: up`**.
5. [x] **menu-saas daily-reset cron** (`/srv/menu-saas/run-daily-reset.sh` + `CRON_TZ=UTC`, `15 19 * * *`) — §3.5; tested OK.
6. [x] **TrackIt repo** (branch `dev`, `6fbb269`): `Dockerfile.api`, `Dockerfile.web`, `.dockerignore`, `output: 'standalone'`, `ci.yml`, `deploy.yml`, `scripts/deploy-trackit.sh`; GH vars/secrets + Tailscale CI configured.
7. [x] **TrackIt server**: `/srv/trackit/docker-compose.yml`, `api.env`, `deploy.env`; Mongo `rs0`, superadmin seeded; `https://trackit.qveyra.com/health` → 200, `/` → 200.
8. [x] **Vercel cutover + mobile-data check**: both domains passed on mobile data; `menu-saas` Vercel cron disabled (`disabledAt` set), no Vercel custom domains; TrackIt's Vercel data not needed (fresh DB approved by owner).
9. [x] **Cron + backups**: menu-saas daily reset (`15 19 UTC`) and TrackIt Mongo dump (`30 18 UTC`, 14-day retention), both in `deploy`'s crontab.
10. [x] **TrackIt `dev` → `main`**: PR #1 merged; production deploy from `main` active.
11. [x] **TrackIt data decision**: TrackIt owner approved a fresh Mongo DB — no migration from his Vercel deployment.
12. [x] **menu-saas Postgres → home server (2026-12-31)**: local `postgres:17-alpine` (`menu-saas-postgres`), full Supabase `public` data restored with exact row-count match, app + Prisma migrations + login verified, Supabase preserved for rollback (§3.4).
13. [ ] **Next (tomorrow, 2027-01-02) — local Postgres backups on server**: `/srv/menu-saas/backup-postgres.sh` (`pg_dump -Fc`, 14-day retention, `deploy` crontab) + verified restore. Details in §9.
14. [ ] **Monday 2027-01-04 — off-site backups to Cloudflare R2** (after ecom card renewal): create bucket `qveyra-backups`, 7-day lifecycle rule, scoped API token, `rclone`/`restic` cron from `amanserver` for menu-saas Postgres + TrackIt/Chowk Mongo, encrypted, with usage/billing alerts. Expected $0 (free tier 10GB/1M A/10M B/$0 egress). Details in §9.
14. [ ] **Future changes / optional (kept in plan)**: real `RESEND_API_KEY`, off-server backup copy for Mongo too, required reviewers on `home-server`, disconnect Vercel auto-deploys.
    - QR check: menu-saas QR URLs are **generated in the browser** from `window.location.origin` + `qrToken` (`src/app/admin/tables/TablesClient.tsx`, `src/components/admin/TablesClient.tsx`), **not stored in Postgres**. So there's nothing to regenerate in the DB; only already-printed/downloaded QR posters from the Vercel era would still point to the old domain — re-download them from `https://menu.qveyra.com/admin/tables` (same `qrToken`s). TrackIt has no pre-existing data on the new Mongo.

---

## 9. Next task — backups for local menu-saas Postgres (+ off-site copy)

Now that `menu_saas` lives on `amanserver` alongside `trackit` and `chowk` Mongo, **all three databases are on one home server**, so backups must be owned by us (Supabase no longer provides them).

- [ ] Create `/srv/menu-saas/backup-postgres.sh` (`750 deploy:deploy`, `cd /srv/menu-saas`): `docker exec menu-saas-postgres pg_dump -U postgres -Fc menu_saas` → `/srv/menu-saas/backups/menu-saas-<stamp>.dump`, delete archives older than 14 days. `scripts/backup-db.mjs` already implements this pattern.
- [ ] Schedule in **`deploy`'s crontab** (`CRON_TZ=UTC`, e.g. `20 18 * * *`), alongside existing TrackIt (`30 18`) and Chowk (`45 18`) Mongo dumps.
- [ ] Run once manually and test `pg_restore` into a disposable DB to prove the backup is valid.
- [ ] **Off-site copy (Monday 2027-01-04) — Cloudflare R2** (S3-compatible, no AWS account; same Cloudflare account as `qveyra.com`). **Blocker:** ecom card expired, needs renewal at bank before activating R2 (payment method may be required to enable R2, but expected cost is $0 at our size).
  - Plan: bucket `qveyra-backups` (private), R2 API token scoped to that bucket only, lifecycle rule expire objects after **7 days** (or 14), weekly cron on `amanserver` uploads **encrypted** dumps via `rclone`/`restic` (never from Mac).
  - Pricing (Standard, monthly, ongoing): **10 GB storage free**, **1M Class A (write/list) ops free**, **10M Class B (read) ops free**, **$0 egress**; pay only overage. Our dumps are ~KB–MB (menu-saas DB ~14 MB total) so expected **$0/month**.
  - Safeguards: 7-day lifecycle + local 14-day retention, small weekly schedule, Cloudflare billing/usage notifications, and a free success/fail alert (healthchecks.io or Telegram webhook). Do not store R2 secrets in git.
  - Also copy existing TrackIt/Chowk Mongo dumps off-server to the same bucket (separate prefixes).
- [ ] Keep Supabase (`/srv/menu-saas/.env.supabase.rollback`) until local + off-site backups and a restore test are verified.

**All production app deployment steps are done; next priorities are item 13 (local Postgres backup) then item 14 (R2 off-site backup, Monday after card renewal).**
