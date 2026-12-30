#!/usr/bin/env bash
# Server performance fixes — amanserver (2026-12-29)
# Safe: does NOT touch app containers, app files, databases, or backups.
# Removes only old rotated system logs. Requires sudo. Reboot required at the end.
set -euo pipefail

TS=$(date +%Y%m%d-%H%M%S)
BK=/root/perf-fix-backup-$TS
sudo mkdir -p "$BK"
echo "Config backups -> $BK"

# 1. HIGHEST PRIORITY: stop r8169 / RTL810xE PCIe AER RxErr storm (~54 kernel errors/sec)
if ! grep -q 'pcie_aspm=off' /etc/default/grub; then
  sudo cp /etc/default/grub "$BK/grub"
  sudo sed -i 's/GRUB_CMDLINE_LINUX_DEFAULT="/GRUB_CMDLINE_LINUX_DEFAULT="pcie_aspm=off /' /etc/default/grub
  sudo update-grub
fi

# 2. Cap systemd journal (was 4.0 GB, rotating 64 MB roughly hourly)
sudo mkdir -p /etc/systemd/journald.conf.d
sudo tee /etc/systemd/journald.conf.d/99-perf.conf >/dev/null <<'EOF'
[Journal]
SystemMaxUse=200M
SystemMaxFileSize=32M
MaxRetentionSec=7day
Compress=yes
EOF

# 3. Safety net in rsyslog: drop any remaining AER/RxErr spam before it hits disk
sudo tee /etc/rsyslog.d/10-suppress-aer.conf >/dev/null <<'EOF'
# r8169 RTL810xE PCIe AER correctable-error storm (safety net)
:msg, contains, "r8169 0000:01:00.0" ~
:msg, contains, "AER: Multiple Correctable error" ~
EOF

# 4. Docker JSON log rotation (applies on reboot; no container restart needed now)
sudo cp /etc/docker/daemon.json "$BK/daemon.json" 2>/dev/null || true
sudo python3 - <<'EOF'
import json, os
p = '/etc/docker/daemon.json'
d = {}
if os.path.exists(p):
    try:
        d = json.load(open(p))
    except Exception:
        d = {}
d['log-driver'] = 'json-file'
d['log-opts'] = {'max-size': '10m', 'max-file': '3'}
with open(p, 'w') as f:
    json.dump(d, f, indent=2)
EOF

# 5. Lower swappiness (keep both swap areas; do not remove swap yet)
sudo tee /etc/sysctl.d/99-perf.conf >/dev/null <<'EOF'
vm.swappiness=10
EOF

# 6. CPU governor -> performance (persistent; minor gain during spikes)
if grep -qw performance /sys/devices/system/cpu/cpu0/cpufreq/scaling_available_governors 2>/dev/null; then
  sudo tee /etc/systemd/system/cpu-performance.service >/dev/null <<'EOF'
[Unit]
Description=Set CPU scaling governor to performance
After=systemd-modules-load.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'for f in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do [ -w "$f" ] && echo performance > "$f"; done'

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl enable cpu-performance.service
fi

# 7. Mosh for instant local-echo typing over Tailscale (SSH stays untouched)
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y mosh

# 8. Delete ONLY old rotated system logs (~9 GB); never app data or active logs
sudo journalctl --vacuum-size=200M
sudo find /var/log -maxdepth 1 -type f \( -name 'syslog.[0-9]*' -o -name 'kern.log.[0-9]*' -o -name 'dmesg.[0-9]*' \) -delete

echo "=== PRE-REBOOT CHECK ==="
grep pcie_aspm /etc/default/grub
cat /etc/docker/daemon.json
du -sh /var/log
echo "Now run: sudo reboot"
