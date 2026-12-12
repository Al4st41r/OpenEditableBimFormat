#!/usr/bin/env bash
# Move the OEBF live copy to its own origin (#150). Run once the DNS record exists:
#
#   oebf-live.drawingtable.net  A  <this Pi's public address, the same as architools.drawingtable.net>
#
# Then:  live-server/deploy/switch-to-subdomain.sh
#
# It installs the nginx site, gets the certificate, and rebuilds the editor so the main site's ?live links
# redirect to the new host, which serves the same editor next to the live copies' API.
# Removing the old /oebf-live/ locations from architools.conf is left to you (step 4 below): until then
# the old address still works, and still shares its origin with the other apps.
set -euo pipefail

HOST=oebf-live.drawingtable.net
ORIGIN="https://$HOST"
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"

# 1. DNS must point at the same address as the main site, or certbot's HTTP check fails.
want="$(getent ahostsv4 architools.drawingtable.net | awk 'NR==1{print $1}')"
got="$(getent ahostsv4 "$HOST" | awk 'NR==1{print $1}' || true)"
if [[ -z "$got" || "$got" != "$want" ]]; then
  echo "$HOST resolves to '${got:-nothing}', not $want. Add the DNS record first." >&2
  exit 1
fi

# 2. nginx site (port 80), then the certificate; certbot adds the 443 server and the redirect.
stamp="$(date +%Y%m%d-%H%M%S)"
[[ -f /etc/nginx/sites-available/oebf-live ]] && sudo cp /etc/nginx/sites-available/oebf-live "/etc/nginx/sites-available/backups/oebf-live.backup-$stamp"
sudo cp "$HERE/oebf-live.nginx.conf" /etc/nginx/sites-available/oebf-live
sudo ln -sf /etc/nginx/sites-available/oebf-live /etc/nginx/sites-enabled/oebf-live
sudo nginx -t && sudo nginx -s reload
sudo certbot --nginx -d "$HOST" --redirect --non-interactive --keep-until-expiring

# 3. Rebuild with the new origin (a build-time setting, kept out of git): ?live on the main site redirects there.
echo "VITE_OEBF_LIVE_ORIGIN=$ORIGIN" > "$REPO/viewer/.env.production.local"
(cd "$REPO/viewer" && npm run build)

# Check: the API is behind the password on the new host.
code="$(curl -s -o /dev/null -w '%{http_code}' "$ORIGIN/oebf-live/api/list/")"
echo "Unauthenticated API request on $HOST: $code (want 401)."

cat <<MSG

Done. https://architools.drawingtable.net/oebf/editor.html?live now redirects to $ORIGIN/oebf/editor.html?live.

4. Remove the old same-origin locations, so the password no longer works on architools.drawingtable.net:
   sudo cp /etc/nginx/sites-available/architools.conf /etc/nginx/sites-available/backups/architools.conf.backup-$stamp-pre-oebf-live-move
   then delete the 'location /oebf-live/' and 'location /oebf-live-trial/' blocks from architools.conf and run
   sudo nginx -t && sudo nginx -s reload
MSG
