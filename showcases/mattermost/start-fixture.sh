#!/usr/bin/env bash
# Start a disposable Mattermost Team Edition fixture on the local loopback interface.
set -euo pipefail

port=${MATTERMOST_PORT:-18065}
project="prune-mm-${port}"
base="http://127.0.0.1:${port}"
image=postgres@sha256:bc51cf4f1fe02cce7ed2370b20128a9b00b4eb804573a77d2a0d877aaa9c82b1
case $(docker info --format '{{.Architecture}}') in
    aarch64|arm64) arch=arm64; checksum=7eba2a2732c543108822dcebb441725f7bb019278f7de8614ce7384c8c23cbc2 ;;
    x86_64|amd64) arch=amd64; checksum=2d10a9adf7d6bf50f3b276518112a17b295c8af06fe201cbfa18ab31fc1d814a ;;
    *) echo 'Use a Linux ARM64 or AMD64 Docker engine.' >&2; exit 1 ;;
esac
if docker network inspect "$project" >/dev/null 2>&1 ||
    docker container inspect "${project}-app" >/dev/null 2>&1 ||
    docker container inspect "${project}-db" >/dev/null 2>&1; then
    echo "Fixture name already in use: $project" >&2
    exit 1
fi
workdir=$(mktemp -d "${TMPDIR:-/tmp}/mattermost-showcase.XXXXXX")
owner="prunetests.fixture=$workdir"
cleanup() {
    local resource
    for resource in $(docker container ls -aq --filter "label=$owner"); do
        docker rm -fv "$resource" >/dev/null
    done
    for resource in $(docker network ls -q --filter "label=$owner"); do
        docker network rm "$resource" >/dev/null
    done
    rm -rf -- "$workdir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
cd "$workdir"
printf 'Fixture files: %s\n' "$workdir"
curl -fsSL --retry 2 -o team.tar.gz "https://releases.mattermost.com/11.1.1/mattermost-team-11.1.1-linux-${arch}.tar.gz"
if command -v sha256sum >/dev/null; then
    printf '%s  team.tar.gz\n' "$checksum" | sha256sum -c -
else
    printf '%s  team.tar.gz\n' "$checksum" | shasum -a 256 -c -
fi
tar -xzf team.tar.gz --exclude '*.map'
rm team.tar.gz

network=$(docker network create --label "$owner" "$project")
db=$(docker run -d --label "$owner" --name "${project}-db" --network "$network" --network-alias mmdb \
    --tmpfs /var/lib/postgresql/data:rw,size=192m --tmpfs /var/run/postgresql \
    -e POSTGRES_DB=mattermost -e POSTGRES_USER=mmuser -e POSTGRES_PASSWORD=prune-db-local "$image")
for ((attempt=0; attempt<60; attempt++)); do
    if docker exec "${project}-db" pg_isready -h 127.0.0.1 -U mmuser -d mattermost >/dev/null; then break; fi
    sleep 1
done

app=$(docker run -d --label "$owner" --name "${project}-app" --network "$network" --user "$(id -u):$(id -g)" -e USER=mattermost -p "127.0.0.1:${port}:8065" \
    --mount "type=bind,src=$workdir/mattermost,dst=/mattermost" -w /mattermost \
    -e 'MM_SQLSETTINGS_DATASOURCE=postgres://mmuser:prune-db-local@mmdb:5432/mattermost?sslmode=disable' \
    -e "MM_SERVICESETTINGS_SITEURL=${base}" -e MM_SERVICESETTINGS_ENABLELOCALMODE=true \
    -e MM_SERVICESETTINGS_ENABLEONBOARDINGFLOW=false \
    -e MM_PLUGINSETTINGS_ENABLE=false -e MM_EMAILSETTINGS_SENDEMAILNOTIFICATIONS=false \
    --entrypoint /mattermost/bin/mattermost "$image")
for ((attempt=0; attempt<90; attempt++)); do
    if curl -fs "$base/api/v4/system/ping" >/dev/null; then break; fi
    sleep 1
done
curl -fsS "$base/api/v4/system/ping" >/dev/null
mmctl=(docker exec "${project}-app" /mattermost/bin/mmctl --local)
"${mmctl[@]}" user create --username prune-admin --email administrator@example.invalid --password 'PruneAdmin42!' --system-admin --email-verified --disable-welcome-email
"${mmctl[@]}" user create --username prune-member --email member@example.invalid --password 'PruneDemo42!' --email-verified --disable-welcome-email
"${mmctl[@]}" team create --name prune-demo --display-name 'Prune Demo'
"${mmctl[@]}" team users add prune-demo prune-member
printf 'Open %s/login\n' "$base"
printf 'To remove this fixture:\n  docker rm -fv %s %s\n  docker network rm %s\n  rm -rf -- %q\n' "$app" "$db" "$network" "$workdir"
trap - EXIT INT TERM HUP
