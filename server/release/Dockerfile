FROM ubuntu:24.04
RUN mkdir /data && chown 10001:10001 /data
COPY margin-service-desk /usr/local/bin/margin-service-desk
USER 10001:10001
ENV MARGIN_DESK_DATABASE=/data/service-desk.redb MARGIN_DESK_LISTEN=0.0.0.0:8790
ENTRYPOINT ["/usr/local/bin/margin-service-desk"]
