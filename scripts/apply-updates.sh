#!/usr/bin/env bash
# Hangout: apply update patches from the updates/ folder.
#
#   ./scripts/apply-updates.sh          apply every updates/*.patch (in name order)
#   ./scripts/apply-updates.sh --push   ...and then run "git push"
#
# Each patch becomes one git commit. Applied patches are moved to updates/applied/.
# Works with macOS's bash 3.2 and Linux.

set -u

PUSH=0
for arg in "$@"; do
  case "$arg" in
    --push) PUSH=1 ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "Unknown option: $arg (use --push or --help)"; exit 2 ;;
  esac
done

say()  { printf '%s\n' "$*"; }
fail() { printf '\n✖ %s\n' "$*"; exit 1; }

# --- go to the project folder (the parent of scripts/) ---
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd) || fail "Could not find the script folder."
cd "$SCRIPT_DIR/.." || fail "Could not open the project folder."
ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || fail "This folder is not a git repository: $(pwd)"
cd "$ROOT" || exit 1

INBOX="updates"
DONE="updates/applied"
mkdir -p "$INBOX" "$DONE" || fail "Could not create the $INBOX/ folder."

# --- collect patches (sorted by name; the glob is sorted already) ---
PATCHES=()
for f in "$INBOX"/*.patch; do
  [ -f "$f" ] && PATCHES+=("$f")
done
if [ ${#PATCHES[@]} -eq 0 ]; then
  say "No updates to apply: there are no .patch files in $INBOX/."
  say "Save the patch file(s) you received into the '$INBOX' folder and run this again."
  exit 0
fi

# --- refuse to run with uncommitted changes to tracked files ---
git update-index -q --refresh >/dev/null 2>&1
if ! git diff --quiet || ! git diff --cached --quiet; then
  say "✖ You have changes to project files that are not committed yet:"
  say ""
  git status --short --untracked-files=no
  say ""
  say "Applying updates on top of them could mix things up, so nothing was changed."
  say "  See the changes:          git diff"
  say "  Put them aside for now:   git stash      (bring them back later with: git stash pop)"
  say "  Or keep them:             git commit -am \"My changes\""
  say "Then run this script again."
  exit 1
fi

# --- a git identity for the commits (the user's own if they have one) ---
GIT_ID=()
if [ -z "$(git config user.name 2>/dev/null)" ] || [ -z "$(git config user.email 2>/dev/null)" ]; then
  GIT_ID=(-c user.name=Hangout -c user.email=hangout@localhost)
fi
g() { if [ ${#GIT_ID[@]} -gt 0 ]; then git "${GIT_ID[@]}" "$@"; else git "$@"; fi; }

APPLIED=()
SKIPPED=()
NEED_NPM=0
LOG=$(mktemp "${TMPDIR:-/tmp}/hangout-update.XXXXXX") || fail "Could not create a temporary file."
trap 'rm -f "$LOG"' EXIT

touches_package_json() {
  grep -Eq '^(diff --git a/package\.json |\+\+\+ b/package\.json$|--- a/package\.json$)' "$1"
}

RECENT_IDS=""
already_committed() {
  local id
  id=$(git patch-id --stable < "$1" 2>/dev/null | awk 'NR==1 {print $1}')
  [ -n "$id" ] || return 1
  if [ -z "$RECENT_IDS" ]; then
    RECENT_IDS=$(git log -p --no-merges -n 300 HEAD 2>/dev/null | git patch-id --stable 2>/dev/null | awk '{print $1}')
    [ -n "$RECENT_IDS" ] || RECENT_IDS="none"
  fi
  printf '%s\n' "$RECENT_IDS" | grep -qx "$id"
}

move_done() {
  local f="$1" name dest
  name=$(basename "$f")
  dest="$DONE/$name"
  if [ -e "$dest" ]; then dest="$DONE/$(date +%Y%m%d-%H%M%S)-$name"; fi
  mv "$f" "$dest"
}

stop_with_error() {
  local name="$1"
  say ""
  say "✖ The update \"$name\" could not be applied. Nothing was changed by it."
  say ""
  say "----- error -----"
  cat "$LOG"
  say "-----------------"
  say ""
  say "Please copy the error above and send it to Claude, together with the file name"
  say "\"$name\". It stays in the $INBOX/ folder. Later updates were not applied either."
  if [ ${#APPLIED[@]} -gt 0 ]; then
    say "(Updates applied before this one are kept: ${APPLIED[*]})"
  fi
  exit 1
}

for f in "${PATCHES[@]}"; do
  name=$(basename "$f")
  say "→ $name"
  HEAD_BEFORE=$(git rev-parse HEAD 2>/dev/null)

  # already applied? (the reverse patch applies cleanly, or the same change is
  # already one of the recent commits, even if later commits touched those lines)
  if git apply --reverse --check "$f" >/dev/null 2>&1 || already_committed "$f"; then
    move_done "$f"
    SKIPPED+=("$name")
    say "  already applied — moved to $DONE/"
    continue
  fi

  if head -n 1 "$f" | grep -q '^From '; then
    # git format-patch mail: keeps the original message and author
    if ! g am -3 "$f" >"$LOG" 2>&1; then
      git am --abort >/dev/null 2>&1
      git reset -q --hard "$HEAD_BEFORE" >/dev/null 2>&1
      stop_with_error "$name"
    fi
  else
    # plain diff
    if ! git apply -3 --index "$f" >"$LOG" 2>&1; then
      git reset -q --hard "$HEAD_BEFORE" >/dev/null 2>&1
      stop_with_error "$name"
    fi
    if ! g commit -q -m "Update: $name" >"$LOG" 2>&1; then
      git reset -q --hard "$HEAD_BEFORE" >/dev/null 2>&1
      stop_with_error "$name"
    fi
  fi

  RECENT_IDS=""   # history changed; recompute on next check
  touches_package_json "$f" && NEED_NPM=1
  move_done "$f"
  APPLIED+=("$name")
  say "  applied ✔"
done

say ""
say "========== Summary =========="
say "Applied:          ${#APPLIED[@]}"
for n in ${APPLIED[@]+"${APPLIED[@]}"}; do say "  ✔ $n"; done
if [ ${#SKIPPED[@]} -gt 0 ]; then
  say "Already applied:  ${#SKIPPED[@]}"
  for n in "${SKIPPED[@]}"; do say "  • $n"; done
fi
say "Patch files were moved to $DONE/."

if [ "$PUSH" -eq 1 ] && [ ${#APPLIED[@]} -gt 0 ]; then
  say ""
  say "Pushing to GitHub…"
  if git push; then say "Pushed ✔"; else say "✖ git push failed (see above). Your updates are still applied locally."; fi
fi

if [ ${#APPLIED[@]} -gt 0 ]; then
  say ""
  say "Next steps:"
  if [ "$NEED_NPM" -eq 1 ]; then
    say "  1. This update changed package.json, so run:   npm install"
    say "  2. Restart the server:  stop it (Ctrl+C) and run  npm start  (or  npm run share)"
  else
    say "  • Restart the server:  stop it (Ctrl+C) and run  npm start  (or  npm run share)"
  fi
  say "  • On the Linux laptop service:  sudo systemctl restart hangout"
  if [ "$PUSH" -eq 0 ]; then
    say "  • To send the updates to GitHub:  git push   (or run this script with --push)"
  fi
fi
exit 0
