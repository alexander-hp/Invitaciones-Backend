const assert = require('assert');
const {
  MS_PER_DAY,
  computeAccessLinkExpiresAt,
  evaluateAccessLinkState
} = require('../src/utils/accessLinkValidity');

function run() {
  const now = new Date('2026-12-28T18:00:00.000Z');

  // 1. Evento futuro (+120 días): el enlace de portal externo NO debe caducar antes del evento
  const futureEventDate = new Date('2027-04-27T00:00:00.000Z');
  const futureExpiry = computeAccessLinkExpiresAt({
    now,
    days: 30,
    eventDate: futureEventDate,
    role: 'guest_portal'
  });
  assert(
    futureExpiry.getTime() > futureEventDate.getTime() + 6 * MS_PER_DAY,
    `El enlace debe cubrir el evento futuro + margen (obtenido: ${futureExpiry.toISOString()})`
  );

  // 2. Desfase de zona horaria (ej. UTC-6 a las 23:30 local = 05:30 UTC del día siguiente):
  //    al normalizar a 23:59:59.999Z + margen, no caduca durante el día del evento en México.
  const lateLocalEventTime = new Date('2027-04-28T05:30:00.000Z');
  const duringEventEval = evaluateAccessLinkState(
    { token: 'tok-future', expiresAt: futureExpiry },
    lateLocalEventTime
  );
  assert.strictEqual(duringEventEval.ok, true, 'El enlace debe abrir durante el evento en zona horaria local');
  assert.strictEqual(duringEventEval.state, 'active');

  // 3. Prueba antes, durante y después del límite exacto de vigencia
  const exactLimit = new Date('2027-01-10T12:00:00.000Z');
  const link = { token: 'tok-limit', expiresAt: exactLimit };

  const beforeLimit = evaluateAccessLinkState(link, new Date(exactLimit.getTime() - 1000));
  assert.strictEqual(beforeLimit.ok, true, 'Antes del límite debe abrir');
  assert.strictEqual(beforeLimit.state, 'active');

  const atLimit = evaluateAccessLinkState(link, new Date(exactLimit.getTime()));
  assert.strictEqual(atLimit.ok, true, 'En el límite exacto debe seguir vigente');
  assert.strictEqual(atLimit.state, 'active');

  const afterLimit = evaluateAccessLinkState(link, new Date(exactLimit.getTime() + 1));
  assert.strictEqual(afterLimit.ok, false, 'Después del límite debe rechazarse');
  assert.strictEqual(afterLimit.state, 'expired');
  assert.strictEqual(afterLimit.statusCode, 410);
  assert.strictEqual(afterLimit.code, 'ACCESS_LINK_EXPIRED');

  // 4. Enlace revocado (aunque tenga fecha futura) debe rechazarse como revocado
  const revoked = evaluateAccessLinkState(
    { token: 'tok-revoked', expiresAt: futureExpiry, revokedAt: now },
    now
  );
  assert.strictEqual(revoked.ok, false, 'Enlace revocado debe rechazarse');
  assert.strictEqual(revoked.state, 'revoked');
  assert.strictEqual(revoked.statusCode, 410);
  assert.strictEqual(revoked.code, 'ACCESS_LINK_REVOKED');

  // 5. Enlace inexistente debe devolverse como 404 not_found (separado de expirado)
  const missing = evaluateAccessLinkState(null, now);
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.state, 'not_found');
  assert.strictEqual(missing.statusCode, 404);
  assert.strictEqual(missing.code, 'ACCESS_LINK_NOT_FOUND');

  // 6. Override explícito corto (p. ej. 5 días para staff) se respeta exactamente
  const shortStaff = computeAccessLinkExpiresAt({
    now,
    days: 5,
    eventDate: futureEventDate,
    role: 'check_in'
  });
  assert.strictEqual(shortStaff.getTime(), now.getTime() + 5 * MS_PER_DAY);

  const maxExpiry = computeAccessLinkExpiresAt({
    now, explicitExpiresAt: new Date(now.getTime() + 500 * MS_PER_DAY)
  });
  assert.strictEqual(maxExpiry.getTime(), now.getTime() + 365 * MS_PER_DAY);
  assert.strictEqual(evaluateAccessLinkState({}, now).ok, false);
  assert.strictEqual(evaluateAccessLinkState({ expiresAt: 'invalid' }, now).ok, false);
  console.log('OK: VEL-03 external portal validity tests passed.');
}

run();
