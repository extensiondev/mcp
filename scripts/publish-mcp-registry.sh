#!/usr/bin/env bash
set -euo pipefail

REGISTRY="${MCP_REGISTRY_URL:-https://registry.modelcontextprotocol.io}"
PUBLISHER_DIR="${RUNNER_TEMP:-/tmp}/mcp-publisher"
PUBLISHER_VERSION="1.8.21"

PKG_NAME="$(node -p 'require("./package.json").name')"
PKG_VERSION="$(node -p 'require("./package.json").version')"
PKG_MCP_NAME="$(node -p 'require("./package.json").mcpName || ""')"
SERVER_NAME="$(node -p 'require("./server.json").name')"
SERVER_VERSION="$(node -p 'require("./server.json").version')"

if [ "$SERVER_VERSION" != "$PKG_VERSION" ]; then
  echo "server.json says $SERVER_VERSION and package.json says $PKG_VERSION." >&2
  echo "The registry listing is what an agent reads before it installs anything, so it may never announce a version this repository is not shipping." >&2
  exit 1
fi

node -e '
  const server = require("./server.json");
  const expected = process.argv[1];
  for (const pkg of server.packages || []) {
    if (pkg.version !== expected) {
      console.error(`server.json packages[] entry ${pkg.identifier} pins ${pkg.version}, not ${expected}`);
      process.exit(1);
    }
  }
' "$PKG_VERSION"

if [ "$SERVER_NAME" != "$PKG_MCP_NAME" ]; then
  echo "server.json is named $SERVER_NAME but package.json mcpName is ${PKG_MCP_NAME:-<unset>}." >&2
  echo "The registry proves ownership of an npm package by reading mcpName off the published tarball; the two must agree or the publish is rejected." >&2
  exit 1
fi

# npm took longer than 150 s to serve 10.10.0 on 2026-09-25 and the release's
# listing step gave up while the tarball was already out; the repair lane had
# to publish it. Twelve minutes covers every propagation seen so far.
NPM_WAIT_ATTEMPTS=24
NPM_WAIT_SECONDS=30
echo "Waiting for npm to serve $PKG_NAME@$PKG_VERSION with mcpName $SERVER_NAME (up to $((NPM_WAIT_ATTEMPTS * NPM_WAIT_SECONDS)) s)"
PUBLISHED_MCP_NAME=""
for attempt in $(seq 1 "$NPM_WAIT_ATTEMPTS"); do
  PUBLISHED_MCP_NAME="$(npm view "$PKG_NAME@$PKG_VERSION" mcpName --registry https://registry.npmjs.org/ 2>/dev/null || true)"
  if [ -n "$PUBLISHED_MCP_NAME" ]; then break; fi
  echo "  attempt $attempt of $NPM_WAIT_ATTEMPTS: not visible yet, retrying in ${NPM_WAIT_SECONDS}s"
  sleep "$NPM_WAIT_SECONDS"
done

if [ "$PUBLISHED_MCP_NAME" != "$SERVER_NAME" ]; then
  echo "npm serves mcpName '${PUBLISHED_MCP_NAME:-<nothing>}' for $PKG_NAME@$PKG_VERSION, expected '$SERVER_NAME'." >&2
  echo "Publish the npm package first: the registry validates the listing against the tarball, and a listing that points at a version npm does not serve is worse than a stale one." >&2
  exit 1
fi

mkdir -p "$PUBLISHER_DIR"
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')"
PUBLISHER_ARCHIVE="mcp-publisher_${OS}_${ARCH}.tar.gz"

case "${OS}_${ARCH}" in
  linux_amd64) PUBLISHER_SHA256="ca2e5b24e8fc2718be4bb58ab086b39b7d60c79840c24b2057bc3f36d6ab2a59" ;;
  linux_arm64) PUBLISHER_SHA256="5ee87144125cd110c87901a464adad49c56ab10476ad86f66ba80c2d7425dfe7" ;;
  darwin_amd64) PUBLISHER_SHA256="f21a410b51bf75f0a9f304cb70b27aa010fdb2961be9888cfdceec991b697160" ;;
  darwin_arm64) PUBLISHER_SHA256="6b4b18b59c111931361c34bfb27722cd0d41863ca16ada13d4823f25adf65fb7" ;;
  *)
    echo "No pinned mcp-publisher $PUBLISHER_VERSION checksum for ${OS}_${ARCH}." >&2
    echo "Add its line from registry_${PUBLISHER_VERSION}_checksums.txt on the release page before publishing from this machine." >&2
    exit 1
    ;;
esac

curl -fsSL -o "$PUBLISHER_DIR/$PUBLISHER_ARCHIVE" \
  "https://github.com/modelcontextprotocol/registry/releases/download/v${PUBLISHER_VERSION}/$PUBLISHER_ARCHIVE"

if command -v sha256sum >/dev/null 2>&1; then
  DOWNLOADED_SHA256="$(sha256sum "$PUBLISHER_DIR/$PUBLISHER_ARCHIVE" | cut -d " " -f 1)"
else
  DOWNLOADED_SHA256="$(shasum -a 256 "$PUBLISHER_DIR/$PUBLISHER_ARCHIVE" | cut -d " " -f 1)"
fi

if [ "$DOWNLOADED_SHA256" != "$PUBLISHER_SHA256" ]; then
  echo "$PUBLISHER_ARCHIVE $PUBLISHER_VERSION has SHA-256 $DOWNLOADED_SHA256, expected $PUBLISHER_SHA256." >&2
  echo "The publisher signs in as this repository, so a download that does not match the release's own checksum is never run." >&2
  exit 1
fi

tar xzf "$PUBLISHER_DIR/$PUBLISHER_ARCHIVE" -C "$PUBLISHER_DIR" mcp-publisher

"$PUBLISHER_DIR/mcp-publisher" login github-oidc
"$PUBLISHER_DIR/mcp-publisher" publish

echo "Reading the listing back from $REGISTRY"
curl -fsSL "$REGISTRY/v0.1/servers?search=$SERVER_NAME&version=latest" > "$PUBLISHER_DIR/listing.json"
node -e '
  const fs = require("node:fs");
  const [file, name, version] = process.argv.slice(1);
  const body = JSON.parse(fs.readFileSync(file, "utf8"));
  const meta = "io.modelcontextprotocol.registry/official";
  const latest = (body.servers || []).find(
    (entry) => entry.server?.name === name && entry._meta?.[meta]?.isLatest,
  );
  if (!latest) {
    console.error(`${name} has no entry flagged isLatest in the registry response`);
    process.exit(1);
  }
  if (latest.server.version !== version) {
    console.error(
      `the registry still serves ${latest.server.version} as latest for ${name}, not ${version}`,
    );
    process.exit(1);
  }
  console.log(`${name} is live at ${version}: ${latest.server.description}`);
' "$PUBLISHER_DIR/listing.json" "$SERVER_NAME" "$PKG_VERSION"
