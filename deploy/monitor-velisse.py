#!/usr/bin/env python3
"""Publish bounded, non-sensitive instance and API health metrics."""
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import urlencode
import xml.etree.ElementTree as ET

REGION = 'us-east-1'
NAMESPACE = 'Velisse/Operations'
DIMENSION = 'velisse-prod'
BUCKETS = {'StagingBackupAgeHours': 'kyndrasoft-velisse-staging-backups',
           'ProductionBackupAgeHours': 'kyndrasoft-velisse-prod-backups'}
MAX_AGE = 999.0


def execute(args, *, stdin=None):
    return subprocess.run(args, input=stdin, capture_output=True, text=True,
                          timeout=20, check=True).stdout


def aws_request(service, url, data=None):
    # Pass the credentials through a pipe, not command-line arguments or logs.
    credentials = dict(line.split('=', 1) for line in
                       (Path(os.environ['CREDENTIALS_DIRECTORY']) / 'monitor').read_text().splitlines() if line)
    key, secret = credentials['AWS_ACCESS_KEY_ID'], credentials['AWS_SECRET_ACCESS_KEY']
    if not key.isalnum() or not secret or any(c in secret for c in '\"\n\r\\'):
        raise ValueError('Invalid monitor credential')
    config = f'aws-sigv4 = "aws:amz:{REGION}:{service}"\nuser = "{key}:{secret}"\n'
    args = ['curl', '--config', '-', '--fail', '--silent', '--show-error', '--max-time', '15', url]
    if data is not None:
        args += ['--data', urlencode(data)]
    return execute(args, stdin=config)


def latest_backup_age(xml, now, environment):
    root = ET.fromstring(xml)
    ns = {'s': 'http://s3.amazonaws.com/doc/2006-03-01/'}
    if root.findtext('s:IsTruncated', namespaces=ns) == 'true':
        raise ValueError('Unexpected backup pagination')
    times = [dt.datetime.fromisoformat(row.findtext('s:LastModified', namespaces=ns).replace('Z', '+00:00'))
             for row in root.findall('s:Contents', ns)
             if row.findtext('s:Key', namespaces=ns).startswith(f'daily/{environment}-')
             and row.findtext('s:Key', namespaces=ns).endswith('.archive.gz.cms')
             and int(row.findtext('s:Size', '0', ns)) > 0]
    if not times:
        return MAX_AGE
    age = (now - max(times)).total_seconds() / 3600
    return max(0, age) if age >= -0.1 else MAX_AGE


def memory_used(text):
    values = {line.split(':', 1)[0]: int(line.split()[1]) for line in text.splitlines()
              if line.startswith(('MemTotal:', 'MemAvailable:'))}
    return 100 * (1 - values['MemAvailable'] / values['MemTotal'])


def feedback_healthy(props, timer_active, monotonic_seconds):
    if not timer_active or props.get('Result') != 'success' or props.get('ExecMainStatus') != '0':
        return 0
    if props.get('ActiveState') == 'activating':
        started = int(props.get('ExecMainStartTimestampMonotonic', '0')) / 1e6
        return int(started > 0 and 0 <= monotonic_seconds - started <= 180)
    last = int(props.get('ExecMainExitTimestampMonotonic', '0')) / 1e6
    # Missing, stale or future completion is unhealthy even if Result=success.
    return int(last > 0 and 0 <= monotonic_seconds - last <= 300)


def api_ready(port):
    try:
        return int(json.loads(execute(['curl', '-fsS', '--max-time', '5',
                                       f'http://127.0.0.1:{port}/ready']))['ok'] is True)
    except Exception:
        return 0


def collect():
    vals = {'StagingReady': api_ready(4001), 'ProductionReady': api_ready(4000)}
    vals['MemoryUsedPercent'] = memory_used(Path('/proc/meminfo').read_text())
    fs = os.statvfs('/')
    vals['DiskUsedPercent'] = 100 * (1 - fs.f_bavail / fs.f_blocks)
    for environment in ('staging', 'production'):
        metric = environment.capitalize() + 'FeedbackHealthy'
        unit = f'velisse-{environment}-ses-feedback'
        try:
            props = dict(line.split('=', 1) for line in execute(['systemctl', 'show', unit + '.service',
                         '-p', 'Result', '-p', 'ExecMainStatus', '-p', 'ExecMainExitTimestampMonotonic',
                         '-p', 'ActiveState', '-p', 'ExecMainStartTimestampMonotonic']).splitlines())
            timer = execute(['systemctl', 'is-active', unit + '.timer']).strip() == 'active'
            vals[metric] = feedback_healthy(props, timer, time.monotonic())
        except Exception:
            vals[metric] = 0
    for metric, bucket in BUCKETS.items():
        try:
            xml = aws_request('s3', f'https://{bucket}.s3.{REGION}.amazonaws.com/?list-type=2&prefix=daily%2F')
            env = 'staging' if metric.startswith('Staging') else 'production'
            vals[metric] = latest_backup_age(xml, dt.datetime.now(dt.timezone.utc), env)
        except Exception:
            vals[metric] = MAX_AGE
    return vals


def publish(vals):
    data = {'Action': 'PutMetricData', 'Version': '2010-08-01', 'Namespace': NAMESPACE}
    for i, (name, value) in enumerate(vals.items(), 1):
        member = f'MetricData.member.{i}'
        data.update({f'{member}.MetricName': name, f'{member}.Value': round(value, 2),
                     f'{member}.Dimensions.member.1.Name': 'Host', f'{member}.Dimensions.member.1.Value': DIMENSION,
                     f'{member}.Unit': 'Percent' if name.endswith('Percent') else 'None'})
    aws_request('monitoring', f'https://monitoring.{REGION}.amazonaws.com/', data)
    print(json.dumps({k: round(v, 2) for k, v in vals.items()}), flush=True)


if __name__ == '__main__':
    try:
        publish(collect())
    except Exception as exc:
        print(f'Monitor failed: {type(exc).__name__}', flush=True)
        raise SystemExit(1)
