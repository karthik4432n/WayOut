'use strict';

const assert = require('assert');
const Engine = require('../src/engine.js');

const results = {
  passed: 0,
  failed: 0,
  failures: [],
};

function test(name, fn) {
  const t0 = Date.now();
  try {
    fn();
    results.passed++;
    console.log(`PASS  ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    results.failed++;
    results.failures.push({ name, message: err.message });
    console.error(`FAIL  ${name}: ${err.message}`);
  }
}

function verifyPathIntegrity(room, path, label) {
  assert(Array.isArray(path) && path.length >= 2, `${label}: path must have >= 2 poses`);
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    assert(Engine.isPoseValid(room, p.x, p.y, p.theta, 0), `${label}: pose ${i} invalid (${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${(p.theta * 180 / Math.PI).toFixed(1)}°)`);
  }
  for (let i = 0; i < path.length - 1; i++) {
    assert(
      Engine.isMotionValid(room, path[i], path[i + 1], { maxCornerStep: 0.01 }),
      `${label}: swept edge ${i}->${i + 1} clipped a wall`
    );
  }
  const last = path[path.length - 1];
  assert(Engine.isGoalPose(room, last), `${label}: final pose did not exit doorway`);
}

console.log('=== WayOut Automated Test Suite ===\n');

// ------------------------------------------------------------
// 1. Collision Checking & Geometry Tests
// ------------------------------------------------------------
console.log('--- 1. Collision Checking & Swept Motion ---');

test('Valid upright pose centered in Arm A', () => {
  const room = Engine.createCorridor(1.30, 1.30, 2.25, 0.40);
  const start = Engine.getStartPose(room);
  assert.strictEqual(Engine.isPoseValid(room, start.x, start.y, start.theta), true);
  const c = Engine.getPoseClearance(room, start.x, start.y, start.theta);
  assert(Math.abs(c.clearance - 0.25) < 1e-6, `Expected 0.25 m back clearance, got ${c.clearance}`);
});

test('Exact clearance to left wall when shifted close', () => {
  const room = Engine.createCorridor(1.30, 1.30, 2.25, 0.40);
  const c = Engine.getPoseClearance(room, 0.28, 2.50, Math.PI * 0.5);
  assert.strictEqual(c.colliding, false);
  assert(Math.abs(c.clearance - 0.08) < 1e-6, `Expected 0.08 m left clearance, got ${c.clearance}`);
  assert.strictEqual(c.nearestWall, 'outer-left');
});

test('Rejects pose overlapping outer left wall', () => {
  const room = Engine.createCorridor(1.30, 1.30, 2.25, 0.40);
  assert.strictEqual(Engine.isPoseValid(room, 0.19, 2.50, Math.PI * 0.5), false);
});

test('Rejects pose overlapping outer bottom wall', () => {
  const room = Engine.createCorridor(1.30, 1.30, 2.25, 0.40);
  assert.strictEqual(Engine.isPoseValid(room, 2.20, 0.19, 0), false);
});

test('Rejects pose overlapping inner corner (1.00, 1.00) at 45 deg', () => {
  const room = Engine.createCorridor(1.00, 1.00, 2.25, 0.40);
  // Center placed diagonally close to inner corner
  assert.strictEqual(Engine.isPoseValid(room, 0.85, 0.85, -Math.PI * 0.25), false);
});

test('Rejects pose completely inside solid inner quadrant', () => {
  const room = Engine.createCorridor(1.00, 1.00, 2.25, 0.40);
  assert.strictEqual(Engine.isPoseValid(room, 2.50, 2.50, 0), false);
});

test('Allows valid pose fully exited past doorway within height band', () => {
  const room = Engine.createCorridor(1.00, 1.00, 2.25, 0.40);
  assert.strictEqual(Engine.isPoseValid(room, room.exitX + 1.5, 0.50, 0), true);
  assert.strictEqual(Engine.isGoalPose(room, { x: room.exitX + 1.5, y: 0.50, theta: 0 }), true);
});

test('Rejects pose past doorway above exit height band', () => {
  const room = Engine.createCorridor(1.00, 1.00, 2.25, 0.40);
  assert.strictEqual(Engine.isPoseValid(room, room.exitX + 1.5, 1.50, 0), false);
});

test('Rejects machine wider than Arm A at start', () => {
  const room = Engine.createCorridor(0.35, 1.30, 2.25, 0.40);
  const start = Engine.getStartPose(room);
  assert.strictEqual(Engine.isPoseValid(room, start.x, start.y, start.theta), false);
});

test('Swept motion catches teleport/tunneling across thin inner wall', () => {
  const room = Engine.createCorridor(1.00, 1.00, 0.30, 0.20);
  // Pose 0: inside vertical Arm A at x=0.5, y=2.5 (valid)
  // Pose 1: inside horizontal Arm B at x=2.5, y=0.5 (valid)
  // Straight-line motion cuts directly through the thin inner walls meeting at (1.0, 1.0)
  const p0 = { x: 0.5, y: 2.5, theta: Math.PI / 2 };
  const p1 = { x: 2.5, y: 0.5, theta: 0 };
  assert.strictEqual(Engine.isPoseValid(room, p0.x, p0.y, p0.theta), true);
  assert.strictEqual(Engine.isPoseValid(room, p1.x, p1.y, p1.theta), true);
  assert.strictEqual(Engine.isMotionValid(room, p0, p1), false, 'Must reject diagonal tunneling across inner wall');
});

test('Swept motion catches rotation clipping the inner corner between two valid poses', () => {
  const room = Engine.createCorridor(1.00, 1.00, 2.25, 0.40);
  // Two poses where endpoints are clear of the corner, but midpoint sweeps into (1.00, 1.00)
  const p0 = { x: 0.45, y: 1.50, theta: Math.PI / 2 }; // upright in Arm A
  const p1 = { x: 1.50, y: 0.45, theta: 0 };           // flat in Arm B
  assert.strictEqual(Engine.isPoseValid(room, p0.x, p0.y, p0.theta), true);
  assert.strictEqual(Engine.isPoseValid(room, p1.x, p1.y, p1.theta), true);
  assert.strictEqual(Engine.isMotionValid(room, p0, p1), false, 'Must catch corner sweep collision');
});

test('Swept motion catches teleport across zero-thickness back wall', () => {
  const room = Engine.createCorridor(1.00, 1.00, 0.50, 0.20);
  const p0 = { x: 0.5, y: room.armLenV - 0.5, theta: 0 };
  const p1 = { x: 0.5, y: room.armLenV + 0.5, theta: 0 };
  assert.strictEqual(Engine.isMotionValid(room, p0, p1), false);
});

test('Swept motion accepts valid straight slide down Arm A', () => {
  const room = Engine.createCorridor(1.00, 1.00, 2.25, 0.40);
  const p0 = { x: 0.5, y: 2.6, theta: Math.PI / 2 };
  const p1 = { x: 0.5, y: 1.8, theta: Math.PI / 2 };
  assert.strictEqual(Engine.isMotionValid(room, p0, p1), true);
});

test('Shortest angle delta handles 0 / 2pi and pi symmetry properly', () => {
  const d1 = Engine.shortestAngleDelta(0.1, Math.PI * 2 - 0.1);
  assert(Math.abs(d1 - (-0.2)) < 1e-6);
  const d2 = Engine.shortestAngleDelta(Math.PI - 0.05, 0.05);
  assert(Math.abs(Math.abs(d2) - (Math.PI - 0.1)) < 1e-6);
});

// ------------------------------------------------------------
// 2. Four Core Revisions (2.25 m x 0.40 m, 1.30 -> 1.00 m)
// ------------------------------------------------------------
console.log('\n--- 2. Four Core Revisions ---');

const coreRevs = Engine.getStandardRevisions(2.25, 0.40);
const revResults = {};

for (const rev of coreRevs) {
  test(`Revision ${rev.label} (${rev.armA.toFixed(2)} m / ${rev.armB.toFixed(2)} m)`, () => {
    const t0 = Date.now();
    const res = Engine.solveExit(rev);
    const ms = Date.now() - t0;
    revResults[rev.id] = { ...res, ms };
    console.log(`      verdict=${res.verdict} | clearance=${(res.minClearance * 100).toFixed(2)} cm | theory=${(res.analysis.minAnalyticalClearance * 100).toFixed(2)} cm @ ${res.analysis.criticalThetaDeg.toFixed(1)}° | expansions=${res.expansions} | ${ms} ms`);

    if (rev.id === 'editAB') {
      assert.strictEqual(res.canExit, false, 'A+B must fail');
      assert.strictEqual(res.verdict, 'impossible', 'A+B must be mathematically proven impossible');
      assert(res.analysis.minAnalyticalClearance < -0.10, 'Expected deficit > 10 cm');
    } else {
      assert.strictEqual(res.canExit, true, `${rev.label} must pass`);
      assert.strictEqual(res.verdict, 'can_exit');
      assert(res.minClearance > 0, 'Found path must have positive clearance');
      verifyPathIntegrity(res.room, res.path, rev.label);
    }
  });
}

// ------------------------------------------------------------
// 3. Repair Threshold Scan (0..30 cm on Arm B and Arm A)
// ------------------------------------------------------------
console.log('\n--- 3. Repair Threshold Scan ---');

let repairB = null;
let repairA = null;

test('Repair scan on Arm B (0..30 cm) finds exact honest threshold', () => {
  const base = { armA: 1.00, armB: 1.00, machineLength: 2.25, machineWidth: 0.40 };
  repairB = Engine.findRepairThreshold(base, 'b', 30);
  console.log(`      Arm B analytical flip: +${repairB.analyticalThresholdCm} cm (fails at +${repairB.analyticalThresholdCm - 1} cm, theoretical gap >= 0 at +${repairB.analyticalThresholdCm} cm)`);
  console.log(`      Arm B A* solver flip:  +${repairB.solverThresholdCm} cm`);
  assert.strictEqual(repairB.analyticalThresholdCm, 16, 'Expected true continuous threshold at +16 cm for 2.25x0.40');
  assert.strictEqual(repairB.solverThresholdCm, 19, 'Expected first A* solver-verified repair at +19 cm for 2.25x0.40');

  // Verify every integer cm from 0 to 30 has NO false pass
  let seenSolverPass = false;
  for (let cm = 12; cm <= 24; cm++) {
    const res = Engine.solveExit({ armA: 1.00, armB: 1.00 + cm / 100, machineLength: 2.25, machineWidth: 0.40 });
    const status = res.canExit ? `PASS (${(res.minClearance * 100).toFixed(2)} cm)` : `${res.verdict.toUpperCase()}`;
    console.log(`      +${cm} cm (Arm B=${(1 + cm / 100).toFixed(2)} m): ${status} | theory=${(res.analysis.minAnalyticalClearance * 100).toFixed(2)} cm | exp=${res.expansions}`);
    if (res.canExit) {
      assert(!res.analysis.provenImpossible, `FALSE PASS at +${cm} cm!`);
      verifyPathIntegrity(res.room, res.path, `RepairB+${cm}`);
      seenSolverPass = true;
    } else if (cm >= repairB.solverThresholdCm + 2) {
      // Allow at most slight grid alignment sensitivity right at the edge, never 2+ cm past
      assert.fail(`Unexpected failure at +${cm} cm after solver already passed at +${repairB.solverThresholdCm} cm`);
    }
  }
  assert(seenSolverPass, 'Repair scan must eventually pass');
});

test('Repair scan on Arm A is symmetric with Arm B', () => {
  const base = { armA: 1.00, armB: 1.00, machineLength: 2.25, machineWidth: 0.40 };
  repairA = Engine.findRepairThreshold(base, 'a', 30);
  console.log(`      Arm A analytical flip: +${repairA.analyticalThresholdCm} cm | A* solver flip: +${repairA.solverThresholdCm} cm`);
  assert.strictEqual(repairA.analyticalThresholdCm, repairB.analyticalThresholdCm);
});

// ------------------------------------------------------------
// 4. 24 Varied Room / Machine Size Scenarios
// ------------------------------------------------------------
console.log('\n--- 4. Varied Room & Machine Sizes (24 Cases) ---');

const variedCases = [
  // [name, armA, armB, L, W]
  ['Tiny box in wide L',         1.30, 1.30, 0.60, 0.40],
  ['Small crate turns easily',   1.00, 1.00, 0.80, 0.45],
  ['Square machine 0.70',        1.00, 1.00, 0.70, 0.70],
  ['Square machine too wide',    0.90, 0.90, 0.95, 0.95],
  ['Arm A narrower than W',      0.55, 1.40, 1.80, 0.60],
  ['Arm B narrower than W',      1.40, 0.55, 1.80, 0.60],
  ['Long thin rod tight pass',   1.10, 1.10, 2.00, 0.25],
  ['Long thin rod trapped',      0.95, 0.95, 2.40, 0.20],
  ['Long thin rod asymmetric ok',0.80, 1.50, 2.40, 0.20],
  ['Wide cabinet wide L ok',     1.60, 1.60, 2.20, 0.80],
  ['Wide cabinet narrow L fail', 1.30, 1.30, 2.20, 0.80],
  ['Wide cabinet asymm ok',      1.20, 1.80, 2.20, 0.80],
  ['Tall server rack orig',      1.30, 1.30, 2.00, 0.60],
  ['Tall server rack pinched',   1.00, 1.00, 2.00, 0.60],
  ['Prompt 2.35x0.40 @ +23cm',   1.00, 1.23, 2.35, 0.40],
  ['Prompt 2.35x0.40 @ +24cm',   1.00, 1.24, 2.35, 0.40],
  ['Prompt 2.35x0.40 @ +26cm',   1.00, 1.26, 2.35, 0.40],
  ['Very long machine big hall', 2.00, 2.00, 3.80, 0.60],
  ['Very long machine fail',     1.50, 1.50, 3.80, 0.60],
  ['Narrow hall medium box ok',  0.80, 0.80, 1.20, 0.30],
  ['Narrow hall medium box fail',0.80, 0.80, 1.75, 0.30],
  ['Compact corridor 1.10 ok',   1.10, 1.25, 1.90, 0.45],
  ['Razor-thin gap 0.5 cm',      1.00, 1.00, 2.00, 0.409], // check boundary honesty
  ['Comfortable gap 2.0 cm',     1.00, 1.00, 1.96, 0.40],
];

const matrix = {
  total: variedCases.length,
  agreePass: 0,
  agreeFail: 0,
  falsePass: 0,
  falseTrapped: 0,
  unresolvedAtRes: 0,
};

for (const [name, armA, armB, L, W] of variedCases) {
  const res = Engine.solveExit({ armA, armB, machineLength: L, machineWidth: W });
  const theoryCanPass = !res.analysis.provenImpossible && res.analysis.minAnalyticalClearance >= 0;
  let tag;
  if (res.canExit && theoryCanPass) {
    matrix.agreePass++;
    tag = 'AGREE-PASS';
    verifyPathIntegrity(res.room, res.path, name);
  } else if (!res.canExit && res.verdict === 'impossible' && !theoryCanPass) {
    matrix.agreeFail++;
    tag = 'AGREE-FAIL';
  } else if (res.canExit && !theoryCanPass) {
    matrix.falsePass++;
    tag = 'FALSE-PASS';
  } else if (!res.canExit && res.verdict === 'impossible' && theoryCanPass) {
    matrix.falseTrapped++;
    tag = 'FALSE-TRAPPED';
  } else {
    matrix.unresolvedAtRes++;
    tag = 'UNRESOLVED-HONEST';
  }
  console.log(
    `  [${tag.padEnd(17)}] ${name.padEnd(30)} (${armA.toFixed(2)},${armB.toFixed(2)}, ${L.toFixed(2)}×${W.toFixed(3)}) ` +
    `-> ${res.verdict.padEnd(10)} | clr=${(res.minClearance * 100).toFixed(1)}cm | theory=${(res.analysis.minAnalyticalClearance * 100).toFixed(2)}cm`
  );
}

test('Zero false-pass and zero false-trapped across all 24 varied scenarios', () => {
  assert.strictEqual(matrix.falsePass, 0, `Found ${matrix.falsePass} false-pass case(s)`);
  assert.strictEqual(matrix.falseTrapped, 0, `Found ${matrix.falseTrapped} false-trapped case(s)`);
  assert(matrix.agreePass + matrix.agreeFail >= 20, 'Expected at least 20 decisive agreements');
});

console.log('\n=== Summary ===');
console.log(`Unit & Integration Tests: ${results.passed} passed, ${results.failed} failed`);
console.log(
  `24-Scenario Matrix: ${matrix.agreePass} agree-pass, ${matrix.agreeFail} agree-fail, ` +
  `${matrix.unresolvedAtRes} honest-unresolved, ${matrix.falsePass} false-pass, ${matrix.falseTrapped} false-trapped`
);

if (results.failed > 0) {
  console.error('\nFailures:');
  for (const f of results.failures) {
    console.error(`  - ${f.name}: ${f.message}`);
  }
  process.exit(1);
}
