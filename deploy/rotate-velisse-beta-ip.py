"""Rotate the single-IP gate on the six Velisse CloudFront functions.

Run in authorized AWS CloudShell; dry run by default. No other distributions
or functions are touched. Keep the private backup directory for rollback.
"""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import tempfile

NAMES = tuple(f'velisse-{env}-{part}' for env in ('staging', 'prod-beta')
              for part in ('api', 'media', 'static'))


def replacement(source, old, new):
    if 'event.viewer.ip' not in source or '403' not in source:
        raise ValueError('Expected single-IP gate not found')
    if source.count(old) == 1 and new not in source:
        return source.replace(old, new)
    if old not in source and source.count(new) == 1:
        return source
    raise ValueError('Unexpected IP gate; review before deployment')


def aws(*args):
    return json.loads(subprocess.check_output(['aws', 'cloudfront', *args], text=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old', type=ipaddress.IPv4Address)
    parser.add_argument('new', type=ipaddress.IPv4Address)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.old == args.new:
        parser.error('Old and new IPs must differ')
    if not args.new.is_global:
        parser.error('New IP must be a public IPv4 address')
    os.umask(0o077)
    backup = Path(tempfile.mkdtemp(prefix='velisse-edge-ip-', dir=Path.home()))
    prepared = []
    for name in NAMES:
        livefile = backup / (name + '.live.js')
        devfile = backup / (name + '.development.js')
        aws('get-function', '--name', name, '--stage', 'LIVE', str(livefile))
        dev = aws('get-function', '--name', name, '--stage', 'DEVELOPMENT', str(devfile))
        source = livefile.read_text()
        if devfile.read_text() != source:
            raise ValueError(f'Unpublished changes exist in {name}; stop')
        changed = replacement(source, str(args.old), str(args.new))
        desc = aws('describe-function', '--name', name, '--stage', 'DEVELOPMENT')
        cfg = backup / (name + '.config.json')
        cfg.write_text(json.dumps(desc['FunctionSummary']['FunctionConfig']))
        outfile = backup / (name + '.new.js')
        outfile.write_text(changed)
        if changed != source:
            prepared.append((name, outfile, cfg, dev['ETag']))
        print(f'VALIDATED {name}', flush=True)
    print(f'Backup: {backup}', flush=True)
    if not args.apply:
        print(f'DRY RUN: {len(prepared)} functions to update; no cloud writes')
        return
    # Every function is validated before any update is published.
    for name, outfile, cfg, etag in prepared:
        updated = aws('update-function', '--name', name, '--if-match', etag,
                      '--function-config', 'file://' + str(cfg), '--function-code', 'fileb://' + str(outfile))
        aws('publish-function', '--name', name, '--if-match', updated['ETag'])
        print(f'PUBLISHED {name}', flush=True)
    print('PASS: exact Velisse functions updated; verify allowed and external requests')


if __name__ == '__main__':
    main()
