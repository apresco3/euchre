#!/bin/zsh
# Launch from the project folder even when opened from Finder.
cd -- "${0:A:h}" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3.11 or newer is required. Install Python, then open this file again."
  read -r "reply?Press Return to close."
  exit 1
fi
if ! python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 11))'; then
  echo "The python3 on your PATH is too old. Python 3.11 or newer is required."
  read -r "reply?Press Return to close."
  exit 1
fi
echo "Starting your local table in your browser. Press Ctrl+C to stop."
python3 app.py --port 0 --open "$@"
