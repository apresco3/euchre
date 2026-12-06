"""Record the exact bot/rules source and fitted models used for a new run."""

from hashlib import sha256
from pathlib import Path
import platform


def provenance():
    root=Path(__file__).resolve().parent.parent
    files=sorted(path for folder in ("agents","engine") for path in (root/folder).iterdir()
                 if path.suffix in (".py",".json"))
    digest=sha256()
    for path in files:
        digest.update(str(path.relative_to(root)).encode()+b"\0"+path.read_bytes()+b"\0")
    return {"bot_rules_models_sha256":digest.hexdigest(),"python":platform.python_version(),
            "platform":platform.platform()}
