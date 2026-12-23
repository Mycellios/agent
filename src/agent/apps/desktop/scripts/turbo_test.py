import runpy
import json
from contextlib import redirect_stdout
from io import StringIO, BytesIO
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
        self.detect = turbo["hardware"]
        self.check_image = Mock()
        context = patch.dict(turbo, **paths, run=self.run, check_boot_image=self.check_image, supported_card=lambda: CARD)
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
        self.assertEqual(self.detect(self.root), CARD)
        efi = self.root / 'sys/firmware/efi/efivars'
        efi.mkdir(parents=True)
        (efi / 'SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c').write_bytes(bytes([0,0,0,0,1]))
        self.assertIsNone(self.detect(self.root))

    def test_install_requires_own_consent_and_rechecks_before_grub(self):
        install = Mock(side_effect=lambda card: self.check_image())
        with patch.dict(turbo, installable=lambda: CARD, install=install,
                        supported_card=lambda: CARD if install.called else None):
            self.assertEqual(turbo['state'](BOOT), 'installable')
            with self.assertRaises(ValueError):
                turbo['change'](True, BOOT)
            install.assert_not_called()
            turbo['change'](True, BOOT, True)
            install.assert_called_once_with(CARD)
            self.check_image.assert_called_once()
            self.assertEqual(turbo['state'](BOOT), 'pending')

    def test_failed_build_or_image_check_never_writes_grub(self):
        with patch.dict(turbo, installable=lambda: CARD, supported_card=lambda: None,
                        install=Mock(side_effect=OSError())):
            with self.assertRaises(OSError):
                turbo['change'](True, BOOT, True)
        self.check_image.side_effect = ValueError()
        with self.assertRaises(ValueError):
            turbo['change'](True, BOOT)
        self.assertFalse(turbo['CONFIG'].exists())
        self.run.assert_not_called()

    def test_failed_package_install_only_purges_our_version(self):
        self.run.side_effect = ['2.0.0', '3.0.0']
        with patch.dict(turbo, installable=lambda: CARD, apt_command=Mock(side_effect=OSError())), \
                patch('subprocess.run') as purge, self.assertRaises(OSError):
            turbo['install_packages'](CARD, ['firmware.deb', 'dkms.deb'])
        self.assertEqual(purge.call_count, 1)
        self.assertEqual(purge.call_args.args[0], ['/usr/bin/dpkg', '--purge', 'gpu-unlock-dkms'])

    def test_no_purge_when_preflight_changed(self):
        with patch.dict(turbo, installable=lambda: None), patch('subprocess.run') as command, \
                self.assertRaises(ValueError):
            turbo['install_packages'](CARD, [])
        command.assert_not_called()

    def test_rejects_incomplete_or_substituted_packages(self):
        for data in (bytes(8), (10).to_bytes(8, 'big') + b'a', (1).to_bytes(8, 'big') + b'a'):
            with TemporaryDirectory() as tmp, self.assertRaises(ValueError):
                turbo['unpack_packages'](BytesIO(data), Path(tmp))

    def test_unverified_downloads_are_never_built(self):
        builder = runpy.run_path(str(Path(__file__).with_name('turbo-build')))
        for bad in (b'wrong digest', b'too large' * 8):
            response = BytesIO(bad)
            response.url = 'https://example.invalid/input'
            with TemporaryDirectory() as tmp, patch('urllib.request.urlopen', return_value=response):
                with self.assertRaises(ValueError):
                    builder['download'](Path(tmp), 'input', response.url, '0' * 64, 20)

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
