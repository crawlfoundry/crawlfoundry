#!/usr/bin/env bash
# Crawl Foundry preview. Linux and macOS (Bash 3.2+).
set +x
set -euo pipefail

say() {
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}} in
    de*) printf '%s\n' "$1" ;;
    *)   printf '%s\n' "$2" ;;
  esac
}
stop() { say "$@" >&2; exit 1; }

confirm() {
  local answer
  say "$1 [j/N]" "$2 [y/N]"
  if ! IFS= read -r answer || [[ ! $answer =~ ^([jJyY]|[jJ][aA]|[yY][eE][sS])$ ]]; then
    say 'Abgebrochen.' 'Cancelled.'
    exit 0
  fi
}

docker_help() {
  stop 'Bitte richte Docker zuerst selbst ein. https://docs.docker.com/engine/install/' \
    'Please set up Docker first. https://docs.docker.com/engine/install/'
}

# Only a clean installation on a distribution supported by Docker.
docker_target() {
  local ID='' VERSION_CODENAME='' arch path packages
  [[ -r /etc/os-release && -d /run/systemd/system ]] || docker_help
  . /etc/os-release
  case "$ID:$VERSION_CODENAME" in
    ubuntu:jammy|ubuntu:noble|ubuntu:resolute|ubuntu:stonking|debian:bookworm|debian:trixie) ;;
    *) docker_help ;;
  esac
  arch=$(dpkg --print-architecture) || docker_help
  [[ $arch == amd64 || $arch == arm64 ]] || docker_help
  command -v sudo >/dev/null || docker_help
  for path in /etc/apt/keyrings/docker.* /etc/apt/sources.list.d/*docker* /var/lib/docker \
              /var/lib/containerd /etc/docker /run/docker.sock /snap/bin/docker /usr/bin/docker; do
    [[ ! -e $path && ! -L $path ]] || docker_help
  done
  packages=$(dpkg-query -W -f='${Package} ${db:Status-Status}\n') || docker_help
  if grep -Eq '^(docker[.-][^ ]+|containerd(\.io)?|podman-docker|runc) installed$' <<< "$packages"; then
    docker_help
  elif [[ $? != 1 ]]; then
    docker_help
  fi
  printf '%s %s %s\n' "$ID" "$VERSION_CODENAME" "$arch"
}

install_docker() {
  local target distro suite arch repo key checksum
  target=$(docker_target) || exit 1
  read -r distro suite arch <<< "$target"
  repo="https://download.docker.com/linux/$distro"
  say 'Docker fehlt. Wir ergänzen die offizielle Paketquelle, installieren Docker Engine und starten den Dienst mit sudo.' \
    'Docker is missing. We will add the official repository, install Docker Engine and start the service using sudo.'
  say 'Docker ändert die Netzwerkregeln. Gib bei der sudo-Abfrage dein Linux-Passwort ein.' \
    'Docker changes network rules. Enter your Linux password when sudo asks.'
  confirm 'Docker jetzt installieren?' 'Install Docker now?'
  sudo -v || docker_help
  sudo apt-get -o APT::Update::Error-Mode=any update -qq || docker_help
  sudo apt-get install -y --no-remove --no-upgrade ca-certificates curl >/dev/null || docker_help
  key=$(curl -q --proto '=https' -fsS --max-time 60 "$repo/gpg") || docker_help
  # The same public signing key is published for both supported distributions.
  checksum=$(printf '%s\n' "$key" | sha256sum) || docker_help
  [[ $checksum == '1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  -' ]] || \
    stop 'Docker-Schlüssel nicht bestätigt. Installation gestoppt.' 'Docker key did not match. Installation stopped.'
  sudo mkdir -p /etc/apt/keyrings || docker_help
  # Create exclusively, even if a different setup started during the download.
  printf '%s\n' "$key" | sudo dd conv=excl status=none of=/etc/apt/keyrings/docker.asc || docker_help
  sudo dd conv=excl status=none of=/etc/apt/sources.list.d/docker.sources <<EOF || docker_help
Types: deb
URIs: $repo
Suites: $suite
Components: stable
Architectures: $arch
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  sudo chmod 0644 /etc/apt/keyrings/docker.asc /etc/apt/sources.list.d/docker.sources || docker_help
  sudo apt-get -o APT::Update::Error-Mode=any update -qq || docker_help
  sudo apt-get install -y --no-remove --no-upgrade docker-ce docker-ce-cli containerd.io \
    docker-buildx-plugin docker-compose-plugin >/dev/null || docker_help
  sudo systemctl start docker || docker_help
}

# Keep Docker output private. Show elapsed time instead of guessed percentages.
show_elapsed() {
  local elapsed=0
  while sleep 10; do
    elapsed=$((elapsed + 10))
    say "Läuft noch … ${elapsed} s" "Still working … ${elapsed} s" >&2
  done
}

progress() (
  local timer
  show_elapsed </dev/null >/dev/null &
  timer=$!
  trap 'kill "$timer" 2>/dev/null || true' EXIT
  "$@" 2>/dev/null
)

# Forward known milestones to the terminal, never the setup code or raw logs.
milestones() {
  local line
  while IFS= read -r line; do
    case $line in
      'Starting isolated database') say 'Datenbank starten …' 'Starting database …' >&2 ;;
      'Installing schema') say 'Datenbank einrichten …' 'Setting up database …' >&2 ;;
      'Starting services') say 'Lokale Dienste starten …' 'Starting local services …' >&2 ;;
      'JavaScript rendering: '*) say 'Einrichtungscode anfordern …' 'Requesting setup code …' >&2 ;;
      "Open $url and enter the one-time setup code"*) printf '%s\n' "$line" ;;
      *) if [[ $line =~ ^[a-zA-Z0-9_-]{32}$ ]]; then printf '%s\n' "$line"; fi ;;
    esac
  done
}

mac_app() {
  local path
  for path in /Applications/Docker.app "$HOME/Applications/Docker.app"; do
    if [[ -x "$path/Contents/Resources/bin/docker" ]]; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  return 1
}

mac_help() {
  local page='https://docs.docker.com/desktop/setup/install/mac-install/'
  say "Installiere Docker Desktop und starte diese Datei erneut. $page" \
    "Install Docker Desktop and run this file again. $page"
  confirm 'Offizielle Docker-Anleitung im Browser öffnen?' 'Open the official Docker guide in your browser?'
  open "$page"
  exit 1
}

mac_brew() {
  if [[ -x /opt/homebrew/bin/brew ]]; then echo /opt/homebrew/bin/brew
  elif [[ -x /usr/local/bin/brew ]]; then echo /usr/local/bin/brew
  else command -v brew; fi
}

install_mac_docker() {
  local brew
  brew=$(mac_brew) || mac_help
  say 'Docker Desktop fehlt. Homebrew kann es installieren. Docker zeigt seine Nutzungsbedingungen beim ersten Start.' \
    'Docker Desktop is missing. Homebrew can install it. Docker will show its terms on first launch.'
  confirm 'Docker Desktop mit Homebrew installieren?' 'Install Docker Desktop with Homebrew?'
  HOMEBREW_NO_ANALYTICS=1 HOMEBREW_NO_INSTALL_CLEANUP=1 "$brew" install --cask docker-desktop || mac_help
}

mac_cli() { "$app/Contents/Resources/bin/docker" "$@"; }

docker_version() { "${client[@]}" version --format '{{.Server.Os}}/{{.Server.Arch}}' 2>/dev/null; }

start_mac_docker() {
  local attempt started=$SECONDS
  confirm 'Docker Desktop jetzt öffnen?' 'Open Docker Desktop now?'
  open "$app" || mac_help
  say 'Schließe die Einrichtung in Docker Desktop ab. Wir warten bis zu fünf Minuten.' \
    'Finish setup in Docker Desktop. We will wait up to five minutes.'
  for ((attempt=1; attempt<=150 && SECONDS-started<300; attempt++)); do
    sleep 2
    if platform=$(docker_version); then return 0; fi
    if (( attempt % 5 == 0 )); then
      say "Warte auf Docker Desktop … $((attempt * 2)) s" "Waiting for Docker Desktop … $((attempt * 2)) s"
    fi
  done
  stop 'Starte diese Datei erneut, wenn Docker Desktop bereit ist.' \
    'Run this file again when Docker Desktop is ready.'
}

# Avoid a port owned by a stopped installation too. The Docker installer
# checks the actual binding again before creating any services.
port_busy() {
  local port=$1
  [[ $'\n'$ports$'\n' == *$'\n'"$port"$'\n'* ]] && return 0
  if [[ $cli == mac_cli ]]; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
  else
    command -v ss >/dev/null && [[ -n $(ss -H -ltn "sport = :$port" 2>/dev/null) ]]
  fi
}

list_volumes() {
  volumes=$("${client[@]}" volume ls --format '{{.Name}}' 2>/dev/null) || stop \
    'Docker kann die Datenspeicher nicht prüfen. Prüfe deinen Zugriff.' \
    'Docker cannot list volumes. Check your access.'
}

choose_update() {
  local choices candidate
  choices=$("${client[@]}" volume ls --filter label=org.crawlfoundry.installation=1 --format '{{.Name}}' 2>/dev/null) || docker_help
  [[ -n $choices ]] || return 0
  say 'Zum Aktualisieren gib einen der folgenden Namen ein. Für eine neue Installation drücke die Eingabetaste.' \
    'To update, enter one of the names below. For a new installation press Enter.'
  printf '%s\n' "$choices"
  IFS= read -r candidate || exit 1
  [[ -n $candidate ]] || return 0
  if [[ ! $candidate =~ ^[a-z0-9][a-z0-9_.-]{0,62}$ || $'\n'$choices$'\n' != *$'\n'"$candidate"$'\n'* ]]; then
    stop 'Prüfe den Namen der Installation.' 'Check the installation name.'
  fi
  confirm "„$candidate“ sichern, die Sicherung prüfen und auf $version aktualisieren? Die Dienste starten neu." \
    "Back up “$candidate”, verify the backup and update to $version? Services will restart."
  name=$candidate
  updating=yes
}

run_update() {
  local lang=en line result=0
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}} in de*) lang=de ;; esac
  say "3/3 · Prüfe $name. Lass das Fenster offen." "3/3 · Checking $name. Keep this window open."
  progress "${client[@]}" run --rm --pull=never --mount "type=bind,source=$socket,target=$socket" \
    "$image" update --name "$name" --lang "$lang" | while IFS= read -r line; do
      if [[ $line =~ /updates/(cf[a-f0-9]{16}-[0-9.]+-[a-f0-9-]{36}\.cfb)$ ]]; then
        printf 'updates/%s\n' "${BASH_REMATCH[1]}"
      fi
      case "$line" in
        'Crawl Foundry ist '*|'Crawl Foundry is '*|'Crawl Foundry has '*|'Deine Version ist aktuell.'*|'Your version is up to date.'*) printf '%s\n' "$line" ;;
      esac
    done || result=$?
  if [[ $result == 2 ]]; then
    say "Update offen. Wiederhole es mit dieser Datei und „$name“." "Update unfinished. Repeat with this file and “$name”." >&2
    exit 2
  fi
  [[ $result == 0 ]] || stop 'Update fehlgeschlagen. Prüfe Speicherplatz und Dienste. Behalte deine Sicherung.' \
    'Update failed. Check free space and services. Keep your backup.'
  say 'Prüfe die Dienste mit „status“.' 'Check services with “status”.'
}

choose_installation() {
  local ids id n=2
  local -a proxies=()
  list_volumes
  if [[ $'\n'$volumes$'\n' != *$'\ncrawlfoundry\n'* ]] && ! port_busy 3100; then return; fi
  say 'Der Standardspeicher oder Port 3100 ist belegt. Deine bisherigen Daten bleiben erhalten.' \
    'The default storage or port 3100 is in use. Existing data will be preserved.'
  say 'Vorhandene Installation verwenden: https://docs.crawlfoundry.com/de/manual/installation#dieselbe-installation-weiterverwenden' \
    'Use an existing installation: https://docs.crawlfoundry.com/manual/installation'
  ids=$("${client[@]}" ps -a --filter label=com.docker.compose.service=proxy --format '{{.ID}}' 2>/dev/null) || docker_help
  if [[ -n $ids ]]; then
    while IFS= read -r id; do
      [[ $id =~ ^[0-9a-f]{12}$ ]] || docker_help
      proxies+=("$id")
    done <<< "$ids"
    ports=$("${client[@]}" inspect --format '{{range .HostConfig.PortBindings}}{{range .}}{{println .HostPort}}{{end}}{{end}}' "${proxies[@]}" 2>/dev/null) || docker_help
  fi
  while [[ $'\n'$volumes$'\n' == *$'\n'"crawlfoundry-$n"$'\n'* ]]; do n=$((n+1)); done
  name="crawlfoundry-$n"
  for ((port=3101;port<=3200;port++)); do
    if ! port_busy "$port"; then
      url="http://127.0.0.1:$port"
      say "Neue, getrennte Installation · $name · $url" "New separate installation · $name · $url"
      confirm 'Mit eigener Datenbank und neuem Konto installieren?' 'Install with a separate database and new account?'
      return
    fi
  done
  stop 'Kein freier Port zwischen 3101 und 3200.' 'No available port between 3101 and 3200.'
}

install_crawl_foundry() {
  local version='0.0.6' updates=no updating=no
  local image='ghcr.io/crawlfoundry/crawlfoundry@sha256:cd9599bb0abfc3176921694bd862f58320f330ec3f101d215ae3091e1e34bffd'
  local url='http://127.0.0.1:3100' socket='/var/run/docker.sock'
  local engine platform volumes output line code='' installed=no
  local name=crawlfoundry port=3100 ports=''
  local app='' cli=docker
  say "Crawl Foundry · Vorabversion $version" "Crawl Foundry · Preview $version"
  if [[ $OSTYPE == darwin* ]]; then
    if ! app=$(mac_app); then
      install_mac_docker
      app=$(mac_app) || mac_help
    fi
    cli=mac_cli
    say 'Den gemeinsamen Speicherort kannst du vor der Installation in Docker Desktop unter Settings → VM resources → Disk image location ändern.' \
      'Before installation you can change the shared disk in Docker Desktop under Settings → VM resources → Disk image location.'
  elif ! command -v docker >/dev/null; then
    [[ -z ${DOCKER_CONTEXT:-} && -z ${DOCKER_HOST:-} ]] || docker_help
    install_docker
    installed=yes
  fi
  say 'Docker speichert die Installation auf diesem Rechner im Volume „crawlfoundry“ und die Datenbank getrennt davon.' \
    'Docker stores the installation on this computer in the “crawlfoundry” volume and the database in a separate volume.'
  say 'Der Installer erhält volle Kontrolle über dein lokales Docker und startet die benötigten Dienste.' \
    'The installer gets full control of your local Docker and starts the required services.'
  confirm 'Crawl Foundry installieren oder eine vorhandene Installation auswählen?' 'Install Crawl Foundry or select an existing installation?'

  say '1/3 · Docker und Speicherort prüfen' '1/3 · Checking Docker and storage'
  engine=${DOCKER_HOST:-}
  if [[ $installed == yes ]]; then
    engine="unix://$socket"
  elif [[ -z $engine || -n ${DOCKER_CONTEXT:-} ]]; then
    engine=$("$cli" context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null) || engine=''
  fi
  case "$cli:$engine" in
    docker:unix:///var/run/docker.sock|docker:unix:///run/docker.sock|"docker:unix://$HOME/.docker/desktop/docker.sock") ;;
    mac_cli:unix:///var/run/docker.sock|"mac_cli:unix://$HOME/.docker/run/docker.sock")
      engine="unix://$HOME/.docker/run/docker.sock" ;;
    *) stop 'Wähle Docker auf diesem Rechner und starte die Datei erneut.' \
      'Select Docker on this computer, then run the file again.' ;;
  esac
  unset DOCKER_CONTEXT DOCKER_HOST
  local -a client=("$cli" --host "$engine")
  if [[ $installed == yes || ( $cli == docker && $engine != *desktop* && -S $socket && ! -w $socket ) ]]; then
    if [[ $installed == no ]]; then
      confirm 'Für Docker fehlen dir Rechte. Mit sudo fortfahren?' 'Docker needs extra permissions. Continue with sudo?'
    fi
    sudo -v || docker_help
    client=(sudo /usr/bin/docker --host "$engine")
  fi
  if ! platform=$(docker_version); then
    [[ $cli == mac_cli ]] || stop \
      'Starte Docker und prüfe mit „docker version“, ob du Zugriff hast.' \
      'Start Docker and check your access with “docker version”.'
    start_mac_docker
  fi
  [[ $platform == linux/amd64 || $platform == linux/arm64 ]] || stop \
    'Docker muss Linux auf AMD64 oder ARM64 verwenden.' 'Docker must run Linux on AMD64 or ARM64.'
  if [[ $updates == yes ]]; then choose_update; fi
  if [[ $updating == no ]]; then choose_installation; fi

  say '2/3 · Crawl Foundry herunterladen und prüfen' '2/3 · Downloading and checking Crawl Foundry'
  progress "${client[@]}" pull --quiet "$image" >/dev/null || stop \
    'Download fehlgeschlagen. Prüfe die Internetverbindung und den freien Speicherplatz.' \
    'Download failed. Check your connection and free disk space.'
  if [[ $updating == yes ]]; then run_update; return; fi
  say '3/3 · Dienste starten. Das kann einige Minuten dauern.' '3/3 · Starting services. This may take a few minutes.'
  local -a action=(install)
  if [[ $name != crawlfoundry ]]; then action+=(--name "$name" --origin "$url"); fi
  list_volumes
  if [[ $'\n'$volumes$'\n' == *$'\n'"$name"$'\n'* ]] || port_busy "$port"; then
    stop 'Speicher oder Adresse inzwischen belegt. Starte die Einrichtung erneut.' \
      'Storage or address is now in use. Run setup again.'
  fi
  output=$(progress "${client[@]}" run --rm --pull=never --mount "type=bind,source=$socket,target=$socket" "$image" "${action[@]}" | milestones) || stop \
    'Start fehlgeschlagen. Bewahre die Daten auf. https://docs.crawlfoundry.com/de/manual/installation' \
    'Startup failed. Keep the existing data. https://docs.crawlfoundry.com/manual/installation'
  while IFS= read -r line; do
    if [[ $line =~ ^[a-zA-Z0-9_-]{32}$ ]]; then
      if [[ -n $code ]]; then code=''; break; fi
      code=$line
    fi
  done <<< "$output"
  [[ -n $code && $output == *"Open $url and enter the one-time setup code"* ]] || stop 'Code fehlt. Fordere im Handbuch unter „Dieselbe Installation weiterverwenden“ einen neuen Code an.' \
    'Code missing. See the installation guide for a new code.'
  say "Öffne $url auf diesem Rechner und lege dein Konto an." "Open $url on this computer and create your account."
  say "Dein geheimer Einrichtungscode gilt 15 Minuten. $code" "Your private setup code is valid for 15 minutes. $code"
}

if [[ ${BASH_SOURCE[0]:-} == "$0" ]]; then
  [[ ( $OSTYPE == linux* || $OSTYPE == darwin* ) && -t 0 && -t 1 ]] || stop \
    'Öffne die Datei in einem Terminal unter Linux oder macOS.' \
    'Open this file in a Linux or macOS terminal.'
  install_crawl_foundry
fi
