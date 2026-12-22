import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

spec = spec_from_file_location('rotate_ip', Path(__file__).with_name('rotate-velisse-beta-ip.py'))
module = module_from_spec(spec)
spec.loader.exec_module(module)


class RotationTests(unittest.TestCase):
    old = '192.0.2.1'
    new = '192.0.2.2'
    original = "function handler(event){if(event.viewer.ip !== '192.0.2.1')return {statusCode:403};event.request.uri='/index.html';return event.request;}"

    def test_preserves_routing(self):
        result = module.replacement(self.original, self.old, self.new)
        self.assertEqual(result.replace(self.new, self.old), self.original)
        self.assertEqual(module.replacement(result, self.old, self.new), result)

    def test_guards(self):
        for invalid in ['return event.request;', self.original + self.old, self.original + self.new, self.original.replace(self.old, '192.0.2.3')]:
            with self.assertRaises(ValueError):
                module.replacement(invalid, self.old, self.new)

    def test_scope(self):
        self.assertEqual(len(module.NAMES), 6)
        self.assertFalse(any('legal' in name for name in module.NAMES))


if __name__ == '__main__':
    unittest.main()
