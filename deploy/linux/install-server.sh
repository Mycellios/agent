#!/usr/bin/env bash
# Mycellios Agent headless Linux server installer (Debian 13 trixie / Ubuntu 24.04+, x86_64, systemd).
#
# Usage (recommended — keeps the one-time claim out of sudo logs and ps argv):
#   { echo MYCELLIOS_CLAIM=<claim>; curl -fsSL https://www.mycellios.com/agent/api/desktop-relay/install-server.sh; } | sudo bash -s
#
# Never touches /opt/mycellios (reserved for the Mycellios contribution node).
set -euo pipefail
umask 077

# Capture the one-time claim injected on line 1 of stdin and clear it from shell env immediately.
_CLAIM="${MYCELLIOS_CLAIM:-}"
unset MYCELLIOS_CLAIM

SERVER_URL="${MYCELLIOS_SERVER_URL:-https://www.mycellios.com/agent}"
SERVER_NAME="${MYCELLIOS_SERVER_NAME:-}"
RELEASE_VERSION="${MYCELLIOS_SERVER_VERSION:-0.89.1}"
TARBALL_PATH=""
TARBALL_URL="${MYCELLIOS_SERVER_TARBALL_URL:-https://github.com/Mycellios/mycellios/releases/download/desktop-v${RELEASE_VERSION}/mycellios-server-${RELEASE_VERSION}-linux-x64.tar.gz}"
TARBALL_SHA256="${MYCELLIOS_SERVER_TARBALL_SHA256:-}"
NODE_VERSION="${MYCELLIOS_SERVER_NODE_VERSION:-v24.15.0}"
INSTALL_DIR="/opt/mycellios-server"
STATE_DIR="/var/lib/mycellios-server"
BIN_DIR="/usr/local/bin"
SERVICE_USER="mycellios-server"
SYSTEMD_DIR="/etc/systemd/system"
USE_SYSTEMD=1

die() {
  printf 'mycellios-server installer: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '==> %s\n' "$*"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --server)
      [ "$#" -ge 2 ] || die "Missing value for --server"
      SERVER_URL="$2"
      shift 2
      ;;
    --name)
      [ "$#" -ge 2 ] || die "Missing value for --name"
      SERVER_NAME="$2"
      shift 2
      ;;
    --version)
      [ "$#" -ge 2 ] || die "Missing value for --version"
      RELEASE_VERSION="$2"
      TARBALL_URL="https://github.com/Mycellios/mycellios/releases/download/desktop-v${RELEASE_VERSION}/mycellios-server-${RELEASE_VERSION}-linux-x64.tar.gz"
      shift 2
      ;;
    --tarball)
      [ "$#" -ge 2 ] || die "Missing value for --tarball"
      TARBALL_PATH="$2"
      shift 2
      ;;
    --tarball-url)
      [ "$#" -ge 2 ] || die "Missing value for --tarball-url"
      TARBALL_URL="$2"
      shift 2
      ;;
    --tarball-sha256)
      [ "$#" -ge 2 ] || die "Missing value for --tarball-sha256"
      TARBALL_SHA256="$2"
      shift 2
      ;;
    --install-dir)
      [ "$#" -ge 2 ] || die "Missing value for --install-dir"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --state-dir)
      [ "$#" -ge 2 ] || die "Missing value for --state-dir"
      STATE_DIR="$2"
      shift 2
      ;;
    --bin-dir)
      [ "$#" -ge 2 ] || die "Missing value for --bin-dir"
      BIN_DIR="$2"
      shift 2
      ;;
    --service-user)
      [ "$#" -ge 2 ] || die "Missing value for --service-user"
      SERVICE_USER="$2"
      shift 2
      ;;
    --no-systemd)
      USE_SYSTEMD=0
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Install Mycellios Agent headless Linux server (Debian 13 / Ubuntu 24.04+, x86_64).

