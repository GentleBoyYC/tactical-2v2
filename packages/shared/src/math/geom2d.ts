import type { CoverBox, SmokeCloudState, Vec2 } from '../sim/types.js';

export interface RaycastHit {
  hit: boolean;
  dist: number;
  x: number;
  z: number;
  coverId: string | null;
}

export function createRaycastHit(): RaycastHit {
  return { hit: false, dist: 0, x: 0, z: 0, coverId: null };
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function lerpAngle(a: number, b: number, t: number): number {
  const diff = normalizeAngle(b - a);
  return normalizeAngle(a + diff * t);
}

/**
 * 统一朝向约定：yaw = 0 朝向 +Z，rotation.y = yaw 对应 dir = (sin(yaw), cos(yaw))
 */
export function yawToDir(yaw: number, out: Vec2): void {
  out.x = Math.sin(yaw);
  out.z = Math.cos(yaw);
}

export function dirToYaw(dx: number, dz: number): number {
  return Math.atan2(dx, dz);
}

export function resolveCircleAABB(
  cx: number,
  cz: number,
  radius: number,
  box: CoverBox,
  out: Vec2
): boolean {
  const qx = clamp(cx, box.minX, box.maxX);
  const qz = clamp(cz, box.minZ, box.maxZ);
  const dx = cx - qx;
  const dz = cz - qz;
  const distSq = dx * dx + dz * dz;

  if (distSq >= radius * radius) {
    out.x = cx;
    out.z = cz;
    return false;
  }

  // 圆心在 AABB 内部时，沿最小穿透轴推出
  if (distSq <= 1e-12) {
    const left = cx - box.minX;
    const right = box.maxX - cx;
    const top = cz - box.minZ;
    const bottom = box.maxZ - cz;
    const minPen = Math.min(left, right, top, bottom);
    if (minPen === left) {
      out.x = box.minX - radius;
      out.z = cz;
    } else if (minPen === right) {
      out.x = box.maxX + radius;
      out.z = cz;
    } else if (minPen === top) {
      out.x = cx;
      out.z = box.minZ - radius;
    } else {
      out.x = cx;
      out.z = box.maxZ + radius;
    }
    return true;
  }

  const dist = Math.sqrt(distSq);
  const push = (radius - dist) / dist;
  out.x = cx + dx * push;
  out.z = cz + dz * push;
  return true;
}

const _tmpVec: Vec2 = { x: 0, z: 0 };

/**
 * 多轮次将圆形实体推离竞技场边界与所有阻挡移动的掩体，防止墙角卡顿或穿模
 */
export function resolveCircleArena(
  x: number,
  z: number,
  radius: number,
  covers: readonly CoverBox[],
  halfW: number,
  halfD: number,
  out: Vec2
): void {
  let rx = clamp(x, -halfW + radius, halfW - radius);
  let rz = clamp(z, -halfD + radius, halfD - radius);

  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (let i = 0; i < covers.length; i++) {
      const box = covers[i]!;
      if (!box.blocksMove) continue;
      if (resolveCircleAABB(rx, rz, radius, box, _tmpVec)) {
        rx = _tmpVec.x;
        rz = _tmpVec.z;
        moved = true;
      }
    }
    rx = clamp(rx, -halfW + radius, halfW - radius);
    rz = clamp(rz, -halfD + radius, halfD - radius);
    if (!moved) break;
  }

  out.x = rx;
  out.z = rz;
}

/**
 * 子步扫掠圆形碰撞推离：
 * 防止翻滚（ROLL_SPEED）或卡顿加速跨步直接穿透薄掩体（如 0.7m 便携防弹掩体）
 */
