"""Linux PRE only. Called by trusted custody, never by a request or CLI.

Custody supplies reviewed self-contained Node modules and independent pins.
It also owns the private provision of each supervisor's local dependencies.
No configuration files, environment variables or credential lookup here.
"""

import hashlib
import os
import re
import socket
import stat
import subprocess
import sys
import time
from dataclasses import dataclass
from threading import Event

# Popen has already dropped privileges, removed supplementary groups and
# closed unrelated descriptors. No Python preexec_fn in a threaded parent.
_BOOT = """
import os, sys
fd = int(sys.argv[1])
os.dup2(fd, 3, inheritable=True)
if fd != 3:
    os.close(fd)
os.set_inheritable(3, True)
os.execv(sys.argv[2], [sys.argv[2], '--input-type=module', '-'])
"""


@dataclass(frozen=True)
class Supervisor:
    uid: int
    gid: int
    module: bytes
    sha256: str


def _check(peer: Supervisor) -> None:
    if (type(peer.uid) is not int or type(peer.gid) is not int or
            min(peer.uid, peer.gid) < 1 or max(peer.uid, peer.gid) >= 2**32 - 1 or
            type(peer.module) is not bytes or
            not peer.module or hashlib.sha256(peer.module).hexdigest() != peer.sha256):
        raise ValueError("Invalid PRE supervisor")


def _start(peer: Supervisor, endpoint: socket.socket, node: str):
    # Deliver the exact verified bytes on stdin. No paths to replace or shared
    # files. The peer gets only its own socket endpoint, never the other end.
    fd = os.memfd_create("pre-owner", os.MFD_CLOEXEC | os.MFD_ALLOW_SEALING)
    with os.fdopen(fd, "w+b") as code:
        import fcntl
        code.write(peer.module)
        code.seek(0)
        fcntl.fcntl(fd, fcntl.F_ADD_SEALS, fcntl.F_SEAL_WRITE |
                    fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL)
        return subprocess.Popen(
            [sys.executable, "-I", "-S", "-c", _BOOT, str(endpoint.fileno()), node],
            stdin=code, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            cwd="/", env={}, close_fds=True, pass_fds=(endpoint.fileno(),),
            user=peer.uid, group=peer.gid, extra_groups=(), umask=0o077,
        )


def _reserve(grant_digest: str, custody_dir_fd: int, peer_uids: tuple[int, int]) -> None:
    if type(grant_digest) is not str or not re.fullmatch(r"[0-9a-f]{64}", grant_digest):
        raise ValueError("Invalid PRE grant digest")
    if type(custody_dir_fd) is not int or custody_dir_fd < 0:
        raise ValueError("Invalid PRE custody descriptor")

    # Pin the same directory throughout validation, exclusive creation and sync.
    directory = os.dup(custody_dir_fd)
    try:
        info = os.fstat(directory)
        if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700 or
                info.st_uid != os.geteuid() or info.st_uid in peer_uids):
            raise PermissionError("Invalid PRE custody directory")
        # The name alone is the receipt. Never unlink it, even on sync/start failure.
        marker = os.open(grant_digest, os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                         os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=directory)
        try:
            os.fsync(marker)
        finally:
            os.close(marker)
        os.fsync(directory)
    finally:
        os.close(directory)


def supervise(source: Supervisor, accounts: Supervisor, *, stop: Event,
              expires_ms: int, grant_digest: str, custody_dir_fd: int,
              node: str = "/usr/bin/node") -> None:
    """Consume the authenticated grant once. Return is not proof of readiness.

    Custody keeps a readable fd to the same durable private directory across
    launches and restarts. The caller owns the fd and authenticates the digest.
    """
    _check(source)
    _check(accounts)
    if (source.uid == accounts.uid or source.gid == accounts.gid or
            source.sha256 == accounts.sha256 or type(expires_ms) is not int or
            node not in ("/usr/bin/node", "/usr/local/bin/node")):
        raise ValueError("Invalid PRE pair")
    remaining = expires_ms / 1000 - time.time()
    deadline = time.monotonic() + remaining

    def expired():
        return time.monotonic() >= deadline or time.time() * 1000 >= expires_ms

    _reserve(grant_digest, custody_dir_fd, (source.uid, accounts.uid))
    children = []
    try:
        left, right = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
        with left, right:
            for peer, endpoint in ((source, left), (accounts, right)):
                if stop.is_set() or expired():
                    raise RuntimeError("PRE start cancelled")
                children.append(_start(peer, endpoint, node))
                endpoint.close()
        while not stop.is_set() and not expired():
            if any(child.poll() is not None for child in children):
                raise RuntimeError("PRE supervisor exited")
            stop.wait(0.05)
    finally:
        _stop_all(children)


def _stop_all(children):
    errors = []
    for child in children:
        try:
            if child.poll() is None:
                child.terminate()
        except OSError as error:
            errors.append(error)

    deadline = time.monotonic() + 2
    for child in children:
        try:
            child.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            continue
        except OSError as error:
            errors.append(error)

    for child in children:
        try:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired) as error:
            errors.append(error)
    if errors:
        raise ExceptionGroup("PRE supervisor shutdown incomplete", errors)
