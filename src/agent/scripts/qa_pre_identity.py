"""Private Linux custody only. No CLI for starting a reservation."""
import hashlib
import json
import os
import pwd
import select
import signal
import socket
import stat
import struct
import subprocess
import sys
import time
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path

from cryptography.hazmat.primitives import serialization as pem
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

HOST, ISSUER, MICO = "qa-agent-host-pre", "qa-agent-issuer-pre", "qa-mico-signer-pre"


def require(ok):
    if not ok:
        raise ValueError("PRE denied")


def receive(channel, size, pid, uid):
    # SO_PEERCRED on a pre-fork pair identifies the launcher. SCM_CREDENTIALS
    # authenticates the actual writer, including every fragment of the request.
    data = bytearray()
    while len(data) < size:
        chunk, credentials, flags, _ = channel.recvmsg(size - len(data), socket.CMSG_SPACE(12))
        require(chunk and not flags and len(credentials) == 1)
        level, kind, raw = credentials[0]
        require(level == socket.SOL_SOCKET and kind == socket.SCM_CREDENTIALS)
        sender, user, _ = struct.unpack("iII", raw)
        require(sender == pid and user == uid)
        data.extend(chunk)
    return bytes(data)


def statement(pins, issued, expires):
    r = pins["reservation"]
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    end = min(r["identityLimit"], expires)
    parsed = datetime.fromisoformat(issued)
    require(issued == parsed.isoformat(timespec="milliseconds").replace("+00:00", "Z")
            and issued.endswith("Z") and r["createdAt"] <= issued <= now < min(r["deadline"], end))
    require(r["environment"] == "PRE" and r["reviewer"] == "cmy4zjjjfpbqaqn1vlt4ehyxu")
    return ["PRE", r["userId"], r["spaceId"], r["reviewer"], pins["reviewerKey"],
            r["challenge"], issued, end]


def seconds_left(pins, expires):
    """Time until the identity ends. Root and both signers enforce it themselves."""
    end = datetime.fromisoformat(min(pins["reservation"]["identityLimit"], expires))
    left = end.timestamp() - time.time()
    require(left > 0)
    return left


def encode(value):
    return json.dumps(value, separators=(",", ":")).encode("ascii")


def private_file(path, limit):
    require(Path(path).is_absolute())
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077
                and 0 < info.st_size <= limit)
        data = f.read(limit + 1)
        require(len(data) == info.st_size)
        return info, data


def retained(path):
    info, raw = private_file(path, 8192)
    return raw, info.st_uid, info.st_dev, info.st_ino, info.st_ctime_ns


def sign_once(key, certify, pins, expires, request):
    issuer = pins["reservation"]["issuerKey"]
    fields = statement(pins, request[:24].decode("ascii"), expires)
    identity = encode(["qa-pre-mico-identity-v1", *fields])
    if not certify:
        pem.load_pem_public_key(issuer.encode()).verify(request[24:], identity)
    data = identity if certify else encode(["qa-pre-mico-possession-v1", *fields])
    return key.sign(data)


def signer():
    role = pwd.getpwuid(os.getuid()).pw_name
    require(role in (ISSUER, MICO) and os.getuid() > 0)
    config = json.load(sys.stdin)
    pins = config["pins"]
    issuer = pins["reservation"]["issuerKey"]
    certify = role == ISSUER
    # The default action ends the process, so the key never outlives the identity
    # even if the supervisor was killed.
    signal.setitimer(signal.ITIMER_REAL, seconds_left(pins, config["expires"]))
    info, secret = private_file(config["credential"], 4096)
    require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o400)
    key = pem.load_pem_private_key(secret, None)
    del secret
    require(isinstance(key, Ed25519PrivateKey))
    public = key.public_key().public_bytes(pem.Encoding.PEM, pem.PublicFormat.SubjectPublicKeyInfo)
    require(public.decode() == (issuer if certify else pins["reviewerKey"]))
    with socket.socket(fileno=config["fd"]) as channel:
        channel.sendall(b"R")
        request = receive(channel, 24 if certify else 88, config["pid"], config["uid"])
        channel.sendall(sign_once(key, certify, pins, config["expires"], request))
        # Stay alive for lookups. EOF or any further request ends the group.
        channel.recv(1)


