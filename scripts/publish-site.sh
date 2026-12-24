#!/bin/sh
# scripts/publish-site.sh: build the static demo site inside the running bot container and push
# it to the gh-pages branch. Runs daily from cron on the laptop (docs/DEPLOY.md, "Demo site").
#
# Only the generated files are pushed: the branch holds one commit with index.html and its
# images, replaced each day (no history, no code, no secrets). The push uses a deploy key
# (SITE_DEPLOY_KEY, default ~/.ssh/knowledge-bot-pages); nothing outside reaches the database.
set -eu
cd "$(dirname "$0")/.."

KEY="${SITE_DEPLOY_KEY:-$HOME/.ssh/knowledge-bot-pages}"
REPO="${SITE_REPO:-git@github.com:Gatallah-de/Knowledge-Discord-Bot.git}"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

echo "$(date -u +%FT%TZ) building"
docker compose exec -T bot sh -c 'rm -rf /tmp/site && node dist/site/cli.js /tmp/site'
docker compose cp bot:/tmp/site/. "$OUT/" >/dev/null

# Refuse to publish anything but the site's own files.
unexpected="$(cd "$OUT" && find . -type f ! -name index.html ! -name .nojekyll ! -path './img/*.png')"
if [ -n "$unexpected" ]; then
  echo "unexpected files in the site, not publishing:"; echo "$unexpected"; exit 1
fi

cd "$OUT"
git init -q -b gh-pages
git add -A
git -c user.name="knowledge-bot site" -c user.email="site@knowledge-bot.invalid" \
  commit -q -m "Demo site, built $(date -u +%F)"
GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new" \
  git push -q -f "$REPO" gh-pages
echo "$(date -u +%FT%TZ) published $(find . -type f ! -path './.git/*' | wc -l) files"
