(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.WayOutEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const EPS = 1e-9;

  // Default KAIROS 2027 Phase 1 scenario (all units in meters)
  const DEFAULT_CONFIG = Object.freeze({
    machineLength: 2.25,
    machineWidth: 0.40,
    originalArmA: 1.30, // vertical entry corridor width (m)
    originalArmB: 1.30, // horizontal exit corridor width (m)
    editAArmA: 1.00,
    editBArmB: 1.00,
    minArmLength: 4.00,
  });

  const REVISIONS = Object.freeze({
    original: Object.freeze({
      id: 'original',
      label: 'Original',
      shortDesc: 'Both corridors 1.30 m wide',
      armA: 1.30,
      armB: 1.30,
    }),
    editA: Object.freeze({
      id: 'editA',
      label: 'Edit A',
      shortDesc: 'Arm A narrowed to 1.00 m',
      armA: 1.00,
      armB: 1.30,
    }),
    editB: Object.freeze({
      id: 'editB',
      label: 'Edit B',
      shortDesc: 'Arm B narrowed to 1.00 m',
      armA: 1.30,
      armB: 1.00,
    }),
    editAB: Object.freeze({
      id: 'editAB',
      label: 'A + B',
      shortDesc: 'Both arms narrowed to 1.00 m',
      armA: 1.00,
      armB: 1.00,
    }),
  });

  /**
   * Build an L-shaped corridor/room definition in world coordinates (meters, y-up).
   * - Outer corner sits at (0, 0).
   * - Vertical arm (Arm A, start room) spans x in [0, armA], y in [0, armLenV].
   * - Horizontal arm (Arm B, exit corridor) spans x in [0, armLenH], y in [0, armB].
   * - Exit doorway is open on the right edge x = armLenH, y in [0, armB].
   * - Inner solid building block occupies x >= armA && y >= armB.
   */
  function createCorridor(armA, armB, machineLength, machineWidth, options) {
    const opts = options || {};
    const L = Math.max(0.05, Number(machineLength));
    const W = Math.max(0.05, Number(machineWidth));
    const a = Math.max(0.05, Number(armA));
    const b = Math.max(0.05, Number(armB));

    // Ensure both arms are long enough that back walls never interfere with the corner turn
    const baseLen = Math.max(DEFAULT_CONFIG.minArmLength, L + 1.5, Math.hypot(L, W) + 1.0);
    const armLenV = Number(opts.armLenV) || Number(baseLen.toFixed(2));
    const armLenH = Number(opts.armLenH) || Number(baseLen.toFixed(2));

    // Explicit line-segment walls for collision and exact clearance measurement
    const walls = [
      { id: 'outer-left', x1: 0, y1: 0, x2: 0, y2: armLenV },
      { id: 'outer-bottom', x1: 0, y1: 0, x2: armLenH, y2: 0 },
      { id: 'back-top', x1: 0, y1: armLenV, x2: a, y2: armLenV },
      { id: 'inner-vertical', x1: a, y1: b, x2: a, y2: armLenV },
      { id: 'inner-horizontal', x1: a, y1: b, x2: armLenH, y2: b },
    ];

    return {
      armA: a,
      armB: b,
      armLenV,
      armLenH,
      machineLength: L,
      machineWidth: W,
      walls,
      innerCorner: { x: a, y: b },
      exitX: armLenH,
    };
  }

  /**
   * Compute the four corners of a rigid rectangle centered at pose (x, y, theta).
   * Length L lies along (cos theta, sin theta); width W along (-sin theta, cos theta).
   */
  function getRectCorners(x, y, theta, L, W) {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const hl = L * 0.5;
    const hw = W * 0.5;
    const ux = c * hl;
    const uy = s * hl;
    const vx = -s * hw;
    const vy = c * hw;
    return [
      { x: x + ux + vx, y: y + uy + vy },
      { x: x - ux + vx, y: y - uy + vy },
      { x: x - ux - vx, y: y - uy - vy },
      { x: x + ux - vx, y: y + uy - vy },
    ];
  }

  /**
   * Distance from point (px, py) to closed segment (x1, y1)-(x2, y2).
   */
  function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < EPS) {
      const ex = px - x1;
      const ey = py - y1;
      return ex * ex + ey * ey;
    }
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = x1 + t * dx;
    const cy = y1 + t * dy;
    const ex = px - cx;
    const ey = py - cy;
    return ex * ex + ey * ey;
  }

  /**
   * Orientation predicate for 2D segment intersection.
   */
  function orient(ax, ay, bx, by, cx, cy) {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  }

  function onSegment(ax, ay, bx, by, px, py) {
    return (
      px >= Math.min(ax, bx) - EPS &&
      px <= Math.max(ax, bx) + EPS &&
      py >= Math.min(ay, by) - EPS &&
      py <= Math.max(ay, by) + EPS
    );
  }

  /**
   * True if closed segments (a1-a2) and (b1-b2) intersect (including touching/collinear).
   */
  function segmentsIntersect(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
    const o1 = orient(a1x, a1y, a2x, a2y, b1x, b1y);
    const o2 = orient(a1x, a1y, a2x, a2y, b2x, b2y);
    const o3 = orient(b1x, b1y, b2x, b2y, a1x, a1y);
    const o4 = orient(b1x, b1y, b2x, b2y, a2x, a2y);

    if ((o1 > EPS && o2 < -EPS || o1 < -EPS && o2 > EPS) &&
        (o3 > EPS && o4 < -EPS || o3 < -EPS && o4 > EPS)) {
      return true;
    }
    if (Math.abs(o1) <= EPS && onSegment(a1x, a1y, a2x, a2y, b1x, b1y)) return true;
    if (Math.abs(o2) <= EPS && onSegment(a1x, a1y, a2x, a2y, b2x, b2y)) return true;
    if (Math.abs(o3) <= EPS && onSegment(b1x, b1y, b2x, b2y, a1x, a1y)) return true;
    if (Math.abs(o4) <= EPS && onSegment(b1x, b1y, b2x, b2y, a2x, a2y)) return true;
    return false;
  }

  /**
   * Test whether point (px, py) lies inside the oriented rectangle centered at (rx, ry, theta).
   */
  function pointInRect(px, py, rx, ry, theta, L, W, tol) {
    const margin = tol || 0;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const dx = px - rx;
    const dy = py - ry;
    const localX = dx * c + dy * s;
    const localY = -dx * s + dy * c;
    return Math.abs(localX) <= L * 0.5 + margin && Math.abs(localY) <= W * 0.5 + margin;
  }

  /**
   * Check whether a point is strictly inside the walkable corridor (or past the open right exit).
   */
  function isPointInWalkable(room, x, y, tol) {
    const t = tol || 0;
    if (x < -t || y < -t || y > room.armLenV + t) return false;
    // Past the right exit doorway: allowed only within the doorway height band [0, armB]
    if (x > room.armLenH + t) {
      return y >= -t && y <= room.armB + t;
    }
    // Inside the L-corridor: cannot enter the solid upper-right inner block (x > armA && y > armB)
    if (x > room.armA + t && y > room.armB + t) return false;
    return true;
  }

  /**
   * Exact collision check for a single pose against corridor interior and wall segments.
   * Rejects any overlap or boundary touch below `clearanceMargin` (default 0 = strict interior).
   */
  function isPoseValid(room, x, y, theta, clearanceMargin) {
    const L = room.machineLength;
    const W = room.machineWidth;
    const margin = clearanceMargin || 0;
    const corners = getRectCorners(x, y, theta, L, W);

    // 1. Center and all corners must be in walkable region
    if (!isPointInWalkable(room, x, y, 0)) return false;
    for (let i = 0; i < 4; i++) {
      if (!isPointInWalkable(room, corners[i].x, corners[i].y, 0)) return false;
    }

    // 2. Fast check: inner corner (armA, armB) cannot lie inside the rectangle
    if (pointInRect(room.armA, room.armB, x, y, theta, L, W, margin)) return false;

    // 3. Check all 4 rectangle edges against every wall segment (also catches zero-thickness walls)
    const walls = room.walls;
    for (let w = 0; w < walls.length; w++) {
      const seg = walls[w];
      // Fast endpoint-inside check for open doorway ends / inner corner
      if (pointInRect(seg.x1, seg.y1, x, y, theta, L, W, margin)) return false;
      if (pointInRect(seg.x2, seg.y2, x, y, theta, L, W, margin)) return false;
      for (let i = 0; i < 4; i++) {
        const c1 = corners[i];
        const c2 = corners[(i + 1) & 3];
        if (segmentsIntersect(c1.x, c1.y, c2.x, c2.y, seg.x1, seg.y1, seg.x2, seg.y2)) {
          return false;
        }
      }
      if (margin > 0) {
        const d = getRectToSegmentDistance(corners, seg);
        if (d < margin) return false;
      }
    }

    return true;
  }

  /**
   * Minimum Euclidean distance between a non-intersecting closed quad and a line segment.
   */
  function getRectToSegmentDistance(corners, seg) {
    let minSq = Infinity;
    for (let i = 0; i < 4; i++) {
      const d1 = pointToSegmentDistSq(corners[i].x, corners[i].y, seg.x1, seg.y1, seg.x2, seg.y2);
      if (d1 < minSq) minSq = d1;
      const c1 = corners[i];
      const c2 = corners[(i + 1) & 3];
      const d2 = pointToSegmentDistSq(seg.x1, seg.y1, c1.x, c1.y, c2.x, c2.y);
      if (d2 < minSq) minSq = d2;
      const d3 = pointToSegmentDistSq(seg.x2, seg.y2, c1.x, c1.y, c2.x, c2.y);
      if (d3 < minSq) minSq = d3;
    }
    return Math.sqrt(minSq);
  }

  /**
   * Compute exact minimum distance (in meters) from pose to the nearest wall segment.
   * Returns 0 if colliding/touching walls or outside walkable space, together with nearest wall id.
   */
  function getPoseClearance(room, x, y, theta) {
    const L = room.machineLength;
    const W = room.machineWidth;
    const corners = getRectCorners(x, y, theta, L, W);

    if (!isPoseValid(room, x, y, theta, 0)) {
      return { clearance: 0, colliding: true, nearestWall: findNearestWallId(corners, room.walls), nearestPoint: null };
    }

    let minDist = Infinity;
    let nearestWall = null;
    let nearestPoint = null;

    for (let w = 0; w < room.walls.length; w++) {
      const seg = room.walls[w];
      // Check corner -> wall segment
      for (let i = 0; i < 4; i++) {
        const p = closestPointOnSegment(corners[i].x, corners[i].y, seg.x1, seg.y1, seg.x2, seg.y2);
        const dx = corners[i].x - p.x;
        const dy = corners[i].y - p.y;
        const d = Math.hypot(dx, dy);
        if (d < minDist) {
          minDist = d;
          nearestWall = seg.id;
          nearestPoint = { x: p.x, y: p.y, rectX: corners[i].x, rectY: corners[i].y };
        }
      }
      // Check wall endpoint -> rect edge
      const endpoints = [{ x: seg.x1, y: seg.y1 }, { x: seg.x2, y: seg.y2 }];
      for (let e = 0; e < 2; e++) {
        const ep = endpoints[e];
        for (let i = 0; i < 4; i++) {
          const c1 = corners[i];
          const c2 = corners[(i + 1) & 3];
          const p = closestPointOnSegment(ep.x, ep.y, c1.x, c1.y, c2.x, c2.y);
          const d = Math.hypot(ep.x - p.x, ep.y - p.y);
          if (d < minDist) {
            minDist = d;
            nearestWall = seg.id;
            nearestPoint = { x: ep.x, y: ep.y, rectX: p.x, rectY: p.y };
          }
        }
      }
    }

    return {
      clearance: minDist === Infinity ? 0 : minDist,
      colliding: false,
      nearestWall,
      nearestPoint,
    };
  }

  function closestPointOnSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < EPS) return { x: x1, y: y1 };
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    return { x: x1 + t * dx, y: y1 + t * dy };
  }

  function findNearestWallId(corners, walls) {
    let minD = Infinity;
    let id = null;
    for (let w = 0; w < walls.length; w++) {
      const d = getRectToSegmentDistance(corners, walls[w]);
      if (d < minD) {
        minD = d;
        id = walls[w].id;
      }
    }
    return id;
  }

  /**
   * Shortest signed angle difference from a to b in (-pi, pi].
   */
  function normalizeAngle(theta) {
    let a = theta % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    return a;
  }

  function shortestAngleDelta(from, to) {
    let d = (to - from) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  /**
   * Continuous swept-motion check between pose p0 and pose p1.
   * Subdivides adaptively so no corner moves more than `maxCornerStep` meters
   * AND explicitly checks each corner's swept chord against every wall segment
   * to prevent tunneling through thin walls even if step size is large.
   */
  function isMotionValid(room, p0, p1, options) {
    const opts = options || {};
    const margin = opts.clearanceMargin || 0;
    const maxCornerStep = opts.maxCornerStep || 0.015; // 1.5 cm max corner motion per substep
    const L = room.machineLength;
    const W = room.machineWidth;
    const halfDiag = Math.hypot(L, W) * 0.5;

    if (!isPoseValid(room, p0.x, p0.y, p0.theta, margin)) return false;
    if (!isPoseValid(room, p1.x, p1.y, p1.theta, margin)) return false;

    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dTheta = shortestAngleDelta(p0.theta, p1.theta);
    const transDist = Math.hypot(dx, dy);
    const rotArc = Math.abs(dTheta) * halfDiag;
    const maxTravel = transDist + rotArc;

    // Fast path for identical poses
    if (maxTravel < EPS) return true;

    const steps = Math.max(1, Math.ceil(maxTravel / maxCornerStep));
    // Cap absurd teleports defensively while still rejecting wall crossings via chord test
    const safeSteps = Math.min(steps, 512);

    const walls = room.walls;
    let prevCorners = getRectCorners(p0.x, p0.y, p0.theta, L, W);

    for (let s = 1; s <= safeSteps; s++) {
      const t = s / safeSteps;
      const mx = p0.x + dx * t;
      const my = p0.y + dy * t;
      const mt = p0.theta + dTheta * t;

      if (s < safeSteps && !isPoseValid(room, mx, my, mt, margin)) {
        return false;
      }

      const currCorners = getRectCorners(mx, my, mt, L, W);
      // Verify no corner chord crossed any thin wall segment between consecutive substeps
      for (let i = 0; i < 4; i++) {
        for (let w = 0; w < walls.length; w++) {
          const seg = walls[w];
          if (segmentsIntersect(
            prevCorners[i].x, prevCorners[i].y,
            currCorners[i].x, currCorners[i].y,
            seg.x1, seg.y1, seg.x2, seg.y2
          )) {
            return false;
          }
        }
      }
      prevCorners = currCorners;
    }

    return true;
  }

  /**
   * Measure minimum clearance along an entire sequence of poses (with dense substepping).
   */
  function measurePathClearance(room, path, maxCornerStep) {
    if (!path || path.length === 0) return { minClearance: 0, pinchPose: null, pinchPoint: null, nearestWall: null };
    const stepLim = maxCornerStep || 0.015;
    const halfDiag = Math.hypot(room.machineLength, room.machineWidth) * 0.5;
    let minClearance = Infinity;
    let pinchPose = null;
    let pinchPoint = null;
    let nearestWall = null;

    for (let i = 0; i < path.length; i++) {
      const c = getPoseClearance(room, path[i].x, path[i].y, path[i].theta);
      if (c.clearance < minClearance) {
        minClearance = c.clearance;
        pinchPose = path[i];
        pinchPoint = c.nearestPoint;
        nearestWall = c.nearestWall;
      }
      if (i + 1 < path.length) {
        const p0 = path[i];
        const p1 = path[i + 1];
        const dTheta = shortestAngleDelta(p0.theta, p1.theta);
        const travel = Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.abs(dTheta) * halfDiag;
        const steps = Math.max(1, Math.min(256, Math.ceil(travel / stepLim)));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const mp = {
            x: p0.x + (p1.x - p0.x) * t,
            y: p0.y + (p1.y - p0.y) * t,
            theta: p0.theta + dTheta * t,
          };
          const mc = getPoseClearance(room, mp.x, mp.y, mp.theta);
          if (mc.clearance < minClearance) {
            minClearance = mc.clearance;
            pinchPose = mp;
            pinchPoint = mc.nearestPoint;
            nearestWall = mc.nearestWall;
          }
        }
      }
    }

    return {
      minClearance: minClearance === Infinity ? 0 : minClearance,
      pinchPose,
      pinchPoint,
      nearestWall,
    };
  }

  /**
   * Exact analytical bound for a rigid rectangle (L x W) turning an ideal 90-degree
   * L-corridor with arm widths (armA, armB).
   *
   * For any angle theta in [0, pi/2], keeping all corners inside x >= 0, y >= 0 forces
   * x0 >= 0, y0 >= L sin(theta), so the inner corner (a, b) must satisfy:
   *   f(theta) = a*sin(theta) + b*cos(theta) - L*sin(theta)*cos(theta) - W >= 0.
   *
   * When sqrt(L^2 + W^2) > max(a, b), the machine cannot flip 180 deg inside either arm,
   * so sweeping continuously from theta = pi/2 to 0 is unavoidable; thus min f(theta) < 0
   * is a rigorous proof that NO collision-free path exists at ANY resolution.
   */
  function analyzeLCorridor(armA, armB, machineLength, machineWidth) {
    const a = Number(armA);
    const b = Number(armB);
    const L = Number(machineLength);
    const W = Number(machineWidth);
    const diag = Math.hypot(L, W);
    const canTurnInArmA = diag <= a;
    const canTurnInArmB = diag <= b;

    if (a < W - EPS || b < W - EPS) {
      return {
        provenImpossible: true,
        minAnalyticalClearance: Math.min(a, b) - W,
        criticalThetaDeg: a < b ? 90 : 0,
        canTurnInArmA,
        canTurnInArmB,
        reason: a < W ? 'Arm A is narrower than the machine width.' : 'Arm B is narrower than the machine width.',
      };
    }

    function f(t) {
      return a * Math.sin(t) + b * Math.cos(t) - L * Math.sin(t) * Math.cos(t) - W;
    }

    // Coarse scan to bracket global minimum on [0, pi/2]
    const samples = 900;
    let bestI = 0;
    let bestVal = Infinity;
    for (let i = 0; i <= samples; i++) {
      const t = (i / samples) * (Math.PI * 0.5);
      const val = f(t);
      if (val < bestVal) {
        bestVal = val;
        bestI = i;
      }
    }

    // Golden-section refinement around best bracket
    let lo = Math.max(0, ((bestI - 2) / samples) * (Math.PI * 0.5));
    let hi = Math.min(Math.PI * 0.5, ((bestI + 2) / samples) * (Math.PI * 0.5));
    const phi = (Math.sqrt(5) - 1) * 0.5;
    let c = hi - phi * (hi - lo);
    let d = lo + phi * (hi - lo);
    for (let iter = 0; iter < 50; iter++) {
      if (f(c) < f(d)) {
        hi = d;
        d = c;
        c = hi - phi * (hi - lo);
      } else {
        lo = c;
        c = d;
        d = lo + phi * (hi - lo);
      }
    }
    const criticalTheta = (lo + hi) * 0.5;
    const minAnalyticalClearance = f(criticalTheta);
    const mustTurnCorner = !canTurnInArmA && !canTurnInArmB;
    // Require a clear negative margin (> 1e-5 m) before claiming mathematical impossibility
    const provenImpossible = mustTurnCorner && minAnalyticalClearance < -1e-5;

    let reason;
    if (provenImpossible) {
      reason = 'Corner diagonal sweep exceeds corridor width by ' +
        (Math.abs(minAnalyticalClearance) * 100).toFixed(2) + ' cm at ' +
        (criticalTheta * 180 / Math.PI).toFixed(1) + '°.';
    } else if (!mustTurnCorner) {
      reason = 'Machine diagonal fits inside at least one arm; corner bottleneck proof does not apply.';
    } else if (minAnalyticalClearance >= 0) {
      reason = 'Theoretical minimum gap around corner is ' +
        (minAnalyticalClearance * 100).toFixed(2) + ' cm at ' +
        (criticalTheta * 180 / Math.PI).toFixed(1) + '°.';
    } else {
      reason = 'Theoretical gap is within numerical tolerance (' +
        (minAnalyticalClearance * 100).toFixed(3) + ' cm).';
    }

    return {
      provenImpossible,
      minAnalyticalClearance,
      criticalThetaDeg: criticalTheta * 180 / Math.PI,
      canTurnInArmA,
      canTurnInArmB,
      reason,
    };
  }

  /**
   * Compute default start pose centered upright in the vertical entry arm (Arm A).
   */
  function getStartPose(room) {
    const x = room.armA * 0.5;
    const y = room.armLenV - room.machineLength * 0.5 - 0.25;
    return { x, y, theta: Math.PI * 0.5 };
  }

  /**
   * Binary min-heap for A* priority queue.
   */
  class MinHeap {
    constructor() {
      this.items = [];
    }
    get size() {
      return this.items.length;
    }
    push(node) {
      const a = this.items;
      a.push(node);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p].f <= a[i].f) break;
        const tmp = a[p];
        a[p] = a[i];
        a[i] = tmp;
        i = p;
      }
    }
    pop() {
      const a = this.items;
      if (a.length === 0) return null;
      const top = a[0];
      const last = a.pop();
      if (a.length > 0) {
        a[0] = last;
        let i = 0;
        const n = a.length;
        while (true) {
          let best = i;
          const l = (i << 1) + 1;
          const r = l + 1;
          if (l < n && a[l].f < a[best].f) best = l;
          if (r < n && a[r].f < a[best].f) best = r;
          if (best === i) break;
          const tmp = a[i];
          a[i] = a[best];
          a[best] = tmp;
          i = best;
        }
      }
      return top;
    }
  }

  /**
   * Determine if the machine has fully exited the right doorway x = room.exitX.
   */
  function isGoalPose(room, pose) {
    const L = room.machineLength;
    const W = room.machineWidth;
    const corners = getRectCorners(pose.x, pose.y, pose.theta, L, W);
    for (let i = 0; i < 4; i++) {
      if (corners[i].x < room.exitX - 0.02) return false;
      if (corners[i].y < 0 || corners[i].y > room.armB) return false;
    }
    return true;
  }

  /**
   * Run a single A* lattice search over (x, y, theta) mod pi (rectangles are 180-deg symmetric).
   */
  function runAStarPass(room, startPose, params) {
    const dxy = params.dxy;
    const dTheta = params.dThetaRad;
    const maxExpansions = params.maxExpansions;
    const maxCornerStep = params.maxCornerStep || Math.min(0.02, dxy * 0.6);
    const heuristicWeight = params.heuristicWeight || 1.0;
    const clearanceBias = params.clearanceBias || 0;

    const nTheta = Math.max(8, Math.round(Math.PI / dTheta));
    const actualDTheta = Math.PI / nTheta;
    const maxX = room.armLenH + room.machineLength * 0.5 + dxy * 2;
    const maxY = room.armLenV;
    const nx = Math.ceil(maxX / dxy) + 2;
    const ny = Math.ceil(maxY / dxy) + 2;
    const strideY = nTheta;
    const strideX = ny * strideY;

    function wrapTi(ti) {
      const m = ti % nTheta;
      return m < 0 ? m + nTheta : m;
    }

    function gridPose(ix, iy, it) {
      return {
        x: ix * dxy,
        y: iy * dxy,
        theta: it * actualDTheta,
      };
    }

    function keyOf(ix, iy, it) {
      return ix * strideX + iy * strideY + it;
    }

    const goalCenterX = room.exitX + room.machineLength * 0.5 + 0.02;
    const halfDiag = Math.hypot(room.machineLength, room.machineWidth) * 0.5;

    function heuristic(x, y, theta) {
      // Guide down Arm A toward the corner, then out Arm B past the doorway
      const dx = Math.max(0, goalCenterX - x);
      const dy = y > room.armB * 0.65 ? (y - room.armB * 0.5) * 0.9 : 0;
      const sinErr = Math.abs(Math.sin(theta));
      const turnPenalty = (y < room.armB + room.machineLength * 0.7 && x > room.armA * 0.5) ? sinErr * 0.15 : 0;
      return dx + dy + turnPenalty;
    }

    // Snap start to nearest valid lattice state connected cleanly to the true startPose
    const sIx = Math.round(startPose.x / dxy);
    const sIy = Math.round(startPose.y / dxy);
    const sIt = wrapTi(Math.round(normalizeAngle(startPose.theta) / actualDTheta));

    let rootPose = gridPose(sIx, sIy, sIt);
    let rootIx = sIx;
    let rootIy = sIy;
    let rootIt = sIt;

    if (!isMotionValid(room, startPose, rootPose, { maxCornerStep })) {
      // Fallback: find nearest adjacent lattice cell reachable from exact startPose
      let found = false;
      for (let ox = -1; ox <= 1 && !found; ox++) {
        for (let oy = -1; oy <= 1 && !found; oy++) {
          for (let ot = -1; ot <= 1 && !found; ot++) {
            const cix = sIx + ox;
            const ciy = sIy + oy;
            const cit = wrapTi(sIt + ot);
            if (cix < 0 || ciy < 0 || cix >= nx || ciy >= ny) continue;
            const cand = gridPose(cix, ciy, cit);
            if (isMotionValid(room, startPose, cand, { maxCornerStep })) {
              rootIx = cix;
              rootIy = ciy;
              rootIt = cit;
              rootPose = cand;
              found = true;
            }
          }
        }
      }
      if (!found) {
        return {
          found: false,
          path: [],
          bestPose: startPose,
          bestProgress: 0,
          expansions: 0,
          exhausted: false,
          resolution: { dxy, dThetaDeg: actualDTheta * 180 / Math.PI },
        };
      }
    }

    const startKey = keyOf(rootIx, rootIy, rootIt);
    const gScore = new Map();
    const cameFrom = new Map();
    const closed = new Set();
    const heap = new MinHeap();

    // Cache validity of individual poses to avoid redundant polygon tests
    const poseValidCache = new Map();
    function cachedPoseValid(ix, iy, it) {
      const k = keyOf(ix, iy, it);
      let v = poseValidCache.get(k);
      if (v === undefined) {
        const p = gridPose(ix, iy, it);
        v = isPoseValid(room, p.x, p.y, p.theta, 0);
        poseValidCache.set(k, v);
      }
      return v;
    }

    const startG = 0;
    const startH = heuristic(rootPose.x, rootPose.y, rootPose.theta);
    gScore.set(startKey, startG);
    heap.push({ f: startG + heuristicWeight * startH, g: startG, ix: rootIx, iy: rootIy, it: rootIt, key: startKey });

    // Prebuild 26-connected moves (dx, dy, dt in {-1, 0, 1})
    const moves = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dt = -1; dt <= 1; dt++) {
          if (dx === 0 && dy === 0 && dt === 0) continue;
          const stepCost = Math.hypot(dx * dxy, dy * dxy) + Math.abs(dt) * actualDTheta * halfDiag * 0.25;
          moves.push({ dx, dy, dt, stepCost });
        }
      }
    }

    let expansions = 0;
    let bestKey = startKey;
    let bestPose = rootPose;
    let bestGoalDist = Math.hypot(goalCenterX - rootPose.x, Math.max(0, rootPose.y - room.armB * 0.5));
    let bestCornerScore = -Infinity;

    while (heap.size > 0 && expansions < maxExpansions) {
      const cur = heap.pop();
      if (closed.has(cur.key)) continue;
      closed.add(cur.key);
      expansions++;

      const curPose = gridPose(cur.ix, cur.iy, cur.it);

      // Track closest pose toward exit for visual storytelling when trapped
      const gDist = Math.hypot(goalCenterX - curPose.x, Math.max(0, curPose.y - room.armB * 0.5));
      // Favor poses that penetrated furthest around the corner into the horizontal arm
      const cornerScore = curPose.x - curPose.y * 0.35 + (1 - Math.abs(Math.sin(curPose.theta))) * 0.4;
      if (gDist < bestGoalDist - 1e-4 || (Math.abs(gDist - bestGoalDist) <= 1e-4 && cornerScore > bestCornerScore)) {
        bestGoalDist = gDist;
        bestCornerScore = cornerScore;
        bestKey = cur.key;
        bestPose = curPose;
      }

      if (isGoalPose(room, curPose)) {
        // Reconstruct path from startKey to cur.key
        const raw = [];
        let k = cur.key;
        while (k !== undefined) {
          const ix = Math.floor(k / strideX);
          const rem = k - ix * strideX;
          const iy = Math.floor(rem / strideY);
          const it = rem - iy * strideY;
          raw.push(gridPose(ix, iy, it));
          k = cameFrom.get(k);
        }
        raw.reverse();
        if (Math.hypot(raw[0].x - startPose.x, raw[0].y - startPose.y) > 1e-4 ||
            Math.abs(shortestAngleDelta(raw[0].theta, startPose.theta)) > 1e-4) {
          raw.unshift(startPose);
        }
        return {
          found: true,
          path: raw,
          bestPose: curPose,
          expansions,
          exhausted: false,
          resolution: { dxy, dThetaDeg: actualDTheta * 180 / Math.PI },
        };
      }

      for (let m = 0; m < moves.length; m++) {
        const mv = moves[m];
        const nix = cur.ix + mv.dx;
        const niy = cur.iy + mv.dy;
        const nit = wrapTi(cur.it + mv.dt);
        if (nix < 0 || niy < 0 || nix >= nx || niy >= ny) continue;

        const nKey = keyOf(nix, niy, nit);
        if (closed.has(nKey)) continue;

        const tentativeG = cur.g + mv.stepCost;
        const prevG = gScore.get(nKey);
        if (prevG !== undefined && tentativeG >= prevG) continue;

        if (!cachedPoseValid(nix, niy, nit)) continue;

        const nPose = gridPose(nix, niy, nit);
        // Handle wrapping across theta = 0 / pi smoothly (shortest rotation)
        if (!isMotionValid(room, curPose, nPose, { maxCornerStep })) continue;

        // Soft penalty near walls/corner so comfortable routes stay centered instead of scraping
        let pen = 0;
        if (clearanceBias > 0) {
          const pc = getPoseClearance(room, nPose.x, nPose.y, nPose.theta);
          const target = 0.14;
          if (pc.clearance < target) {
            const gap = target - pc.clearance;
            pen = gap * gap * clearanceBias;
          }
        }

        const totalG = tentativeG + pen;
        if (prevG !== undefined && totalG >= prevG) continue;

        gScore.set(nKey, totalG);
        cameFrom.set(nKey, cur.key);
        const h = heuristic(nPose.x, nPose.y, nPose.theta);
        heap.push({ f: totalG + heuristicWeight * h, g: totalG, ix: nix, iy: niy, it: nit, key: nKey });
      }
    }

    // Reconstruct best partial attempt path so UI can show how close the machine got
    const partial = [];
    let pk = bestKey;
    while (pk !== undefined) {
      const ix = Math.floor(pk / strideX);
      const rem = pk - ix * strideX;
      const iy = Math.floor(rem / strideY);
      const it = rem - iy * strideY;
      partial.push(gridPose(ix, iy, it));
      pk = cameFrom.get(pk);
    }
    partial.reverse();

    return {
      found: false,
      path: [],
      partialPath: partial,
      bestPose,
      expansions,
      exhausted: heap.size > 0, // hit expansion cap before exploring full reachable space
      resolution: { dxy, dThetaDeg: actualDTheta * 180 / Math.PI },
    };
  }

  /**
   * Unwrap angles along a path so animation rotates smoothly without 180-deg jumps.
   */
  function unwrapPathAngles(path) {
    if (!path || path.length === 0) return [];
    const out = [{ x: path[0].x, y: path[0].y, theta: path[0].theta }];
    for (let i = 1; i < path.length; i++) {
      const prev = out[i - 1].theta;
      const delta = shortestAngleDelta(prev, path[i].theta);
      out.push({ x: path[i].x, y: path[i].y, theta: prev + delta });
    }
    return out;
  }

  /**
   * Greedy shortcut smoothing of a verified path. Every shortcut is verified by
   * continuous swept-motion collision checking AND preserves minimum clearance
   * so smoothing never pulls the path dangerously close to the inner corner.
   */
  function smoothPath(room, rawPath, maxCornerStep, minAllowedClearance) {
    if (!rawPath || rawPath.length <= 2) return unwrapPathAngles(rawPath || []);
    const unwrapped = unwrapPathAngles(rawPath);
    const result = [unwrapped[0]];
    let idx = 0;
    const stepLim = maxCornerStep || 0.015;
    const floorClearance = typeof minAllowedClearance === 'number'
      ? minAllowedClearance
      : measurePathClearance(room, unwrapped, stepLim).minClearance * 0.9;

    while (idx < unwrapped.length - 1) {
      let far = Math.min(unwrapped.length - 1, idx + 18);
      let chosen = idx + 1;
      while (far > idx + 1) {
        if (isMotionValid(room, unwrapped[idx], unwrapped[far], { maxCornerStep: stepLim })) {
          const segClr = measurePathClearance(room, [unwrapped[idx], unwrapped[far]], stepLim).minClearance;
          if (segClr >= floorClearance) {
            chosen = far;
            break;
          }
        }
        far--;
      }
      result.push(unwrapped[chosen]);
      idx = chosen;
    }
    return result;
  }

  /**
   * Main solver entry point: checks whether the rigid machine can exit the L-corridor.
   * Uses real multi-resolution A* search with continuous swept-motion collision checks,
   * paired with an exact analytical impossibility proof when no route is found.
   */
  function solveExit(config, options) {
    const opts = options || {};
    const armA = config.armA;
    const armB = config.armB;
    const L = config.machineLength;
    const W = config.machineWidth;
    const room = createCorridor(armA, armB, L, W, opts.roomOptions);
    const startPose = getStartPose(room);
    const analysis = analyzeLCorridor(room.armA, room.armB, L, W);

    // Check if the machine even fits at start (honest immediate check)
    if (!isPoseValid(room, startPose.x, startPose.y, startPose.theta, 0)) {
      const detail = room.armA <= W
        ? 'Arm A (' + room.armA.toFixed(2) + ' m) is too narrow for the ' + W.toFixed(2) + ' m machine.'
        : 'Machine cannot fit at the starting position inside Arm A.';
      return {
        canExit: false,
        verdict: 'impossible',
        headline: 'Cannot fit at start',
        reason: detail,
        room,
        startPose,
        path: [],
        partialPath: [],
        bestPose: startPose,
        minClearance: 0,
        pinchPoint: null,
        nearestWall: null,
        analysis,
        expansions: 0,
        resolution: null,
      };
    }

    // Fast honesty check: if mathematically proven impossible, still run a real A* attempt
    // so the UI can show the authentic best-attempt pose where the machine jams.
    const quickCap = opts.quickProofSearch !== false && analysis.provenImpossible;
    const useClearanceBias = !analysis.provenImpossible && analysis.minAnalyticalClearance > 0.03;
    const stage1 = runAStarPass(room, startPose, {
      dxy: opts.dxy || 0.05,
      dThetaRad: ((opts.dThetaDeg || 3.0) * Math.PI) / 180,
      maxExpansions: quickCap ? 15000 : (opts.maxExpansions || 45000),
      heuristicWeight: useClearanceBias ? 1.15 : 1.35,
      clearanceBias: useClearanceBias ? 12 : 0,
    });

    if (stage1.found) {
      const smoothed = smoothPath(room, stage1.path, 0.015);
      const clearanceInfo = measurePathClearance(room, smoothed, 0.015);
      return {
        canExit: true,
        verdict: 'can_exit',
        headline: 'Can exit',
        reason: 'Verified route found with ' + (clearanceInfo.minClearance * 100).toFixed(1) + ' cm minimum clearance.',
        room,
        startPose,
        path: smoothed,
        rawPath: stage1.path,
        partialPath: [],
        bestPose: smoothed[smoothed.length - 1],
        minClearance: clearanceInfo.minClearance,
        pinchPoint: clearanceInfo.pinchPoint,
        pinchPose: clearanceInfo.pinchPose,
        nearestWall: clearanceInfo.nearestWall,
        analysis,
        expansions: stage1.expansions,
        resolution: stage1.resolution,
      };
    }

    // If mathematically proven impossible, report honestly with the real stuck attempt
    if (analysis.provenImpossible) {
      return {
        canExit: false,
        verdict: 'impossible',
        headline: 'Trapped — impossible',
        reason: analysis.reason,
        room,
        startPose,
        path: [],
        partialPath: unwrapPathAngles(stage1.partialPath || []),
        bestPose: stage1.bestPose,
        minClearance: 0,
        pinchPoint: { x: room.armA, y: room.armB },
        nearestWall: 'inner-corner',
        analysis,
        expansions: stage1.expansions,
        resolution: stage1.resolution,
      };
    }

    // Stage 2: finer resolution search when theory says a tight gap might exist
    if (opts.enableRefinement !== false) {
      const stage2 = runAStarPass(room, startPose, {
        dxy: opts.fineDxy || 0.015,
        dThetaRad: ((opts.fineDThetaDeg || 1.2) * Math.PI) / 180,
        maxExpansions: opts.fineMaxExpansions || 32000,
        heuristicWeight: 1.5,
        clearanceBias: 0,
      });

      if (stage2.found) {
        const smoothed = smoothPath(room, stage2.path, 0.01);
        const clearanceInfo = measurePathClearance(room, smoothed, 0.01);
        return {
          canExit: true,
          verdict: 'can_exit',
          headline: 'Can exit',
          reason: 'Verified route found (fine search) with ' + (clearanceInfo.minClearance * 100).toFixed(1) + ' cm minimum clearance.',
          room,
          startPose,
          path: smoothed,
          rawPath: stage2.path,
          partialPath: [],
          bestPose: smoothed[smoothed.length - 1],
          minClearance: clearanceInfo.minClearance,
          pinchPoint: clearanceInfo.pinchPoint,
          pinchPose: clearanceInfo.pinchPose,
          nearestWall: clearanceInfo.nearestWall,
          analysis,
          expansions: stage1.expansions + stage2.expansions,
          resolution: stage2.resolution,
        };
      }

      const gapCm = (analysis.minAnalyticalClearance * 100).toFixed(2);
      return {
        canExit: false,
        verdict: 'unresolved',
        headline: 'No route found at this resolution',
        reason: 'Search checked ' + (stage1.expansions + stage2.expansions).toLocaleString() +
          ' poses without finding a path. Theoretical corner gap is ' + gapCm + ' cm.',
        room,
        startPose,
        path: [],
        partialPath: unwrapPathAngles(stage2.partialPath || []),
        bestPose: stage2.bestPose,
        minClearance: 0,
        pinchPoint: { x: room.armA, y: room.armB },
        nearestWall: 'inner-corner',
        analysis,
        expansions: stage1.expansions + stage2.expansions,
        resolution: stage2.resolution,
      };
    }

    return {
      canExit: false,
      verdict: 'unresolved',
      headline: 'No route found at this resolution',
      reason: 'Search checked ' + stage1.expansions.toLocaleString() + ' poses without finding a path.',
      room,
      startPose,
      path: [],
      partialPath: unwrapPathAngles(stage1.partialPath || []),
      bestPose: stage1.bestPose,
      minClearance: 0,
      pinchPoint: { x: room.armA, y: room.armB },
      nearestWall: 'inner-corner',
      analysis,
      expansions: stage1.expansions,
      resolution: stage1.resolution,
    };
  }

  /**
   * Scan integer cm width restoration on one arm ('a' or 'b') to find BOTH:
   * - analyticalThresholdCm: first integer cm where continuous theory allows exit
   * - solverThresholdCm: first integer cm where real A* pathfinder verifies a route
   */
  function findRepairThreshold(baseConfig, targetArm, maxCm, solverOpts) {
    const armKey = targetArm === 'a' ? 'a' : 'b';
    const limit = typeof maxCm === 'number' ? maxCm : 50;
    let analyticalThresholdCm = null;
    let solverThresholdCm = null;

    // 1. Exact continuous analytical threshold (instant)
    for (let cm = 0; cm <= limit; cm++) {
      const a = armKey === 'a' ? baseConfig.armA + cm / 100 : baseConfig.armA;
      const b = armKey === 'b' ? baseConfig.armB + cm / 100 : baseConfig.armB;
      const info = analyzeLCorridor(a, b, baseConfig.machineLength, baseConfig.machineWidth);
      if (!info.provenImpossible && info.minAnalyticalClearance >= 0) {
        analyticalThresholdCm = cm;
        break;
      }
    }

    // 2. Real pathfinder threshold starting near the analytical threshold
    const startSearch = analyticalThresholdCm !== null ? Math.max(0, analyticalThresholdCm - 1) : 0;
    for (let cm = startSearch; cm <= limit; cm++) {
      const a = armKey === 'a' ? baseConfig.armA + cm / 100 : baseConfig.armA;
      const b = armKey === 'b' ? baseConfig.armB + cm / 100 : baseConfig.armB;
      const res = solveExit({
        armA: a,
        armB: b,
        machineLength: baseConfig.machineLength,
        machineWidth: baseConfig.machineWidth,
      }, solverOpts || { enableRefinement: true });
      if (res.canExit) {
        solverThresholdCm = cm;
        break;
      }
    }

    return {
      targetArm: armKey,
      analyticalThresholdCm,
      solverThresholdCm,
    };
  }

  /**
   * Build the standard four revision configs for the given machine dimensions.
   */
  function getStandardRevisions(machineLength, machineWidth) {
    const L = machineLength || DEFAULT_CONFIG.machineLength;
    const W = machineWidth || DEFAULT_CONFIG.machineWidth;
    return [
      { ...REVISIONS.original, machineLength: L, machineWidth: W },
      { ...REVISIONS.editA, machineLength: L, machineWidth: W },
      { ...REVISIONS.editB, machineLength: L, machineWidth: W },
      { ...REVISIONS.editAB, machineLength: L, machineWidth: W },
    ];
  }

  return {
    DEFAULT_CONFIG,
    REVISIONS,
    createCorridor,
    getRectCorners,
    pointToSegmentDistSq,
    segmentsIntersect,
    pointInRect,
    isPoseValid,
    getPoseClearance,
    isMotionValid,
    measurePathClearance,
    analyzeLCorridor,
    getStartPose,
    isGoalPose,
    solveExit,
    findRepairThreshold,
    getStandardRevisions,
    normalizeAngle,
    shortestAngleDelta,
    smoothPath,
    unwrapPathAngles,
  };
});
