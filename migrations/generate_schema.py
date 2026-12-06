#!/usr/bin/env python3
"""Generate the SQLite schema copy from the single complete migration."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=Path(__file__).resolve().parent/'001_schema.sql'
text=source.read_text()
marker='\n'.join(text.splitlines()[1:])+'\n'
(root/'schema.sql').write_text(marker)
