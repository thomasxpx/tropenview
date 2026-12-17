#!/usr/bin/env bash
# Installs (or updates) the systemd user unit of the gate and starts it. No sudo.
#   bash server/gate/install.sh
# The unit survives logouts and reboots because lingering is on for this user (`loginctl show-user $USER -p Linger`).
# It opens nothing to the internet by itself: the tunnel that points at 127.0.0.1:3020 does.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir" "${XDG_CONFIG_HOME:-$HOME/.config}/openview"
install -m 0644 "$here/openview-gate.service" "$unit_dir/openview-gate.service"
systemctl --user daemon-reload
systemctl --user enable openview-gate.service
systemctl --user restart openview-gate.service
sleep 2
systemctl --user --no-pager --lines=6 status openview-gate.service || true
echo
echo "linger: $(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo unknown)"
echo "without a cookie: HTTP $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://127.0.0.1:3020/) (404 is right)"
