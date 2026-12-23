"""Verify and assemble an immutable frontend prefix; no distribution update."""
import argparse
import hashlib
import json
import mimetypes
from pathlib import Path, PurePosixPath

import boto3

BUCKET = 'kyndrasoft-velisse-prod-beta-web'
BASE = 'releases/d379595/'
DEST = 'public-app/e9729df/'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    d = json.loads((args.package / 'frontend-manifest.json').read_text(encoding='utf-8'))
    assert d['base'] == '/' + BASE.rstrip('/') and d['revision'] == 'e9729df'
    current = d['current']
    copied, unchanged = set(d['copied']), set(d['unchanged'])
    assert copied.isdisjoint(unchanged) and copied | unchanged == set(current)
    assert copied == {'354.5591152b18ebc439.js', 'index.html', 'ngsw.json', 'runtime.f469400cc385a0ff.js'}
    assert len(current) == 231
    s3 = boto3.client('s3', region_name='us-east-1')
    assert not s3.list_objects_v2(Bucket=BUCKET, Prefix=DEST, MaxKeys=1).get('Contents'), 'Destination already exists; review before reusing'
    for name in sorted(current):
        p = PurePosixPath(name)
        assert not p.is_absolute() and '..' not in p.parts and '\\' not in name and not name.startswith('.')
        assert name.startswith('assets/') or len(p.parts) == 1
        if name in copied:
            data = (args.package / 'frontend-delta' / name).read_bytes()
        else:
            data = s3.get_object(Bucket=BUCKET, Key=BASE + name)['Body'].read()
        assert sha(data) == current[name], f'Mismatched build file: {name}'
    print('PASS_BASE_AND_DELTA', len(current), flush=True)
    if not args.apply:
        print('DRY_RUN: no AWS writes')
        return
    for name in sorted(current):
        if name in copied:
            data = (args.package / 'frontend-delta' / name).read_bytes()
            mime = mimetypes.guess_type(name)[0] or 'application/octet-stream'
            s3.put_object(Bucket=BUCKET, Key=DEST + name, Body=data, ContentType=mime, CacheControl='no-cache')
        else:
            s3.copy_object(Bucket=BUCKET, Key=DEST + name, CopySource={'Bucket': BUCKET, 'Key': BASE + name}, MetadataDirective='COPY')
    objects = list(s3.get_paginator('list_objects_v2').paginate(Bucket=BUCKET, Prefix=DEST).search('Contents[]'))
    assert {row['Key'][len(DEST):] for row in objects} == set(current)
    for name, checksum in current.items():
        assert sha(s3.get_object(Bucket=BUCKET, Key=DEST + name)['Body'].read()) == checksum, name
    print('PASS_IMMUTABLE_FRONTEND', DEST, len(current), flush=True)


if __name__ == '__main__':
    main()
