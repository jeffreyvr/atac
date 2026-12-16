#!/usr/bin/env bash
# Installs ATAC and everything it needs on Linux or macOS, then starts it as a service:
#
#   curl -fsSL https://raw.githubusercontent.com/jeffreyvr/atac/main/install.sh | bash
#
# It asks two questions: whether to install Docker for task previews, and which domain (if any) ATAC
# should answer on with https. Answers can also come from the environment, for unattended installs:
#   ATAC_DOMAIN=atac.example.com   serve https on this domain with Caddy ("" for none)
#   ATAC_DOCKER=yes|no             install Docker
#   ATAC_DIR=~/.atac               where ATAC keeps itself, its runtimes, and its data
#   ATAC_CHANNEL=stable|main       newest release (default) or every change on main
#   ATAC_REPO, ATAC_REF            where to get ATAC from, and a branch or tag that overrides the channel
# Running it again updates ATAC and keeps your data, and so does Settings, About & updates. Agents and GitHub are set up in the app afterwards.
set -euo pipefail

ATAC_DIR="${ATAC_DIR:-$HOME/.atac}"
ATAC_REPO="${ATAC_REPO:-https://github.com/jeffreyvr/atac.git}"
ATAC_REF="${ATAC_REF:-}"
ATAC_PORT="${ATAC_PORT:-7420}"
APP="$ATAC_DIR/app"
NODE_DIR="$ATAC_DIR/node"
OS="$(uname -s)"
ARCH="$(uname -m)"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31mx\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# Questions read from the terminal even when the script itself comes from a pipe.
ask() {
  local prompt="$1" default="$2" answer=""
  if [ -r /dev/tty ] && [ -z "${ATAC_YES:-}" ]; then
    printf '%s ' "$prompt" >/dev/tty
    read -r answer </dev/tty || true
  fi
  printf '%s' "${answer:-$default}"
}

SUDO=""
if [ "$(id -u)" -ne 0 ]; then have sudo && SUDO="sudo" || warn "Not root and no sudo: system packages, Docker, and the service may fail."; fi

pkg_install() {
  if [ "$OS" = Darwin ]; then
    have brew && brew install "$@" || die "Install $* (or Homebrew from https://brew.sh) and run this again."
  elif have apt-get; then $SUDO apt-get update -qq && $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null
  elif have dnf; then $SUDO dnf install -y -q "$@"
  elif have yum; then $SUDO yum install -y -q "$@"
  elif have pacman; then $SUDO pacman -Sy --noconfirm "$@"
  elif have apk; then $SUDO apk add --no-cache "$@"
  elif have zypper; then $SUDO zypper -n install "$@"
  else die "Install $* with your package manager and run this again."; fi
}

case "$OS" in Linux | Darwin) ;; *) die "ATAC installs on Linux and macOS. On Windows, use WSL." ;; esac
case "$ARCH" in x86_64 | amd64) NODE_ARCH=x64 ;; aarch64 | arm64) NODE_ARCH=arm64 ;; *) die "Unsupported CPU: $ARCH" ;; esac

say "Checking the basics"
missing=()
for tool in curl git unzip tar; do have "$tool" || missing+=("$tool"); done
if [ "$OS" = Linux ] && ! have xz && ! have unxz; then missing+=(xz-utils); fi
# OpenMP's runtime, which local dictation (whisper.cpp) needs; minimal server images leave it out.
if [ "$OS" = Linux ] && ! { ldconfig -p 2>/dev/null | grep -q 'libgomp\.so\.1'; }; then missing+=(libgomp1); fi
if [ ${#missing[@]} -gt 0 ]; then
  say "Installing ${missing[*]}"
  # Package names differ outside Debian: xz-utils is xz, libgomp1 is libgomp (gcc-libs on Arch, already installed).
  if have apt-get; then pkg_install "${missing[@]}" ca-certificates
  else
    others=("${missing[@]/xz-utils/xz}")
    if have pacman; then others=("${others[@]/libgomp1/gcc-libs}"); elif ! have zypper; then others=("${others[@]/libgomp1/libgomp}"); fi
    pkg_install "${others[@]}"
  fi
fi

export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
export PATH="$BUN_INSTALL/bin:$PATH"
if have bun; then say "Bun $(bun --version) is installed"; else
  say "Installing Bun"
  curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1
  have bun || die "Bun didn't install. See https://bun.sh/docs/installation."
fi

node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ -x "$NODE_DIR/bin/node" ]; then NODE_BIN="$NODE_DIR/bin"
elif have node && [ "$(node_major node)" -ge 20 ]; then NODE_BIN="$(dirname "$(command -v node)")"
else
  say "Installing Node.js for the agents"
  node_os=$([ "$OS" = Darwin ] && echo darwin || echo linux)
  node_ext=$([ "$OS" = Darwin ] && echo tar.gz || echo tar.xz)
  tarball=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o "node-v[0-9.]*-$node_os-$NODE_ARCH\.$node_ext" | head -1)
  [ -n "$tarball" ] || die "Couldn't find a Node.js download for $node_os-$NODE_ARCH."
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$tarball" | tar -x$([ "$node_ext" = tar.xz ] && echo J || echo z)f - -C "$NODE_DIR" --strip-components=1
  NODE_BIN="$NODE_DIR/bin"
