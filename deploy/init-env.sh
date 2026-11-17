#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ]; then
  echo '.env already exists. Keep it or use a separate checkout.' >&2
  exit 1
fi
umask 077
python3 - "${1:-http://localhost:8080}" "${2:-8080}" <<'PY'
import base64
import hashlib
import hmac
import json
import re
import secrets
import sys
import time

origin, port = sys.argv[1:]
if not re.fullmatch(r'https://[a-zA-Z0-9.-]+(?::[0-9]+)?|http://(?:localhost|127\.0\.0\.1)(?::[0-9]+)?', origin):
    sys.exit("Use an HTTPS origin or a local HTTP origin, without a trailing slash.")
if not port.isdecimal() or not 1 <= int(port) <= 65535:
    sys.exit("Invalid local port.")

def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")

jwt_secret = secrets.token_hex(32)
def token(role):
    header = b64(b'{"alg":"HS256","typ":"JWT"}')
    now = int(time.time())
    payload = b64(json.dumps({"role": role, "iss": "supabase", "iat": now, "exp": now + 10 * 365 * 86400}).encode())
    signed = header + b"." + payload
    return (signed + b"." + b64(hmac.digest(jwt_secret.encode(), signed, hashlib.sha256))).decode()

values = {
    "APP_ORIGIN": origin,
    "PORTFOLIO_PORT": port,
    "POSTGRES_PASSWORD": secrets.token_hex(32),
    "JWT_SECRET": jwt_secret,
    "ANON_KEY": token("anon"),
    "SERVICE_ROLE_KEY": token("service_role"),
    "CRON_SECRET": secrets.token_hex(32),
}
with open(".env", "x") as env:
    for key, value in values.items():
        env.write(f"{key}={value}\n")
print("Created .env")
PY
