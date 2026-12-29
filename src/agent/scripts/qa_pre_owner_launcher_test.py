"""Run only in the isolated disposable container with synthetic UIDs."""
import hashlib
import os
import time
import unittest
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
