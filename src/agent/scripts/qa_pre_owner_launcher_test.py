"""Run only in the isolated disposable container with synthetic UIDs."""
import hashlib
import os
import time
import unittest
import subprocess
from unittest.mock import Mock, patch
from pathlib import Path
from threading import Event, Timer
from qa_pre_owner_launcher import Supervisor, supervise

NODE = "/usr/local/bin/node"
COMMON = b"""
import { Socket } from 'node:net';
import { writeFileSync } from 'node:fs';
if (process.getgroups().some(g => g !== process.getgid())) process.exit(6);
const socket = new Socket({fd:3,readable:true,writable:true});
"""
SOURCE = COMMON + b"""
if (process.getuid() !== 41001) process.exit(2);
socket.once('data',b=>{if (b.toString()==='ok') writeFileSync('/tmp/source','ok',{flag:'wx'})});
socket.write('sample');
"""
ACCOUNTS = COMMON + b"""
if (process.getuid() !== 41002) process.exit(3);
socket.once('data',b=>{if (b.toString()==='sample') {
  writeFileSync('/tmp/accounts','ok',{flag:'wx'}); socket.write('ok');
}});
"""


def peer(uid, code):
    return Supervisor(uid, uid, code, hashlib.sha256(code).hexdigest())


class Launcher(unittest.TestCase):
    def setUp(self):
        if not Path('/.dockerenv').exists() or os.geteuid() != 0:
            self.skipTest('requires isolated test container')
        self.source = peer(41001, SOURCE)
        self.accounts = peer(41002, ACCOUNTS)
        self.stop = Event()
        self.end = int(time.time()*1000)+6000

    def run_pair(self):
        supervise(self.source, self.accounts, stop=self.stop, expires_ms=self.end, node=NODE)

    def test_delivery_and_stop(self):
        trigger = Timer(2, self.stop.set)
        trigger.start()
        try:
            self.run_pair()
            self.assertTrue(self.stop.is_set())
            for name, uid in [('source',41001),('accounts',41002)]:
                file = Path('/tmp') / name
                self.assertEqual(file.stat().st_uid, uid)
                self.assertEqual(file.stat().st_size, 2)
            self.assertFalse(any(p.stat().st_uid in (41001, 41002)
                                 for p in Path("/proc").glob("[0-9]*")))
        finally:
            trigger.cancel()

    def test_reserved_ids(self):
        with patch("qa_pre_owner_launcher._start", side_effect=AssertionError("started")):
            for invalid in (2**32 - 1, 2**32):
                for uid, gid in ((invalid, 41001), (41001, invalid)):
                    with self.subTest(uid=uid, gid=gid):
                        self.source = Supervisor(uid, gid, SOURCE, self.source.sha256)
                        self.assertRaises(ValueError, self.run_pair)

    def test_shutdown_failure(self):
        first, second = Mock(), Mock()
        first.poll.return_value = second.poll.return_value = None
        first.terminate.side_effect = PermissionError("denied")
        first.wait.side_effect = subprocess.TimeoutExpired("first", 2)
        first.kill.side_effect = PermissionError("denied")
        second.wait.side_effect = [subprocess.TimeoutExpired("second", 2), 0]

        def launch(peer, endpoint, node):
            if peer == self.source:
                return first
            self.stop.set()
            return second

        with patch("qa_pre_owner_launcher._start", launch):
            with self.assertRaises(ExceptionGroup) as failure:
                self.run_pair()
        self.assertEqual(len(failure.exception.exceptions), 2)
        second.terminate.assert_called_once()
        second.kill.assert_called_once()
        self.assertEqual(second.wait.call_count, 2)

    def test_partial_launch(self):
        first = Mock()
        first.poll.side_effect = [None, 0]
        with patch("qa_pre_owner_launcher._start", side_effect=[first, OSError("failed")]):
            self.assertRaisesRegex(OSError, "failed", self.run_pair)
        first.terminate.assert_called_once()
        first.wait.assert_called_once()

    def test_running_expiry(self):
        self.source = peer(41001, b"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)")
        self.accounts = peer(41002, b"setInterval(()=>{},1000)")
        self.end = int(time.time()*1000) + 1000
        self.run_pair()
        self.assertFalse(self.stop.is_set())
        self.assertGreaterEqual(time.time()*1000, self.end)
        self.assertFalse(any(p.stat().st_uid in (41001, 41002)
                             for p in Path("/proc").glob("[0-9]*")))

    def test_pins(self):
        self.source = Supervisor(41001,41001,SOURCE+b' ',self.source.sha256)
        self.assertRaises(ValueError,self.run_pair)

    def test_same_identity(self):
        self.accounts = peer(41001,ACCOUNTS)
        self.assertRaises(ValueError,self.run_pair)

    def test_expired(self):
        self.end = 1
        self.assertRaisesRegex(RuntimeError,'cancelled',self.run_pair)

    def test_peer_loss(self):
        self.accounts = peer(41002,b'process.exit(0)')
        self.assertRaisesRegex(RuntimeError,'exited',self.run_pair)


if __name__ == '__main__':
    unittest.main()
