// Hemalith's note engine and command line, without its Electron desktop.
// Hemalith pins its Blood release: change both versions together.
const version = "0.8.1"
const blood = thorn.build({
  name: "blood-packages",
  version: "0.0.20",
  source: { url: "https://github.com/anomalyco/blood/archive/refs/tags/v0.0.20.tar.gz" },
  tools: [thorn.import("coreutils")],
  script: `
    mkdir -p "$out/pkg/ui"
    for p in ansi fuzzy md regex yaml ui/tokens; do cp -R "pkg/$p" "$out/pkg/$p"; done
    cp LICENSE "$out/"
  `,
})
// blood-bin@0.0.20 rejects its own standard library once Thorn has patched it (anomalyco/thorn#6),
// so this uses the official release archive untouched.
const release = "https://github.com/anomalyco/blood/releases/download/v0.0.20"
const compiler = thorn.build({
  name: "blood-release",
  version: "0.0.20",
  source: { url: `${release}/blood-0.0.20-linux-x86_64.tar.gz`, checksums: `${release}/SHA256SUMS.txt`, strip: 0 },
  tools: [thorn.import("coreutils")],
  script: `mkdir -p "$out"; cp -R blood std-store share LICENSE "$out/"`,
})
export default thorn.build({
  name: "hemalith",
  version,
  source: { url: `https://github.com/pb3975/Hemalith/archive/refs/tags/v${version}.tar.gz` },
  requires: [thorn.import("libc")],
  tools: [thorn.import("libc"), thorn.import("clang-bootstrap"), thorn.import("coreutils")],
  env: { PACKAGES: blood.path(), COMPILER: compiler.path() },
  script: `
    export BLOOD_JOBS="$THORN_CORES"
    cp -R "$PACKAGES/pkg" pkg
    chmod -R u+w pkg
    rm package.lock
    sed -i 's/, source: .Blood//; s/, source: .Path { path: "writing" }//' package.blood
    printf '%s\\n' 'Workspace { members: [".", "writing", "pkg/ansi", "pkg/fuzzy", "pkg/md", "pkg/regex", "pkg/yaml", "pkg/ui/tokens"], toolchain: "0.0.20" }' > workspace.blood
    mkdir -p "$out/bin" "$out/share/licenses/hemalith"
    "$COMPILER/blood" build hemalith.main -o "$out/bin/hemalith-cli"
    cp LICENSE "$out/share/licenses/hemalith/LICENSE"
    cp "$PACKAGES/LICENSE" "$out/share/licenses/hemalith/LICENSE.blood"
  `,
})