fi
export PATH="$NODE_BIN:$PATH"

GH_DIR="$ATAC_DIR/gh"
if have gh; then GH_BIN="$(dirname "$(command -v gh)")"; say "The GitHub CLI is installed"
elif [ -x "$GH_DIR/bin/gh" ]; then GH_BIN="$GH_DIR/bin"
elif [ "$OS" = Darwin ] && have brew; then say "Installing the GitHub CLI"; brew install gh >/dev/null && GH_BIN="$(dirname "$(command -v gh)")" || warn "Couldn't install the GitHub CLI; agents still push through ATAC."
elif [ "$OS" = Linux ]; then
  say "Installing the GitHub CLI"
  gh_version=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/cli/cli/releases/latest | sed 's|.*/tag/v||')
  gh_arch=$([ "$NODE_ARCH" = x64 ] && echo amd64 || echo arm64)
  if [ -n "$gh_version" ] && rm -rf "$GH_DIR" && mkdir -p "$GH_DIR" \
    && curl -fsSL "https://github.com/cli/cli/releases/download/v$gh_version/gh_${gh_version}_linux_$gh_arch.tar.gz" | tar -xzf - -C "$GH_DIR" --strip-components=1; then
    GH_BIN="$GH_DIR/bin"
  else warn "Couldn't install the GitHub CLI; agents still push through ATAC."; fi
fi
GH_BIN="${GH_BIN:-}"

if have docker && docker compose version >/dev/null 2>&1; then say "Docker is installed"; else
  want_docker="${ATAC_DOCKER:-$(ask "Install Docker so tasks can run previews of your app? [Y/n]" y)}"
  case "$want_docker" in [Nn]*) say "Skipping Docker" ;; *)
    if [ "$OS" = Darwin ]; then
      if have brew; then say "Installing OrbStack for Docker"; brew install --cask orbstack && open -a OrbStack || warn "Install OrbStack or Docker Desktop yourself."
      else warn "Install Docker Desktop or OrbStack (https://orbstack.dev) for previews."; fi
    else
      say "Installing Docker"
      curl -fsSL https://get.docker.com | $SUDO sh >/dev/null
      $SUDO usermod -aG docker "$(id -un)" 2>/dev/null || true
      have systemctl && $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
    fi ;;
  esac
fi

saved_channel=$(cd "$ATAC_DIR" 2>/dev/null && bun -e 'const { Database } = require("bun:sqlite"); try { const r = new Database("data/atac.db", { readonly: true }).query("SELECT value FROM settings WHERE key = ?").get("update_channel"); console.log(r ? JSON.parse(r.value) : "") } catch {}' 2>/dev/null || true)
CHANNEL="${ATAC_CHANNEL:-${saved_channel:-$(sed -n 's/^ATAC_CHANNEL=//p' "$ATAC_DIR/env" 2>/dev/null || true)}}"
[ "$CHANNEL" = main ] || CHANNEL=stable
if [ -d "$APP/.git" ]; then
  say "Updating ATAC"
  if [ -f "$APP/.git/shallow" ]; then git -C "$APP" fetch -q --unshallow origin || true; fi
