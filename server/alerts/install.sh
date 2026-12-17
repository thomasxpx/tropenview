#!/usr/bin/env bash
# Installs (or updates) the systemd user unit of the alerts service and starts it. No sudo.
#   bash server/alerts/install.sh
# The unit survives logouts and reboots because lingering is on for this user (`loginctl show-user $USER -p Linger`).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
install -m 0644 "$here/openview-alerts.service" "$unit_dir/openview-alerts.service"
systemctl --user daemon-reload
systemctl --user enable openview-alerts.service
systemctl --user restart openview-alerts.service
sleep 2
systemctl --user --no-pager --lines=8 status openview-alerts.service || true
echo
echo "linger: $(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo unknown)"
echo "health: $(curl -s --max-time 5 http://127.0.0.1:3010/api/health | head -c 300)"
