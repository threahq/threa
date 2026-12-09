#!/usr/bin/env bash


if command -v dockerd &>/dev/null && ! docker info &>/dev/null 2>&1; then
  HTTP_PROXY="${https_proxy}" HTTPS_PROXY="${https_proxy}" \
    dockerd --host unix:///var/run/docker.sock &>/tmp/dockerd.log &
  for i in $(seq 1 20); do
    docker info &>/dev/null 2>&1 && break
    sleep 0.5
  done
fi


if ! command -v gh &>/dev/null; then
  _gh_version=$(curl -sL -x "${https_proxy}" -H "Authorization: token ${GH_TOKEN}" \
    "https://api.github.com/repos/cli/cli/releases/latest" \
    | python3 -c "import sys,json; print(json.load(sys.stdin)['tag_name'].lstrip('v'))" 2>/dev/null)
  if [ -n "$_gh_version" ]; then
    curl -sL -x "${https_proxy}" -H "Authorization: token ${GH_TOKEN}" \
      "https://github.com/cli/cli/releases/download/v${_gh_version}/gh_${_gh_version}_linux_amd64.tar.gz" \
      -o /tmp/gh.tar.gz \
      && tar -xzf /tmp/gh.tar.gz -C /tmp \
      && cp "/tmp/gh_${_gh_version}_linux_amd64/bin/gh" /usr/local/bin/gh \
      && rm -rf /tmp/gh.tar.gz "/tmp/gh_${_gh_version}_linux_amd64"
  fi
fi


touch /tmp/.claude-code-web
exit 0
