/**
 * Phase 06 + 07 Gate Tests
 *
 * Run: node test-phase-06-07.js
 *
 * Phase 06 Gates:
 *   - Scan valid QR → participant_checkpoints row created, scan_logs has 1 row
 *   - Scan same QR again → already_completed: true, scan_logs has 2 rows, participant_checkpoints still 1 row
 *   - QR with mismatched event_id → 400
 *
 * Phase 07 Gates:
 *   - GET /participants returns checkpoint_status object with true/false per checkpoint
 *   - PUT /participants/:pid → update confirms change
 *   - Volunteer JWT → 403 on all three participant endpoints
 */

const crypto = require('crypto');
const BASE = 'http://localhost:3002';

let ADMIN_TOKEN = '';
let VOLUNTEER_TOKEN = '';
let EVENT_ID = '';
let CHECKPOINT_1_ID = '';
let CHECKPOINT_2_ID = '';
let WEBHOOK_SECRET = '';
let QR_SECRET = '';
let PARTICIPANT_IDS = [];
let QR_TOKENS = [];

async function api(method, path, body, headers = {}) {
  const opts = { method, headers: { 'Content-Type': 'application/json', ...headers } };
  if (body !== undefined) opts.body = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(`${BASE}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, data: json };
}

async function rawPost(path, rawBuffer, headers = {}) {
  const opts = { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: rawBuffer };
  const res = await fetch(`${BASE}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, data: json };
}

function hmacSign(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { console.log(`  ✅ ${label}`); passed++; }
  else { console.log(`  ❌ ${label}`); failed++; }
}

async function registerWebhookParticipant(name, email, idx) {
  const body = Buffer.from(JSON.stringify({
    name,
    email,
    idempotency_key: `p${idx}-${Date.now()}`,
  }));
  const sig = hmacSign(body, WEBHOOK_SECRET);
  const res = await rawPost(`/api/webhook/${EVENT_ID}`, body, { 'X-Webhook-Signature': sig });
  return res;
}

