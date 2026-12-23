import runpy
import json
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

turbo = runpy.run_path(str(Path(__file__).with_name('turbo')))['state'].__globals__
BOOT = '1' * 36
NEXT = '2' * 36
CARD = '0000:21:00.0'


class TurboTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / 'grub').write_text('quiet')
        (self.root / 'settings').mkdir()
        paths = {key: self.root / 'settings' / key for key in ('CONFIG', 'CMD', 'RECEIPT', 'REMOVED', 'BOOT')}
        self.run = Mock(return_value='')
        self.detect = turbo["supported_card"]
        context = patch.dict(turbo, **paths, run=self.run, supported_card=lambda: CARD)
        context.start()
        self.addCleanup(context.stop)
        turbo['CMD'].write_text('quiet')

    def test_hardware_and_secure_boot(self):
        for name in ('etc', 'boot/grub', 'usr/sbin', 'sys/bus/pci/devices/' + CARD):
            (self.root / name).mkdir(parents=True)
        (self.root / 'etc/os-release').write_text('ID=ubuntu')
        (self.root / 'usr/sbin/update-grub').touch()
        device = self.root / 'sys/bus/pci/devices' / CARD
        (device / 'vendor').write_text('0x10de')
        (device / 'class').write_text('0x030000')
        (device / 'driver').symlink_to('nvidia')
        (device / 'device').write_text('0x9999')
        self.assertIsNone(self.detect(self.root))
        (device / 'device').write_text('0x2204')
        self.assertIsNone(self.detect(self.root))
        self.run.side_effect = ['2.0.0', 'install ok installed', 'install ok installed']
        self.assertEqual(self.detect(self.root), CARD)
        efi = self.root / 'sys/firmware/efi/efivars'
        efi.mkdir(parents=True)
        (efi / 'SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c').write_bytes(bytes([0,0,0,0,1]))
        self.assertIsNone(self.detect(self.root))

    def test_enable_verify_and_disable(self):
        state = turbo['state']
        self.assertEqual(state(BOOT), 'available')
        turbo['change'](True, BOOT)
        self.assertEqual(state(BOOT), 'pending')
        self.assertEqual(state(NEXT), 'failed')
        turbo['CMD'].write_text('quiet gpu_unlock.targets=' + CARD)
        self.run.return_value = 'pci 0000:22:00.0: gpu_unlock: unlocked'
        turbo['verify'](NEXT)
        self.assertEqual(state(NEXT), 'failed')
        self.run.return_value = 'pci ' + CARD + ': gpu_unlock: unlocked'
        turbo['verify'](NEXT)
        self.assertEqual(state(NEXT), 'active')
        turbo['BOOT'].write_text(NEXT)
        with redirect_stdout(StringIO()) as status:
            turbo['main'](['status'])
        self.assertEqual(json.loads(status.getvalue()),
                         {'state': 'active', 'bootId': NEXT, 'activationBoot': BOOT})
        turbo['change'](False, NEXT)
        self.assertEqual(state(NEXT), 'disabling')
        turbo['CMD'].write_text('quiet')
        self.assertEqual(state(BOOT), 'available')

    def test_failed_regeneration_restores_previous_state(self):
        for enable in (True, False):
            self.run.side_effect = [OSError(), '']
            with self.assertRaises(OSError):
                turbo['change'](enable, BOOT)
            self.assertEqual(turbo['CONFIG'].exists(), not enable)
            self.run.side_effect = None
            turbo['change'](enable, BOOT)

    def test_does_not_take_over_external_configuration(self):
        turbo['CMD'].write_text('gpu_unlock.targets=all')
        with self.assertRaises(ValueError):
            turbo['change'](True, BOOT)
        turbo['CONFIG'].write_text('foreign')
        with self.assertRaises(ValueError):
            turbo['change'](False, BOOT)
        self.run.assert_not_called()

    def test_cancel_before_boot(self):
        turbo['change'](True, BOOT)
        turbo['change'](False, BOOT)
        self.assertEqual(turbo['state'](BOOT), 'available')


if __name__ == '__main__':
    unittest.main()