export function resolveCircleSweptArena(
  prevX: number,
  prevZ: number,
  targetX: number,
  targetZ: number,
  radius: number,
  covers: readonly CoverBox[],
  halfW: number,
  halfD: number,
  out: Vec2
): void {
  const dx = targetX - prevX;
  const dz = targetZ - prevZ;
  const dist = Math.hypot(dx, dz);
  const maxStep = Math.max(0.18, radius * 0.42);
  const steps = Math.max(1, Math.min(8, Math.ceil(dist / maxStep)));

  let cx = prevX;
  let cz = prevZ;
  const stepDx = dx / steps;
  const stepDz = dz / steps;

  for (let s = 0; s < steps; s++) {
    resolveCircleArena(cx + stepDx, cz + stepDz, radius, covers, halfW, halfD, out);
    cx = out.x;
    cz = out.z;
  }
}

/**
 * 2D Slab 算法：单位方向向量 (dx, dz) 的射线与 AABB 相交检测，返回命中距离 [0, maxDist]，未命中返回 -1
 * 零堆内存分配
 */
export function raycastAABBSlab(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  maxDist: number,
  box: CoverBox
): number {
  let tMin = 0;
  let tMax = maxDist;

  if (Math.abs(dx) < 1e-9) {
    if (ox < box.minX || ox > box.maxX) return -1;
  } else {
    const invD = 1 / dx;
    let t1 = (box.minX - ox) * invD;
    let t2 = (box.maxX - ox) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }

  if (Math.abs(dz) < 1e-9) {
    if (oz < box.minZ || oz > box.maxZ) return -1;
  } else {
    const invD = 1 / dz;
    let t1 = (box.minZ - oz) * invD;
    let t2 = (box.maxZ - oz) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }

  return tMin >= 0 && tMin <= maxDist ? tMin : -1;
}

/**
 * 射线检测掩体集合（filterMode: 'bullets' | 'sight'）
 */
export function raycastCovers(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  maxDist: number,
  covers: readonly CoverBox[],
  filterMode: 'bullets' | 'sight',
  outHit: RaycastHit
): boolean {
  let closest = maxDist;
  let hitCoverId: string | null = null;

  for (let i = 0; i < covers.length; i++) {
    const box = covers[i]!;
    if (filterMode === 'bullets' ? !box.blocksBullets : !box.blocksSight) {
      continue;
    }
    const t = raycastAABBSlab(ox, oz, dx, dz, closest, box);
    if (t >= 0 && t < closest) {
      closest = t;
      hitCoverId = box.id;
    }
  }

  if (hitCoverId !== null) {
    outHit.hit = true;
    outHit.dist = closest;
    outHit.x = ox + dx * closest;
    outHit.z = oz + dz * closest;
    outHit.coverId = hitCoverId;
    return true;
  }

  outHit.hit = false;
  outHit.dist = maxDist;
  outHit.x = ox + dx * maxDist;
  outHit.z = oz + dz * maxDist;
  outHit.coverId = null;
  return false;
}

/**
 * 单位方向射线与圆相交检测，返回命中距离 [0, maxDist]，未命中返回 -1
 */
export function raycastCircle(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  maxDist: number,
  cx: number,
  cz: number,
  radius: number
): number {
  const fx = ox - cx;
  const fz = oz - cz;
  // dx^2 + dz^2 == 1 (单位射线)
  const b = fx * dx + fz * dz;
  const c = fx * fx + fz * fz - radius * radius;

  if (c <= 0) {
    return 0; // 起点已在圆内
  }
  if (b > 0) {
    return -1; // 射线背离圆心
  }
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t >= 0 && t <= maxDist ? t : -1;
}

/**
 * 线段 AB 与 AABB 相交检测（零 sqrt、零堆分配，专为低算力 20Hz 服务器视野剔除服务）
 */
export function segmentIntersectsAABB(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  box: CoverBox
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dx) < 1e-9) {
    if (ax < box.minX || ax > box.maxX) return false;
  } else {
    const invD = 1 / dx;
    let t1 = (box.minX - ax) * invD;
    let t2 = (box.maxX - ax) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  if (Math.abs(dz) < 1e-9) {
    if (az < box.minZ || az > box.maxZ) return false;
  } else {
    const invD = 1 / dz;
    let t1 = (box.minZ - az) * invD;
    let t2 = (box.maxZ - az) * invD;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return false;
  }

  return true;
}

