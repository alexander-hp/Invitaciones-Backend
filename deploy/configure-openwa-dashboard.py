"""Configure the two private OpenWA dashboard virtual hosts on Lightsail."""
import argparse
import glob
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile
import time

STAGING = 'openwa-velisse.kyndrasoft.com'
PRODUCTION = 'openwa-prod-velisse.kyndrasoft.com'
ROOT = Path('/etc/caddy/Caddyfile')


def site(host, ip, port):
    return f'''{host} {{
  @operator remote_ip {ip}
  handle @operator {{
    header {{
      Cache-Control "no-store"
      X-Content-Type-Options nosniff
      Referrer-Policy no-referrer
      X-Frame-Options DENY
    }}
    @api path /api/* /socket.io/*
    handle @api {{
      reverse_proxy 127.0.0.1:{port}
    }}
    handle {{
      root * /srv/velisse-openwa-dashboard
      try_files {{path}} /index.html
      file_server
    }}
  }}
  handle {{
    respond "Forbidden" 403
  }}
}}
'''


def update_site(source, host, ip, port, required):
    # Match only a standalone site label; never replace a shared host list.
    pattern = re.compile(r'(?m)^[ \t]*(?:https://)?' + re.escape(host) + r'[ \t]*\{')
    matches = list(pattern.finditer(source))
    if not matches:
        if required or host in source:
            raise ValueError(f'Cannot locate standalone {host}; inspect imports privately')
        return source.rstrip() + '\n\n' + site(host, ip, port)
    if len(matches) != 1:
        raise ValueError(f'Duplicate {host} blocks')
    start = matches[0].start()
    cursor = matches[0].end()
    depth = 1
    while cursor < len(source) and depth:
        char = source[cursor]
        if char == '{':
            depth += 1
        elif char == '}':
            depth -= 1
        cursor += 1
    if depth:
        raise ValueError(f'Unclosed {host} block')
    original = source[start:cursor]
    if not all(x in original for x in ('remote_ip', f'127.0.0.1:{port}', '/srv/velisse-openwa-dashboard', '403')):
        raise ValueError(f'Unexpected existing {host} rules; stop')
    # Preserve every other byte of the main Caddyfile, including origin secrets.
    return source[:start] + site(host, ip, port).rstrip('\n') + source[cursor:]


def verify_adapted(adapted, ip):
    servers = json.loads(adapted)['apps']['http']['servers']
    routes = [route for server in servers.values() for route in server.get('routes', [])]
    for host, port in ((STAGING, 2785), (PRODUCTION, 2786)):
        matching = [route for route in routes if any(host in match.get('host', []) for match in route.get('match', []))]
        if len(matching) != 1:
            raise ValueError(f'Expected one active route for {host}')
        config = json.dumps(matching[0])
        for expected in ('remote_ip', str(ip), f'127.0.0.1:{port}', '403'):
            if expected not in config:
                raise ValueError(f'Missing dashboard rule for {host}')


def imported_files(root, seen=None):
    if seen is None:
        seen = set()
    path = root.resolve(strict=True)
    if path in seen or not path.is_file():
        return
    seen.add(path)
    yield path
    for line in path.read_text().splitlines():
        if not re.match(r'^\s*import\s+', line):
            continue
        parts = shlex.split(line, comments=True)
        if len(parts) < 2:
            continue
        pattern = Path(parts[1])
        if not pattern.is_absolute():
            pattern = path.parent / pattern
        for filename in glob.glob(str(pattern)):
            child = Path(filename)
            if child.is_file() and child.resolve().is_relative_to(ROOT.parent):
                yield from imported_files(child, seen)


