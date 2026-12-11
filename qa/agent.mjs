
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { io } from 'socket.io-client';

const startedAt = new Date().toISOString();
const checks = [];

function run(label, command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 180000,
  });

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.slice(-12000);
  const passed = result.status === 0;

  checks.push({
    label,
    status: passed ? 'PASS' : 'FAIL',
    exitCode: result.status,
    output,
  });

  console.log(`\n[${passed ? 'PASS' : 'FAIL'}] ${label}`);
  if (output.trim()) console.log(output);

  return passed;
}

run('Automated unit and integration suites', 'npm', ['test']);
run('TypeScript strict type checks', 'npm', ['run', 'typecheck']);
run('Production frontend build', 'npm', [
  'run',
  'build',
  '--workspace',
  'frontend',
]);

const base = process.env.API_URL || 'http://localhost:4000';

try {
  const healthResponse = await fetch(`${base}/api/health`, {
    signal: AbortSignal.timeout(4000),
  });
  const health = await healthResponse.json();

  const healthOk =
    healthResponse.ok &&
    health.status === 'ok' &&
    health.simulator === 'connected' &&
    health.video === 'up';

  checks.push({
    label: 'Live backend health',
    status: healthOk ? 'PASS' : 'FAIL',
    details: health,
  });

  console.log(`\n[${healthOk ? 'PASS' : 'FAIL'}] Live backend health`);

  const devicesResponse = await fetch(`${base}/api/devices`, {
    signal: AbortSignal.timeout(4000),
  });
  const devicesBody = await devicesResponse.json();

  const drones = Array.isArray(devicesBody.devices)
    ? devicesBody.devices.filter((device) => device.type === 'drone')
    : [];

  const devicesOk = devicesResponse.ok && drones.length > 0;

  checks.push({
    label: 'Live simulator device availability',
    status: devicesOk ? 'PASS' : 'FAIL',
    details: {
      count: drones.length,
      devices: devicesBody.devices?.map((device) => device.id),
    },
  });

  console.log(`[${devicesOk ? 'PASS' : 'FAIL'}] Drone availability: ${drones.length}`);

  const stateResponse = await fetch(`${base}/api/control/state`, {
    signal: AbortSignal.timeout(4000),
  });
  const state = await stateResponse.json();

  const stateOk =
    stateResponse.ok &&
    state.running === true &&
    Object.keys(state.drones ?? {}).length >= drones.length;

  checks.push({
    label: 'Live simulator state consistency',
    status: stateOk ? 'PASS' : 'FAIL',
    details: {
      running: state.running,
      snapshotDrones: Object.keys(state.drones ?? {}).length,
      apiDrones: drones.length,
    },
  });

  console.log(`[${stateOk ? 'PASS' : 'FAIL'}] Simulator state consistency`);

  const faultsResponse = await fetch(`${base}/api/control/fault`, {
    signal: AbortSignal.timeout(4000),
  });
  const faultBody = await faultsResponse.json();

  const activeFaults = Array.isArray(faultBody.faults)
    ? faultBody.faults
    : [];

  const faultsOk = faultsResponse.ok && activeFaults.length === 0;

  checks.push({
    label: 'Unexpected active fault detection',
    status: faultsOk ? 'PASS' : 'FAIL',
    details: activeFaults,
  });

  console.log(`[${faultsOk ? 'PASS' : 'FAIL'}] Active fault check: ${activeFaults.length}`);
} catch (error) {
  checks.push({
    label: 'Live backend smoke checks',
    status: 'SKIP',
    details: `Backend unavailable at ${base}: ${error.message}`,
  });

  console.log('\n[SKIP] Live checks: backend unavailable. Start Docker and rerun.');
}


// Independent multi-user incident-room validation.
let incidentClientA;
let incidentClientB;

try {
  const connectClient = () =>
    new Promise((resolve, reject) => {
      const client = io(base, {
        reconnection: false,
        timeout: 5000,
      });

      const timer = setTimeout(() => {
        client.disconnect();
        reject(new Error('Socket connection timed out'));
      }, 6000);

      client.once('connect', () => {
        clearTimeout(timer);
        resolve(client);
      });

      client.once('connect_error', (error) => {
        clearTimeout(timer);
        client.disconnect();
        reject(error);
      });
    });

  incidentClientA = await connectClient();
  incidentClientB = await connectClient();

  const roomId = `qa-${Date.now()}`;
  const received = [];

  const observe = (client) => {
    client.on('incident:update', (snapshot) => {
      if (snapshot.incidentId === roomId) {
        received.push(snapshot);
      }
    });
  };

  observe(incidentClientA);
  observe(incidentClientB);

  incidentClientA.emit('incident:join', {
    incidentId: roomId,
    name: 'QA Operator A',
  });

  incidentClientB.emit('incident:join', {
    incidentId: roomId,
    name: 'QA Operator B',
  });

  await new Promise((resolve) => setTimeout(resolve, 1000));

  const latest = received.at(-1);
  const participants = latest?.participants ?? [];
  const ids = participants.map((participant) => participant.id);

  const hasTwoOperators =
    participants.some((p) => p.name === 'QA Operator A') &&
    participants.some((p) => p.name === 'QA Operator B');

  const hasDuplicateIds = new Set(ids).size !== ids.length;

  const incidentOk =
    received.length > 0 &&
    hasTwoOperators &&
    !hasDuplicateIds;

  checks.push({
    label: 'Incident room multi-user participant integrity',
    status: incidentOk ? 'PASS' : 'FAIL',
    details: {
      snapshotsReceived: received.length,
      participants,
      duplicateParticipantIds: hasDuplicateIds,
      bothOperatorsPresent: hasTwoOperators,
    },
  });

  console.log(
    `\n[${incidentOk ? 'PASS' : 'FAIL'}] Incident room participant integrity`,
    { participants, duplicateParticipantIds: hasDuplicateIds },
  );
} catch (error) {
  checks.push({
    label: 'Incident room multi-user participant integrity',
    status: 'FAIL',
    details: error.message,
  });

  console.log('\n[FAIL] Incident room participant integrity:', error.message);
} finally {
  incidentClientA?.disconnect();
  incidentClientB?.disconnect();
}


const report = {
  suite: 'FlytBase Independent QA Agent',
  startedAt,
  completedAt: new Date().toISOString(),
  summary: {
    passed: checks.filter((check) => check.status === 'PASS').length,
    failed: checks.filter((check) => check.status === 'FAIL').length,
    skipped: checks.filter((check) => check.status === 'SKIP').length,
  },
  checks,
};

await mkdir(new URL('./evidence/', import.meta.url), { recursive: true });

await writeFile(
  new URL('./evidence/latest-report.json', import.meta.url),
  JSON.stringify(report, null, 2),
);

console.log('\nEvidence written to qa/evidence/latest-report.json');

if (report.summary.failed > 0) {
  process.exitCode = 1;
}