Options:
  --server <url>          Mycellios Agent URL (default: https://www.mycellios.com/agent)
  --name <name>           Display name for this server in Mycellios
  --version <version>     Pinned release version to install
  --tarball <path>        Install from a local mycellios-server-*.tar.gz archive
  --tarball-url <url>     Download archive from an explicit HTTPS URL
  --tarball-sha256 <hex>  Expected SHA-256 checksum for the downloaded archive
  --install-dir <dir>     Install directory (default: /opt/mycellios-server)
  --state-dir <dir>       State directory (default: /var/lib/mycellios-server)
  --bin-dir <dir>         CLI wrapper directory (default: /usr/local/bin)
  --service-user <user>   Unprivileged system user (default: mycellios-server)
  --no-systemd            Skip systemd unit installation (for containers/testing)
EOF
      exit 0
      ;;
    *)
      die "Unknown option: $1"
      ;;
  esac
done

[ "$(uname -s)" = "Linux" ] || die "This installer supports Linux only."
[ "$(uname -m)" = "x86_64" ] || die "This installer supports x86_64 only (found $(uname -m))."

if [ "$USE_SYSTEMD" -eq 1 ]; then
  [ "$(id -u)" -eq 0 ] || die "Please run this installer with sudo / as root."
  command -v systemctl >/dev/null 2>&1 || die "systemd (systemctl) is required. Pass --no-systemd for container installs."
fi

if [ -n "$_CLAIM" ]; then
  case "$_CLAIM" in
    mcs_claim_*) ;;
    *) die "Invalid MYCELLIOS_CLAIM format." ;;
  esac
fi

if [ "$INSTALL_DIR" = "/opt/mycellios" ]; then
  die "Refusing to install into /opt/mycellios (reserved for the Mycellios contribution node)."
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  _CLAIM=""
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

ensure_node_24() {
  local current_node=""
  if [ -x "${INSTALL_DIR}/node/bin/node" ]; then
    current_node="${INSTALL_DIR}/node/bin/node"
  elif command -v node >/dev/null 2>&1; then
    current_node="$(command -v node)"
  fi

  if [ -n "$current_node" ]; then
    local major
    major="$("$current_node" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
    if [ "$major" -ge 24 ]; then
      log "Using Node.js $("$current_node" -v) (${current_node})"
      return 0
    fi
  fi

  log "Installing private Node.js ${NODE_VERSION} under ${INSTALL_DIR}/node (system Node is untouched)"
  local node_tar="node-${NODE_VERSION}-linux-x64.tar.xz"
  local node_base="https://nodejs.org/dist/${NODE_VERSION}"
  curl -fsSL --proto '=https' --tlsv1.2 "${node_base}/${node_tar}" -o "${TMP_DIR}/${node_tar}"
  curl -fsSL --proto '=https' --tlsv1.2 "${node_base}/SHASUMS256.txt" -o "${TMP_DIR}/SHASUMS256.txt"
  local expected_sha
  expected_sha="$(awk -v f="$node_tar" '$2 == f { print $1 }' "${TMP_DIR}/SHASUMS256.txt")"
  [ -n "$expected_sha" ] || die "Could not find SHA-256 checksum for ${node_tar}."
  printf '%s  %s\n' "$expected_sha" "${TMP_DIR}/${node_tar}" | sha256sum -c - >/dev/null
  mkdir -p "${TMP_DIR}/node-extract"
  tar -xJf "${TMP_DIR}/${node_tar}" -C "${TMP_DIR}/node-extract"
  mkdir -p "${INSTALL_DIR}"
  rm -rf "${INSTALL_DIR}/node.new"
  mv "${TMP_DIR}/node-extract/node-${NODE_VERSION}-linux-x64" "${INSTALL_DIR}/node.new"
  rm -rf "${INSTALL_DIR}/node"
  mv "${INSTALL_DIR}/node.new" "${INSTALL_DIR}/node"
  chmod -R a+rX "${INSTALL_DIR}/node"
}

