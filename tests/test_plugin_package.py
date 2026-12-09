from argparse import ArgumentTypeError
import json
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

from tools.package_plugin import build, public_endpoint


def section(skill, title):
    heading = f"## {title}\n"
    return skill.split(heading, 1)[1].split("\n## ", 1)[0].strip()


class PluginPackageTests(unittest.TestCase):
    def test_local_and_hosted_packages_bind_their_shipped_tools(self):
        with tempfile.TemporaryDirectory() as temp:
            local, remote = [Path(temp) / name for name in ('local.zip', 'remote.zip')]
            build(local)
            endpoint = 'https://tools.example.com/mcp'
            build(remote, endpoint)
            standalone = (Path(__file__).resolve().parents[1] / 'SKILL.md').read_text()
            for archive in (local, remote):
                with self.subTest(archive=archive.name), ZipFile(archive) as bundle:
                    skill = bundle.read('skills/prune-tests/SKILL.md').decode()
                    for title in ('Review duplicate tests', 'Run overview'):
                        expected = section(standalone, title)
                        self.assertTrue(expected)
                        self.assertEqual(section(skill, title), expected)
            with ZipFile(local) as bundle:
                config = json.loads(bundle.read('mcp.json'))['mcpServers']['prune-tests']
                self.assertEqual(config['type'], 'stdio')
                self.assertEqual(config['args'], ['${PLUGIN_ROOT}/server/index.cjs'])
                for name in ('index.cjs', 'THIRD-PARTY-NOTICES.txt', 'mcp_fault.py', 'check_fault.py', 'check_cuts.py'):
                    self.assertIn('server/' + name, bundle.namelist())
                for name in ('stryker-report.mjs', 'stryker-cut.mjs'):
                    self.assertIn('runtime/scripts/' + name, bundle.namelist())
                self.assertIsNone(bundle.testzip())
                base = json.loads(bundle.read('plugin.json'))['extensions']['com.openai']
            with ZipFile(remote) as bundle:
                self.assertEqual(set(bundle.namelist()), {
                    'plugin.json', 'mcp.json', 'skills/prune-tests/SKILL.md',
                    'assets/prune-tests.png', 'PRIVACY.md',
                })
                config = json.loads(bundle.read('mcp.json'))['mcpServers']['prune-tests']
                self.assertEqual(config, {
                    'type': 'streamable-http', 'url': endpoint,
                    'extensions': {'com.openai': {'auth': {'type': 'none'}}},
                })
                manifest = json.loads(bundle.read('plugin.json'))
                self.assertEqual(manifest['name'], 'prune-tests-hosted')
                hosted = manifest['extensions']['com.openai']
                self.assertNotIn('requires_local_executor', hosted)
                self.assertEqual(base['publication']['countries'], hosted['publication']['countries'])
                self.assertEqual(base['interface']['logo'], hosted['interface']['logo'])
                self.assertIn('test_cases', hosted['review'])
                self.assertNotEqual(base['interface']['longDescription'], hosted['interface']['longDescription'])
                self.assertIsNone(bundle.testzip())

    def test_packaging_rejects_nonpublic_or_credential_bearing_endpoint(self):
        for url in ('http://tools.example.com/mcp', 'https://localhost/mcp',
                    'https://127.0.0.1/mcp', 'https://[::1]/mcp',
                    'https://user@tools.example.com/mcp', 'https://tools.example.com/mcp?token=key'):
            with self.subTest(url=url), self.assertRaises(ArgumentTypeError):
                public_endpoint(url)
