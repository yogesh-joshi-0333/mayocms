#!/bin/sh
# Mayo installer for macOS and Linux:
#   curl -fsSL https://mayo.devyogesh.com/install.sh | sh
# It installs into ~/mayo, needs no root and changes nothing outside that folder.
# If neither Node.js 24 nor 26 is installed, the official build is downloaded into the folder and checksum-verified.
# Settings (environment variables): MAYO_DIR, MAYO_REF (branch or tag), PORT, MAYO_NO_START=1.
# Everything runs from main(), so a half-downloaded script does nothing.
set -eu

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nMayo install failed: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

download() {
  if have curl; then curl -fsSL --proto '=https' "$1" -o "$2"
  elif have wget; then
    # BusyBox wget has no --https-only; every address used here is https anyway.
    if wget --help 2>&1 | grep -q https-only; then wget -q --https-only -O "$2" "$1"; else wget -q -O "$2" "$1"; fi
  else die "install curl or wget first."
  fi
}

have_git() {
  [ -z "${MAYO_NO_GIT:-}" ] || return 1
  # On a Mac without the developer tools, "git" only opens an install window.
  if [ "$(uname -s)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then return 1; fi
  have git
}

node_ok() {
  have node && have npm && node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit((a === 24 && b >= 11) || (a === 26 && b >= 13) ? 0 : 1)'
}

is_mayo() { [ -f "$1/packages/core/package.json" ] && grep -q '"name": *"mayocms"' "$1/packages/core/package.json"; }

update_code() {
  if [ ! -d "$DIR/.git" ]; then
    say "This copy was installed without Git, so it is NOT being updated. See the install guide."
  elif ! have_git; then
    say "Git is not available, so Mayo in $DIR is NOT being updated."
  elif [ -n "$REF" ]; then
    say "Switching Mayo in $DIR to $REF"
    git -C "$DIR" fetch --quiet --depth 1 origin "$REF" || die "could not download $REF."
    git -C "$DIR" checkout --quiet FETCH_HEAD || die "could not switch to $REF. Do you have local changes in $DIR?"
  elif git -C "$DIR" symbolic-ref -q HEAD >/dev/null; then
    say "Updating Mayo in $DIR"
    git -C "$DIR" pull --ff-only --quiet || die "could not update $DIR. Do you have local changes there?"
  else
    say "Mayo in $DIR is pinned to one version. Set MAYO_REF to change it."
  fi
}

# Downloads into a staging folder and renames it, so an interrupted run never leaves half an install.
fetch_code() {
  if is_mayo "$DIR"; then
    update_code
    return
  fi
  if [ -e "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    die "$DIR exists and is not a Mayo folder. Set MAYO_DIR to another folder."
  fi
  say "Downloading Mayo to $DIR"
  staging="$DIR.mayo-partial"
  rm -rf "$staging"
  if have_git; then
    git clone --quiet --depth 1 ${REF:+--branch "$REF"} "$REPO" "$staging" || die "git could not download Mayo."
  else
    download "${REPO%.git}/archive/${REF:-main}.tar.gz" "$TMP/mayo.tar.gz"
    mkdir -p "$staging"
    tar -xzf "$TMP/mayo.tar.gz" -C "$staging" --strip-components=1
  fi
  if [ -d "$DIR" ]; then rmdir "$DIR"; fi
  mv "$staging" "$DIR"
}

private_node() {
  if [ -x "$DIR/.node/bin/node" ]; then
    PATH="$DIR/.node/bin:$PATH"
    if node_ok; then return; fi
  fi
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) die "this script is for macOS and Linux. On Windows use: irm https://mayo.devyogesh.com/install.ps1 | iex" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) die "no Node.js download for $(uname -m). Install Node.js 26 yourself, then run this again." ;;
  esac
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    die "on musl systems (such as Alpine) install Node.js 26 yourself, then run this again."
  fi
  say "Downloading Node.js 26 (only for Mayo, in $DIR/.node)"
  download "$NODE_DIST/SHASUMS256.txt" "$TMP/sums"
  line=$(grep -E " node-v26\.[0-9]+\.[0-9]+-$os-$arch\.tar\.gz\$" "$TMP/sums") || die "no Node.js 26 build found for $os $arch."
  expected=${line%% *}
  file=${line##* }
  download "$NODE_DIST/$file" "$TMP/$file"
  if have sha256sum; then actual=$(sha256sum "$TMP/$file")
  elif have shasum; then actual=$(shasum -a 256 "$TMP/$file")
  else die "no sha256sum or shasum to verify the download."
  fi
  [ "${actual%% *}" = "$expected" ] || die "the Node.js download does not match its checksum."
  rm -rf "$DIR/.node"
  mkdir -p "$DIR/.node"
  tar -xzf "$TMP/$file" -C "$DIR/.node" --strip-components=1
  PATH="$DIR/.node/bin:$PATH"
  node_ok || die "the downloaded Node.js does not run on this system."
}

write_launcher() {
  cat >"$DIR/start.sh" <<'EOF'
#!/bin/sh
# Starts Mayo. Another port: PORT=5000 ./start.sh
cd "$(dirname "$0")" || exit 1
[ -x .node/bin/node ] && PATH="$PWD/.node/bin:$PATH"
export PATH
exec npm start
EOF
  chmod +x "$DIR/start.sh"
  if [ -d "$DIR/.git" ]; then
    mkdir -p "$DIR/.git/info"
    grep -qx '/start.sh' "$DIR/.git/info/exclude" 2>/dev/null || printf '/start.sh\n/start.cmd\n/.node/\n' >>"$DIR/.git/info/exclude"
  fi
}

main() {
  REPO=${MAYO_REPO:-https://github.com/yogesh-joshi-0333/mayocms.git}
  REF=${MAYO_REF:-}
  NODE_DIST=https://nodejs.org/dist/latest-v26.x
  DIR=${MAYO_DIR:-$HOME/mayo}
  DIR=${DIR%/}
  case "$DIR" in /*) ;; *) DIR="$PWD/$DIR" ;; esac
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT

  fetch_code
  if [ -n "${MAYO_PRIVATE_NODE:-}" ] || ! node_ok; then private_node; fi
  rm -rf "$TMP"

  cd "$DIR"
  say "Installing packages (a few minutes the first time)"
  npm ci --include=dev --no-audit --no-fund || die "npm could not install the packages."
  say "Building"
  npm run build || die "the build failed."
  write_launcher

  say "Mayo is installed in $DIR"
  printf 'Start it any time with: %s/start.sh\nThen open: http://localhost:%s/setup\n' "$DIR" "${PORT:-4444}"
  if [ -z "${MAYO_NO_START:-}" ]; then
    say "Starting Mayo (press Ctrl+C to stop)"
    # Piped to sh, stdin is the script itself: use the terminal so Mayo can ask for another port.
    if (: </dev/tty) 2>/dev/null; then exec "$DIR/start.sh" </dev/tty; fi
    exec "$DIR/start.sh"
  fi
}

main