fetch_and_verify_tarball() {
  if [ -n "$TARBALL_PATH" ]; then
    [ -f "$TARBALL_PATH" ] || die "Local tarball not found: ${TARBALL_PATH}"
    if [ -n "$TARBALL_SHA256" ]; then
      printf '%s  %s\n' "$TARBALL_SHA256" "$TARBALL_PATH" | sha256sum -c - >/dev/null
    fi
    printf '%s\n' "$TARBALL_PATH"
    return 0
  fi

  case "$TARBALL_URL" in
    https://*) ;;
    *) die "Release tarball URL must use HTTPS." ;;
  esac

  local archive="${TMP_DIR}/mycellios-server.tar.gz"
  log "Downloading Mycellios headless server ${RELEASE_VERSION}"
  if ! curl -fsSL --proto '=https' --tlsv1.2 "$TARBALL_URL" -o "$archive"; then
    die "Could not download ${TARBALL_URL}. If this release is not yet published, build locally with 'npm run pack:headless-server --workspace @mycellios/desktop' and pass --tarball <file>."
  fi

  local expected="$TARBALL_SHA256"
  if [ -z "$expected" ]; then
    local sha_file="${TMP_DIR}/mycellios-server.tar.gz.sha256"
    curl -fsSL --proto '=https' --tlsv1.2 "${TARBALL_URL}.sha256" -o "$sha_file" \
      || die "Could not download checksum file ${TARBALL_URL}.sha256."
    expected="$(awk '{ print $1; exit }' "$sha_file")"
  fi
  [ -n "$expected" ] || die "Empty SHA-256 checksum for release archive."
  printf '%s  %s\n' "$expected" "$archive" | sha256sum -c - >/dev/null
  printf '%s\n' "$archive"
}

install_files() {
  local archive="$1"
  mkdir -p "${TMP_DIR}/stage"
  tar -xzf "$archive" -C "${TMP_DIR}/stage"
  [ -f "${TMP_DIR}/stage/lib/mycellios-server.mjs" ] || die "Archive is missing lib/mycellios-server.mjs."

  mkdir -p "${INSTALL_DIR}/lib" "${INSTALL_DIR}/bin" "${INSTALL_DIR}/systemd" "${BIN_DIR}"
  install -m 0755 "${TMP_DIR}/stage/lib/mycellios-server.mjs" "${INSTALL_DIR}/lib/mycellios-server.mjs"
  if [ -d "${TMP_DIR}/stage/lib/node_modules" ]; then
    # Native modules the bundle loads at startup (Koffi); a fresh install has no repo nearby.
    rm -rf "${INSTALL_DIR}/lib/node_modules"
    cp -a "${TMP_DIR}/stage/lib/node_modules" "${INSTALL_DIR}/lib/node_modules"
    chmod -R a+rX "${INSTALL_DIR}/lib/node_modules"
  fi
  for unit in mycellios-server.service mycellios-t3-bridge@.socket mycellios-t3-bridge@.service; do
    if [ -f "${TMP_DIR}/stage/systemd/${unit}" ]; then
      install -m 0644 "${TMP_DIR}/stage/systemd/${unit}" "${INSTALL_DIR}/systemd/${unit}"
    fi
  done

  cat > "${INSTALL_DIR}/bin/mycellios-server" <<EOF
#!/usr/bin/env bash
set -euo pipefail
INSTALL_DIR="\${MYCELLIOS_SERVER_INSTALL_DIR:-${INSTALL_DIR}}"
if [ -x "\${INSTALL_DIR}/node/bin/node" ]; then
  NODE_BIN="\${INSTALL_DIR}/node/bin/node"
else
  NODE_BIN="\$(command -v node)"
fi
exec "\$NODE_BIN" "\${INSTALL_DIR}/lib/mycellios-server.mjs" "\$@"
EOF
  chmod 0755 "${INSTALL_DIR}/bin/mycellios-server"
  ln -sfn "${INSTALL_DIR}/bin/mycellios-server" "${BIN_DIR}/mycellios-server"
  chmod a+rX "${INSTALL_DIR}" "${INSTALL_DIR}/lib" "${INSTALL_DIR}/bin" "${INSTALL_DIR}/systemd"
}

ensure_service_user() {
  if [ "$(id -u)" -eq 0 ]; then
    if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
      log "Creating unprivileged system user ${SERVICE_USER}"
      useradd --system --user-group --home-dir "$STATE_DIR" --shell /usr/sbin/nologin --create-home "$SERVICE_USER"
    fi
    install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR"
    install -d -m 0700 -o "$SERVICE_USER" -g "$SERVICE_USER" "${STATE_DIR}/micos"
  else
    mkdir -p -m 0700 "$STATE_DIR" "${STATE_DIR}/micos"
    chmod 0700 "$STATE_DIR" "${STATE_DIR}/micos"
  fi
}

