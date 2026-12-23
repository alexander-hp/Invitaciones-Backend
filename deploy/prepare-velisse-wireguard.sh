#!/usr/bin/env bash
# Install an isolated operator tunnel. Run locally on velisse-prod as root.
# Client keys must be generated on the client; only its public key is passed here.
set -Eeuo pipefail
umask 077
iface=wg-velisse
subnet=10.203.194.0/24
peer=10.203.194.2/32
server_addr=10.203.194.1/24
port=51820
public_ip=44.218.155.64
root=/etc/wireguard
test "$(id -u)" = 0
test "${1:-}" = --client-public-key
client_key=${2:-}
[[ "$client_key" =~ ^[A-Za-z0-9+/]{43}=$ ]]
test "$(printf '%s' "$client_key" | base64 -d | wc -c)" = 32
test -d /opt/velisse/releases/backend-000ca06
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
test ! -e "$root/$iface.conf"
test ! -e /etc/sysctl.d/70-velisse-vpn.conf
if ip link show "$iface" >/dev/null 2>&1; then echo 'Existing tunnel, stop'; exit 1; fi
if ip -4 route show | grep -q '10\.203\.194\.'; then echo 'VPN subnet conflict'; exit 1; fi
for p in 4000 4001; do curl -fsS --max-time 10 -o /dev/null "http://127.0.0.1:$p/ready"; done
command -v iptables >/dev/null
for chain in VELISSE_WG_IN VELISSE_WG_FWD; do
  if iptables -nL "$chain" >/dev/null 2>&1; then echo 'Existing VPN firewall chain, stop'; exit 1; fi
done
command -v wg >/dev/null || { apt-get update -qq; apt-get install -y --no-install-recommends wireguard-tools; }
install -d -m 700 "$root"
wan=$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1);exit}}')
[[ "$wan" =~ ^[a-zA-Z0-9_.-]+$ ]]
test "$wan" != "$iface"
old_forward=$(sysctl -n net.ipv4.ip_forward)
key=$(wg genkey)
pub=$(printf '%s\n' "$key" | wg pubkey)
# Keep the VPN client isolated from the instance and other routed networks.
# Only Caddy HTTPS to the server and public HTTPS may be reached from the peer.
cat > "$root/$iface.conf" <<EOF
[Interface]
Address = $server_addr
ListenPort = $port
PrivateKey = $key
PostUp = iptables -N VELISSE_WG_IN; iptables -A VELISSE_WG_IN -s $peer -p tcp --dport 443 -j ACCEPT; iptables -A VELISSE_WG_IN -j DROP; iptables -I INPUT 1 -i %i -j VELISSE_WG_IN
PostUp = iptables -N VELISSE_WG_FWD; iptables -A VELISSE_WG_FWD -d 0.0.0.0/8 -j DROP; iptables -A VELISSE_WG_FWD -d 10.0.0.0/8 -j DROP; iptables -A VELISSE_WG_FWD -d 100.64.0.0/10 -j DROP; iptables -A VELISSE_WG_FWD -d 127.0.0.0/8 -j DROP; iptables -A VELISSE_WG_FWD -d 169.254.0.0/16 -j DROP; iptables -A VELISSE_WG_FWD -d 172.16.0.0/12 -j DROP; iptables -A VELISSE_WG_FWD -d 192.168.0.0/16 -j DROP; iptables -A VELISSE_WG_FWD -d 224.0.0.0/3 -j DROP; iptables -A VELISSE_WG_FWD -s $peer -o $wan -p tcp --dport 443 -j ACCEPT; iptables -A VELISSE_WG_FWD -j DROP; iptables -I FORWARD 1 -i %i -j VELISSE_WG_FWD; iptables -I FORWARD 1 -o %i -d $peer -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
PostUp = iptables -t nat -A POSTROUTING -s $peer -o $wan -j MASQUERADE
PreDown = iptables -t nat -D POSTROUTING -s $peer -o $wan -j MASQUERADE; iptables -D FORWARD -o %i -d $peer -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT; iptables -D FORWARD -i %i -j VELISSE_WG_FWD; iptables -F VELISSE_WG_FWD; iptables -X VELISSE_WG_FWD; iptables -D INPUT -i %i -j VELISSE_WG_IN; iptables -F VELISSE_WG_IN; iptables -X VELISSE_WG_IN
[Peer]
PublicKey = $client_key
AllowedIPs = $peer
EOF
unset key
chmod 600 "$root/$iface.conf"
printf 'net.ipv4.ip_forward = 1\n' > /etc/sysctl.d/70-velisse-vpn.conf
rollback() {
  systemctl disable --now "wg-quick@$iface" >/dev/null 2>&1 || true
  iptables -t nat -D POSTROUTING -s "$peer" -o "$wan" -j MASQUERADE 2>/dev/null || true
  iptables -D FORWARD -o "$iface" -d "$peer" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null || true
  iptables -D FORWARD -i "$iface" -j VELISSE_WG_FWD 2>/dev/null || true
  iptables -D INPUT -i "$iface" -j VELISSE_WG_IN 2>/dev/null || true
  for chain in VELISSE_WG_IN VELISSE_WG_FWD; do
    iptables -F "$chain" 2>/dev/null || true
    iptables -X "$chain" 2>/dev/null || true
  done
  rm -f "$root/$iface.conf" /etc/sysctl.d/70-velisse-vpn.conf
  sysctl -q -w "net.ipv4.ip_forward=$old_forward"
}
if ! sysctl -q -w net.ipv4.ip_forward=1 || ! systemctl enable --now "wg-quick@$iface"; then rollback; exit 1; fi
if ! wg show "$iface" public-key >/dev/null || ! curl -fsS --max-time 10 -o /dev/null http://127.0.0.1:4000/ready || ! curl -fsS --max-time 10 -o /dev/null http://127.0.0.1:4001/ready; then rollback; exit 1; fi
printf 'WIREGUARD_READY\nSERVER_PUBLIC_KEY=%s\nENDPOINT=%s:%s\nCLIENT_ADDRESS=%s\n' "$pub" "$public_ip" "$port" "$peer"
# Do not open the Lightsail firewall or change any access gate until separately approved.
