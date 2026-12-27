#!/usr/bin/env bash
# Isolated, short-lived MySQL 8.4 for the developer or Linux CI.
set -euo pipefail
name="tomato-test-$(openssl rand -hex 6)"
scratch=$(mktemp -d)
export MYSQL_PASSWORD="$(openssl rand -hex 24)"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -f "$scratch/public_key.pem"
  rmdir "$scratch"
}
trap cleanup EXIT
docker run --name "$name" -d -p 127.0.0.1::3306 \
  -e MYSQL_RANDOM_ROOT_PASSWORD=yes -e MYSQL_DATABASE=tomato_race \
  -e MYSQL_USER=tomato -e MYSQL_PASSWORD mysql:8.4 >/dev/null
for try in $(seq 1 60); do
  if docker exec "$name" sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h127.0.0.1 -utomato -Dtomato_race -e "SELECT 1"' >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
docker cp "$name:/var/lib/mysql/public_key.pem" "$scratch/public_key.pem"
port=$(docker port "$name" 3306/tcp | cut -d: -f2)
export MYSQL_SERVER_KEY_FILE="$scratch/public_key.pem"
export TEST_MYSQL_URL="mysql://tomato:$MYSQL_PASSWORD@127.0.0.1:$port/tomato_race"
node scripts/mysql-check.js
