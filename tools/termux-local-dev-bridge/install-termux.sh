#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js missing. Install with: pkg install nodejs"; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "npm missing. Install with: pkg install nodejs"; exit 1; }
echo "Node: $(node --version)"
echo "npm:  $(npm --version)"
npm install --omit=optional --no-audit --no-fund
cat > run-server.sh <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ -z "${DEV_BRIDGE_ROOT:-}" ]; then
  echo "Set DEV_BRIDGE_ROOT to one trusted project directory." >&2
  exit 2
fi
exec node server.js
EOF
chmod +x run-server.sh
echo "Installed. Set DEV_BRIDGE_ROOT and run ./run-server.sh"