run_as_service_user() {
  if [ "$(id -u)" -eq 0 ] && [ "$SERVICE_USER" != "root" ]; then
    if command -v runuser >/dev/null 2>&1; then
      runuser -u "$SERVICE_USER" -- "$@"
    else
      su -s /bin/sh "$SERVICE_USER" -c 'exec "$@"' -- _ "$@"
    fi
  else
    "$@"
  fi
}

ensure_node_24
ARCHIVE_FILE="$(fetch_and_verify_tarball)"
install_files "$ARCHIVE_FILE"
ensure_service_user

if [ -n "$_CLAIM" ]; then
  log "Enrolling server with ${SERVER_URL}"
  LOGIN_ARGS=(login --claim-stdin --server "$SERVER_URL" --state-dir "$STATE_DIR")
  if [ -n "$SERVER_NAME" ]; then
    LOGIN_ARGS+=(--name "$SERVER_NAME")
  fi
  # Pass the claim strictly over stdin via bash builtin printf so ps/sudo logs never see it.
  printf '%s\n' "$_CLAIM" | run_as_service_user "${BIN_DIR}/mycellios-server" "${LOGIN_ARGS[@]}"
  _CLAIM=""
fi

if [ "$USE_SYSTEMD" -eq 1 ]; then
  [ -f "${INSTALL_DIR}/systemd/mycellios-server.service" ] || die "Missing systemd unit file."
  log "Installing mycellios-server.service"
  sed \
    -e "s|User=mycellios-server|User=${SERVICE_USER}|g" \
    -e "s|Group=mycellios-server|Group=${SERVICE_USER}|g" \
    -e "s|/usr/local/bin/mycellios-server|${BIN_DIR}/mycellios-server|g" \
    -e "s|/var/lib/mycellios-server|${STATE_DIR}|g" \
    "${INSTALL_DIR}/systemd/mycellios-server.service" > "${SYSTEMD_DIR}/mycellios-server.service"
  chmod 0644 "${SYSTEMD_DIR}/mycellios-server.service"
  # The optional T3 Code bridge (specs/agent-t3-code-threads/spec.md): installed, never enabled.
  for unit in mycellios-t3-bridge@.socket mycellios-t3-bridge@.service; do
    if [ -f "${INSTALL_DIR}/systemd/${unit}" ]; then
      sed \
        -e "s|SocketGroup=mycellios-server|SocketGroup=${SERVICE_USER}|g" \
        -e "s|/usr/local/bin/mycellios-server|${BIN_DIR}/mycellios-server|g" \
        "${INSTALL_DIR}/systemd/${unit}" > "${SYSTEMD_DIR}/${unit}"
      chmod 0644 "${SYSTEMD_DIR}/${unit}"
    fi
  done
  systemctl daemon-reload
  # A unit that starts without an enrollment would restart forever: enroll first, then enable.
  if [ ! -f "${STATE_DIR}/device-credential.json" ]; then
    log "Installed, but this server is not enrolled yet. Start it after enrolling:"
    log "  sudo systemctl enable --now mycellios-server.service"
    log "Run the one-time command from Settings > Computer use > Your PCs first."
    exit 0
  fi
  log "Starting mycellios-server.service"
  systemctl enable mycellios-server.service
  systemctl restart mycellios-server.service

  log "Waiting for mycellios-server to come online"
  if ! run_as_service_user "${BIN_DIR}/mycellios-server" status --state-dir "$STATE_DIR" --wait-online 30 >/dev/null; then
    journalctl -u mycellios-server.service -n 20 --no-pager >&2 || true
    die "mycellios-server started but did not come online within 30 seconds."
  fi
  log "Mycellios headless Linux server is online!"
  run_as_service_user "${BIN_DIR}/mycellios-server" status --state-dir "$STATE_DIR"
else
  log "Installed mycellios-server into ${INSTALL_DIR} (systemd skipped)."
fi
