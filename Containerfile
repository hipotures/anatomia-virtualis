# Build context includes publishable assets/baked and assets/female.
# Produces a minimal, stateless linux/amd64 OCI image (static Rust musl binary + Alpine)
# suitable for unprivileged Proxmox LXC deployment via HomeStack or standalone OCI runtimes.
FROM docker.io/library/rust:1.99.0-alpine@sha256:0cce0a5e0e8ba67b455257a3a02a1d99005f382748789d6464460028810f1627 AS build
RUN apk add --no-cache musl-dev binutils
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
# An explicit musl target keeps static linking off host proc-macros; av-server + av-core are pure Rust.
RUN RUSTFLAGS="-C target-feature=+crt-static" cargo build --release --locked \
        --target x86_64-unknown-linux-musl -p av-server --bin av-server \
    && strip target/x86_64-unknown-linux-musl/release/av-server \
    && ! readelf -l target/x86_64-unknown-linux-musl/release/av-server | grep -q INTERP

# Proxmox detects Alpine and configures hosts/resolver files automatically.
FROM docker.io/library/alpine:3.24.2@sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6
RUN addgroup -g 10001 -S app && adduser -u 10001 -S -G app -H -s /sbin/nologin app \
    && mkdir -p /opt/anatomia-virtualis/web /opt/anatomia-virtualis/assets/baked

COPY --from=build --chmod=0755 /src/target/x86_64-unknown-linux-musl/release/av-server /usr/local/bin/av-server
COPY web /opt/anatomia-virtualis/web
COPY assets/baked /opt/anatomia-virtualis/assets/baked
COPY assets/female /opt/anatomia-virtualis/assets/female

# Verify the actual copied profile, file set and digests before packaging.
RUN av-server --baked-dir /opt/anatomia-virtualis/assets/baked \
    --female-dir /opt/anatomia-virtualis/assets/female --check-publishable

ARG AV_SOURCE_COMMIT
ENV AV_BIND=0.0.0.0:8080 \
    AV_DEMO_DIR=off \
    AV_SOURCE_COMMIT=${AV_SOURCE_COMMIT} \
    AV_WEB_DIR=/opt/anatomia-virtualis/web \
    AV_BAKED_DIR=/opt/anatomia-virtualis/assets/baked \
    AV_FEMALE_DIR=/opt/anatomia-virtualis/assets/female \
    RUST_LOG=info

EXPOSE 8080
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/av-server"]
