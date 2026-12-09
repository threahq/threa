FROM node:24-bookworm-slim

ARG APT_PACKAGES
ARG PYTHON_PACKAGES
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl python3 python3-pip jq $APT_PACKAGES \
  && pip install --no-cache-dir --break-system-packages $PYTHON_PACKAGES \
  && rm -rf /var/lib/apt/lists/*

RUN useradd --uid 10001 --create-home --shell /bin/sh sandbox \
  && mkdir -p /work/attachments \
  && chown -R sandbox:sandbox /work \
  && ln -s /opt/threa/threa /usr/local/bin/threa

WORKDIR /work