/**
 * 线段 AB 与圆相交检测（用于烟雾弹阻断视线判定）
 */
export function segmentIntersectsCircle(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  radius: number
): boolean {
  const abx = bx - ax;
  const abz = bz - az;
  const abLenSq = abx * abx + abz * abz;
  if (abLenSq <= 1e-12) {
    const dx = ax - cx;
    const dz = az - cz;
    return dx * dx + dz * dz <= radius * radius;
  }
  const t = clamp(((cx - ax) * abx + (cz - az) * abz) / abLenSq, 0, 1);
  const px = ax + abx * t;
  const pz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz <= radius * radius;
}

/**
 * 2D 视线连通性检测：同时受高墙掩体（blocksSight）与烟雾弹圆圈阻挡
 * 无任何堆内存分配
 */
export function hasLineOfSight(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  covers: readonly CoverBox[],
  smokes: readonly SmokeCloudState[]
): boolean {
  for (let i = 0; i < covers.length; i++) {
    const box = covers[i]!;
    if (!box.blocksSight) continue;
    if (segmentIntersectsAABB(ax, az, bx, bz, box)) {
      return false;
    }
  }

  for (let i = 0; i < smokes.length; i++) {
    const s = smokes[i]!;
    if (segmentIntersectsCircle(ax, az, bx, bz, s.x, s.z, s.radius)) {
      return false;
    }
  }

  return true;
}

/**
 * 迫击炮抛物线在进度 u ∈ [0, 1] 时的 3D 高度（y 轴）
 */
export function evalMortarParabolaY(
  u: number,
  peakHeight: number,
  startY = 0.8,
  endY = 0.1
): number {
  const t = clamp(u, 0, 1);
  const linearY = startY + (endY - startY) * t;
  return linearY + 4 * peakHeight * t * (1 - t);
}

/**
 * 计算保证 PC 16:9 与手机 20:9（或竖屏）看到等尺度核心战场半径的相机参数
 */
export interface FairCameraParams {
  fovYDeg: number;
  distance: number;
  visibleRadiusX: number;
  visibleRadiusZ: number;
}

export function computeFairCameraParams(
  aspect: number,
  coreVisibleRadius: number,
  pitchDeg: number,
  refFovYDeg: number,
  refVisibleDepthRadius = 13.5
): FairCameraParams {
  const safeAspect = clamp(aspect, 0.45, 2.6);
  const refAspect = 16 / 9;
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const sinPitch = Math.sin(pitchRad);

  const tanHalfFovY = Math.tan((refFovYDeg * 0.5 * Math.PI) / 180);
  const tanHalfFovX = tanHalfFovY * safeAspect;

  // 基准 16:9 的相机视距：保证纵深看到 refVisibleDepthRadius (13.5m)
  const refDistance = (refVisibleDepthRadius * sinPitch) / tanHalfFovY;
  // 横屏超宽屏 (如 20:9) 按等可见面积反比例缩放视距，同时保证两轴均不小于核心半径 coreVisibleRadius
  const areaScale = safeAspect > refAspect ? Math.sqrt(refAspect / safeAspect) : 1;
  const scaledDistance = refDistance * areaScale;

  const minDistForX = coreVisibleRadius / tanHalfFovX;
  const minDistForZ = (coreVisibleRadius * sinPitch) / tanHalfFovY;
  const distance = Math.max(scaledDistance, minDistForX, minDistForZ);

  const visibleRadiusX = distance * tanHalfFovX;
  const visibleRadiusZ = (distance * tanHalfFovY) / sinPitch;

  return {
    fovYDeg: refFovYDeg,
    distance,
    visibleRadiusX,
    visibleRadiusZ,
  };
}
