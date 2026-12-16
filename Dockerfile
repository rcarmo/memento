FROM golang:1.26.12-bookworm@sha256:3b99e9aac875be108f84977411858dff8155b1ee26f154a4c025139f7b3353ff AS go-builder

ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
# Builder-only paths; the final runtime contract below is unchanged.
ENV GOCACHE=/tmp/memento-go/cache/go-build \
    GOMODCACHE=/tmp/memento-go/cache/go-mod \
    TMPDIR=/tmp/memento-go/runs/container-build/tmp \
    TMP=/tmp/memento-go/runs/container-build/tmp \
    TEMP=/tmp/memento-go/runs/container-build/tmp
RUN mkdir -p "$GOCACHE" "$GOMODCACHE" "$TMPDIR" /tmp/memento-go/build
COPY go.mod go.sum ./
COPY umcp/go.mod umcp/go.sum ./umcp/
RUN go mod download
COPY LICENSE NOTICE.md ./
COPY docs/attribution.md ./docs/attribution.md
COPY cmd ./cmd
COPY internal ./internal
COPY umcp ./umcp
COPY tools ./tools
COPY models/needle/memento-router.ndl /src/models/needle/memento-router.ndl
RUN case "$TARGETARCH" in \
        amd64) export GOAMD64=v1 ;; \
        arm64) ;; \
        *) echo "unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath -buildvcs=false \
        -ldflags="-s -w -X 'main.version=$VERSION' -X 'github.com/rcarmo/memento/internal/service.BuildVersion=$VERSION'" \
        -o /tmp/memento-go/build/memento-go ./cmd/memento-go \
    && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath -buildvcs=false \
        -ldflags="-s -w" -o /tmp/memento-go/build/memento-embed-go ./cmd/memento-embed-go \
    && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath -buildvcs=false \
        -ldflags="-s -w" -o /tmp/memento-go/build/memento-needle-go ./cmd/memento-needle-go \
    && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath -buildvcs=false \
        -ldflags="-s -w" -o /tmp/memento-go/build/memento-needle-model-go ./cmd/memento-needle-model-go \
    && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath -buildvcs=false \
        -ldflags="-s -w" -o /tmp/memento-go/build/memento-skill-import-go ./cmd/memento-skill-import-go \
    && /tmp/memento-go/build/memento-needle-model-go /src/models/needle/memento-router.ndl /tmp/memento-go/build/memento-router.nfp32 \
    && mkdir -p /tmp/memento-go/build/rootfs/var/lib/memento/tmp /tmp/memento-go/build/rootfs/models \
    && GOOS=linux GOARCH="$TARGETARCH" bash tools/package-notices.sh > /tmp/memento-go/build/THIRD-PARTY-NOTICES.txt

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab

ARG VERSION=dev
ARG COMMIT=unknown
ARG BUILD_DATE=unknown
LABEL org.opencontainers.image.title="Memento" \
    org.opencontainers.image.description="Pure-Go shared memory service for MCP agents" \
    org.opencontainers.image.source="https://github.com/rcarmo/memento" \
    org.opencontainers.image.version="$VERSION" \
    org.opencontainers.image.revision="$COMMIT" \
    org.opencontainers.image.created="$BUILD_DATE"

COPY --from=go-builder /tmp/memento-go/build/memento-go /usr/local/bin/memento-go
COPY --from=go-builder /tmp/memento-go/build/memento-embed-go /usr/local/bin/memento-embed-go
COPY --from=go-builder /tmp/memento-go/build/memento-embed-go /usr/local/bin/memento-embed
COPY --from=go-builder /tmp/memento-go/build/memento-needle-go /usr/local/bin/memento-needle-go
COPY --from=go-builder /tmp/memento-go/build/memento-needle-model-go /usr/local/bin/memento-needle-model-go
COPY --from=go-builder /tmp/memento-go/build/memento-skill-import-go /usr/local/bin/memento-skill-import-go
COPY --from=go-builder --chown=65532:65532 /tmp/memento-go/build/rootfs/ /
COPY --from=go-builder /src/LICENSE /usr/local/share/memento/LICENSE
COPY --from=go-builder /tmp/memento-go/build/THIRD-PARTY-NOTICES.txt /usr/local/share/memento/THIRD-PARTY-NOTICES.txt
COPY models/gte/gte-small.gtemodel /usr/local/share/memento/models/gte-small.gtemodel
COPY models/needle/memento-router.ndl /usr/local/share/memento/models/memento-router.ndl
COPY --from=go-builder /tmp/memento-go/build/memento-router.nfp32 /usr/local/share/memento/models/memento-router.nfp32
COPY models/needle/needle.model /usr/local/share/memento/models/needle.model

ENV MEMENTO_GTE_MODEL=/usr/local/share/memento/models/gte-small.gtemodel \
    MEMENTO_NEEDLE_MODEL=/usr/local/share/memento/models/memento-router.ndl \
    MEMENTO_NEEDLE_FP32_MODEL=/usr/local/share/memento/models/memento-router.nfp32 \
    MEMENTO_NEEDLE_WORKER=/usr/local/bin/memento-needle-go \
    MEMENTO_NEEDLE_TOKENIZER=/usr/local/share/memento/models/needle.model \
    TMPDIR=/var/lib/memento/tmp

USER 65532:65532
VOLUME ["/var/lib/memento", "/models"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5m --retries=3 \
    CMD ["/usr/local/bin/memento-go", "healthcheck", "--address", "127.0.0.1:8000", "--timeout", "2s"]
ENTRYPOINT ["/usr/local/bin/memento-go"]
CMD ["--config", "/etc/memento/config.json", "serve", "--http", "--host", "0.0.0.0", "--port", "8000", "--endpoint", "/mcp"]
