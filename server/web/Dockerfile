FROM ubuntu:24.04 AS heart
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=amd64; digest=2342260e282edf0e2fcbe2edea5d29b1b3db7a94c1272bfe2d6b74e1d7792430 ;; \
      arm64) arch=arm64; digest=cc133abfdbdf8b06243acc96e038bbe8fa587f9c43665690aeabd27c228e3ada ;; \
      *) exit 1 ;; \
    esac; \
    curl --fail --location --retry 3 "https://github.com/anyproto/anytype-heart/releases/download/v0.51.16/js_v0.51.16_linux-${arch}.tar.gz" --output /tmp/heart.tar.gz; \
    echo "${digest}  /tmp/heart.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/heart.tar.gz -C /tmp grpc-server

FROM rust:1.93-bookworm AS upload
WORKDIR /build
COPY upload/ ./
RUN cargo build --locked --release

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /vault /config && chown 10001:10001 /vault
COPY --from=heart /tmp/grpc-server /usr/local/bin/anytypeHelper
COPY --from=upload /build/target/release/margin-upload /usr/local/bin/margin-upload
COPY run-worker.sh /usr/local/bin/run-worker
RUN sed -i 's/\r$//' /usr/local/bin/run-worker && chmod 755 /usr/local/bin/run-worker
USER 10001:10001
WORKDIR /vault
ENV HOME=/vault ANYTYPE_GATEWAY_ADDR=0.0.0.0:47800
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/bin/bash", "/usr/local/bin/run-worker"]