else
  say "Downloading ATAC"
  mkdir -p "$ATAC_DIR" && git clone -q "$ATAC_REPO" "$APP"
fi
git -C "$APP" fetch -q --force --tags origin "+refs/heads/main:refs/remotes/origin/main" || die "Couldn't download ATAC from $ATAC_REPO."
if [ -n "$ATAC_REF" ]; then
  git -C "$APP" fetch -q origin "$ATAC_REF" && TARGET=FETCH_HEAD
elif [ "$CHANNEL" = stable ] && TAG=$(git -C "$APP" tag -l 'v*' --sort=-v:refname | head -1) && [ -n "$TAG" ]; then
  TARGET="refs/tags/$TAG"
else
  [ "$CHANNEL" = stable ] && warn "ATAC has no releases yet, so this installs the main branch."
  TARGET=refs/remotes/origin/main
fi
git -C "$APP" checkout -q --force "$TARGET"
(cd "$APP" && bun install --frozen-lockfile >/dev/null 2>&1 || bun install >/dev/null) || die "Installing ATAC's packages failed."
(cd "$APP" && bun run build >/dev/null) || die "Building ATAC's web app failed."
say "Installed ATAC $(cd "$APP" && bun -e 'console.log(require("./package.json").version)') ($CHANNEL)"

mkdir -p "$ATAC_DIR/bin"
{
  echo '#!/usr/bin/env bash'
  echo "export PATH=\"$NODE_BIN:$BUN_INSTALL/bin:\$PATH\" APP=\"$APP\" ATAC_HOME=\"$ATAC_DIR\""
  cat <<'EOF'
[ -f "$ATAC_HOME/env" ] && set -a && . "$ATAC_HOME/env" && set +a
if [ "${1:-}" = update ]; then curl -fsSL https://raw.githubusercontent.com/jeffreyvr/atac/main/install.sh | ATAC_YES=1 bash; exit; fi
data="${ATAC_DATA_DIR:-$ATAC_HOME/data}"
if [ "${1:-serve}" = serve ] && [ -f "$data/update.json" ]; then
  n=$(( $(cat "$data/update.json.attempts" 2>/dev/null || echo 0) + 1 ))
  echo "$n" >"$data/update.json.attempts"
  if [ "$n" -gt 3 ]; then
    from=$(sed -n 's/.*"from":"\([0-9a-f]*\)".*/\1/p' "$data/update.json")
    echo "ATAC's update didn't start; going back to ${from:0:7}" >&2
    git -C "$APP" checkout -q --force "$from" && (cd "$APP" && { bun install --frozen-lockfile || bun install; } && bun run build) >&2
    if [ -f "$data/atac.db.pre-update" ]; then cp "$data/atac.db.pre-update" "$data/atac.db" && rm -f "$data/atac.db-wal" "$data/atac.db-shm"; fi
    mv "$data/update.json" "$data/update-rolled-back.json"
    rm -f "$data/update.json.attempts"
  fi
fi
exec bun "$APP/packages/server/src/index.ts" "$@"
EOF
} >"$ATAC_DIR/bin/atac"
chmod +x "$ATAC_DIR/bin/atac"
for dir in /usr/local/bin "$HOME/.local/bin"; do
  if [ -w "$dir" ] || { [ "$dir" = /usr/local/bin ] && [ -n "$SUDO" ]; }; then $([ -w "$dir" ] || echo "$SUDO") ln -sf "$ATAC_DIR/bin/atac" "$dir/atac" 2>/dev/null && break; fi
done

saved_domain=$(sed -n 's/^ATAC_ORIGIN=https:\/\///p' "$ATAC_DIR/env" 2>/dev/null || true)
DOMAIN="${ATAC_DOMAIN-$(ask "Domain for ATAC, such as atac.example.com, pointed at this server (Enter to skip${saved_domain:+, keep $saved_domain}):" "$saved_domain")}"
ORIGIN=""
if [ -n "$DOMAIN" ]; then
  ORIGIN="https://$DOMAIN"
  if [ "$OS" = Linux ] && have systemctl; then
    if ! have caddy; then
      say "Installing Caddy for https"
      caddy_arch=$([ "$NODE_ARCH" = x64 ] && echo amd64 || echo arm64)
      $SUDO curl -fsSL -o /usr/local/bin/caddy "https://caddyserver.com/api/download?os=linux&arch=$caddy_arch"
      $SUDO chmod +x /usr/local/bin/caddy
    fi
    $SUDO mkdir -p /etc/caddy
    printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$ATAC_PORT" | $SUDO tee /etc/caddy/Caddyfile >/dev/null
    $SUDO tee /etc/systemd/system/atac-caddy.service >/dev/null <<EOF
