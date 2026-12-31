"""
Run once, from the backend folder:   python update_email_action.py

Connects automations/tasks.py to automations/email_action.py. It changes only
the place where the "Send an email" action runs, and keeps a copy of the old
file next to it. Running it again does nothing.
"""
import re
import shutil
import sys
from pathlib import Path

path = Path(__file__).resolve().parent / "automations" / "tasks.py"
if not path.exists():
    sys.exit(f"Not found: {path}. Put this file in the backend folder and run it there.")
if not (path.parent / "email_action.py").exists():
    sys.exit("automations/email_action.py is missing. Copy it first, then run this again.")

raw = path.read_bytes().decode("utf-8")
if "email_action" in raw:
    sys.exit("Already done, nothing was changed.")

OLD = re.compile(r'^(?P<i>[ \t]+)_send_email\((?P<args>db, task, cfg[^)\n]*)\)[ \t]*(?P<nl>\r?\n)[ \t]+return \{"sent": True\}', re.M)
new, count = OLD.subn(
    lambda m: f'{m["i"]}from automations.email_action import send{m["nl"]}'
              f'{m["i"]}return await asyncio.to_thread(send, {m["args"]})', raw)
if count != 1 or not re.search(r"^import asyncio\b", raw, re.M):
    sys.exit("This tasks.py looks different from the expected one, so nothing was changed. Send it to Claude.")
compile(new, str(path), "exec")
shutil.copy2(path, path.with_name("tasks.py.before-email"))
path.write_bytes(new.encode("utf-8"))
print("Done. The old file is kept as automations/tasks.py.before-email")
