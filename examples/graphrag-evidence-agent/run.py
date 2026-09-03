#!/usr/bin/env python3
"""Portable launcher for Rodya's Node-based evidence graph CLI."""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CLI = os.path.abspath(os.path.join(HERE, "..", "..", "extensions", "evidence-graph", "cli.cjs"))

if __name__ == "__main__":
    raise SystemExit(subprocess.call(["node", CLI, *sys.argv[1:]]))
