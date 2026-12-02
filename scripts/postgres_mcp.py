"""Run the course PostgreSQL MCP inside the backend Docker environment."""
from pathlib import Path
import subprocess
import sys
root = Path(__file__).resolve().parents[1]
result = subprocess.run(["docker", "compose", "exec", "-T", "nestjs-api", "node", "scripts/postgres-mcp.cjs"], cwd=root / "nestjs-project")
sys.exit(result.returncode)
