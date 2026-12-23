const http = require('node:http');
const assert = require('node:assert/strict');
let sent = 0;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const reply = (status, value) => {res.writeHead(status, {'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  try {
    assert.equal(req.headers['x-api-key'], 'fixture-only');
    if (url.pathname === '/api/sessions/fixture') return reply(200,{status:'ready',phone:'15550101999'});
    if (url.pathname === '/api/sessions/fixture/contacts/check/15550101010') return reply(200,{exists:true,whatsappId:'15550101010@c.us'});
    if (url.pathname === '/api/sessions/fixture/messages/send-image' && req.method==='POST') {
      const chunks=[]; for await (const chunk of req) chunks.push(chunk);
      const payload=JSON.parse(Buffer.concat(chunks));
      assert.equal(payload.chatId,'15550101010@c.us');
      assert.equal(payload.mimetype,'image/png');
      assert(!payload.base64);
      const media=new URL(payload.url);
      assert.equal(media.origin,'http://velisse-whatsapp-pilot-api.internal:4000');
      assert(media.pathname.startsWith('/api/guests/whatsapp-pass/'));
      const response=await fetch(media,{signal:AbortSignal.timeout(40000)});
      assert.equal(response.status,200);
      assert(response.headers.get('content-type').startsWith('image/png'));
      const png=Buffer.from(await response.arrayBuffer());
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(++sent,1,'Unexpected duplicate provider send');
      console.log('MOCK_GATEWAY_FETCHED_SIGNED_PNG');
      return reply(200,{success:true,messageId:'synthetic-ack'});
    }
    return reply(404,{message:'Unexpected route'});
  } catch(error) {console.error('MOCK_FAILED',error.name);reply(500,{message:'Mock failed'});}
});
server.listen(2785,'0.0.0.0');
