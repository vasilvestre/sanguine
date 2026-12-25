// bdu, Anomaly's disk usage explorer, built from the Blood repository.
// Blood breaks between releases: the compiler and the source are pinned to the same tag.
const version = "0.0.23"
export default thorn.build({
  name: "bdu",
  version,
  source: { url: `https://github.com/anomalyco/blood/archive/refs/tags/v${version}.tar.gz` },
  requires: [thorn.import("libc")],
  tools: [thorn.import("blood-bin@0.0.23"), thorn.import("clang-bootstrap"), thorn.import("coreutils")],
  script: `
    export BLOOD_JOBS="$THORN_CORES"
    mkdir -p "$out/bin" "$out/share/licenses/bdu"
    blood build bdu.main -o "$out/bin/bdu"
    "$out/bin/bdu" --version
    cp LICENSE "$out/share/licenses/bdu/"
  `,
})
