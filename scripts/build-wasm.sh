#!/bin/sh
# Rebuilds demo/bin/*.wasm from the anomalyco/blood sources. Usage: scripts/build-wasm.sh [app...]
# Needs blood 0.0.22, clang and wasm-ld with the wasm32 target, and node. Each build takes
# about a minute, 4 GB of memory and 1 GB of disk, which is deleted afterwards.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=${SANGUINE_WASM_WORK:-$HOME/.cache/sanguine-demo/build-wasm}
blood=${BLOOD:-$HOME/.blood/bin/blood}
tag=v0.0.22
[ $# -gt 0 ] || set -- $(node -p "require('$root/demo/bin/manifest.json').map(p => p.name).join(' ')")

mkdir -p "$work" "$root/demo/bin"
if [ ! -d "$work/blood" ]; then
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch $tag https://github.com/anomalyco/blood "$work/blood"
  # Folder listing and file locks, which std refuses on wasm, and no child process in bgrep.
  git -C "$work/blood" apply "$root/scripts/build-wasm.patch"
fi

# Blood's own fallback getenv always answers "not set".
cat > "$work/getenv.c" <<'C'
extern unsigned long long *__blood_environ;
char *getenv(const char *name) {
  for (unsigned long long *entry = __blood_environ; entry && *entry; entry++) {
    const char *at = (const char *)(unsigned)*entry, *key = name;
    while (*key && *key == *at) key++, at++;
    if (!*key && *at == '=') return (char *)at + 1;
  }
  return 0;
}
C
clang --target=wasm32-wasi -Os -ffreestanding -fno-builtin -c "$work/getenv.c" -o "$work/getenv.o"

# There is no wasi-libc here: missing libc symbols become `env` imports, answered by demo/wasi.js.
# The exports let wasi.js pass arguments and environment, which Blood's own _start leaves empty.
cat > "$work/wasm-ld" <<L
#!/bin/sh
exec wasm-ld "\$@" -z stack-size=8388608 --allow-undefined --export-memory --export=__main_argc_argv --export=__errno_location --export=malloc --export=__blood_environ "$work/getenv.o"
L
chmod +x "$work/wasm-ld"

for app; do
  echo "== $app"
  (cd "$work/blood/apps/$app" && BLOOD_WASM_LD="$work/wasm-ld" "$blood" build --release --opt s --target wasm32-wasi --db "$work/db-$app" -o "$work/$app.wasm") || { rm -rf "$work/db-$app"; exit 1; }
  rm -rf "$work/db-$app"
  install -m 644 "$work/$app.wasm" "$root/demo/bin/$app.wasm"
done

node - "$root/demo/bin/manifest.json" <<'J'
const fs = require('fs'), path = require('path'), file = process.argv[2]
const list = JSON.parse(fs.readFileSync(file))
for (const p of list) p.bytes = fs.statSync(path.join(path.dirname(file), p.file)).size
fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n')
J
