# The OpenBoard server image. Build it from the repository root, since it needs core/ and AGENTS.md
# (the agent guide built into the binary):
#
#   docker build -f server/Dockerfile -t openboard-server .
#
# It holds `openboard-server` and the `openboard` command, for maintenance from the container's console.
# Data lives in /data: mount a folder there (on Unraid, /mnt/user/appdata/openboard).

FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY AGENTS.md ./
COPY core ./core
COPY server ./server
RUN cd server && cargo build --release --locked \
 && cd ../core && cargo build --release --locked --bin openboard \
 && strip /src/core/target/release/openboard

# Distroless: glibc and certificates, no shell or package manager.
FROM gcr.io/distroless/cc-debian12
COPY --from=build /src/server/target/release/openboard-server /usr/local/bin/openboard-server
COPY --from=build /src/core/target/release/openboard /usr/local/bin/openboard
# Inside the container the server listens on every interface, so the Newt container on the same Docker
# network can reach it. Publish no ports: Newt is the only way in.
ENV OPENBOARD_DATA=/data \
    OPENBOARD_API_ADDR=0.0.0.0:8410 \
    OPENBOARD_MCP_ADDR=0.0.0.0:8411 \
    OPENBOARD_STORE=/data/OpenBoard.sqlite
VOLUME /data
EXPOSE 8410 8411
HEALTHCHECK --interval=30s --timeout=5s CMD ["openboard-server", "healthcheck"]
ENTRYPOINT ["openboard-server"]
CMD ["serve"]
