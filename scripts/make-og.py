#!/usr/bin/env python3
"""Export the share card from og.svg using the project's Playwright CLI."""
from pathlib import Path
from subprocess import run

root = Path(__file__).resolve().parents[1]
run([
    "node", "node_modules/@playwright/test/cli.js", "screenshot",
    "--viewport-size=1200,630", (root / "og.svg").as_uri(), "og.png",
], cwd=root, check=True)