def supervise(*, pins, decision, credentials, host, module, current, ready, stop, custody_fd):
    """Trusted root caller supplies immutable reviewed module and paths, durable
    custody directory, bounded live reader(requestId, nonce) and private ready(port).
    The reader must return the complete fresh binding except the two local peers.
    Its bound also limits how long Stop can wait. The host alone checks ownership
    and holds the TLS key: run the unit so that stopping it kills its whole cgroup.
    """
    from qa_pre_owner_launcher import _reserve, _stop_all

    children = []
    try:
        require(os.getuid() == 0 and Path(module).is_absolute() and not stop.is_set())
        users = [pwd.getpwnam(role) for role in (HOST, ISSUER, MICO)]
        uids = [u.pw_uid for u in users]
        require(min(uids) > 0 and len(set(uids)) == 3 and pins["operatorUid"] not in uids)
        receipt = retained(decision)
        # None of the supervised accounts may supply its own decision.
        require(receipt[1] not in (*uids, pins["operatorUid"]))
        record = json.loads(receipt[0])
        grant = json.loads(record["data"])
        require(hashlib.sha256(record["data"].encode()).hexdigest() ==
                record["digest"] == pins["grantDigest"] == record["proof"]["grantDigest"])
        require(Path(decision).name == f'decision-{grant["generation"]}.json')
        require(grant["issuerKey"] == pins["reservation"]["issuerKey"]
                and grant["reviewerKey"] == pins["reviewerKey"])
        end = time.monotonic() + seconds_left(pins, grant["expiresAt"])
        # An uncertain start consumes the request, even if the host never issues.
        _reserve(hashlib.sha256(encode(["identity", pins["requestId"]])).hexdigest(),
                 custody_fd, tuple(uids[1:]))
        with ExitStack() as stack:
            def pair():
                return tuple(stack.enter_context(s) for s in socket.socketpair())

            def start(user, command, sockets, stdin):
                child = subprocess.Popen(command, user=user.pw_uid, group=user.pw_gid,
                    extra_groups=(), start_new_session=True, umask=0o077, cwd="/", env={}, stdin=stdin,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    pass_fds=tuple(s.fileno() for s in sockets))
                children.append(child)
                return child

            control, endpoint = pair()
            links = [pair(), pair()]
            for _, signer_end in links:
                signer_end.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
            sockets = [endpoint, *(s for s, _ in links)]
            fds = [str(s.fileno()) for s in sockets]
            server = start(users[0], ["/usr/bin/node", module, *fds],
                           sockets, subprocess.DEVNULL)
            for s in sockets:
                s.close()
            peers = {}
            for name, user, (_, channel) in zip(("issuer", "mico"), users[1:], links):
                child = start(user, [sys.executable, "-I", __file__], [channel], subprocess.PIPE)
                with child.stdin as pipe:
                    pipe.write(encode(dict(fd=channel.fileno(), credential=credentials[name],
                        pins=pins, expires=grant["expiresAt"], pid=server.pid, uid=uids[0])))
                channel.close()
                peers[name] = dict(pid=child.pid, uid=user.pw_uid)
            control.settimeout(2)
            control.sendall(encode(dict(host=host, binding={**pins, **peers}, decision=record))+b"\n")
            announced = False
            pending = b""
            while not stop.is_set():
                require(time.monotonic() < end and all(c.poll() is None for c in children))
                if not select.select([control], [], [], .05)[0]:
                    continue
                data = control.recv(256)
                require(data and len(pending) + len(data) <= 512)
                pending += data
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    query = json.loads(line)
                    if type(query) is int:
                        require(not announced and 0 < query <= 65535 and not stop.is_set()
                                and all(c.poll() is None for c in children))
                        announced = True
                        ready(query)
                        continue
                    require(type(query) is str and len(query) == 64)
                    live = current(pins["requestId"], query)
                    require(retained(decision) == receipt and not stop.is_set()
                            and all(c.poll() is None for c in children))
                    require(live == dict(pins, nonce=query, active=True))
                    control.sendall(encode({**live, **peers}) + b"\n")
    except Exception:
        raise RuntimeError("PRE stopped") from None
    finally:
        _stop_all(children)


if __name__ == "__main__":
    try:
        signer()
    except Exception:
        sys.exit("PRE denied")
