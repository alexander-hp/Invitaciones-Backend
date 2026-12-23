#!/usr/bin/env bash
# Isolated split-tunnel operator access. Run on velisse-prod.
set -Eeuo pipefail
umask 077
iface=wg-velisse
peer=10.203.194.2/32
server=10.203.194.1
port=51820
public_ip=44.218.155.64
root=/etc/wireguard
proxy=/etc/velisse-operator-proxy
unit=/etc/systemd/system/velisse-operator-proxy.service
test "$(id -u)" = 0
test "${1:-}" = --client-public-key
client_key=${2:-}
[[ "$client_key" =~ ^[A-Za-z0-9+/]{43}=$ ]]
test "$(printf '%s' "$client_key" | base64 -d | wc -c)" = 32
test -d /opt/velisse/releases/backend-000ca06
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
test ! -e "$root/$iface.conf"
test ! -e "$proxy"
test ! -e "$unit"
if ip link show "$iface" >/dev/null 2>&1; then echo 'Existing tunnel, stop'; exit 1; fi
if ip -4 route show | grep -q '10\.203\.194\.'; then echo 'VPN subnet conflict'; exit 1; fi
if command -v squid >/dev/null; then echo 'Existing Squid installation, stop'; exit 1; fi
awk '/^MemAvailable:/ { found=1; if ($2 < 524288) exit 1 } END { if (!found) exit 1 }' /proc/meminfo
for p in 4000 4001; do curl -fsS --max-time 10 -o /dev/null "http://127.0.0.1:$p/ready"; done
command -v iptables >/dev/null
for chain in VELISSE_WG_IN VELISSE_WG_FWD; do
  if iptables -nL "$chain" >/dev/null 2>&1; then echo 'Existing VPN firewall chain, stop'; exit 1; fi
done
# Prevent the distribution service from starting with its default listener.
systemctl mask squid.service
apt-get update -qq
apt-get install -y --no-install-recommends wireguard-tools squid
systemctl stop squid.service
test "$(systemctl is-enabled squid.service)" = masked
install -d -m 700 "$root"
install -d -m 755 "$proxy"
rollback() {
  systemctl disable --now velisse-operator-proxy.service "wg-quick@$iface" >/dev/null 2>&1 || true
  iptables -D FORWARD -i "$iface" -j VELISSE_WG_FWD 2>/dev/null || true
  iptables -D INPUT -i "$iface" -j VELISSE_WG_IN 2>/dev/null || true
  for chain in VELISSE_WG_IN VELISSE_WG_FWD; do
    iptables -F "$chain" 2>/dev/null || true
    iptables -X "$chain" 2>/dev/null || true
  done
  rm -f "$root/$iface.conf" "$proxy/squid.conf" "$unit"
  rmdir "$proxy" 2>/dev/null || true
  systemctl daemon-reload
}
trap 'rollback; echo "VPN_SETUP_FAILED" >&2' ERR
key=$(wg genkey)
pub=$(printf '%s\n' "$key" | wg pubkey)
cat > "$root/$iface.conf" <<EOF
[Interface]
Address = $server/24
ListenPort = $port
PrivateKey = $key
PostUp = iptables -N VELISSE_WG_IN; iptables -A VELISSE_WG_IN -s $peer -d $server -p tcp --dport 3128 -j ACCEPT; iptables -A VELISSE_WG_IN -s $peer -d $server -p tcp --dport 443 -j ACCEPT; iptables -A VELISSE_WG_IN -j DROP; iptables -I INPUT 1 -i %i -j VELISSE_WG_IN
PostUp = iptables -N VELISSE_WG_FWD; iptables -A VELISSE_WG_FWD -j DROP; iptables -I FORWARD 1 -i %i -j VELISSE_WG_FWD
PreDown = iptables -D FORWARD -i %i -j VELISSE_WG_FWD; iptables -F VELISSE_WG_FWD; iptables -X VELISSE_WG_FWD; iptables -D INPUT -i %i -j VELISSE_WG_IN; iptables -F VELISSE_WG_IN; iptables -X VELISSE_WG_IN
[Peer]
PublicKey = $client_key
AllowedIPs = $peer
EOF
unset key
chmod 600 "$root/$iface.conf"
cat > "$proxy/squid.conf" <<EOF
http_port $server:3128
visible_hostname velisse-operator-proxy
acl operator src $peer
acl tls_port port 443
acl beta dstdomain -n d3rcpqu85e5dwp.cloudfront.net d3qkhrbm36g9qm.cloudfront.net
acl restricted dst 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/3 ::/0
http_access deny !operator
http_access deny !CONNECT
http_access deny !tls_port
http_access deny !beta
http_access deny restricted
http_access allow operator beta
http_access deny all
cache deny all
cache_mem 16 MB
access_log none
cache_log /var/log/velisse-operator-proxy/cache.log
cache_store_log none
pid_filename none
EOF
chmod 644 "$proxy/squid.conf"
cat > "$unit" <<EOF
[Unit]
Description=Velisse private HTTPS operator proxy
Requires=wg-quick@$iface.service
After=wg-quick@$iface.service network-online.target
PartOf=wg-quick@$iface.service
[Service]
Type=simple
User=proxy
Group=proxy
LogsDirectory=velisse-operator-proxy
ExecStart=/usr/sbin/squid -N -f $proxy/squid.conf
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
/usr/sbin/squid -k parse -f "$proxy/squid.conf" >/dev/null 2>&1
systemctl enable --now "wg-quick@$iface" velisse-operator-proxy.service
sleep 2
systemctl is-active --quiet velisse-operator-proxy.service
wg show "$iface" public-key >/dev/null
for p in 4000 4001; do curl -fsS --max-time 10 -o /dev/null "http://127.0.0.1:$p/ready"; done
ss -ltn | grep -F "$server:3128" >/dev/null
trap - ERR
printf 'WIREGUARD_READY\nSERVER_PUBLIC_KEY=%s\nENDPOINT=%s:%s\nCLIENT_ADDRESS=%s\n' "$pub" "$public_ip" "$port" "$peer"
# Cloud firewall and access gates are separate, controlled acceptance steps.
