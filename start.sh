#!/usr/bin/env bash
# ─── Vanguard Protocol Bootstrap Script ───────────────────────────────
#
# Handles environment checks and launches Vanguard Protocol.
#
# Usage:
#   ./start.sh "Your problem statement"
#   ./start.sh "Your problem" --mode quick
#   ./start.sh "Your problem" --duo
#
# Prerequisites:
#   - Node.js >= 18
#   - ts-node (npm install -g ts-node) or npx

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RED_DIR="$SCRIPT_DIR"

# ── Color helpers ───────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m' # No Color

banner() {
  echo -e "${CYAN}${BOLD}"
  echo "  ⚔  Vanguard Protocol"
  echo -e "${NC}"
}

check_dependency() {
  local name="$1"
  local check_cmd="$2"
  local install_hint="$3"

  if ! eval "$check_cmd" &>/dev/null; then
    echo -e "${RED}✗ Missing dependency: ${BOLD}$name${NC}"
    echo -e "  ${YELLOW}Install with:${NC} $install_hint"
    return 1
  fi
  echo -e "  ${GREEN}✓${NC} $name"
  return 0
}

# ── Banner ──────────────────────────────────────────────────────────
banner

# ── Dependency Checks (runtime only — API keys validated at launch) ──
echo -e "${BOLD}Checking dependencies...${NC}"
FAILED=0

check_dependency "Node.js >= 18" \
  "node -e 'process.exit(parseInt(process.version.slice(1)) < 18 ? 1 : 0)'" \
  "Install from https://nodejs.org/" || FAILED=1

# Check for ts-node (via npx fallback)
if command -v ts-node &>/dev/null; then
  echo -e "  ${GREEN}✓${NC} ts-node"
elif command -v npx &>/dev/null; then
  echo -e "  ${GREEN}✓${NC} npx (will use npx ts-node)"
else
  echo -e "${RED}✗ Missing dependency: ${BOLD}npx/ts-node${NC}"
  echo -e "  ${YELLOW}Install with:${NC} npm install -g ts-node  OR  npm install"
  FAILED=1
fi

# Load .env if present (for any API keys — validated per-engine at session launch)
if [ -f "$RED_DIR/.env" ]; then
  export $(grep -v '^#' "$RED_DIR/.env" | xargs) 2>/dev/null || true
fi

if [ $FAILED -eq 1 ]; then
  echo ""
  echo -e "${RED}Dependency check failed. Fix the issues above and retry.${NC}"
  exit 1
fi

echo ""
echo -e "${GREEN}${BOLD}All checks passed. Launching council...${NC}"
echo ""

# ── Launch ──────────────────────────────────────────────────────────
CLI_PATH="$RED_DIR/cli.ts"

if [ ! -f "$CLI_PATH" ]; then
  echo -e "${RED}Error: CLI not found at $CLI_PATH${NC}"
  exit 1
fi

TS_NODE_CMD="npx ts-node"
if command -v ts-node &>/dev/null; then
  TS_NODE_CMD="ts-node"
fi

exec $TS_NODE_CMD --transpile-only "$CLI_PATH" "$@"
