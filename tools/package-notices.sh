#!/usr/bin/env bash
# Emit a deterministic notice file from the source and pinned linked modules.
# Also runs in the container's Go builder; emits no host paths.
set -euo pipefail
export LC_ALL=C
cd "$(dirname "${BASH_SOURCE[0]}")/.."
GO=${GO:-go}
emit() {
    printf '\n===== %s =====\n\n' "$1"
    cat "$2"
}
emit 'Memento attribution' NOTICE.md
emit 'Third-party provenance and model sources' docs/attribution.md
for path in internal/{assets,repository,sentencepiece}/licenses/* umcp/licenses/* \
    internal/service/graph_static/vendor/LICENSES.md \
    internal/service/editor_static/vendor/{NOTICE.txt,*-LICENSE.txt}; do
    emit "$path" "$path"
done
goroot=$($GO env GOROOT)
emit 'Go standard library: LICENSE' "$goroot/LICENSE"
emit 'Go standard library: PATENTS' "$goroot/PATENTS"
modules=$(CGO_ENABLED=0 "$GO" list -deps -f '{{with .Module}}{{if and (not .Main) .Version}}{{.Path}}@{{.Version}}{{"\t"}}{{.Dir}}{{end}}{{end}}' \
    ./cmd/{memento-go,memento-embed-go,memento-needle-go,memento-needle-model-go,memento-skill-import-go} | sed '/^$/d' | sort -u)
shopt -s nullglob nocaseglob
while IFS=$'\t' read -r name dir; do
    test -d "$dir"
    files=("$dir"/licen[sc]e* "$dir"/copying* "$dir"/notice* "$dir"/patents* "$dir"/copyright*)
    found=0
    for path in "${files[@]}"; do
        if [[ -f $path ]]; then
            emit "$name: ${path##*/}" "$path"
            found=1
        fi
    done
    if (( ! found )); then
        printf 'Missing licence for %s\n' "$name" >&2
        exit 1
    fi
done <<< "$modules"
