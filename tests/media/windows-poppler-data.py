import os
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


packager = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'scripts/media/package-library-runtime.py'))


class WindowsPopplerData(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='windows library ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.prefix = self.root / 'poppler-26.09.0/Library'
        self.runtime = self.root / 'runtime'
        (self.root / 'LibreOffice').mkdir()
        env = {'ProgramFiles': str(self.root), 'CMEM_PACKAGE_POPPLER_DATA': ''}
        for name in ['qpdf', 'ffmpeg', 'ffprobe', 'pdftotext']:
            binary = (self.prefix if name == 'pdftotext' else self.root) / 'bin' / (name + '.exe')
            binary.parent.mkdir(exist_ok=True, parents=True)
            binary.touch()
            env['CMEM_PACKAGE_' + name.upper()] = str(binary)
        environ = patch.dict(os.environ, env)
        environ.start()
        self.addCleanup(environ.stop)

    def assert_installed(self, source):
        files = ['cMap/Adobe-Japan1/90ms-RKSJ-H', 'cidToUnicode/Adobe-Japan1', 'COPYING', 'COPYING.adobe', 'COPYING.gpl2']
        for name in files:
            path = source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(name)
        packager['windows'](self.runtime)
        reader = self.runtime / 'poppler/Library/bin/pdftotext.exe'
        self.assertTrue(reader.is_file())
        # The conda-forge DLL strips bin and Library from its own location.
        data = reader.parents[2] / 'share/poppler'
        for name in files:
            self.assertEqual((data / name).read_text(), name)

    def test_reader_prefix(self):
        self.assert_installed(self.prefix / 'share/poppler')

    def test_chocolatey_release_root(self):
        self.assert_installed(self.prefix.parent / 'share/poppler')

    def test_explicit_data_with_incomplete_bundled_maps(self):
        incomplete = self.prefix / 'share/poppler/cMap/Adobe-Japan1/90ms-RKSJ-H'
        incomplete.parent.mkdir(parents=True)
        incomplete.touch()
        os.environ['CMEM_PACKAGE_POPPLER_DATA'] = str(self.root / 'poppler-data-0.4.12')
        self.assert_installed(self.root / 'poppler-data-0.4.12')

    def test_no_maps(self):
        with self.assertRaisesRegex(RuntimeError, 'Missing Poppler character maps'):
            packager['windows'](self.runtime)


if __name__ == '__main__':
    unittest.main()
