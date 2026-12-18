#!/usr/bin/env bash
# Installs ATAC on Linux or macOS and starts it as a service:
#
#   curl -fsSL https://atac.sh/install | bash
#
# It asks how you'll reach ATAC, whether to install Docker for previews, and which agents to install. Then it shows
# the plan and changes nothing until you say yes. Running it again updates ATAC and keeps your data and answers.
#
# For unattended installs, every answer can come from the environment. ATAC_YES=1 takes the defaults for the rest.
#   ATAC_ACCESS=tailscale|domain|local  how you reach ATAC: your tailnet, a public domain with https, or this machine
#   ATAC_DOMAIN=atac.example.com        the domain, with ATAC_ACCESS=domain
#   ATAC_DOCKER=yes|no                  install Docker, which task previews need
#   ATAC_INSTALL_AGENTS=claude,codex    agent CLIs to install: claude codex antigravity opencode grok
#   ATAC_USER=atac                      when run as root on Linux, the user ATAC runs as (created if missing)
#   ATAC_DIR=~/.atac                    where ATAC keeps itself, its runtimes, and its data
#   ATAC_CHANNEL=stable|main            newest release (default) or every change on main
#   ATAC_REPO, ATAC_REF                 where to get ATAC from, and a branch or tag that overrides the channel
#   ATAC_NO_SWAP=1                      don't add a swapfile on a Linux machine with 8 GiB of memory or less and no swap
set -euo pipefail

INSTALL_URL="https://raw.githubusercontent.com/jeffreyvr/atac/main/install.sh"
ATAC_REPO="${ATAC_REPO:-https://github.com/jeffreyvr/atac.git}"
ATAC_REF="${ATAC_REF:-}"
ATAC_PORT="${ATAC_PORT:-7420}"
OS="$(uname -s)"
ARCH="$(uname -m)"

swap_gib() {
  local ram_mib=$1 free_mib=$2
  if [ "$ram_mib" -gt 8192 ] || [ "$free_mib" -lt 12288 ]; then return 0; fi
  if [ "$ram_mib" -gt 2048 ] && [ "$free_mib" -ge 16384 ]; then echo 4; else echo 2; fi
}

memory_limits() {
  local ram_mib=$1 reserve max
  reserve=$((ram_mib * 15 / 100)); [ "$reserve" -ge 512 ] || reserve=512
  max=$((ram_mib - reserve))
  [ "$max" -ge 512 ] || return 0
  echo "$((max - ram_mib / 10)) $max"
}

# The tests source this file for the helpers above. It stays one file so that curl | bash can run it.
if (return 0 2>/dev/null); then return 0; fi

# ── Looks ─────────────────────────────────────────────────────────────────────────────────────────────────────
if [ -t 1 ]; then BOLD=$'\033[1m' DIM=$'\033[2m' RED=$'\033[31m' YELLOW=$'\033[33m' RESET=$'\033[0m'; else BOLD="" DIM="" RED="" YELLOW="" RESET=""; fi

banner() {
  printf '\n'
  printf '   %s%s%s\n' "$BOLD" "▄████▄ ██████ ▄████▄ ▄█████" "$RESET"
  printf '   %s%s%s\n' "$BOLD" "██▄▄██   ██   ██▄▄██ ██     " "$RESET"
  printf '   %s%s%s\n' "$BOLD" "██  ██   ██   ██  ██ ▀█████" "$RESET"
  printf '\n   %sAgent Terminal And Code%s\n\n' "$DIM" "$RESET"
}
section() { printf '\n %s%s%s\n' "$BOLD" "$*" "$RESET"; }
say() { printf '   %s\n' "$*"; }
note() { printf '   %s%s%s\n' "$DIM" "$*" "$RESET"; }
ok() { printf '   %s✓%s %s\n' "$BOLD" "$RESET" "$*"; }
warn() { printf '   %s!%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die() {
  printf '\n   %s✗ %s%s\n' "$RED" "$*" "$RESET" >&2
  [ -s "${LOG:-}" ] && printf '   %sThe full log is in %s%s\n' "$DIM" "$LOG" "$RESET" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }

LOG="$(mktemp -t atac-install.XXXXXX)"

# Runs a step quietly, with a spinner, and shows its output only when it fails.
run() { step_ die "$@"; }
try_run() { step_ warn "$@"; }
step_() {
  local on_fail="$1" label="$2" rc=0
  shift 2
  printf '\n── %s\n' "$label" >>"$LOG"
  if [ -t 1 ]; then
    ("$@") >>"$LOG" 2>&1 &
    local pid=$! i=0 frames=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
    while kill -0 "$pid" 2>/dev/null; do
      printf '\r   %s%s%s %s' "$DIM" "${frames[i++ % 10]}" "$RESET" "$label"
      sleep 0.1
    done
    wait "$pid" || rc=$?
    printf '\r\033[K'
  else
    ("$@") >>"$LOG" 2>&1 || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then
    printf '   %s✗%s %s\n\n' "$RED" "$RESET" "$label" >&2
    tail -n 15 "$LOG" | sed 's/^/     /' >&2
    printf '\n' >&2
    [ "$on_fail" = die ] && die "$label didn't work."
    return 1
  fi
  ok "$label"
}

# ── Questions ─────────────────────────────────────────────────────────────────────────────────────────────────
# They read from the terminal even when the script itself comes from a pipe.
INTERACTIVE=""
if [ -z "${ATAC_YES:-}" ] && { : </dev/tty; } 2>/dev/null; then INTERACTIVE=1; fi

