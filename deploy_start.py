"""Prepare the persistent mount, drop privileges, migrate once and serve."""
import os
from pathlib import Path
import pwd

data = Path(os.environ.get('ATLAS_DATA_DIR', '/data'))
data.mkdir(parents=True, exist_ok=True)
if os.getuid() == 0:
    account = pwd.getpwnam('atlas')
    os.chown(data, account.pw_uid, account.pw_gid)
    os.setgroups([])
    os.setgid(account.pw_gid)
    os.setuid(account.pw_uid)

os.execvp('gunicorn', ['gunicorn', '--bind', '0.0.0.0:' + os.environ.get('PORT', '8000'),
                     '--workers', '1', '--threads', '4', '--timeout', '180', 'bootstrap_app:application'])
