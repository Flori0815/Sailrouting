#!/usr/bin/env bash
# Plotter der Obrigado auf einem Raspberry Pi einrichten (Raspberry Pi OS, 64 Bit, mit Desktop):
#   curl -fsSL https://flori0815.github.io/Sailrouting/install.sh | sudo bash
# Noch einmal ausführen schadet nicht. Daten liegen in /var/lib/obrigado, Programme in /opt/obrigado.
set -euo pipefail

RELEASES=https://github.com/Flori0815/Sailrouting/releases/latest/download
ROOT=/opt/obrigado
DATA=/var/lib/obrigado

main() {
  [ "$(id -u)" = 0 ] || { echo "Bitte mit sudo starten."; exit 1; }
  [ "$(uname -m)" = aarch64 ] || { echo "Das braucht ein 64-Bit-System auf einem Pi 4 oder 5."; exit 1; }

  echo "Pakete …"
  apt-get update -qq
  apt-get install -y -qq git openssh-client avahi-daemon curl ca-certificates jq >/dev/null

  id obrigado >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin obrigado
  install -d -o obrigado -g obrigado -m 750 "$DATA"
  install -d "$ROOT/versions"

  echo "Programm …"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$RELEASES/version.json" -o "$tmp/version.json"
  version=$(jq -re .version "$tmp/version.json")
  file=$(jq -re .file "$tmp/version.json")
  case "$version$file" in *[!0-9A-Za-z._-]*) echo "Ungültige Angaben zur Fassung."; exit 1 ;; esac
  if [ ! -d "$ROOT/versions/$version" ]; then
    curl -fSL --progress-bar "$RELEASES/$file" -o "$tmp/$file"
    echo "$(jq -re .sha256 "$tmp/version.json")  $tmp/$file" | sha256sum -c --quiet
    mkdir "$tmp/neu"
    tar -xzf "$tmp/$file" -C "$tmp/neu" --no-same-owner
    echo "$version" > "$tmp/neu/VERSION"
    chmod -R u=rwX,go=rX "$tmp/neu"
    mv "$tmp/neu" "$ROOT/versions/$version"
  fi
  ln -sfn "versions/$version" "$ROOT/current"

  echo "Dienste …"
  cat > /etc/systemd/system/obrigado.service <<'UNIT'
[Unit]
Description=Plotter Obrigado
After=network.target

[Service]
User=obrigado
Environment=HOME=/var/lib/obrigado
ExecStart=/opt/obrigado/current/bord serve --data /var/lib/obrigado --web /opt/obrigado/current/web --port 80
Restart=always
RestartSec=2
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/obrigado

[Install]
WantedBy=multi-user.target
UNIT
  cat > /etc/systemd/system/obrigado-update.service <<'UNIT'
[Unit]
Description=Neue Fassung des Plotters holen
After=network-online.target obrigado.service

[Service]
Type=oneshot
ExecStart=/opt/obrigado/current/bord update --root /opt/obrigado --port 80
UNIT
  cat > /etc/systemd/system/obrigado-update.timer <<'UNIT'
[Unit]
Description=Neue Fassung des Plotters suchen

[Timer]
OnBootSec=3min
OnUnitInactiveSec=30min

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now -q obrigado.service obrigado-update.timer
  systemctl restart obrigado.service
  # Knopf „Nach Updates suchen“ in der Oberfläche
  "$ROOT/current/bord" knopf --root "$ROOT"

  kiosk
  echo
  echo "Fertig. Im Bordnetz: http://$(hostname).local/"
  echo "Unter „Mehr“ das NMEA-Gateway eintragen. Nach einem Neustart zeigt der Bildschirm am Pi den Plotter."
}

# Der Bildschirm am Pi startet direkt in den Plotter
kiosk() {
  user=${SUDO_USER:-}
  if [ -z "$user" ] || [ "$user" = root ] || ! command -v labwc >/dev/null 2>&1; then
    echo "Kein Desktop gefunden: Der Plotter läuft als Server ohne eigenen Bildschirm."
    return
  fi
  browser=$(command -v chromium || command -v chromium-browser || true)
  if [ -z "$browser" ]; then
    apt-get install -y -qq chromium >/dev/null
    browser=$(command -v chromium)
  fi
  home=$(getent passwd "$user" | cut -d: -f6)
  cat > /usr/local/bin/obrigado-anzeige <<SCRIPT
#!/bin/sh
until curl -fs -o /dev/null http://127.0.0.1/api/system; do sleep 1; done
# Datum und Uhrzeit in den Feldern auf Deutsch, auch wenn das System englisch läuft
exec env LANGUAGE=de $browser --kiosk --lang=de --noerrdialogs --disable-infobars --disable-session-crashed-bubble --disable-pinch \\
  --overscroll-history-navigation=0 --autoplay-policy=no-user-gesture-required --password-store=basic \\
  --ozone-platform=wayland http://127.0.0.1/
SCRIPT
  chmod 755 /usr/local/bin/obrigado-anzeige
  install -d -o "$user" -g "$user" "$home/.config" "$home/.config/autostart"
  cat > "$home/.config/autostart/obrigado.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Plotter Obrigado
Exec=/usr/local/bin/obrigado-anzeige
DESKTOP
  chown "$user:$user" "$home/.config/autostart/obrigado.desktop"
  # Als Maus gemeldet, ließe sich mit dem Finger weder wischen noch zoomen
  if [ -f "$home/.config/labwc/rc.xml" ]; then
    sed -i 's/mouseEmulation="yes"/mouseEmulation="no"/g' "$home/.config/labwc/rc.xml"
  fi
  # Bildschirm nicht abschalten
  if command -v raspi-config >/dev/null 2>&1; then raspi-config nonint do_blanking 1 || true; fi
}

main