ask() {
  local prompt="$1" default="${2:-}" answer=""
  if [ -n "$INTERACTIVE" ]; then
    printf '   %s%s ' "$prompt" "${default:+ ${DIM}[$default]$RESET}" >/dev/tty
    read -r answer </dev/tty || true
  fi
  printf '%s' "${answer:-$default}"
}

yes_no() {
  local answer
  answer="$(ask "$1 $DIM(y/n)$RESET" "$2")"
  case "$answer" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

# choose "Question" default "label|detail" ...: prints the number picked, from 1.
choose() {
  local prompt="$1" default="$2" i=1 answer
  shift 2
  if [ -n "$INTERACTIVE" ]; then
    printf '   %s\n\n' "$prompt" >/dev/tty
    for option in "$@"; do
      printf '   %s%d)%s %s\n      %s%s%s\n' "$BOLD" "$i" "$RESET" "${option%%|*}" "$DIM" "${option#*|}" "$RESET" >/dev/tty
      i=$((i + 1))
    done
    printf '\n' >/dev/tty
  fi
  while :; do
    answer="$(ask "Choose" "$default")"
    if [[ "$answer" =~ ^[0-9]+$ ]] && [ "$answer" -ge 1 ] && [ "$answer" -le $# ]; then printf '%s' "$answer"; return; fi
    printf '   Type a number from 1 to %d.\n' $# >/dev/tty
  done
}

# ── Where we are ──────────────────────────────────────────────────────────────────────────────────────────────
banner

case "$OS" in Linux | Darwin) ;; *) die "ATAC installs on Linux and macOS. On Windows, use WSL." ;; esac
case "$ARCH" in x86_64 | amd64) NODE_ARCH=x64 ;; aarch64 | arm64) NODE_ARCH=arm64 ;; *) die "ATAC doesn't run on $ARCH CPUs yet." ;; esac

IS_ROOT=""; [ "$(id -u)" -eq 0 ] && IS_ROOT=1
# A Linux machine with no desktop is most likely a server, such as a VPS.
HEADLESS=""
if [ "$OS" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then HEADLESS=1; fi

home_of() { if [ "$OS" = Darwin ]; then eval echo "~$1"; else getent passwd "$1" | cut -d: -f6; fi; }

# As root on Linux, ATAC and its agents get their own user. Agents run code, and some refuse to run as root.
TARGET_USER="$(id -un)"
NEW_USER=""
if [ -n "$IS_ROOT" ] && [ "$OS" = Linux ]; then
  if [ -n "${ATAC_USER:-}" ]; then TARGET_USER="$ATAC_USER"
  elif [ -d "$HOME/.atac/app" ]; then TARGET_USER=root
  elif id atac >/dev/null 2>&1 && [ -d "$(home_of atac)/.atac/app" ]; then TARGET_USER=atac
  else
    say "You're signed in as root. ATAC's agents run code for you, so they're safer as their own user,"
    say "and some agents refuse to run as root."
    printf '\n'
    if yes_no "Create the user ${BOLD}atac${RESET} and run ATAC as that user?" y; then TARGET_USER=atac; fi
  fi
  [ "$TARGET_USER" != root ] && ! id "$TARGET_USER" >/dev/null 2>&1 && NEW_USER=1
fi
if [ -n "$NEW_USER" ]; then TARGET_HOME="/home/$TARGET_USER"; else TARGET_HOME="$(home_of "$TARGET_USER")"; fi
# Everything below writes into the user's home. As root for another user, the script chowns those files before ATAC starts.
export HOME="$TARGET_HOME"

ATAC_DIR="${ATAC_DIR:-$TARGET_HOME/.atac}"
APP="$ATAC_DIR/app"
NODE_DIR="$ATAC_DIR/node"
AGENTS_DIR="$ATAC_DIR/agents"
ENV_FILE="$ATAC_DIR/env"
saved() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | head -1 || true; }
UPDATING=""; [ -d "$APP/.git" ] && UPDATING=1

CAN_ROOT=""
if [ -n "$IS_ROOT" ]; then CAN_ROOT=1; elif have sudo && sudo -n true 2>/dev/null; then CAN_ROOT=1; elif have sudo && [ -n "$INTERACTIVE" ]; then CAN_ROOT=ask; fi
as_root() {
  if [ -n "$IS_ROOT" ]; then "$@"
  elif [ -n "$CAN_ROOT" ]; then sudo "$@"
  else return 1; fi
}

as_target() {
  if [ "$TARGET_USER" = "$(id -un)" ]; then "$@"
  elif have runuser; then (cd "$TARGET_HOME" && runuser -u "$TARGET_USER" -- env HOME="$TARGET_HOME" "$@")
  else (cd "$TARGET_HOME" && sudo -u "$TARGET_USER" -H "$@"); fi
}

# ── How you'll reach it ───────────────────────────────────────────────────────────────────────────────────────
TS_BIN=""
if have tailscale; then TS_BIN="$(command -v tailscale)"
elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then TS_BIN=/Applications/Tailscale.app/Contents/MacOS/Tailscale; fi

ACCESS="${ATAC_ACCESS:-}"
[ -z "$ACCESS" ] && [ -n "${ATAC_DOMAIN:-}" ] && ACCESS=domain
[ -z "$ACCESS" ] && ACCESS="$(saved ATAC_ACCESS)"
if [ -z "$ACCESS" ] && [ -n "$UPDATING" ]; then
  # Installs from before this question: a domain if one was set, otherwise this machine only.
  if [ -n "$(saved ATAC_ORIGIN)" ]; then ACCESS=domain; else ACCESS=local; fi
