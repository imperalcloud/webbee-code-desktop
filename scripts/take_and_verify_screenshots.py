#!/usr/bin/env python3
"""
Webbee Code Desktop — Screenshot capture and visual layout verification.
Delegates to Chrome DevTools Protocol (CDP) runner in take_and_verify_screenshots.cjs.
Verifies 15 unique multi-viewport screenshots, 0 console errors, and no horizontal overflow.
"""

import subprocess
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
CJS_SCRIPT = BASE_DIR / "scripts" / "take_and_verify_screenshots.cjs"

if not CJS_SCRIPT.exists():
    print(f"Error: CDP runner script not found at {CJS_SCRIPT}")
    sys.exit(1)

res = subprocess.run(["node", str(CJS_SCRIPT)], cwd=str(BASE_DIR))
sys.exit(res.returncode)
