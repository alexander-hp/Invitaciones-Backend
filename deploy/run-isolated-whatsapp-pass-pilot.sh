#!/usr/bin/env bash
# One explicitly authorized test message. No Atlas, existing API or staging changes.
set -Eeuo pipefail
umask 077
archive=${1:?Verified candidate archive required}
sha=${2:?Expected SHA-256 required}
phone=${3:?Approved test recipient, international digits}
[[ "$sha" =~ ^[a-f0-9]{64}$ && "$phone" =~ ^[1-9][0-9]{7,14}$ ]]
test "$(id -u)" = 0
printf '%s  %s\n' "$sha" "$archive" | sha256sum -c -
root=/opt/velisse
work=$(mktemp -d "$root/whatsapp-pilot.XXXXXX")
api=velisse-whatsapp-pilot-api
mongo=velisse-whatsapp-pilot-mongo
network=velisse-whatsapp-pilot-isolated
gateway=velisse-production-beta-openwa-1
prodnet=velisse-production-beta_default
image=velisse-api:whatsapp-pilot-df1e784
mongoimage=mongo:8.0
created_net=false; created_mongo=false; created_api=false; created_key=false
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
test "$(docker inspect "$gateway" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}')" = velisse-production-beta_openwa-data
for n in "$api" "$mongo"; do if docker inspect "$n" >/dev/null 2>&1; then echo 'Pilot container already exists'; exit 1; fi; done
if docker network inspect "$network" >/dev/null 2>&1; then echo 'Pilot network already exists'; exit 1; fi
docker image inspect "$mongoimage" >/dev/null
docker network inspect "$prodnet" >/dev/null
docker exec "$gateway" node -e 'require("reflect-metadata"); const assert=require("node:assert/strict"); const {validateSync}=require("class-validator"); const {SendMediaMessageDto}=require("/app/dist/modules/message/dto/send-message.dto.js"); const dto=Object.assign(new SendMediaMessageDto(),{chatId:"15550101010@c.us",url:"http://velisse-whatsapp-pilot-api.internal:4000/api/guests/whatsapp-pass/token/pase.png",mimetype:"image/png",filename:"pase.png",caption:"QA"}); assert.equal(validateSync(dto).length,0); console.log("PASS_OPENWA_MEDIA_DTO")'
docker exec -i "$gateway" node - "$phone" <<'JS'
const fs = require('node:fs'), assert = require('node:assert/strict');
(async () => {
  const headers = {'X-API-Key': fs.readFileSync('/app/data/.api-key','utf8').trim()};
  const base = 'http://127.0.0.1:2785/api';
  async function get(path) { const r = await fetch(base+path,{headers,signal:AbortSignal.timeout(10000)}); assert(r.ok); return r.json(); }
  const sessions = await get('/sessions');
  assert(sessions.length===1 && sessions[0].name==='velisse-production' && sessions[0].status==='ready');
  const number = process.argv[2].replace(/^52(?=\d{10}$)/,'521');
  const path = '/sessions/'+encodeURIComponent(sessions[0].id);
  const contact = await get(path+'/contacts/check/'+encodeURIComponent(number));
  assert(contact.exists===true && contact.whatsappId===number+'@c.us');
  const history = await get(path+'/messages?chatId='+encodeURIComponent(contact.whatsappId)+'&limit=100');
  assert(Array.isArray(history.messages) && history.total<=100);
  assert(!history.messages.some(m=>m.direction==='outgoing' && m.type==='image' && String(m.body).includes('Velisse: prueba tecnica del pase personalizado')));
  console.log('PASS_NO_PRIOR_PILOT_IMAGE');
})().catch(()=>{console.error('PILOT_HISTORY_CHECK_FAILED');process.exitCode=1});
JS
awk '/^MemAvailable:/ {found=1; if($2<1250000)exit 1} END{if(!found)exit 1}' /proc/meminfo
cleanup() {
  set +e
  if "$created_api"; then docker rm -f "$api" >/dev/null 2>&1; fi
  if "$created_mongo"; then docker rm -f -v "$mongo" >/dev/null 2>&1; fi
  if "$created_net"; then docker network rm "$network" >/dev/null 2>&1; fi
  # Revoke only this uniquely named temporary credential, not the dashboard key.
  if "$created_key"; then
    docker exec -i "$gateway" node - "$(cat "$work/key-name")" <<'JS'
const fs=require('node:fs');
(async()=>{const key=fs.readFileSync('/app/data/.api-key','utf8').trim();const headers={'X-API-Key':key};const base='http://127.0.0.1:2785/api';const r=await fetch(base+'/auth/api-keys',{headers});if(!r.ok)throw Error();const rows=(await r.json()).filter(k=>k.name===process.argv[2]&&k.role==='operator'&&k.isActive);if(rows.length!==1)throw Error();const rev=await fetch(base+'/auth/api-keys/'+rows[0].id+'/revoke',{method:'POST',headers});if(!rev.ok)throw Error();console.log('PILOT_KEY_REVOKED')})().catch(()=>{console.error('PILOT_KEY_REVOCATION_NEEDS_REVIEW');process.exitCode=1});
JS
  fi
  rm -f "$work/api.env" "$work/key-name"
}
trap cleanup EXIT
tar -tzf "$archive" | python3 -c 'import sys; expected={"src/config/env.js","src/models/WhatsAppSendGuard.js","src/services/whatsappPilot.js","src/services/whatsappService.js","scripts/testWhatsAppPilot.cjs","scripts/testWhatsAppPilotMongo.cjs","scripts/productionPassPilot.cjs"}; files={s.strip() for s in sys.stdin if not s.strip().endswith("/")}; assert files==expected, "Unexpected archive contents"'
tar -xzf "$archive" -C "$work" --no-same-owner --no-same-permissions
cat > "$work/Dockerfile" <<'EOF'
FROM velisse-api:000ca06
COPY src/ /app/src/
COPY scripts/ /app/scripts/
EOF
docker build --network none -t "$image" "$work" >/dev/null
docker run --rm --network none --entrypoint node "$image" scripts/testWhatsAppPilot.cjs
docker network create --internal "$network" >/dev/null; created_net=true
docker run -d --rm --name "$mongo" --network "$network" --memory 512m "$mongoimage" --wiredTigerCacheSizeGB 0.25 >/dev/null; created_mongo=true
for i in $(seq 1 30); do if docker exec "$mongo" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1; then break; fi; sleep 1; done
docker exec "$mongo" mongosh --quiet --eval 'if(db.adminCommand({ping:1}).ok!==1)quit(1)' >/dev/null
printf 'Velisse pass pilot %s\n' "$(basename "$work")" > "$work/key-name"
created_key=true
docker exec -i "$gateway" node - "$(cat "$work/key-name")" "$phone" > "$work/api.env" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
(async()=>{const key=fs.readFileSync('/app/data/.api-key','utf8').trim();const base='http://127.0.0.1:2785/api';const headers={'X-API-Key':key,'Content-Type':'application/json'};const req=async(p,body)=>{const r=await fetch(base+p,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});assert(r.ok);return r.json()};const s=await req('/sessions');assert(s.length===1&&s[0].name==='velisse-production'&&s[0].status==='ready');const phone=process.argv[3];const normalize=v=>String(v).replace(/^521(?=\d{10}$)/,'52');assert(normalize(s[0].phone)!==normalize(phone));const k=await req('/auth/api-keys',{name:process.argv[2],role:'operator',allowedSessions:[s[0].id],expiresAt:new Date(Date.now()+1800000).toISOString()});assert(k.role==='operator'&&/^owa_k1_[a-f0-9]{64}$/.test(k.apiKey));const env={NODE_ENV:'production',PORT:'4000',MONGODB_URI:'mongodb://velisse-whatsapp-pilot-mongo:27017/velisse_whatsapp_pilot',JWT_SECRET:crypto.randomBytes(40).toString('hex'),CLIENT_URL:'https://d3qkhrbm36g9qm.cloudfront.net',PUBLIC_BASE_URL:'https://d3qkhrbm36g9qm.cloudfront.net',WHATSAPP_PROVIDER:'openwa',WHATSAPP_PILOT_RECIPIENTS:phone,WHATSAPP_PILOT_DAILY_LIMIT:'1',WHATSAPP_OPENWA_TIMEOUT_MS:'60000',OPENWA_BASE_URL:'http://openwa:2785',OPENWA_MEDIA_BASE_URL:'http://velisse-whatsapp-pilot-api.internal:4000/api',OPENWA_API_KEY:k.apiKey,OPENWA_SESSION_ID:s[0].id,OPENWA_WEBHOOK_SECRET:crypto.randomBytes(32).toString('hex')};for(const [k,v] of Object.entries(env))console.log(k+'='+v)})().catch(()=>{console.error('PILOT_CREDENTIAL_SETUP_FAILED');process.exitCode=1});
JS
chmod 600 "$work/api.env"
# Hold the pilot before any HTTP send until the running container has registered its network alias.
docker create --name "$api" --network "$network" --env-file "$work/api.env" --memory 768m --entrypoint sh "$image" -ec 'for i in $(seq 1 30); do if test -f /tmp/pilot-dns-ready; then exec node scripts/productionPassPilot.cjs; fi; sleep 1; done; exit 1' >/dev/null; created_api=true
docker network connect --alias velisse-whatsapp-pilot-api.internal "$prodnet" "$api"
docker start "$api" >/dev/null
docker exec "$gateway" node -e 'require("node:dns").lookup("velisse-whatsapp-pilot-api.internal",(e,ip)=>{if(e||!ip){console.error("PILOT_DNS_FAILED");process.exitCode=1;return}console.log("PASS_INTERNAL_MEDIA_DNS")})'
# No published port. The only live dependency is the existing scoped OpenWA session.
docker exec "$api" touch /tmp/pilot-dns-ready
docker logs -f "$api"
docker wait "$api" >/dev/null
test "$(docker inspect "$api" --format '{{.State.ExitCode}}')" = 0
for p in 4000 4001; do curl -fsS --max-time 8 -o /dev/null "http://127.0.0.1:$p/ready"; done
echo PASS_ISOLATED_PRODUCTION_PILOT