fi
if [ -z "$ACCESS" ] || { [ -n "$INTERACTIVE" ] && [ -z "${ATAC_ACCESS:-}" ] && [ -z "${ATAC_DOMAIN:-}" ]; }; then
  case "${ACCESS:-}" in
    tailscale) default=1 ;; domain) default=2 ;; local) default=3 ;;
    *) if [ -n "$TS_BIN" ] || [ -n "$HEADLESS" ]; then default=1; else default=3; fi ;;
  esac
  section "How will you open ATAC?"
  printf '\n'
  pick="$(choose "Passkeys need https, so ATAC sets that up for you." "$default" \
    "Tailscale|Private to your own devices, with https and no open ports. Best for a VPS or home server." \
    "My own domain|Public https with Caddy. Point a DNS record at this server and open ports 80 and 443." \
    "Only on this computer|http://localhost:$ATAC_PORT. From elsewhere, use an SSH tunnel.")"
  case "$pick" in 1) ACCESS=tailscale ;; 2) ACCESS=domain ;; *) ACCESS=local ;; esac
fi
case "$ACCESS" in tailscale | domain | local) ;; *) die "ATAC_ACCESS is tailscale, domain, or local, not $ACCESS." ;; esac

DOMAIN=""
if [ "$ACCESS" = domain ]; then
  saved_domain="$(saved ATAC_ORIGIN | sed 's|^https://||')"
  DOMAIN="${ATAC_DOMAIN:-}"
  while [ -z "$DOMAIN" ]; do
    printf '\n'
    DOMAIN="$(ask "Domain for ATAC, such as atac.example.com:" "$saved_domain")"
    DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
    if [ -z "$DOMAIN" ] && [ -z "$INTERACTIVE" ]; then die "Set ATAC_DOMAIN to use a domain."; fi
    if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then say "That doesn't look like a domain."; DOMAIN=""; fi
  done
  resolved="$(getent hosts "$DOMAIN" 2>/dev/null | awk '{print $1}' | head -1 || true)"
  [ -z "$resolved" ] && have dig && resolved="$(dig +short "$DOMAIN" 2>/dev/null | tail -1)"
  if [ -n "$resolved" ]; then note "$DOMAIN points at $resolved. It should be this server's public address."
  else warn "$DOMAIN doesn't resolve yet. Add an A record for this server; Caddy keeps trying until it does."; fi
  if [ "$OS" = Darwin ]; then warn "On a Mac, set up https for $DOMAIN yourself and send it to ATAC at 127.0.0.1:$ATAC_PORT."; fi
fi

# ── Docker ────────────────────────────────────────────────────────────────────────────────────────────────────
WANT_DOCKER=""
if have docker && docker compose version >/dev/null 2>&1; then :
else
  default=y; [ -n "$UPDATING" ] && default=n
  if [ -n "$INTERACTIVE" ] && [ -z "${ATAC_DOCKER:-}" ]; then
    section "Task previews"
    note "Each task can run its own copy of your app with Docker Compose, to try a change before you merge it."
    printf '\n'
  fi
  case "${ATAC_DOCKER:-}" in
    [Yy]*) WANT_DOCKER=1 ;;
    [Nn]*) ;;
    *) if yes_no "Install Docker for previews?" "$default"; then WANT_DOCKER=1; fi ;;
  esac
fi

# ── Agents ────────────────────────────────────────────────────────────────────────────────────────────────────
# id|name|command the CLI puts on PATH|who it's for. The ids are ATAC's agent presets (packages/server/src/agents.ts).
AGENTS=(
  "claude|Claude Code|claude|Anthropic, with your Claude plan or API key"
  "codex|Codex|codex|OpenAI, with your ChatGPT plan or API key"
  "antigravity|Antigravity|agy|Google, with your Google account or API key"
  "opencode|OpenCode|opencode|Open source, for any model provider"
  "grok|Grok Build|grok|xAI, with your SuperGrok or X Premium plan"
)
agent_field() { local IFS='|'; read -r -a f <<<"$1"; printf '%s' "${f[$2]}"; }
agent_installed() {
  local bin; bin="$(agent_field "$1" 2)"
  [ -x "$AGENTS_DIR/bin/$bin" ] || [ -x "$NODE_DIR/bin/$bin" ] || [ -x "$TARGET_HOME/.local/bin/$bin" ] || PATH="$TARGET_HOME/.bun/bin:$PATH" have "$bin"
}

