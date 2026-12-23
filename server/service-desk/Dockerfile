FROM rust:1.93-bookworm AS build
WORKDIR /build
COPY Cargo.lock Cargo.toml ./
COPY src ./src
RUN cargo build --locked --release

FROM debian:bookworm-slim
RUN mkdir /data && chown 10001:10001 /data
COPY --from=build /build/target/release/margin-service-desk /usr/local/bin/margin-service-desk
USER 10001:10001
ENV MARGIN_DESK_DATABASE=/data/service-desk.redb MARGIN_DESK_LISTEN=0.0.0.0:8790
ENTRYPOINT ["/usr/local/bin/margin-service-desk"]
