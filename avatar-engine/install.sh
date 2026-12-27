#!/bin/bash
# The part of the installation that runs inside the Linux of the app. server/setup/face.ts calls it one step after the other; how to install by
# hand is in README.md.
#
#   install.sh <root> has                                       prints the checksum of every file of files.json that is in, one to a line
#   install.sh <root> python <archive> <sha256>
#   install.sh <root> package <wheel> <sha256> [<name>...]      without the files that have one of these names, in which * stands for anything
#   install.sh <root> file <file> <sha256> <path below root>
#   install.sh <root> engines [--again]                         makes the engines for this graphics card
#   install.sh <root> trial                                     draws a few pictures with all of it
#
# It works only with files that lie there already, checks each by its SHA-256, and needs no network and no root. <root> may begin with ~/.
# Every step can be broken off and called again. What is in is noted in <root>/files under its checksum, and only once all of it is there.
#
# stdin has to be a pipe that stays open: when whoever called this closes it or ends, everything that was started here ends as well.
# The exit code is 3 when the last line on stderr is a sentence for the user.
set -euo pipefail

# In a process group of its own, so that all of it can be ended at once.
read -r _ _ _ _ group _ < "/proc/$$/stat"
[ "$group" = $$ ] || exec setsid --wait bash "$0" "$@"

exec 3<&0 < /dev/null
{ while read -r _; do :; done; kill -KILL 0; } <&3 > /dev/null 2>&1 &
watcher=$!
exec 3<&-
trap 'kill "$watcher" 2> /dev/null || true' EXIT

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${1/#\~/$HOME}"
STEP="$2"
shift 2
NOTES="$ROOT/files"
ENV="$ROOT/ditto/env"
PYTHON=("$ENV/bin/python" -I -B)

# The user's own tokens and settings are not for this.
unset HF_TOKEN HUGGING_FACE_HUB_TOKEN
export PIP_CONFIG_FILE=/dev/null

refuse() {
  echo "$1" >&2
  exit 3
}

# $1 a file, $2 the checksum it has to have, $3 its name
right() {
  [ "$(sha256sum < "$1" | cut -d' ' -f1)" = "$2" ] || refuse "$3 is not the file that this app expects, so it was not used."
}

# Take back every note that says that a path is there, before something else gets this place. $1 the path below root
forget() {
  local note
  for note in "$NOTES"/*; do
    if [ -f "$note" ] && [ "$(cat "$note")" = "$1" ]; then rm -f "$note"; fi
  done
}

# $1 the checksum of what is in now, $2 the path below root that is there because of it
note() {
  forget "$2"
  mkdir -p "$NOTES"
  # A PC that goes off now must not leave a note of something that never reached the disk.
  sync -f "$ROOT"
  echo "$2" > "$NOTES/$1.new"
  mv "$NOTES/$1.new" "$NOTES/$1"
}

mkdir -p "$ROOT/ditto"
case "$STEP" in
  has)
    for one in "$NOTES"/*; do
      if [ -f "$one" ] && [ -s "$ROOT/$(cat "$one")" ]; then basename "$one"; fi
    done
    ;;
  python)
    right "$1" "$2" "${1##*/}"
    rm -rf "$ENV.new"
    mkdir "$ENV.new"
    # GNU tar takes no name that leads out of the folder.
    tar -xzf "$1" -C "$ENV.new" --strip-components=1
    "$ENV.new/bin/python" -I -B -m pip --version > /dev/null
    rm -rf "$ENV"
    mv "$ENV.new" "$ENV"
    note "$2" ditto/env/bin/python
    ;;
  package)
    info="$("${PYTHON[@]}" "$HERE/wheel.py" "$@")"
    note "$2" "${info#"$ROOT/"}"
    ;;
  file)
    case "/$3/" in *//* | */../* | */./*) refuse "$3 is no place for a file." ;; esac
    mkdir -p "$(dirname "$ROOT/$3")"
    # The copy is what is checked, because that is what is used.
    cp "$1" "$ROOT/$3.new"
    right "$ROOT/$3.new" "$2" "${1##*/}"
    mv "$ROOT/$3.new" "$ROOT/$3"
    note "$2" "$3"
    ;;
  engines) nice -n 10 "${PYTHON[@]}" "$HERE/engines.py" --root "$ROOT" "$@" ;;
  trial) "${PYTHON[@]}" "$HERE/trial.py" --root "$ROOT" ;;
  *) refuse "There is no step called $STEP." ;;
esac