declare -a PICKED=()
for i in "${!AGENTS[@]}"; do PICKED[i]=""; done
if [ -n "${ATAC_INSTALL_AGENTS+set}" ]; then
  for id in ${ATAC_INSTALL_AGENTS//,/ }; do
    found=""
    for i in "${!AGENTS[@]}"; do [ "$(agent_field "${AGENTS[i]}" 0)" = "$id" ] && PICKED[i]=1 && found=1; done
    [ -n "$found" ] || die "ATAC_INSTALL_AGENTS names $id, but there's no agent with that id."
  done
elif [ -n "$INTERACTIVE" ] || [ -z "$UPDATING" ]; then
  for i in "${!AGENTS[@]}"; do
    if [ "$(agent_field "${AGENTS[i]}" 0)" = claude ] && [ -z "$UPDATING" ] && ! agent_installed "${AGENTS[i]}"; then PICKED[i]=1; fi
  done
  if [ -n "$INTERACTIVE" ]; then
    section "Which agents should ATAC install?"
    note "Installing them here avoids permission problems later. You sign in to each one in the app."
    while :; do
      printf '\n' >/dev/tty
      for i in "${!AGENTS[@]}"; do
        a="${AGENTS[i]}"
        if agent_installed "$a"; then box="${DIM}[installed]${RESET}"
        elif [ -n "${PICKED[i]}" ]; then box="${BOLD}[x]${RESET}"
        else box="[ ]"; fi
        printf '   %s%d)%s %s %-15s %s%s%s\n' "$BOLD" $((i + 1)) "$RESET" "$box" "$(agent_field "$a" 1)" "$DIM" "$(agent_field "$a" 3)" "$RESET" >/dev/tty
      done
      printf '\n' >/dev/tty
      answer="$(ask "Type numbers to tick or untick, such as 1 2, then Enter to continue:")"
      [ -z "$answer" ] && break
      for n in ${answer//,/ }; do
        if [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -ge 1 ] && [ "$n" -le ${#AGENTS[@]} ]; then
          i=$((n - 1))
          if [ -n "${PICKED[i]}" ]; then PICKED[i]=""; else PICKED[i]=1; fi
        fi
      done
    done
  fi
fi
INSTALL_IDS=() INSTALL_NAMES=()
for i in "${!AGENTS[@]}"; do
  if [ -n "${PICKED[i]}" ] && ! agent_installed "${AGENTS[i]}"; then
    INSTALL_IDS+=("$(agent_field "${AGENTS[i]}" 0)")
    INSTALL_NAMES+=("$(agent_field "${AGENTS[i]}" 1)")
  fi
done

# ── The plan ──────────────────────────────────────────────────────────────────────────────────────────────────
saved_channel=$(cd "$ATAC_DIR" 2>/dev/null && PATH="$TARGET_HOME/.bun/bin:$PATH" bun -e 'const { Database } = require("bun:sqlite"); try { const r = new Database("data/atac.db", { readonly: true }).query("SELECT value FROM settings WHERE key = ?").get("update_channel"); console.log(r ? JSON.parse(r.value) : "") } catch {}' 2>/dev/null || true)
CHANNEL="${ATAC_CHANNEL:-${saved_channel:-$(saved ATAC_CHANNEL)}}"
[ "$CHANNEL" = main ] || CHANNEL=stable

case "$ACCESS" in
  tailscale) where="Your tailnet, at https://<this machine>.<tailnet>.ts.net" ;;
  domain) where="https://$DOMAIN" ;;
  local) where="http://localhost:$ATAC_PORT, on this computer only" ;;
esac
plan_row() { printf '   %s%-11s%s %s\n' "$DIM" "$1" "$RESET" "$2"; }

ram_mib() { awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo; }
in_container() { { have systemd-detect-virt && systemd-detect-virt -cq; } || [ -f /.dockerenv ] || [ -f /run/.containerenv ]; }
SWAP_GIB=""
if [ "$OS" = Linux ] && [ -n "$CAN_ROOT" ] && [ "${ATAC_NO_SWAP:-}" != 1 ] && ! in_container && [ ! -e /swapfile ] \
  && [ "$(wc -l </proc/swaps)" -le 1 ]; then
  SWAP_GIB="$(swap_gib "$(ram_mib)" "$(df -Pm / | awk 'NR == 2 { print $4 }')")"
fi

section "$([ -n "$UPDATING" ] && echo "Here's the update" || echo "Here's the plan")"
printf '\n'
plan_row "User" "$TARGET_USER$([ -n "$NEW_USER" ] && echo " (new)")"
plan_row "Folder" "$ATAC_DIR"
if [ -n "$ATAC_REF" ]; then plan_row "Version" "$ATAC_REF"
else plan_row "Version" "$([ "$CHANNEL" = main ] && echo "Every change on main" || echo "The newest release"), updated from the app"; fi
plan_row "Open at" "$where"
if have docker && docker compose version >/dev/null 2>&1; then plan_row "Previews" "Docker, already installed"
elif [ -n "$WANT_DOCKER" ]; then plan_row "Previews" "Install $([ "$OS" = Darwin ] && echo OrbStack || echo Docker)"
else plan_row "Previews" "Off, without Docker"; fi
if [ ${#INSTALL_NAMES[@]} -gt 0 ]; then plan_row "Agents" "$(IFS=,; echo "${INSTALL_NAMES[*]}" | sed 's/,/, /g')"
else plan_row "Agents" "None to install now; add them in the app"; fi
[ -z "$SWAP_GIB" ] || plan_row "Swap" "Add $SWAP_GIB GiB at /swapfile, so running out of memory can't freeze this machine"
printf '\n'
if [ -n "$INTERACTIVE" ]; then yes_no "Go ahead?" y || { say "Nothing changed."; exit 0; }; fi

if [ "$CAN_ROOT" = ask ]; then
  note "Some steps need sudo, so it may ask for your password."
  if sudo -v </dev/tty; then CAN_ROOT=1; else CAN_ROOT=""; warn "Going on without sudo; steps that need it may not work."; fi
fi
# Keeps sudo's timestamp fresh while the long steps run, so it never asks in the middle of a spinner.
if [ -z "$IS_ROOT" ] && [ -n "$CAN_ROOT" ]; then (while kill -0 $$ 2>/dev/null; do sudo -n true; sleep 50; done) >/dev/null 2>&1 & fi

need_root() { [ -n "$CAN_ROOT" ] || die "$1 needs root. Run this again as root, or as a user who can use sudo."; }

# ── Tailscale goes first. It's the only step that may need you, so the rest runs while you're away ──────────
ORIGIN=""
[ "$ACCESS" = domain ] && ORIGIN="https://$DOMAIN"
if [ "$ACCESS" = tailscale ]; then
  section "Tailscale"
  if [ -z "$TS_BIN" ]; then
    if [ "$OS" = Darwin ]; then die "Install Tailscale from https://tailscale.com/download/mac, sign in, then run this again."; fi
    need_root "Installing Tailscale"
    run "Installing Tailscale" bash -c 'curl -fsSL https://tailscale.com/install.sh | '"$([ -n "$IS_ROOT" ] || echo sudo)"' sh'
    TS_BIN="$(command -v tailscale)"
  fi
  ts() { if [ "$OS" = Linux ]; then as_root "$TS_BIN" "$@"; else "$TS_BIN" "$@"; fi; }
  ts_json() { "$TS_BIN" status --json --peers=false 2>/dev/null; }
  ts_state="$(ts_json | sed -n 's/.*"BackendState": *"\([^"]*\)".*/\1/p' | head -1)"
  if [ "$ts_state" != Running ]; then
    [ -n "$INTERACTIVE" ] || die "Tailscale isn't connected. Run tailscale up, then this again."
    need_root "Connecting Tailscale"
    say "Sign this machine in to your tailnet. Open the link Tailscale shows below."
    printf '\n'
    # A machine new to the tailnet is called atac, so ATAC lives at https://atac.<tailnet>.ts.net. One that was
    # signed in before keeps its name, since tailscale up refuses changed settings without all the old ones.
    case "$ts_state" in NeedsLogin | NoState | "") up_args=(--hostname=atac) ;; *) up_args=() ;; esac
    ts up "${up_args[@]}" </dev/tty || die "Tailscale didn't connect."
  fi
  ok "Tailscale is connected"
  # The first DNSName is this machine's, because Self comes before every other field that has one.
  TS_NAME="$(ts_json | grep -o '"DNSName": *"[^"]*"' | head -1 | sed 's/.*"\([^"]*\)"$/\1/; s/\.$//')"
  [ -n "$TS_NAME" ] || die "Couldn't read this machine's Tailscale name. Turn on MagicDNS for your tailnet and run this again."
  ORIGIN="https://$TS_NAME"
  if [ -n "$UPDATING" ] && [ "$(saved ATAC_ORIGIN)" = "$ORIGIN" ]; then ok "Tailscale serves ATAC at $ORIGIN"
  else
    need_root "Serving ATAC on your tailnet"
    if [ -n "$INTERACTIVE" ]; then
      note "If Tailscale asks you to turn on HTTPS for your tailnet, open its link. The install goes on once HTTPS is on."
      ts serve --bg "http://127.0.0.1:$ATAC_PORT" </dev/tty || die "tailscale serve didn't start. Turn on HTTPS for your tailnet and run this again."
    else
      ts serve --bg "http://127.0.0.1:$ATAC_PORT" </dev/null || die "tailscale serve didn't start. Turn on HTTPS for your tailnet and run this again."
    fi
    ok "Tailscale serves ATAC at $ORIGIN"
  fi
fi

# ── The basics ────────────────────────────────────────────────────────────────────────────────────────────────
section "Installing"

pkg_install() {
  if [ "$OS" = Darwin ]; then
    have brew || { echo "Install $* (or Homebrew from https://brew.sh) and run this again."; return 1; }
    brew install "$@"
  elif have apt-get; then as_root apt-get update -qq && as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
  elif have dnf; then as_root dnf install -y -q "$@"
  elif have yum; then as_root yum install -y -q "$@"
  elif have pacman; then as_root pacman -Sy --noconfirm "$@"
  elif have apk; then as_root apk add --no-cache "$@"
  elif have zypper; then as_root zypper -n install "$@"
  else echo "Install $* with your package manager and run this again."; return 1; fi
}

missing=()
for tool in curl git unzip tar; do have "$tool" || missing+=("$tool"); done
if [ "$OS" = Linux ] && ! have xz && ! have unxz; then missing+=(xz-utils); fi
# OpenMP's runtime, which local dictation (whisper.cpp) needs; minimal server images leave it out.
if [ "$OS" = Linux ] && ! grep -q 'libgomp\.so\.1' <<<"$(ldconfig -p 2>/dev/null || true)"; then missing+=(libgomp1); fi
if [ ${#missing[@]} -gt 0 ]; then
  [ "$OS" = Darwin ] || need_root "Installing ${missing[*]}"
  # Package names differ outside Debian. xz-utils is xz, and libgomp1 is libgomp, or gcc-libs on Arch, which has it already.
  if have apt-get; then pkgs=("${missing[@]}" ca-certificates)
  else
    pkgs=("${missing[@]/xz-utils/xz}")
    if have pacman; then pkgs=("${pkgs[@]/libgomp1/gcc-libs}"); elif ! have zypper; then pkgs=("${pkgs[@]/libgomp1/libgomp}"); fi
  fi
  run "Installing ${missing[*]}" pkg_install "${pkgs[@]}"
fi

# Swappiness 10 keeps swap for real memory pressure. A filesystem that can't hold a swapfile, such as btrfs
# without nocow, fails at swapon, and the file is removed again.
add_swap() {
  local gib=$1
  fallocate -l "${gib}G" /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=$((gib * 1024)) status=none
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile || { rm -f /swapfile; return 1; }
  grep -qE '^[[:space:]]*/swapfile[[:space:]]' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  echo 'vm.swappiness=10' >/etc/sysctl.d/99-atac-swap.conf
  sysctl -p /etc/sysctl.d/99-atac-swap.conf
}
if [ -n "$SWAP_GIB" ]; then
  try_run "Adding $SWAP_GIB GiB of swap" as_root bash -c "$(declare -f add_swap); add_swap $SWAP_GIB" || note "ATAC works without swap, but a busy agent could freeze this machine."
fi

if [ -n "$NEW_USER" ]; then
  run "Creating the user $TARGET_USER" useradd --create-home --shell /bin/bash "$TARGET_USER"
fi
mkdir -p "$ATAC_DIR"

export BUN_INSTALL="$TARGET_HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"
if have bun; then ok "Bun $(bun --version) is installed"
else
  run "Installing Bun" bash -c 'curl -fsSL https://bun.sh/install | bash'
  have bun || die "Bun didn't install. See https://bun.sh/docs/installation."
fi

node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
install_node() {
  local node_os node_ext tarball
  node_os=$([ "$OS" = Darwin ] && echo darwin || echo linux)
  node_ext=$([ "$OS" = Darwin ] && echo tar.gz || echo tar.xz)
  tarball=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o "node-v[0-9.]*-$node_os-$NODE_ARCH\.$node_ext" | head -1)
  [ -n "$tarball" ] || { echo "Couldn't find a Node.js download for $node_os-$NODE_ARCH."; return 1; }
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$tarball" | tar -x$([ "$node_ext" = tar.xz ] && echo J || echo z)f - -C "$NODE_DIR" --strip-components=1
}
if [ -x "$NODE_DIR/bin/node" ]; then NODE_BIN="$NODE_DIR/bin"; ok "Node.js $("$NODE_BIN/node" --version) is installed"
elif have node && [ "$(node_major node)" -ge 20 ]; then NODE_BIN="$(dirname "$(command -v node)")"; ok "Node.js $(node --version) is installed"
else run "Installing Node.js for the agents" install_node; NODE_BIN="$NODE_DIR/bin"; fi
export PATH="$NODE_BIN:$PATH"

GH_DIR="$ATAC_DIR/gh"
install_gh() {
  local version gh_arch
  version=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/cli/cli/releases/latest | sed 's|.*/tag/v||')
  gh_arch=$([ "$NODE_ARCH" = x64 ] && echo amd64 || echo arm64)
  [ -n "$version" ] && rm -rf "$GH_DIR" && mkdir -p "$GH_DIR" \
    && curl -fsSL "https://github.com/cli/cli/releases/download/v$version/gh_${version}_linux_$gh_arch.tar.gz" | tar -xzf - -C "$GH_DIR" --strip-components=1
}
GH_BIN=""
if have gh; then GH_BIN="$(dirname "$(command -v gh)")"; ok "The GitHub CLI is installed"
elif [ -x "$GH_DIR/bin/gh" ]; then GH_BIN="$GH_DIR/bin"; ok "The GitHub CLI is installed"
elif [ "$OS" = Darwin ] && have brew; then try_run "Installing the GitHub CLI" brew install gh && GH_BIN="$(dirname "$(command -v gh)")" || true
elif [ "$OS" = Linux ]; then try_run "Installing the GitHub CLI" install_gh && GH_BIN="$GH_DIR/bin" || true; fi
[ -n "$GH_BIN" ] || note "Without the GitHub CLI, agents still push through ATAC."

if [ -n "$WANT_DOCKER" ]; then
  if [ "$OS" = Darwin ]; then
    if have brew; then try_run "Installing OrbStack for Docker" brew install --cask orbstack && { open -a OrbStack || true; } || true
    else warn "Install Docker Desktop, or OrbStack from https://orbstack.dev, for previews."; fi
  else
    need_root "Installing Docker"
    run "Installing Docker" bash -c 'curl -fsSL https://get.docker.com | '"$([ -n "$IS_ROOT" ] || echo sudo)"' sh'
    have systemctl && as_root systemctl enable --now docker >/dev/null 2>&1 || true
  fi
fi
# The user ATAC runs as needs the docker group to start previews.
if [ "$OS" = Linux ] && getent group docker >/dev/null && ! grep -qw docker <<<"$(id -nG "$TARGET_USER")"; then
  as_root usermod -aG docker "$TARGET_USER" 2>/dev/null || warn "Add $TARGET_USER to the docker group for previews: sudo usermod -aG docker $TARGET_USER"
fi

# Agents' screenshots of previews use Playwright's headless Chromium, which needs system libraries most servers lack.
install_screenshot_chrome() {
  as_target env PATH="$NODE_BIN:$PATH" npx -y playwright install chromium-headless-shell \
    && as_root env PATH="$NODE_BIN:$PATH" npx -y playwright install-deps chromium-headless-shell
}
if [ "$OS" = Linux ] && [ -n "$WANT_DOCKER" ] && [ -n "$CAN_ROOT" ]; then
  try_run "Installing Chromium for preview screenshots" install_screenshot_chrome || note "Screenshots of previews will run Chrome in Docker instead."
fi

# ── ATAC itself ───────────────────────────────────────────────────────────────────────────────────────────────
g() { git -c safe.directory='*' -C "$APP" "$@"; }
fetch_atac() {
  if [ -d "$APP/.git" ]; then
    if [ -f "$APP/.git/shallow" ]; then g fetch -q --unshallow origin || true; fi
  else
    git clone -q "$ATAC_REPO" "$APP"
  fi
  g fetch -q --force --tags origin "+refs/heads/main:refs/remotes/origin/main"
  local target
  if [ -n "$ATAC_REF" ]; then g fetch -q origin "$ATAC_REF" && target=FETCH_HEAD
  elif [ "$CHANNEL" = stable ] && TAG=$(g tag -l 'v*' --sort=-v:refname | head -1) && [ -n "$TAG" ]; then target="refs/tags/$TAG"
  else
    [ "$CHANNEL" = stable ] && echo "ATAC has no releases yet, so this installs the main branch."
    target=refs/remotes/origin/main
  fi
  g checkout -q --force "$target"
}
build_atac() { cd "$APP" && { bun install --frozen-lockfile || bun install; } && bun run build; }
run "$([ -n "$UPDATING" ] && echo "Updating ATAC" || echo "Downloading ATAC")" fetch_atac
run "Building ATAC" build_atac
VERSION="$(cd "$APP" && bun -e 'console.log(require("./package.json").version)')"

mkdir -p "$ATAC_DIR/bin"
{
  echo '#!/usr/bin/env bash'
  echo "export PATH=\"$AGENTS_DIR/bin:$NODE_BIN:$BUN_INSTALL/bin:\$PATH\" APP=\"$APP\" ATAC_HOME=\"$ATAC_DIR\""
  cat <<EOF
[ -f "\$ATAC_HOME/env" ] && set -a && . "\$ATAC_HOME/env" && set +a
if [ "\${1:-}" = update ]; then curl -fsSL $INSTALL_URL | ATAC_YES=1 bash; exit; fi
EOF
  cat <<'EOF'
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

# Puts a command on everyone's PATH, or the user's own when there's no root. Leaves other programs' commands alone.
LINK_DIR=""
for dir in /usr/local/bin "$TARGET_HOME/.local/bin"; do
  if [ "$dir" = /usr/local/bin ] && { [ -w "$dir" ] || [ -n "$CAN_ROOT" ]; }; then LINK_DIR="$dir"; break; fi
  if [ "$dir" != /usr/local/bin ]; then mkdir -p "$dir" && LINK_DIR="$dir"; fi
done
link_cmd() {
  local target="$1" link
  link="$LINK_DIR/$(basename "$1")"
  if { [ -e "$link" ] || [ -L "$link" ]; } && [[ "$(readlink "$link" 2>/dev/null)" != "$ATAC_DIR"/* ]]; then return 0; fi
  if [ -w "$LINK_DIR" ]; then ln -sf "$target" "$link"; else as_root ln -sf "$target" "$link"; fi
}
link_cmd "$ATAC_DIR/bin/atac" || warn "Couldn't put atac on your PATH; it's in $ATAC_DIR/bin."

# Agents' CLIs install into $AGENTS_DIR, which ATAC's user owns, so npm never needs root, here or from the app.
{
  echo "ATAC_DATA_DIR=$ATAC_DIR/data"
  echo "ATAC_PORT=$ATAC_PORT"
  [ -n "$ORIGIN" ] && echo "ATAC_ORIGIN=$ORIGIN"
  echo "ATAC_ACCESS=$ACCESS"
  echo "ATAC_CHANNEL=$CHANNEL"
  echo "ATAC_SUPERVISED=1"
  echo "NPM_CONFIG_PREFIX=$AGENTS_DIR"
  echo "PATH=$AGENTS_DIR/bin:$TARGET_HOME/.local/bin:$NODE_BIN:$BUN_INSTALL/bin${GH_BIN:+:$GH_BIN}:/usr/local/bin:/usr/bin:/bin"
} >"$ENV_FILE"
mkdir -p "$AGENTS_DIR/bin" "$ATAC_DIR/data"

if [ "$TARGET_USER" != "$(id -un)" ]; then
  for d in "$ATAC_DIR" "$TARGET_HOME"/{.bun,.npm,.cache,.local,.config}; do if [ -e "$d" ]; then chown -R "$TARGET_USER:" "$d"; fi; done
fi
ok "Installed ATAC $VERSION"

# ── Agents ────────────────────────────────────────────────────────────────────────────────────────────────────
for i in "${!INSTALL_IDS[@]}"; do
  if (as_target "$ATAC_DIR/bin/atac" install-agents "${INSTALL_IDS[i]}") >>"$LOG" 2>&1; then ok "Installed ${INSTALL_NAMES[i]}"
  else warn "Couldn't install ${INSTALL_NAMES[i]}. Try it again from Settings, Models. Details are in $LOG"; fi
done
# So `claude`, `codex` and the rest work in your own shell too, such as to sign in over SSH.
for bin in "$AGENTS_DIR"/bin/*; do [ -x "$bin" ] && link_cmd "$bin" 2>/dev/null || true; done

# ── https with a domain ───────────────────────────────────────────────────────────────────────────────────────
# Succeeds only when it wrote a new version of the file.
put_root_file() {
  local tmp; tmp="$(mktemp)"
  cat >"$tmp"
  if cmp -s "$tmp" "$1"; then rm -f "$tmp"; return 1; fi
  if [ -z "$CAN_ROOT" ]; then rm -f "$tmp"; warn "Couldn't update $1 without root; the old one stays."; return 1; fi
  as_root mkdir -p "$(dirname "$1")" && as_root cp "$tmp" "$1" && as_root chmod 644 "$1"
  rm -f "$tmp"
}
CHANGED=""

if [ "$ACCESS" = domain ] && [ "$OS" = Linux ] && have systemctl; then
  if ! have caddy; then
    need_root "Installing Caddy"
    install_caddy() {
      local caddy_arch; caddy_arch=$([ "$NODE_ARCH" = x64 ] && echo amd64 || echo arm64)
      as_root curl -fsSL -o /usr/local/bin/caddy "https://caddyserver.com/api/download?os=linux&arch=$caddy_arch" && as_root chmod +x /usr/local/bin/caddy
    }
    run "Installing Caddy for https" install_caddy
  fi
  if systemctl is-active -q caddy 2>/dev/null; then warn "caddy.service is running too and may hold ports 80 and 443."; fi
  printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$ATAC_PORT" | put_root_file /etc/atac/Caddyfile && CHANGED=1 || true
  put_root_file /etc/systemd/system/atac-caddy.service <<EOF && CHANGED=1 || true
[Unit]
Description=Caddy for ATAC
After=network-online.target

[Service]
ExecStart=$(command -v caddy) run --config /etc/atac/Caddyfile
Environment=XDG_DATA_HOME=/var/lib/atac-caddy
Restart=on-failure

[Install]
WantedBy=multi-user.target
EOF
  if have ufw && grep -q "Status: active" <<<"$(as_root ufw status 2>/dev/null || true)"; then
    as_root ufw allow 80/tcp >/dev/null && as_root ufw allow 443/tcp >/dev/null && ok "Opened ports 80 and 443 in the firewall"
  fi
fi

section "Starting"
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
  LOGS="$ATAC_DIR/atac.log"
elif have systemctl && [ -d /run/systemd/system ]; then
  # MemoryHigh and MemoryMax need cgroup v2 and systemd 231, and OOMPolicy needs systemd 243.
  MEMORY_UNIT=""
  systemd_version="$(systemctl --version | awk 'NR == 1 { print $2 }')"; systemd_version="${systemd_version%%[!0-9]*}"
  if [ -f /sys/fs/cgroup/cgroup.controllers ] && [ "${systemd_version:-0}" -ge 231 ]; then
    read -r mem_high mem_max <<<"$(memory_limits "$(ram_mib)")" || true
    [ -z "${mem_max:-}" ] || MEMORY_UNIT=$'\n'"MemoryHigh=${mem_high}M"$'\n'"MemoryMax=${mem_max}M"
    [ "$systemd_version" -lt 243 ] || MEMORY_UNIT+=$'\n'"OOMPolicy=continue"
  fi
  put_root_file /etc/systemd/system/atac.service <<EOF && CHANGED=1 || true
[Unit]
Description=ATAC: Agent Terminal And Code
After=network-online.target docker.service

[Service]
User=$TARGET_USER
EnvironmentFile=$ENV_FILE
ExecStart=$ATAC_DIR/bin/atac serve
Restart=always
RestartSec=2$MEMORY_UNIT

[Install]
WantedBy=multi-user.target
EOF
  if [ -n "$CAN_ROOT" ]; then
    [ -z "$CHANGED" ] || as_root systemctl daemon-reload
    as_root systemctl enable -q atac && as_root systemctl restart atac
    if [ "$ACCESS" = domain ] && [ -f /etc/systemd/system/atac-caddy.service ]; then as_root systemctl enable -q atac-caddy && as_root systemctl restart atac-caddy; fi
  else
    # Without root, the script stops the server, and Restart=always makes systemd start the new version.
    if grep -q Restart=always /etc/systemd/system/atac.service 2>/dev/null; then pkill -u "$(id -un)" -f "$APP/packages/server/src/index.ts serve" || true
    else warn "Restart ATAC to finish: sudo systemctl restart atac"; fi
  fi
  LOGS="journalctl -u atac"
else
  warn "There's no systemd here, so ATAC runs until this machine restarts. Run atac serve to start it again."
  pkill -f "atac-keepalive" 2>/dev/null || true
  pkill -f "$APP/packages/server/src/index.ts" 2>/dev/null || true
  rm -f "$ATAC_DIR/atac.log" && : >"$ATAC_DIR/atac.log"
  [ "$TARGET_USER" = "$(id -un)" ] || chown "$TARGET_USER:" "$ATAC_DIR/atac.log"
  as_target nohup bash -c 'while :; do "$1" serve; sleep 2; done' atac-keepalive "$ATAC_DIR/bin/atac" >>"$ATAC_DIR/atac.log" 2>&1 &
  LOGS="$ATAC_DIR/atac.log"
fi

wait_up() { for _ in $(seq 1 30); do curl -fsS -o /dev/null "http://127.0.0.1:$ATAC_PORT/api/auth/state" 2>/dev/null && return 0; sleep 1; done; return 1; }
sleep 1
try_run "Waiting for ATAC to answer" wait_up || die "ATAC didn't start. Its log: $LOGS"

# ── Done ──────────────────────────────────────────────────────────────────────────────────────────────────────
URL="${ORIGIN:-http://localhost:$ATAC_PORT}"
title="ATAC $VERSION is $([ -n "$UPDATING" ] && echo "up to date and running" || echo "running")"
width=$(( ${#title} > ${#URL} ? ${#title} : ${#URL} ))
rule="$(printf '%*s' $((width + 4)) '' | sed 's/ /─/g')"
printf '\n   %s┌%s┐%s\n' "$DIM" "$rule" "$RESET"
printf '   %s│%s  %s%-*s%s  %s│%s\n' "$DIM" "$RESET" "$BOLD" "$width" "$title" "$RESET" "$DIM" "$RESET"
printf '   %s│%s  %-*s  %s│%s\n' "$DIM" "$RESET" "$width" "$URL" "$DIM" "$RESET"
printf '   %s└%s┘%s\n' "$DIM" "$rule" "$RESET"

if [ -z "$UPDATING" ] || [ -n "$INTERACTIVE" ]; then
  section "Pair your first device"
  note "Open the link or scan the code on the phone or computer you'll use ATAC on, then create a passkey."
  as_target "$ATAC_DIR/bin/atac" pair ${ORIGIN:+--origin "$ORIGIN"}
fi

section "Next"
case "$ACCESS" in
  tailscale) say "Open $URL on any device signed in to your tailnet." ;;
  domain) say "Open $URL. The first visit may take a minute while Caddy gets a certificate." ;;
  local)
    say "Open $URL in a browser on this computer."
    [ -n "$HEADLESS" ] && say "From your laptop: ssh -L $ATAC_PORT:127.0.0.1:$ATAC_PORT $TARGET_USER@<this server>, then open $URL" ;;
esac
if [ ${#INSTALL_IDS[@]} -gt 0 ]; then say "Sign in to your agents under Settings, Models."
else say "After signing in, ATAC walks you through choosing an agent and connecting GitHub."; fi
say "Pair another device later with: atac pair"
say "Update with: atac update, or from Settings, About & updates."
printf '\n'
rm -f "$LOG"
