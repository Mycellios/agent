"""Linux, disposable material only. No service accounts required."""
import os
import socket
import unittest
from datetime import datetime, timezone, timedelta
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization as pem
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from qa_pre_identity import encode, receive, seconds_left, sign_once, statement


def instant(seconds):
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat(
        timespec="milliseconds").replace("+00:00", "Z")


class Identity(unittest.TestCase):
    def test_kernel_sender(self):
        left, right = socket.socketpair()
        with left, right:
            right.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
            for pid, uid in [(os.getpid() + 1, os.getuid()), (os.getpid(), os.getuid() + 1)]:
                left.sendall(b"test")
                with self.assertRaises(ValueError):
                    receive(right, 4, pid, uid)
            left.sendall(b"test")
            self.assertEqual(receive(right, 4, os.getpid(), os.getuid()), b"test")

    def reservation(self):
        r = dict(createdAt=instant(-10), deadline=instant(60), identityLimit=instant(120),
                 userId="user", spaceId="space", challenge="a" * 64, environment="PRE",
                 reviewer="cmy4zjjjfpbqaqn1vlt4ehyxu")
        pins = dict(reservation=r, reviewerKey="public")
        return pins

    def test_only_current_reservation(self):
        pins = self.reservation()
        r = pins["reservation"]
        for issued in [instant(-15), instant(5), "x"*24]:
            with self.assertRaises(ValueError):
                statement(pins, issued, instant(180))
        for end in [instant(-1), instant(0)]:
            with self.assertRaises(ValueError):
                statement(pins, instant(-2), end)
        self.assertEqual(statement(pins, instant(-2), instant(180))[-1], r["identityLimit"])

    def test_own_expiry(self):
        pins = self.reservation()
        self.assertLessEqual(seconds_left(pins, instant(30)), 30)
        self.assertLessEqual(seconds_left(pins, instant(900)), 120)
        with self.assertRaises(ValueError):
            seconds_left(pins, instant(-1))

    def test_possession_requires_certified_statement(self):
        issuer, mico = Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()
        pins = self.reservation()
        pins["reservation"]["issuerKey"] = issuer.public_key().public_bytes(
            pem.Encoding.PEM, pem.PublicFormat.SubjectPublicKeyInfo).decode()
        at, end = instant(-1).encode(), instant(180)
        cert = sign_once(issuer, True, pins, end, at)
        with self.assertRaises(InvalidSignature):
            sign_once(mico, False, pins, end, at + bytes(64))
        with self.assertRaises(InvalidSignature):
            sign_once(mico, False, pins, end, instant(-2).encode() + cert)
        proof = sign_once(mico, False, pins, end, at + cert)
        fields = statement(pins, at.decode(), end)
        mico.public_key().verify(proof, encode(["qa-pre-mico-possession-v1", *fields]))


if __name__ == "__main__":
    unittest.main()
