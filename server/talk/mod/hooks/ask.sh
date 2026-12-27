#!/bin/bash
# PermissionRequest hook of the voice agent's session: reports the request to
# the host, then waits for the host's answer. The dialog on screen stays usable
# meanwhile. Printing `{}` decides nothing and leaves the dialog to the user.
#
# The spool folder is the one this mod was copied into. `ask.<id>` exists for as
# long as the request waits; the host answers only while it does. Requests of
# several sub-agents can wait at once, so appends to `asks.jsonl` take a lock.
# Everything in the loop and the report is built into bash: a request can be
# longer than a command line may be, and the wait can last for hours.
spool=${CLAUDE_PLUGIN_ROOT%/*}
id=$(date +%s%N).$$
exec 9> "$spool/asks.lock" || exit 0
note() {
  flock 9
  # Milliseconds, as the mod's events have; the decimal sign is the locale's.
  local t=${EPOCHREALTIME/[.,]/}
  printf '{"t":%s,"type":"%s","askId":"%s"%s}\n' "${t%???}" "$1" "$id" "$2" >> "$spool/asks.jsonl"
  flock -u 9
}
trap 'rm -f "$spool/ask.$id"; note ask-killed ""; exit 0' TERM INT HUP
input=$(tr -d '\n')
: > "$spool/ask.$id" || exit 0
note ask ",\"request\":$input"
# A pipe nobody writes to: reading it with a time limit is a pause.
exec 8<> <(:)
while [ ! -s "$spool/answer.$id" ]; do
  # The host is gone and its folder with it.
  [ -e "$spool/ask.$id" ] || exit 0
  read -rt 0.05 -u 8
done
rm -f "$spool/ask.$id"
note ask-answered ""
cat "$spool/answer.$id"
rm -f "$spool/answer.$id"
