import runpy
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch


runtime = runpy.run_path(str(Path(__file__).with_name('turbo-python')))['main'].__globals__


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.private = self.root / 'installed'
        self.install = Mock(side_effect=lambda directory, fd: (directory / 'packages').mkdir())
        self.usable = Mock(return_value=True)
        context = patch.dict(runtime, ROOT=self.root, PRIVATE=self.private,
                             install=self.install, usable=self.usable)
        context.start()
        self.addCleanup(context.stop)
        disk = patch('shutil.disk_usage', return_value=Mock(free=20_000_000_000))
        self.disk = disk.start()
        self.addCleanup(disk.stop)

    def test_reuse_system(self):
        runtime['prepare']()
        self.install.assert_not_called()

    def test_publish_only_after_probe_and_reuse(self):
        self.usable.side_effect = [False, True, True]
        runtime['prepare']()
        self.assertTrue(self.private.is_dir())
        runtime['prepare']()
        self.install.assert_called_once()

    def test_failed_probe_cleans_staging(self):
        self.usable.return_value = False
        with self.assertRaises(RuntimeError):
            runtime['prepare']()
        self.assertFalse(self.private.exists())
        self.assertFalse(list(self.root.glob('.prepare-*')))

    def test_low_space_and_root_refused(self):
        self.disk.return_value.free = 1
        self.usable.return_value = False
        with self.assertRaises(RuntimeError):
            runtime['prepare']()
        with patch('os.geteuid', return_value=0), self.assertRaises(SystemExit):
            runtime['main'](['prepare'])
        self.install.assert_not_called()

    def test_interrupted_staging_and_broken_environment_recovered(self):
        stale = self.root / '.prepare-abcdefgh'
        stale.mkdir()
        self.private.mkdir()
        (self.private / 'broken').touch()
        self.usable.side_effect = [False, False, False, True]
        runtime['prepare']()
        self.assertFalse(stale.exists())
        self.assertFalse((self.private / 'broken').exists())
        self.install.assert_called_once()

    def test_device_failure_preserves_installation(self):
        self.private.mkdir()
        self.usable.side_effect = [False, False, True]
        with self.assertRaises(RuntimeError):
            runtime['prepare']()
        self.assertTrue(self.private.is_dir())
        self.install.assert_not_called()

    def test_bad_bootstrap_hash_never_executes(self):
        installer = runpy.run_path(str(Path(__file__).with_name('turbo-python')))['install']
        with patch('urllib.request.urlopen', return_value=BytesIO(b'bad')), patch('subprocess.run') as execute:
            with self.assertRaises(ValueError):
                installer(self.root, 3)
            execute.assert_not_called()

    def test_measure_never_downloads(self):
        with patch('os.geteuid', return_value=1000), patch('os.chdir'), patch('os.execv') as execute:
            runtime['main'](['measure'])
            execute.assert_called_once()
            self.install.assert_not_called()
            self.usable.assert_not_called()


if __name__ == '__main__':
    unittest.main()
