#!/usr/bin/env bash
set -euo pipefail
umask 077
rev="${1:?Supply a full Git revision}"
[[ "$rev" =~ ^[a-f0-9]{40}$ ]]
dest="$(cd "$(dirname "$0")" && pwd)"
git -C /workspace/line archive "$rev" workers/line-reply MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay MemberWebsocket-dev/supabase/functions/_shared MemberWebsocket-dev/supabase/migrations | tar -x -C "$dest"
cd "$dest/workers/line-reply"
export PYTHON=/workspace/scratch/line-v5/bin/python LINE_OCR_MODEL=/workspace/scratch/assets OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MAGICK_THREAD_LIMIT=1
printf 'Revision %s\n' "$rev"
date -u
"$PYTHON" --version
node --version
uname -srmo
magick -version | head -1
cat /sys/fs/cgroup/cpu.max
"$PYTHON" -B -c 'from importlib.metadata import version; print({k:version(k) for k in ("numpy","opencv-python-headless","mobilerun-core","mobilerun-sdk")})'
sha256sum requirements.lock *.py test_transport.cjs ../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/{recognition,oa-confirmation}.mjs ../../MemberWebsocket-dev/supabase/migrations/*mobilerun_recognition*.sql > "$dest"/hashes.txt
sha256sum -c "$dest"/hashes.txt
sha256sum "$LINE_OCR_MODEL"/{inference.onnx,config.json}
for file in $(cut -c67- "$dest"/hashes.txt); do
    path="$(realpath --relative-to="$dest" "$file")"
    cmp "$file" <(git -C /workspace/line show "$rev:$path")
done
run_test() {
   local label=$1
   shift
   local status=0
   {
      printf 'Revision %s\n' "$rev"
      date -u
      printf 'Command '
      printf '%q ' "$@"
      printf '\n'
      "$@" || status=$?
      date -u
      printf 'Exit code %s\n' "$status"
   } > "$dest/$label.log" 2>&1
   printf '%s\n' "$label"
   tail -n 11 "$dest/$label.log"
   if (( status )); then fail=1; fi
}
fail=0
for n in 1 2 3; do
   run_test "unittest-$n" "$PYTHON" -B -m unittest -v
   run_test "bridge-$n" node --test test_transport.cjs
done
cd "$dest"
"$PYTHON" -B inspect-contract.py | tee inspect-contract.log
exit "$fail"
