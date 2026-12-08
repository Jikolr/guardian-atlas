"""Regression checks for cross-package imports and resumed Lua updates."""
import hashlib
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import import_snapshot as snapshot


class ImportTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.data = root / 'website/dist/data'
        self.work = root / 'work'
        self.phone = root / 'android/data/com.example.global'
        self.apk = self.work / 'apk/extracted/com.example.global/assets'
        self.phone.mkdir(parents=True)
        self.apk.mkdir(parents=True)
        self.args = SimpleNamespace(work=self.work, source=self.phone, version='3.58.0', package=None, library=[])
        repo = self.data.parent.parent
        overrides = patch.multiple(snapshot, BASE=repo, DATA=self.data)
        overrides.start()
        self.addCleanup(overrides.stop)
        snapshot.write(repo / 'name-evidence.json', [])
        snapshot.write(self.data / 'manifest.json', {'heroes': {'version': '3.57.0'}})

    def test_inventory_uses_phone_precedence_and_matches_other_package(self):
        def asset(folder, name, content):
            file = folder / 'AssetBundles/Android' / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(content)

        def prior(path, content):
            return {'path': path, 'section': 'unencrypted', 'sha256': hashlib.sha256(content).hexdigest()}

        asset(self.apk, 'shared', b'APK fallback')
        asset(self.apk, 'apk_only', b'same')
        asset(self.apk, 'new', b'new')
        asset(self.phone / 'files', 'shared', b'new phone')
        prefix = 'apk/com.example.korea/assets/AssetBundles/Android/'
        snapshot.write(self.data / 'file-catalog.json', {'files': [
            prior('files/AssetBundles/Android/shared', b'old phone'),
            prior(prefix + 'shared', b'APK fallback'),
            prior(prefix + 'apk_only', b'same'),
            prior(prefix + 'retired', b'old'),
        ]})
        importer = snapshot.Importer(self.args)
        inventory = importer.inventory()
        self.assertEqual(importer.package, 'com.example.global')
        self.assertEqual(importer.previous_version, '3.57.0')
        self.assertEqual(inventory['absentFromCapture'], [prefix + 'retired'])
        self.assertEqual({row['path']: row['change'] for row in inventory['files']}, {
            'files/AssetBundles/Android/shared': 'modified',
            'apk/com.example.global/assets/AssetBundles/Android/apk_only': 'unchanged',
            'apk/com.example.global/assets/AssetBundles/Android/new': 'added',
        })

    def test_scripts_preserve_public_ids_and_report_changes_on_retry(self):
        snapshot.write(self.data / 'research/scripts.json', [
            {'id': '0', 'path': 'Battle/Current.lua', 'chunk': 0, 'category': 'Battle', 'lines': 1, 'functions': []},
            {'id': '1', 'path': 'Past.lua', 'chunk': 0, 'category': 'root controllers', 'lines': 1, 'functions': []},
        ])
        snapshot.write(self.data / 'research/scripts/0.json.gz', {'0': 'previous', '1': 'still readable'})
        snapshot.write(self.data / 'research/catalog-summary.json', {})
        for root, name, body in [(self.work / 'phone/decoded/files', 'Battle/Current.lua', b'current\r\n'),
                                 (self.work / 'apk/decoded/com.example.global/assets', 'Battle/Current.lua', b'APK fallback'),
                                 (self.work / 'apk/decoded/com.example.global/assets', 'New.lua', b'APK addition')]:
            path = root / 'GameScript' / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(body)
        importer = snapshot.Importer(self.args)
        for _ in range(2):
            importer.scripts()
            report = snapshot.read(importer.state / 'scripts-result.json')
            self.assertEqual(report['added'], ['New.lua'])
            self.assertEqual(report['changed'], ['Battle/Current.lua', 'New.lua'])
            self.assertEqual(report['absentFromCapture'], ['Past.lua'])
            self.assertEqual(snapshot.read(self.data / 'research/scripts/0.json.gz'),
                             {'0': 'current\r\n', '1': 'still readable', '2': 'APK addition'})


if __name__ == '__main__':
    unittest.main()