async function run() {
  console.log('\n═══════════════════════════════════════');
  console.log(' PHASE 06 + 07 GATE TESTS');
  console.log('═══════════════════════════════════════\n');

  const ts = Date.now();

  // ── Setup: Register Admin + Volunteer ──
  console.log('── Setup ──');

  // Admin user
  await api('POST', '/api/auth/register', {
    name: `Admin P6 ${ts}`, email: `admin-p6-${ts}@test.com`, password: 'AdminPass123!',
  });
  const adminLogin = await api('POST', '/api/auth/login', {
    email: `admin-p6-${ts}@test.com`, password: 'AdminPass123!',
  });
  assert(adminLogin.status === 200, 'Admin login');
  ADMIN_TOKEN = adminLogin.data.token;

  // Volunteer user
  await api('POST', '/api/auth/register', {
    name: `Volunteer P6 ${ts}`, email: `vol-p6-${ts}@test.com`, password: 'VolPass123!',
  });
  const volLogin = await api('POST', '/api/auth/login', {
    email: `vol-p6-${ts}@test.com`, password: 'VolPass123!',
  });
  assert(volLogin.status === 200, 'Volunteer login');
  VOLUNTEER_TOKEN = volLogin.data.token;
  const volUserId = volLogin.data.user.id;

  // Create event with 2 checkpoints
  const eventRes = await api('POST', '/api/events', {
    name: `Scan Test Event ${ts}`,
    checkpoints: [
      { name: 'Registration', position: 1 },
      { name: 'ID Card', position: 2 },
    ],
    optional_fields: ['department'],
  }, { Authorization: `Bearer ${ADMIN_TOKEN}` });
  assert(eventRes.status === 201, 'Event created');
  EVENT_ID = eventRes.data.event.id;
  CHECKPOINT_1_ID = eventRes.data.event.checkpoints[0].id;
  CHECKPOINT_2_ID = eventRes.data.event.checkpoints[1].id;
  console.log(`  Event: ${EVENT_ID}`);
  console.log(`  CP1: ${CHECKPOINT_1_ID} (Registration)`);
  console.log(`  CP2: ${CHECKPOINT_2_ID} (ID Card)`);

  // Get webhook secret
  const whInfo = await api('GET', `/api/events/${EVENT_ID}/webhook-info`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  WEBHOOK_SECRET = whInfo.data.webhook_secret;

  // Assign volunteer
  const assignRes = await api('POST', `/api/events/${EVENT_ID}/volunteers`, {
    userId: volUserId,
  }, { Authorization: `Bearer ${ADMIN_TOKEN}` });
  assert(assignRes.status === 201, `Volunteer assigned (${assignRes.status})`);

  // Register 5 participants via webhook
  console.log('\n  Registering 5 participants via webhook...');
  for (let i = 1; i <= 5; i++) {
    const res = await registerWebhookParticipant(`Participant ${i}`, `p${i}-${ts}@test.com`, i);
    assert(res.status === 201, `Participant ${i} registered (${res.status})`);
    PARTICIPANT_IDS.push(res.data.participant_id);
  }

  // Fetch QR tokens for each participant (we need them for scanning)
  // Use admin to get participant details
  for (let i = 0; i < PARTICIPANT_IDS.length; i++) {
    const pRes = await api('GET', `/api/events/${EVENT_ID}/participants/${PARTICIPANT_IDS[i]}`, undefined, {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
    });
    // qr_token is stripped, but has_qr should be true
    assert(pRes.data.participant?.has_qr === true, `Participant ${i + 1} has QR`);
  }

  // We need actual qr_tokens for scanning. Let's get them directly from DB via a raw query workaround.
  // Instead, let's use the webhook response — the webhook doesn't return qr_token.
  // We need to query the DB. Let me create a test helper endpoint... or just re-fetch via a raw DB approach.
  // Actually, let's fetch them using prisma via a temp script:
  console.log('\n  Fetching QR tokens from DB...');

  // Write a temp helper to extract QR tokens
  const { execSync } = require('child_process');
  const qrScript = `
    const prisma = require('./src/config/db');
    (async () => {
      const pids = ${JSON.stringify(PARTICIPANT_IDS)};
      const result = [];
      for (const pid of pids) {
        const p = await prisma.participant.findUnique({ where: { id: pid }, select: { qr_token: true } });
        result.push(p?.qr_token || null);
      }
      console.log(JSON.stringify(result));
      await prisma.$disconnect();
    })();
  `;
  const fs = require('fs');
  fs.writeFileSync('/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend/_tmp_qr.js', qrScript);
  const qrOutput = execSync('node _tmp_qr.js', {
    cwd: '/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend',
    timeout: 15000,
  }).toString().trim();
  // Extract the JSON line (last line that starts with [)
  const qrLines = qrOutput.split('\n');
  const qrJsonLine = qrLines.filter(l => l.trim().startsWith('[')).pop();
  QR_TOKENS = JSON.parse(qrJsonLine);
  fs.unlinkSync('/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend/_tmp_qr.js');
  assert(QR_TOKENS.every(t => t !== null), 'All QR tokens fetched');

  // ═══════════════════════════════════
  console.log('\n── Phase 06: Scan Flow ──');

  // TEST 1: Scan participant 1 at checkpoint 1 — should succeed
  const scan1 = await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_1_ID}/scan`, {
    qr_token: QR_TOKENS[0],
  }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  assert(scan1.status === 200, `First scan → 200 (got ${scan1.status})`);
  assert(scan1.data.participant_name === 'Participant 1', `Correct name: ${scan1.data.participant_name}`);
  assert(scan1.data.already_completed === false, `Not a duplicate: already_completed=${scan1.data.already_completed}`);
  assert(scan1.data.checkpoint_name === 'Registration', `Checkpoint name: ${scan1.data.checkpoint_name}`);

  // TEST 2: Scan same QR again at same checkpoint — should return already_completed: true
  const scan2 = await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_1_ID}/scan`, {
    qr_token: QR_TOKENS[0],
  }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  assert(scan2.status === 200, `Duplicate scan → 200 (got ${scan2.status})`);
  assert(scan2.data.already_completed === true, `Duplicate flagged: already_completed=${scan2.data.already_completed}`);

  // TEST 3: Verify scan_logs has 2 rows and participant_checkpoints has 1 row
  const countScript = `
    const prisma = require('./src/config/db');
    (async () => {
      const pcCount = await prisma.participantCheckpoint.count({
        where: { participant_id: '${PARTICIPANT_IDS[0]}', checkpoint_id: '${CHECKPOINT_1_ID}' }
      });
      const slCount = await prisma.scanLog.count({
        where: { participant_id: '${PARTICIPANT_IDS[0]}', checkpoint_id: '${CHECKPOINT_1_ID}' }
      });
      console.log(JSON.stringify({ pcCount, slCount }));
      await prisma.$disconnect();
    })();
  `;
  fs.writeFileSync('/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend/_tmp_count.js', countScript);
  const countOutput = execSync('node _tmp_count.js', {
    cwd: '/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend',
    timeout: 15000,
  }).toString().trim();
  const countLines = countOutput.split('\n').filter(l => l.trim().startsWith('{'));
  const counts = JSON.parse(countLines.pop());
  fs.unlinkSync('/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend/_tmp_count.js');
  assert(counts.pcCount === 1, `participant_checkpoints rows = ${counts.pcCount} (expected 1)`);
  assert(counts.slCount === 2, `scan_logs rows = ${counts.slCount} (expected 2)`);

  // TEST 4: Scan with mismatched event_id QR token → 400
  // Create a second event, register a participant, then try to scan that QR at the first event's checkpoint
  const event2Res = await api('POST', '/api/events', {
    name: `Other Event ${ts}`,
    checkpoints: [{ name: 'Gate', position: 1 }],
  }, { Authorization: `Bearer ${ADMIN_TOKEN}` });
  const event2Id = event2Res.data.event.id;
  const event2CpId = event2Res.data.event.checkpoints[0].id;
  const wh2 = await api('GET', `/api/events/${event2Id}/webhook-info`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  const foreignBody = Buffer.from(JSON.stringify({
    name: 'Foreign Person', email: 'foreign@test.com', idempotency_key: `foreign-${ts}`,
  }));
  const foreignSig = hmacSign(foreignBody, wh2.data.webhook_secret);
  const foreignReg = await rawPost(`/api/webhook/${event2Id}`, foreignBody, {
    'X-Webhook-Signature': foreignSig,
  });
  assert(foreignReg.status === 201, 'Foreign participant registered');

  // Fetch foreign participant's QR token
  const foreignQrScript = `
    const prisma = require('./src/config/db');
    (async () => {
      const p = await prisma.participant.findUnique({ where: { id: '${foreignReg.data.participant_id}' }, select: { qr_token: true } });
      console.log(JSON.stringify({ qr_token: p?.qr_token }));
      await prisma.$disconnect();
    })();
  `;
  fs.writeFileSync('/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend/_tmp_fqr.js', foreignQrScript);
  const fqrOut = execSync('node _tmp_fqr.js', {
    cwd: '/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend',
    timeout: 15000,
  }).toString().trim();
  const fqrLines = fqrOut.split('\n').filter(l => l.trim().startsWith('{'));
  const foreignQr = JSON.parse(fqrLines.pop()).qr_token;
  fs.unlinkSync('/Users/aryanvibhuti/Desktop/Projects/DeskBuddy/deskbuddy-backend/_tmp_fqr.js');

  // Try scanning the foreign QR at event 1's checkpoint — should fail with 400
  // First, we need volunteer access to event2 as well to make access work...
  // Actually, the foreign QR decrypts with event2's qr_secret, not event1's.
  // So trying to decrypt it with event1's qr_secret will fail → 400.
  const mismatchScan = await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_1_ID}/scan`, {
    qr_token: foreignQr,
  }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  assert(mismatchScan.status === 400, `Mismatched event QR → 400 (got ${mismatchScan.status})`);

  // TEST 5: Invalid/tampered QR token → 400
  const tamperedScan = await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_1_ID}/scan`, {
    qr_token: 'totally-fake-qr-token-here',
  }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  assert(tamperedScan.status === 400, `Tampered QR → 400 (got ${tamperedScan.status})`);

  // TEST 6: No auth → 401
  const noAuthScan = await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_1_ID}/scan`, {
    qr_token: QR_TOKENS[0],
  });
  assert(noAuthScan.status === 401, `No auth → 401 (got ${noAuthScan.status})`);

  // TEST 7: Scan participants for Phase 07 aggregate testing
  // Scan P2, P3 through checkpoint 1
  for (let i = 1; i <= 2; i++) {
    await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_1_ID}/scan`, {
      qr_token: QR_TOKENS[i],
    }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  }
  // Scan P1 through checkpoint 2
  await api('POST', `/api/events/${EVENT_ID}/checkpoints/${CHECKPOINT_2_ID}/scan`, {
    qr_token: QR_TOKENS[0],
  }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  console.log('  ℹ️  Additional scans done for Phase 07 aggregate testing');
  // State: CP1: P1✓ P2✓ P3✓ P4✗ P5✗ | CP2: P1✓ P2✗ P3✗ P4✗ P5✗

  // ═══════════════════════════════════
  console.log('\n── Phase 07: Participant Table ──');

  // TEST 8: GET /participants — admin sees all with checkpoint_status
  const listRes = await api('GET', `/api/events/${EVENT_ID}/participants`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  assert(listRes.status === 200, `GET participants → 200 (got ${listRes.status})`);
  assert(Array.isArray(listRes.data.participants), 'participants is array');
  assert(listRes.data.participants.length === 5, `5 participants returned (got ${listRes.data.participants.length})`);
  assert(listRes.data.pagination?.total === 5, `Pagination total = 5 (got ${listRes.data.pagination?.total})`);

  // Check checkpoint_status object structure
  const p1FromList = listRes.data.participants.find(p => p.name === 'Participant 1');
  assert(p1FromList !== undefined, 'Participant 1 found in list');
  if (p1FromList) {
    const cpStatus = p1FromList.checkpoint_status;
    assert(cpStatus?.Registration?.completed === true, `P1 Registration completed: ${cpStatus?.Registration?.completed}`);
    assert(cpStatus?.['ID Card']?.completed === true, `P1 ID Card completed: ${cpStatus?.['ID Card']?.completed}`);
  }

  const p4FromList = listRes.data.participants.find(p => p.name === 'Participant 4');
  if (p4FromList) {
    const cpStatus = p4FromList.checkpoint_status;
    assert(cpStatus?.Registration?.completed === false, `P4 Registration not completed: ${cpStatus?.Registration?.completed}`);
    assert(cpStatus?.['ID Card']?.completed === false, `P4 ID Card not completed: ${cpStatus?.['ID Card']?.completed}`);
  }

  // TEST 9: GET /participants/:pid — single participant with scan history
  const detailRes = await api('GET', `/api/events/${EVENT_ID}/participants/${PARTICIPANT_IDS[0]}`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  assert(detailRes.status === 200, `GET participant detail → 200 (got ${detailRes.status})`);
  assert(detailRes.data.participant?.name === 'Participant 1', 'Correct participant returned');
  assert(Array.isArray(detailRes.data.participant?.scan_logs), 'scan_logs is array');
  assert(detailRes.data.participant?.scan_logs.length >= 3, `P1 has >= 3 scan_logs (got ${detailRes.data.participant?.scan_logs.length})`);
  assert(detailRes.data.participant?.has_qr === true, 'has_qr is true (qr_token stripped)');
  assert(detailRes.data.participant?.qr_token === undefined, 'qr_token is NOT exposed');

  // TEST 10: PUT /participants/:pid — update participant data
  const updateRes = await api('PUT', `/api/events/${EVENT_ID}/participants/${PARTICIPANT_IDS[3]}`, {
    name: 'Updated Participant 4',
    participant_data: { department: 'Engineering' },
  }, { Authorization: `Bearer ${ADMIN_TOKEN}` });
  assert(updateRes.status === 200, `PUT participant → 200 (got ${updateRes.status})`);
  assert(updateRes.data.participant?.name === 'Updated Participant 4', `Name updated: ${updateRes.data.participant?.name}`);
  assert(updateRes.data.participant?.participant_data?.department === 'Engineering', 'participant_data merged');

  // Re-fetch to confirm persistence
  const refetchRes = await api('GET', `/api/events/${EVENT_ID}/participants/${PARTICIPANT_IDS[3]}`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  assert(refetchRes.data.participant?.name === 'Updated Participant 4', 'Update persisted on re-fetch');

  // TEST 11: Volunteer JWT → 403 on all participant endpoints
  console.log('\n  Testing volunteer 403 on participant endpoints...');
  const vListRes = await api('GET', `/api/events/${EVENT_ID}/participants`, undefined, {
    Authorization: `Bearer ${VOLUNTEER_TOKEN}`,
  });
  assert(vListRes.status === 403, `Volunteer GET /participants → 403 (got ${vListRes.status})`);

  const vDetailRes = await api('GET', `/api/events/${EVENT_ID}/participants/${PARTICIPANT_IDS[0]}`, undefined, {
    Authorization: `Bearer ${VOLUNTEER_TOKEN}`,
  });
  assert(vDetailRes.status === 403, `Volunteer GET /participants/:pid → 403 (got ${vDetailRes.status})`);

  const vUpdateRes = await api('PUT', `/api/events/${EVENT_ID}/participants/${PARTICIPANT_IDS[0]}`, {
    name: 'Hacked',
  }, { Authorization: `Bearer ${VOLUNTEER_TOKEN}` });
  assert(vUpdateRes.status === 403, `Volunteer PUT /participants/:pid → 403 (got ${vUpdateRes.status})`);

  // TEST 12: Pagination
  const page2 = await api('GET', `/api/events/${EVENT_ID}/participants?page=1&limit=2`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  assert(page2.status === 200, 'Pagination works');
  assert(page2.data.participants.length === 2, `Limit 2 returns 2 (got ${page2.data.participants.length})`);
  assert(page2.data.pagination.pages === 3, `Total pages = 3 (got ${page2.data.pagination.pages})`);

  // TEST 13: Search
  const searchRes = await api('GET', `/api/events/${EVENT_ID}/participants?search=Updated`, undefined, {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
  });
  assert(searchRes.status === 200, 'Search works');
  assert(searchRes.data.participants.length === 1, `Search "Updated" returns 1 (got ${searchRes.data.participants.length})`);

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