[Unit]
Description=Caddy for ATAC
After=network-online.target

[Service]
ExecStart=$(command -v caddy) run --config /etc/caddy/Caddyfile
Environment=XDG_DATA_HOME=/var/lib/atac-caddy
Restart=on-failure

[Install]
WantedBy=multi-user.target
EOF
  else
    warn "Put ATAC (127.0.0.1:$ATAC_PORT) behind https for $DOMAIN yourself, such as with Caddy or tailscale serve."
  fi
fi
{
  echo "ATAC_DATA_DIR=$ATAC_DIR/data"
  echo "ATAC_PORT=$ATAC_PORT"
  [ -n "$ORIGIN" ] && echo "ATAC_ORIGIN=$ORIGIN"
  echo "ATAC_CHANNEL=$CHANNEL"
  echo "ATAC_SUPERVISED=1"
  echo "PATH=$NODE_BIN:$BUN_INSTALL/bin${GH_BIN:+:$GH_BIN}:/usr/local/bin:/usr/bin:/bin"
} >"$ATAC_DIR/env"

say "Starting ATAC"
if [ "$OS" = Darwin ]; then
  plist="$HOME/Library/LaunchAgents/dev.atac.plist"
  mkdir -p "$(dirname "$plist")"
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.atac</string>
  <key>ProgramArguments</key><array><string>$ATAC_DIR/bin/atac</string><string>serve</string></array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$ATAC_DIR/atac.log</string><key>StandardErrorPath</key><string>$ATAC_DIR/atac.log</string>
</dict></plist>
EOF
  launchctl unload "$plist" 2>/dev/null || true
  launchctl load "$plist"
elif have systemctl && [ -d /run/systemd/system ]; then
  $SUDO tee /etc/systemd/system/atac.service >/dev/null <<EOF
[Unit]
Description=ATAC: Agent Terminal And Code
After=network-online.target docker.service

[Service]
User=$(id -un)
EnvironmentFile=$ATAC_DIR/env
ExecStart=$ATAC_DIR/bin/atac serve
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable -q atac && $SUDO systemctl restart atac
  [ -n "$ORIGIN" ] && [ -f /etc/systemd/system/atac-caddy.service ] && $SUDO systemctl enable -q atac-caddy && $SUDO systemctl restart atac-caddy
else
  warn "No systemd here, so ATAC runs only until this machine restarts."
  pkill -f "atac-keepalive" 2>/dev/null || true
  pkill -f "$APP/packages/server/src/index.ts" 2>/dev/null || true
  nohup bash -c 'while :; do "$1" serve; sleep 2; done' atac-keepalive "$ATAC_DIR/bin/atac" >"$ATAC_DIR/atac.log" 2>&1 &
fi

for _ in $(seq 1 30); do curl -fsS -o /dev/null "http://127.0.0.1:$ATAC_PORT/api/auth/state" 2>/dev/null && break; sleep 1; done
curl -fsS -o /dev/null "http://127.0.0.1:$ATAC_PORT/api/auth/state" 2>/dev/null || die "ATAC didn't start. Its log: $([ "$OS" = Darwin ] && echo "$ATAC_DIR/atac.log" || echo "journalctl -u atac")"

say "ATAC is running"
"$ATAC_DIR/bin/atac" pair ${ORIGIN:+--origin "$ORIGIN"}
if [ -z "$ORIGIN" ]; then
  echo "ATAC answers on this machine only. To use it from your phone, rerun this with a domain, or use"
  echo "tailscale serve, or an SSH tunnel: ssh -L $ATAC_PORT:127.0.0.1:$ATAC_PORT <this server>"
fi
echo "After signing in, ATAC walks you through choosing an agent and connecting GitHub."