def recent_peer(handshakes, now):
    rows = handshakes.splitlines()
    if len(rows) != 1:
        return False
    fields = rows[0].split()
    return len(fields) == 2 and fields[1].isdigit() and int(fields[1]) > 0 and 0 <= now - int(fields[1]) < 180


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ip', type=ipaddress.IPv4Address)
    parser.add_argument('--site-file', type=Path,
                        help='Verified active Caddyfile containing the staging site')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--wireguard-peer', action='store_true',
                        help='Allow only the configured Velisse tunnel peer after testing')
    args = parser.parse_args()
    if args.wireguard_peer:
        if str(args.ip) != '10.203.194.2':
            parser.error('Expected the exact Velisse WireGuard peer IPv4')
    elif not args.ip.is_global:
        parser.error('Expected a public operator IPv4, or the explicitly selected tunnel peer')
    if os.geteuid() != 0:
        parser.error('Run as root')
    if args.wireguard_peer:
        # Require a recent authenticated handshake before removing the old gate.
        handshakes = subprocess.check_output(['wg', 'show', 'wg-velisse', 'latest-handshakes'], text=True)
        if not recent_peer(handshakes, int(time.time())):
            parser.error('Expected one recently authenticated tunnel peer')
    os.umask(0o077)
    if args.site_file:
        site_file = args.site_file.resolve(strict=True)
    else:
        matches = [path for path in imported_files(ROOT) if re.search(r'(?m)^[ \t]*(?:https://)?' + re.escape(STAGING) + r'[ \t]*\{', path.read_text())]
        if len(matches) != 1:
            raise ValueError('Expected one active staging dashboard declaration; use --site-file after inspecting imports')
        site_file = matches[0]
    if not site_file.is_relative_to(ROOT.parent) or not site_file.is_file():
        parser.error('Expected a verified file under /etc/caddy')
    source = site_file.read_text()
    updated = update_site(source, STAGING, args.ip, 2785, True)
    updated = update_site(updated, PRODUCTION, args.ip, 2786, False)
    assert Path('/srv/velisse-openwa-dashboard/index.html').is_file()
    for port in (2785, 2786):
        subprocess.run(['curl', '-fsS', '--max-time', '10', '-o', '/dev/null', f'http://127.0.0.1:{port}/api/health'], check=True)
    fd, file = tempfile.mkstemp(prefix='.velisse-openwa-', dir='/opt/velisse')
    os.close(fd)
    candidate = Path(file)
    try:
        candidate.write_text(updated)
        # Validate with the same environment as the live service. Never print it.
        pid = int(subprocess.check_output(['systemctl', 'show', '-p', 'MainPID', '--value', 'caddy'], text=True))
        assert pid > 1
        env = dict(item.decode().split('=', 1) for item in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0') if b'=' in item)
        backup = Path(tempfile.mkdtemp(prefix='velisse-openwa-caddy-', dir='/opt/velisse')) / 'Caddyfile.before'
        shutil.copy2(site_file, backup)
        stat = site_file.stat()
        os.chown(candidate, stat.st_uid, stat.st_gid)
        os.chmod(candidate, stat.st_mode & 0o777)
        # An imported file must be validated through the main Caddyfile. Stage
        # the replacement on disk; the running proxy stays untouched until reload.
        os.replace(candidate, site_file)
        reloaded = False
        try:
            with open('/var/log/velisse-openwa-caddy-validation.log', 'w') as log:
                subprocess.run(['/usr/bin/caddy', 'validate', '--config', str(ROOT), '--adapter', 'caddyfile'], env=env, stdout=log, stderr=log, check=True)
                adapted = subprocess.check_output(['/usr/bin/caddy', 'adapt', '--config', str(ROOT), '--adapter', 'caddyfile'], env=env, stderr=log)
            verify_adapted(adapted, args.ip)
            print('CADDY_VALIDATED', flush=True)
            if not args.apply:
                shutil.copy2(backup, site_file)
                print('CADDY_DRY_RUN: no change to running configuration', flush=True)
                return
            reloaded = True
            subprocess.run(['systemctl', 'reload', 'caddy'], check=True)
            for port in (4000, 4001):
                subprocess.run(['curl', '-fsS', '--max-time', '10', '-o', '/dev/null', f'http://127.0.0.1:{port}/ready'], check=True)
        except Exception:
            shutil.copy2(backup, site_file)
            if reloaded:
                subprocess.run(['systemctl', 'reload', 'caddy'], check=True)
            raise
        print('CADDY_APPLIED: verify both dashboard HTTPS URLs and external 403', flush=True)
    finally:
        candidate.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
