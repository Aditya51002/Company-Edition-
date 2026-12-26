"""CI installs only requirements.lock, so it must still meet what requirements.txt asks for."""
import re
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

ROOT = Path(__file__).resolve().parents[1]


def unmet(requirements: list[str], lock: str) -> list[str]:
    pins = {canonicalize_name(n): v for n, v in re.findall(r"^([\w.-]+)==([^\s;\\]+)", lock, re.M)}
    wanted = [Requirement(line) for line in requirements if line.strip() and not line.startswith("#")]
    return [str(r) for r in wanted if canonicalize_name(r.name) not in pins or pins[canonicalize_name(r.name)] not in r.specifier]


def test_lock_meets_requirements():
    lines = (ROOT / "requirements.txt").read_text().splitlines()
    lock = (ROOT / "requirements.lock").read_text()
    assert unmet(lines, lock) == [], "rebuild requirements.lock (command at the top of it)"
    # The check itself notices a missing package and a raised minimum.
    assert unmet(["not-locked>=1", "fastapi>=999"], lock) == ["not-locked>=1", "fastapi>=999"]
