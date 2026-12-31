#!/usr/bin/env bash
# Puts Mayo on an empty Ubuntu LTS server: a "mayo" user, Node 26 (SHA-256 checked), build, a systemd service and Caddy
# for HTTPS. Run as root:  sudo bash setup.sh [domain]   (no domain = plain http address, for a first look)
# Running it again updates the code and keeps the site folder, the keys and the data.
# Environment overrides: MAYO_REPO, MAYO_REF, MAYO_NODE_MAJOR, MAYO_DOMAIN.
set -euo pipefail

REPO="${MAYO_REPO:-https://github.com/yogesh-joshi-0333/mayocms.git}"
REF="${MAYO_REF:-main}"
NODE_MAJOR="${MAYO_NODE_MAJOR:-26}"
APP=/opt/mayo/app          # the code (replaced on update)
SITE=/var/lib/mayo         # site folder: database, uploads, themes, plugins, .env (never replaced)
ENVFILE="$SITE/.env"
PORT=4444

[ "$(id -u)" = 0 ] || { echo "Run as root: sudo bash $0 [domain]" >&2; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] || { echo "This script is for Ubuntu LTS." >&2; exit 1; }

DOMAIN="${1:-${MAYO_DOMAIN:-}}"
# A second run without a domain keeps the one already in .env, instead of dropping Caddy back to plain http
# while SITE_URL still says https.
if [ -z "$DOMAIN" ] && [ -f "$ENVFILE" ]; then
  DOMAIN=$(grep '^SITE_URL=https://' "$ENVFILE" | head -1 | sed 's#^SITE_URL=https://##; s#[:/].*$##' || true)
fi
if [ -z "$DOMAIN" ] && [ -t 0 ] && [ ! -f "$ENVFILE" ]; then
  read -r -p "Domain for this site (empty = plain address for a first look): " DOMAIN || true
fi
# Each label: letters/digits, hyphens only inside. Rejects "..", "-x.com", "x-.com" and friends,
# which would otherwise end up in the Caddyfile and SITE_URL as written.
if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]]; then
  echo "That domain looks wrong: $DOMAIN" >&2; exit 1
fi
case "$NODE_MAJOR" in 24|26) ;; *) echo "MAYO_NODE_MAJOR must be 24 or 26 (the supported Node lines)." >&2; exit 1 ;; esac

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates git xz-utils build-essential python3 debian-keyring debian-archive-keyring apt-transport-https gpg >/dev/null

# The build needs about 1.5 GB: add swap below 2 GB of memory.
mem_kb=$(awk '/MemTotal/{print $2}' /proc/meminfo)
if [ "$mem_kb" -lt 2000000 ] && ! swapon --show=NAME --noheadings | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Node from nodejs.org, checked against its published SHA-256 list.
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;; esac
base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
file=$(grep -oE "node-v[0-9.]+-linux-${arch}\.tar\.xz" "$tmp/SHASUMS256.txt" | head -1)
[ -n "$file" ] || { echo "Node ${NODE_MAJOR} not found at nodejs.org" >&2; exit 1; }
dir="/opt/node/${file%.tar.xz}"
if [ ! -x "$dir/bin/node" ]; then
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c - >/dev/null) || { echo "Node download failed its SHA-256 check." >&2; exit 1; }
  mkdir -p /opt/node && tar -xJf "$tmp/$file" -C /opt/node
fi
ln -sfn "$dir" /opt/node/current

id mayo >/dev/null 2>&1 || useradd --system --home-dir /opt/mayo --shell /usr/sbin/nologin mayo
mkdir -p /opt/mayo "$SITE"
chown mayo:mayo /opt/mayo "$SITE"; chmod 750 "$SITE"

# Code: clone, or update an existing copy.
as_mayo() { runuser -u mayo -- env PATH="/opt/node/current/bin:$PATH" HOME=/opt/mayo "$@"; }
if [ -d "$APP/.git" ]; then
  as_mayo git -C "$APP" fetch -q origin "$REF"; as_mayo git -C "$APP" checkout -q FETCH_HEAD
