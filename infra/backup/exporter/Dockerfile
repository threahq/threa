FROM postgres:17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends age ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 export.sh /usr/local/bin/export.sh
USER postgres
ENTRYPOINT ["/usr/bin/timeout","--kill-after=60s","90m","/usr/local/bin/export.sh"]
