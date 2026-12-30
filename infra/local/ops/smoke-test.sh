#!/bin/sh
# Checks that each tool is running and accepts the configured administrator login.
set -u

failures=0

check() {
  name=$1
  shift
  if "$@" >/dev/null 2>&1; then
    echo "PASS  $name"
  else
    echo "FAIL  $name"
    failures=$((failures + 1))
  fi
}

basic_auth=$(printf '%s:%s' "$FORGEJO_ADMIN_USERNAME" "$FORGEJO_ADMIN_PASSWORD" | base64 | tr -d '\n')

forgejo_login() {
  wget -qO- --header "Authorization: Basic $basic_auth" http://forgejo:3000/api/v1/user \
    | grep -q "\"login\":\"$FORGEJO_ADMIN_USERNAME\""
}

forgejo_rejects_bad_login() {
  ! wget -qO- --header "Authorization: Basic bm90LWEtdXNlcjpub3QtYS1wYXNzd29yZA==" http://forgejo:3000/api/v1/user
}

keycloak_login() {
  wget -qO- \
    --post-data "grant_type=password&client_id=admin-cli&username=$KEYCLOAK_ADMIN_USERNAME&password=$KEYCLOAK_ADMIN_PASSWORD" \
    http://keycloak:8080/realms/master/protocol/openid-connect/token \
    | grep -q '"access_token"'
}

keycloak_rejects_bad_login() {
  ! wget -qO- \
    --post-data "grant_type=password&client_id=admin-cli&username=not-a-user&password=not-a-password" \
    http://keycloak:8080/realms/master/protocol/openid-connect/token
}

roles_are_isolated() {
  [ "$(psql -Atc "select has_database_privilege('forgejo', 'keycloak', 'connect')" postgres)" = "f" ] \
    && [ "$(psql -Atc "select has_database_privilege('keycloak', 'forgejo', 'connect')" postgres)" = "f" ]
}

platform_roles_are_restricted() {
  [ "$(psql -Atc "select count(*) from pg_roles where rolname like 'dreamdevops\_%' and not rolsuper and not rolbypassrls" postgres)" = "4" ]
}

# Forgejo hands sign-ins to Keycloak at its public address, with its own client and
# PKCE, which Keycloak requires.
forgejo_signs_in_through_keycloak() {
  location=$(wget -S -O /dev/null http://forgejo:3000/user/oauth2/keycloak 2>&1 | grep 'Location:')
  echo "$location" | grep -q 'Location: http://localhost:[0-9]*/realms/dreamdevops/protocol/openid-connect/auth?client_id=dreamdevops-forgejo' &&
    echo "$location" | grep -q 'code_challenge_method=S256'
}

# Sends a request to Forgejo as a browser would, and prints the session cookie it gets.
# The image's wget doesn't show the cookies of a redirect, so this uses nc.
# Usage: session_cookie <method> <path> <cookie> <form>
session_cookie() {
  {
    printf '%s %s HTTP/1.1\r\nHost: forgejo-web\r\nConnection: close\r\nCookie: %s\r\n' "$1" "$2" "$3"
    printf 'Content-Type: application/x-www-form-urlencoded\r\nContent-Length: %s\r\n\r\n%s' "${#4}" "$4"
    sleep 1
  } | nc forgejo-web 3000 | grep -o '^Set-Cookie: session=[^;]*' | tail -n 1 | cut -d ' ' -f 2
}

signed_out() {
  wget -S -O /dev/null --header "Cookie: $1" http://forgejo-web:3000/user/settings 2>&1 | grep -q 'Location: .*/user/login'
}

# Otherwise Forgejo attaches a new person's login to whoever is still signed in.
forgejo_sign_in_drops_old_session() {
  old=$(session_cookie POST /user/login "" "user_name=$FORGEJO_ADMIN_USERNAME&password=$FORGEJO_ADMIN_PASSWORD")
  [ -n "$old" ] && ! signed_out "$old" || return 1
  new=$(session_cookie GET /user/oauth2/keycloak "$old" "")
  [ -n "$new" ] && signed_out "$new"
}

platform_database_exists() {
  psql -Atc 'select 1' dreamdevops
}

check "PostgreSQL accepts connections" pg_isready -h postgres
check "DreamDevOps database exists" platform_database_exists
check "DreamDevOps roles can't bypass row-level security" platform_roles_are_restricted
check "Tool database roles cannot reach each other's data" roles_are_isolated
check "Forgejo is healthy" wget -qO- http://forgejo:3000/api/healthz
check "Forgejo accepts the administrator login" forgejo_login
check "Forgejo rejects a bad login" forgejo_rejects_bad_login
check "Keycloak is ready" wget -qO- http://keycloak:9000/health/ready
check "Keycloak accepts the administrator login" keycloak_login
check "Keycloak rejects a bad login" keycloak_rejects_bad_login
check "Forgejo signs people in through Keycloak" forgejo_signs_in_through_keycloak
check "A Forgejo sign-in never joins the account already signed in" forgejo_sign_in_drops_old_session
# Answers 200 only when OpenBao is initialized and unsealed.
check "OpenBao is unsealed and ready" wget -qO- http://openbao:8200/v1/sys/health

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed."
