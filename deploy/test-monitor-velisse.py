import datetime as dt
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('monitor', Path(__file__).with_name('monitor-velisse.py'))
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)


class MonitorTests(unittest.TestCase):
    def test_memory(self):
        self.assertAlmostEqual(monitor.memory_used('MemTotal: 4000 kB\nMemAvailable: 3000 kB\n'), 25)

    def test_readiness_isolated_ports(self):
        with patch.object(monitor, 'execute', side_effect=['{"ok":true}', '{"ok":false}', RuntimeError()]) as execute:
            self.assertEqual(monitor.api_ready(4000), 1)
            self.assertEqual(monitor.api_ready(4001), 0)
            self.assertEqual(monitor.api_ready(4000), 0)
        self.assertEqual(execute.call_args_list[0].args[0][-1], 'http://127.0.0.1:4000/ready')
        self.assertEqual(execute.call_args_list[1].args[0][-1], 'http://127.0.0.1:4001/ready')

    def test_feedback(self):
        props = {'Result': 'success', 'ExecMainStatus': '0', 'ExecMainExitTimestampMonotonic': '900000000'}
        self.assertEqual(monitor.feedback_healthy(props, True, 1000), 1)
        self.assertEqual(monitor.feedback_healthy(props, True, 1201), 0)
        self.assertEqual(monitor.feedback_healthy(props, False, 1000), 0)
        self.assertEqual(monitor.feedback_healthy({**props, 'Result': 'exit-code'}, True, 1000), 0)
        self.assertEqual(monitor.feedback_healthy(props, True, 899), 0)
        running = {**props, 'ActiveState': 'activating', 'ExecMainStartTimestampMonotonic': '990000000', 'ExecMainExitTimestampMonotonic': '0'}
        self.assertEqual(monitor.feedback_healthy(running, True, 1000), 1)
        self.assertEqual(monitor.feedback_healthy(running, True, 1171), 0)

    def test_backup(self):
        xml = '''<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>false</IsTruncated>
        <Contents><Key>daily/staging-a.archive.gz.cms</Key><LastModified>2026-12-22T08:00:00Z</LastModified><Size>100</Size></Contents>
        <Contents><Key>daily/staging-b.archive.gz.cms</Key><LastModified>2026-12-22T12:00:00Z</LastModified><Size>0</Size></Contents>
        <Contents><Key>daily/production-a.archive.gz.cms</Key><LastModified>2026-12-22T12:00:00Z</LastModified><Size>100</Size></Contents></ListBucketResult>'''
        now = dt.datetime(2026, 12, 22, 18, tzinfo=dt.timezone.utc)
        self.assertEqual(monitor.latest_backup_age(xml, now, 'staging'), 10)
        self.assertEqual(monitor.latest_backup_age(xml, now, 'production'), 6)
        self.assertEqual(monitor.latest_backup_age(xml, now, 'other'), monitor.MAX_AGE)
        with self.assertRaises(ValueError):
            monitor.latest_backup_age(xml.replace('false', 'true'), now, 'staging')

    def test_publish_fixed_namespace_and_dimensions(self):
        with patch.object(monitor, 'aws_request') as request:
            monitor.publish({'StagingReady': 0, 'ProductionFeedbackHealthy': 1})
        service, url, payload = request.call_args.args
        self.assertEqual(service, 'monitoring')
        self.assertEqual(url, 'https://monitoring.us-east-1.amazonaws.com/')
        self.assertEqual(payload['Namespace'], 'Velisse/Operations')
        self.assertEqual(payload['MetricData.member.1.Value'], 0)
        self.assertEqual(payload['MetricData.member.2.Dimensions.member.1.Value'], 'velisse-prod')


if __name__ == '__main__':
    unittest.main()
