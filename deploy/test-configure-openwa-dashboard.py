import unittest
import tempfile
import json
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

spec = spec_from_file_location('configure', Path(__file__).with_name('configure-openwa-dashboard.py'))
module = module_from_spec(spec)
spec.loader.exec_module(module)


class DashboardTests(unittest.TestCase):
    def test_handshake_gate(self):
        self.assertTrue(module.recent_peer('public-key\t1000\n', 1000))
        self.assertTrue(module.recent_peer('public-key\t1000\n', 1179))
        for invalid in ('', 'public-key\t0', 'public-key\t820', 'public-key\t1001', 'key\t1000\nother\t1000', 'malformed'):
            self.assertFalse(module.recent_peer(invalid, 1000))

    def test_preserves_other_hosts(self):
        unrelated = 'api.example.test {\n  respond "unchanged" 503\n}\n'
        old = unrelated + module.site(module.STAGING, '{$VELISSE_OPENWA_OPERATOR_IP}', 2785)
        changed = module.update_site(old, module.STAGING, '192.0.2.2', 2785, True)
        changed = module.update_site(changed, module.PRODUCTION, '192.0.2.2', 2786, False)
        self.assertTrue(changed.startswith(unrelated))
        self.assertEqual(changed.count('@operator remote_ip 192.0.2.2'), 2)
        self.assertEqual(changed.count('respond "Forbidden" 403'), 2)
        self.assertIn('reverse_proxy 127.0.0.1:2786', changed)
        self.assertEqual(module.update_site(changed, module.PRODUCTION, '192.0.2.2', 2786, False), changed)

    def test_rejects_shared_unexpected_hosts(self):
        for source in ('', module.STAGING + ', other.example.test {\n}', module.STAGING + ' {\n  respond 200\n}'):
            with self.assertRaises(ValueError):
                module.update_site(source, module.STAGING, '192.0.2.2', 2785, True)

    def test_indented_site(self):
        source = '  https://' + module.site(module.STAGING, '192.0.2.1', 2785)
        changed = module.update_site(source, module.STAGING, '192.0.2.2', 2785, True)
        self.assertIn('remote_ip 192.0.2.2', changed)

    def test_import_discovery(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'Caddyfile'
            child = Path(directory) / 'sites' / 'openwa.caddy'
            child.parent.mkdir()
            root.write_text('import sites/*.caddy\n')
            child.write_text(module.site(module.STAGING, '192.0.2.1', 2785))
            previous = module.ROOT
            try:
                module.ROOT = root
                self.assertEqual(set(module.imported_files(root)), {root.resolve(), child.resolve()})
            finally:
                module.ROOT = previous

    def test_adapted_config(self):
        routes = [{'match': [{'host': [host]}], 'handle': [{'remote_ip': '192.0.2.1', 'upstream': f'127.0.0.1:{port}', 'status_code': 403}]} for host, port in ((module.STAGING, 2785), (module.PRODUCTION, 2786))]
        config = {'apps': {'http': {'servers': {'srv0': {'routes': routes}}}}}
        module.verify_adapted(json.dumps(config), '192.0.2.1')
        with self.assertRaises(ValueError):
            module.verify_adapted(json.dumps(config), '192.0.2.2')


if __name__ == '__main__':
    unittest.main()
