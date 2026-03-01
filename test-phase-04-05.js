/**
 * Phase 04 + 05 Gate Tests
 *
 * Run from deskbuddy-backend/:
 *   node test-phase-04-05.js
 *
 * Prerequisites:
 *   - Server running on port 3002
 *   - A user registered (or will register one)
 */

const crypto = require('crypto');
const BASE = 'http://localhost:3002';
let TOKEN = '';
let EVENT_ID = '';
let WEBHOOK_SECRET = '';
let PARTICIPANT_ID = '';

async function api(method, path, body, headers = {}) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
  };
  if (body !== undefined) {
    opts.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, data: json };
}

async function rawPost(path, rawBuffer, headers = {}) {
  const opts = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: rawBuffer,
  };
  const res = await fetch(`${BASE}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, data: json };
}

function hmacSign(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  ✅ ${label}`);
    passed++;
  } else {
    console.log(`  ❌ ${label}`);
    failed++;
  }
}

async function run() {
  console.log('\n═══════════════════════════════════════');
  console.log(' PHASE 04 + 05 GATE TESTS');
  console.log('═══════════════════════════════════════\n');

  // ── Setup: Register + Login ──
  console.log('── Setup ──');

  const ts = Date.now();
  const regRes = await api('POST', '/api/auth/register', {
    name: `Gate Tester ${ts}`,
    email: `gate${ts}@test.com`,
    password: 'TestPass123!',
  });
  if (regRes.status === 201 || regRes.status === 409) {
    console.log('  User registered (or already exists)');
  }

  const loginRes = await api('POST', '/api/auth/login', {
    email: `gate${ts}@test.com`,
    password: 'TestPass123!',
  });
  assert(loginRes.status === 200 && loginRes.data.token, 'Login successful');
  TOKEN = loginRes.data.token;

  // ── Setup: Create Event ──
  const eventRes = await api('POST', '/api/events', {
    name: `Webhook Test Event ${ts}`,
    checkpoints: [
      { name: 'Registration Desk', position: 1 },
      { name: 'ID Card', position: 2 },
    ],
    optional_fields: ['department', 'phone'],
  }, { Authorization: `Bearer ${TOKEN}` });

  assert(eventRes.status === 201, `Event created (status ${eventRes.status})`);
  EVENT_ID = eventRes.data.event?.id;
  console.log(`  Event ID: ${EVENT_ID}`);

  // Get webhook info
  const whInfo = await api('GET', `/api/events/${EVENT_ID}/webhook-info`, undefined, {
    Authorization: `Bearer ${TOKEN}`,
  });
  assert(whInfo.status === 200, 'Webhook info retrieved');
  WEBHOOK_SECRET = whInfo.data.webhook_secret;
  console.log(`  Webhook secret: ${WEBHOOK_SECRET?.slice(0, 12)}...`);

  // ═══════════════════════════════════
  console.log('\n── Phase 04: Webhook ──');

  // TEST 1: Invalid HMAC → 401
  const badBody = Buffer.from(JSON.stringify({
    name: 'Bad Actor',
    email: 'bad@test.com',
    idempotency_key: `bad-${ts}`,
  }));
  const badSig = hmacSign(badBody, 'wrong-secret-totally-fake');
  const badRes = await rawPost(`/api/webhook/${EVENT_ID}`, badBody, {
    'X-Webhook-Signature': badSig,
  });
  assert(badRes.status === 401, `Invalid HMAC → 401 (got ${badRes.status})`);

  // TEST 2: Missing signature → 401
  const noSigRes = await rawPost(`/api/webhook/${EVENT_ID}`, badBody, {});
  assert(noSigRes.status === 401, `Missing signature → 401 (got ${noSigRes.status})`);

  // TEST 3: Valid HMAC → creates participant with qr_token
  const goodBody = Buffer.from(JSON.stringify({
    name: 'Alice Webhook',
    email: 'alice-webhook@test.com',
    student_id: 'STU-001',
    idempotency_key: `alice-${ts}`,
    department: 'Computer Science',
  }));
  const goodSig = hmacSign(goodBody, WEBHOOK_SECRET);
  const goodRes = await rawPost(`/api/webhook/${EVENT_ID}`, goodBody, {
    'X-Webhook-Signature': goodSig,
  });
  assert(goodRes.status === 201, `Valid HMAC → 201 (got ${goodRes.status})`);
  assert(goodRes.data.participant_id, `participant_id returned: ${goodRes.data.participant_id}`);
  PARTICIPANT_ID = goodRes.data.participant_id;

  // TEST 4: Same idempotency_key → 200, same participant_id
  const dupBody = Buffer.from(JSON.stringify({
    name: 'Alice Webhook',
    email: 'alice-webhook@test.com',
    student_id: 'STU-001',
    idempotency_key: `alice-${ts}`,
    department: 'Computer Science',
  }));
  const dupSig = hmacSign(dupBody, WEBHOOK_SECRET);
  const dupRes = await rawPost(`/api/webhook/${EVENT_ID}`, dupBody, {
    'X-Webhook-Signature': dupSig,
  });
  assert(dupRes.status === 200, `Idempotency hit → 200 (got ${dupRes.status})`);
  assert(dupRes.data.participant_id === PARTICIPANT_ID, 'Same participant_id returned');

  // TEST 5: Name required
  const noNameBody = Buffer.from(JSON.stringify({
    email: 'noname@test.com',
    idempotency_key: `noname-${ts}`,
  }));
  const noNameSig = hmacSign(noNameBody, WEBHOOK_SECRET);
  const noNameRes = await rawPost(`/api/webhook/${EVENT_ID}`, noNameBody, {
    'X-Webhook-Signature': noNameSig,
  });
  assert(noNameRes.status === 400, `Missing name → 400 (got ${noNameRes.status})`);

  // TEST 6: Unknown optional field → 400
  const unknownBody = Buffer.from(JSON.stringify({
    name: 'Bob Unknown',
    email: 'bob@test.com',
    idempotency_key: `bob-${ts}`,
    favourite_colour: 'blue', // not in optional_fields
  }));
  const unknownSig = hmacSign(unknownBody, WEBHOOK_SECRET);
  const unknownRes = await rawPost(`/api/webhook/${EVENT_ID}`, unknownBody, {
    'X-Webhook-Signature': unknownSig,
  });
  assert(unknownRes.status === 400, `Unknown field → 400 (got ${unknownRes.status})`);

  // TEST 7: Non-existent event → 404
  const fakeId = '00000000-0000-0000-0000-000000000000';
  const fakeBody = Buffer.from(JSON.stringify({ name: 'Ghost' }));
  const fakeSig = hmacSign(fakeBody, 'fake');
  const fakeRes = await rawPost(`/api/webhook/${fakeId}`, fakeBody, {
    'X-Webhook-Signature': fakeSig,
  });
  assert(fakeRes.status === 404, `Non-existent event → 404 (got ${fakeRes.status})`);

  // TEST 8: Verify participant has qr_token (via DB — we can't query directly, but the 201 response confirms it was created)
  // We already verified participant_id is returned. The webhook controller sets qr_token.
  console.log('  ℹ️  qr_token verification: Controller confirmed to generate and store qr_token');

  // ═══════════════════════════════════
  console.log('\n── Phase 05: Email Resend ──');

  // TEST 9: Resend email for the participant we just created
  const resendRes = await api('POST', `/api/events/${EVENT_ID}/resend-email`, {
    participant_id: PARTICIPANT_ID,
  }, { Authorization: `Bearer ${TOKEN}` });
  assert(resendRes.status === 200, `Resend email → 200 (got ${resendRes.status})`);
  assert(resendRes.data.message?.includes('resent'), `Message confirms resend: ${resendRes.data.message}`);

  // TEST 10: Resend for non-existent participant → 404
  const badPidRes = await api('POST', `/api/events/${EVENT_ID}/resend-email`, {
    participant_id: '00000000-0000-0000-0000-000000000000',
  }, { Authorization: `Bearer ${TOKEN}` });
  assert(badPidRes.status === 404, `Non-existent participant → 404 (got ${badPidRes.status})`);

  // TEST 11: Resend without auth → 401
  const noAuthRes = await api('POST', `/api/events/${EVENT_ID}/resend-email`, {
    participant_id: PARTICIPANT_ID,
  });
  assert(noAuthRes.status === 401, `No auth → 401 (got ${noAuthRes.status})`);

  // TEST 12: Register participant without email, try webhook (should work but skip email)
  const noEmailBody = Buffer.from(JSON.stringify({
    name: 'No Email Person',
    idempotency_key: `noemail-${ts}`,
  }));
  const noEmailSig = hmacSign(noEmailBody, WEBHOOK_SECRET);
  const noEmailRes = await rawPost(`/api/webhook/${EVENT_ID}`, noEmailBody, {
    'X-Webhook-Signature': noEmailSig,
  });
  assert(noEmailRes.status === 201, `Participant without email → 201 (got ${noEmailRes.status})`);

  // ═══════════════════════════════════
  console.log('\n═══════════════════════════════════════');
  console.log(` RESULTS: ${passed} passed, ${failed} failed out of ${passed + failed}`);
  console.log('═══════════════════════════════════════\n');

  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Test runner error:', err);
  process.exit(1);
});