else
  as_mayo git clone -q "$REPO" "$APP"; as_mayo git -C "$APP" checkout -q "$REF"
fi
(cd "$APP" && as_mayo npm ci --no-audit --no-fund --loglevel=error && as_mayo env NODE_OPTIONS=--max-old-space-size=1536 npm run build >/dev/null)

# Settings: made once, never replaced. The secret key and setup code are not printed.
first_run=0
if [ ! -f "$ENVFILE" ]; then
  first_run=1
  umask 077
  {
    echo "NODE_ENV=production"
    echo "HOST=127.0.0.1"
    echo "PORT=$PORT"
    echo "MAYO_SITE_DIR=$SITE"
    echo "TRUST_PROXY=1"
    echo "MAYO_SECRET_KEY=$(head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | head -c 48)"
    echo "MAYO_SETUP_TOKEN=$(head -c 24 /dev/urandom | base64 | tr -d '/+=\n' | head -c 24)"
  } > "$ENVFILE"
  chown mayo:mayo "$ENVFILE"; chmod 600 "$ENVFILE"
fi
# The address may change on a later run (a domain added): keep SITE_URL in step with the choice.
if [ -n "$DOMAIN" ]; then
  sed -i '/^SITE_URL=/d' "$ENVFILE"; echo "SITE_URL=https://$DOMAIN" >> "$ENVFILE"
  # sed -i as root leaves the file owned by root; at mode 600 the mayo user could not read its own keys.
  chown mayo:mayo "$ENVFILE"; chmod 600 "$ENVFILE"
fi

cat > /etc/systemd/system/mayo.service <<UNIT
[Unit]
Description=Mayo CMS
After=network-online.target
Wants=network-online.target

[Service]
User=mayo
WorkingDirectory=$APP
EnvironmentFile=$ENVFILE
Environment=PATH=/opt/node/current/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/opt/node/current/bin/npm start
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
UMask=0077
ReadWritePaths=$SITE $APP

[Install]
WantedBy=multi-user.target
UNIT

# Caddy (from its own signed apt source) does HTTPS.
if ! command -v caddy >/dev/null; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi
if [ -n "$DOMAIN" ]; then site="$DOMAIN"; else site=":80"; fi
cat > /etc/caddy/Caddyfile <<CADDY
$site {
  encode zstd gzip
  header -Server
  request_body {
    max_size 50MB
  }
  reverse_proxy 127.0.0.1:$PORT
}
CADDY

# Optional firewall (MAYO_SETUP_FIREWALL=1): SSH stays open first, then the web ports. Off by
# default, because a host that already manages its firewall should not have it changed under it.
if [ "${MAYO_SETUP_FIREWALL:-}" = 1 ] && command -v ufw >/dev/null; then
  ufw allow OpenSSH >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
fi

systemctl daemon-reload
systemctl enable --now mayo >/dev/null 2>&1
systemctl restart mayo
systemctl reload-or-restart caddy

# Wait until Mayo answers.
for _ in $(seq 1 60); do
  curl -fs "http://127.0.0.1:$PORT/api/v1/setup/health" >/dev/null 2>&1 && ok=1 && break
  sleep 2
done
[ "${ok:-0}" = 1 ] || { echo "Mayo did not start. See: journalctl -u mayo -n 50" >&2; exit 1; }

if [ -n "$DOMAIN" ]; then url="https://$DOMAIN"; else url="http://$(curl -fs4 https://api.ipify.org || hostname -I | awk '{print $1}')"; fi
echo
echo "Mayo is running."
echo "Setup link: $url/setup"
if [ "$first_run" = 1 ]; then
  echo "Setup code (shown once, also in $ENVFILE): $(grep '^MAYO_SETUP_TOKEN=' "$ENVFILE" | cut -d= -f2)"
  echo "Copy $ENVFILE somewhere safe: saved passwords cannot be read without MAYO_SECRET_KEY."
fi
