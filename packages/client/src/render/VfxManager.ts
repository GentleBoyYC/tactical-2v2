import * as THREE from 'three';
import type {
  MortarShellState,
  ReconBeaconState,
  SmokeCloudState,
  SpotterMarkState,
  TeamId,
} from '@tactical/shared';
import { MORTAR_CONFIG, evalMortarParabolaY } from '@tactical/shared';
import type { LastKnownGhostState } from '../net/GameSession.js';

interface TracerEffect {
  mesh: THREE.Mesh;
  startX: number;
  startY: number;
  startZ: number;
  endX: number;
  endY: number;
  endZ: number;
  delay: number;
  progress: number;
  duration: number;
}

interface ShockwaveEffect {
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  elapsed: number;
  duration: number;
  maxRadius: number;
}

interface FlashEffect {
  mesh: THREE.Mesh;
  delay: number;
  elapsed: number;
  duration: number;
}

interface BloodMistPuff {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  delay: number;
  elapsed: number;
  duration: number;
  startScale: number;
  endScale: number;
  baseOpacity: number;
}

interface BallisticParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  delay: number;
  elapsed: number;
  duration: number;
  spinSpeed: number;
}

interface GroundDecal {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  elapsed: number;
  duration: number;
  baseOpacity: number;
}

interface MortarVisualEntry {
  shellMesh: THREE.Mesh;
  warningGroup: THREE.Group;
  fillDisc: THREE.Mesh;
  fillMat: THREE.MeshBasicMaterial;
}

/**
 * 战场 3D 特效管理器：
 * - 枪口火光、高速曳光弹、命中火花
 * - 迫击炮 3D 高抛物线炮弹 + 地面红圈爆炸预警倒计时 + 爆炸冲击波
 * - 迫击炮瞄准模式的 3D 抛物线虚线弧与地面目标圆预览
 * - 烟雾弹与侦察信标 3D 可视化
 */
export class VfxManager {
  private readonly tracers: TracerEffect[] = [];
  private readonly shockwaves: ShockwaveEffect[] = [];
  private readonly flashes: FlashEffect[] = [];
  private readonly mistPuffs: BloodMistPuff[] = [];
  private readonly particles: BallisticParticle[] = [];
  private readonly decals: GroundDecal[] = [];
  private readonly mortarVisuals = new Map<number, MortarVisualEntry>();
  private readonly smokeVisuals = new Map<number, THREE.Group>();
  private readonly beaconVisuals = new Map<number, THREE.Group>();
  private readonly spotterVisuals = new Map<number, THREE.Group>();
  private readonly ghostVisuals = new Map<string, THREE.Group>();

  // 迫击炮瞄准预览对象
  private readonly aimPreviewGroup = new THREE.Group();
  private readonly aimTargetRing: THREE.Mesh;
  private readonly aimArcLine: THREE.Line;
  private readonly aimArcPositions = new Float32Array(25 * 3);

  private readonly sharedFlashGeo = new THREE.SphereGeometry(0.16, 8, 8);
  private readonly sharedTracerGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.35, 6);
  private readonly sharedMistGeo = new THREE.SphereGeometry(0.28, 10, 8);
  private readonly sharedDropletGeo = new THREE.SphereGeometry(0.065, 6, 5);
  private readonly sharedShellGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.085, 6);
  private readonly sharedDecalGeo = new THREE.CircleGeometry(0.55, 14);
  private readonly sharedMuzzleFlashMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  private readonly sharedSparkHitMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
  private readonly sharedSparkWallMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  private readonly sharedBloodDropMat = new THREE.MeshBasicMaterial({ color: 0xdc2626 });
  private readonly sharedShellMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  private readonly sharedBlueTracerMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  private readonly sharedRedTracerMat = new THREE.MeshBasicMaterial({ color: 0xfb7185 });
  private readonly tracerPool: THREE.Mesh[] = [];
  private readonly flashPool: THREE.Mesh[] = [];
  private bloodMistEnabled = true;

  constructor(private readonly scene: THREE.Scene) {
    this.sharedTracerGeo.rotateX(Math.PI * 0.5);
    this.sharedDecalGeo.rotateX(-Math.PI / 2);

    const ringGeo = new THREE.RingGeometry(
      MORTAR_CONFIG.blastRadius - 0.18,
      MORTAR_CONFIG.blastRadius,
      48
    );
    ringGeo.rotateX(-Math.PI / 2);
    this.aimTargetRing = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      })
    );
    const fillDisk = new THREE.Mesh(
      new THREE.CircleGeometry(MORTAR_CONFIG.blastRadius, 40),
      new THREE.MeshBasicMaterial({
        color: 0xf43f5e,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
      })
    );
    fillDisk.rotation.x = -Math.PI / 2;
    this.aimTargetRing.add(fillDisk);

    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute('position', new THREE.BufferAttribute(this.aimArcPositions, 3));
    this.aimArcLine = new THREE.Line(
      arcGeo,
      new THREE.LineBasicMaterial({
        color: 0xfb7185,
        transparent: true,
        opacity: 0.85,
      })
    );
    this.aimPreviewGroup.add(this.aimTargetRing, this.aimArcLine);
    this.aimPreviewGroup.visible = false;
    this.scene.add(this.aimPreviewGroup);
  }

  updateMortarAimPreview(
    visible: boolean,
    startX: number,
    startZ: number,
    targetX: number,
    targetZ: number
  ): void {
    this.aimPreviewGroup.visible = visible;
    if (!visible) return;

    this.aimTargetRing.position.set(targetX, 0.06, targetZ);
    const posAttr = this.aimArcLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const count = 25;
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1);
      const x = startX + (targetX - startX) * u;
      const z = startZ + (targetZ - startZ) * u;
      const y = evalMortarParabolaY(u, MORTAR_CONFIG.peakHeight, 1.0, 0.06);
      posAttr.setXYZ(i, x, y, z);
    }
    posAttr.needsUpdate = true;
  }

  private acquireFlashMesh(mat: THREE.MeshBasicMaterial): THREE.Mesh {
    const recycled = this.flashPool.pop();
    if (recycled) {
      recycled.material = mat;
      recycled.visible = true;
      return recycled;
    }
    return new THREE.Mesh(this.sharedFlashGeo, mat);
  }

  private acquireTracerMesh(mat: THREE.MeshBasicMaterial): THREE.Mesh {
    const recycled = this.tracerPool.pop();
    if (recycled) {
      recycled.material = mat;
      recycled.visible = true;
      return recycled;
    }
    return new THREE.Mesh(this.sharedTracerGeo, mat);
  }

  spawnBulletTracer(
    startX: number,
    startY: number,
    startZ: number,
    endX: number,
    endZ: number,
    speed: number,
    isBlueTeam: boolean,
    delaySec = 0
  ): void {
    // 枪口火光（复用对象池，零材质分配）
    const flash = this.acquireFlashMesh(this.sharedMuzzleFlashMat);
    flash.position.set(startX, startY, startZ);
    flash.scale.setScalar(1);
    flash.visible = delaySec <= 0;
    this.scene.add(flash);
    this.flashes.push({ mesh: flash, delay: delaySec, elapsed: 0, duration: 0.055 });

    // 曳光弹体（复用对象池，按 subTickDelaySec 错峰发射）
    const mat = isBlueTeam ? this.sharedBlueTracerMat : this.sharedRedTracerMat;
    const mesh = this.acquireTracerMesh(mat);
    const dist = Math.hypot(endX - startX, endZ - startZ);
    const duration = Math.max(0.04, dist / Math.max(20, speed));
    mesh.position.set(startX, startY, startZ);
    mesh.lookAt(endX, 1.0, endZ);
    mesh.visible = delaySec <= 0;
    this.scene.add(mesh);

    this.tracers.push({
      mesh,
      startX,
      startY,
      startZ,
      endX,
      endY: 1.0,
      endZ,
      delay: delaySec,
      progress: 0,
      duration,
    });
  }

  setBloodMistEnabled(enabled: boolean): void {
    this.bloodMistEnabled = enabled;
  }

  spawnShellCasing(
    startX: number,
    startY: number,
    startZ: number,
    aimYaw: number,
    delaySec = 0
  ): void {
    if (this.particles.length > 90) return;
    // 右侧抛壳方向
    const rightX = Math.cos(aimYaw);
    const rightZ = -Math.sin(aimYaw);
    const mesh = new THREE.Mesh(this.sharedShellGeo, this.sharedShellMat);
    mesh.position.set(startX, startY, startZ);
    mesh.visible = delaySec <= 0;
    this.scene.add(mesh);

    this.particles.push({
      mesh,
      vx: rightX * (1.8 + Math.random() * 1.1) + (Math.random() - 0.5) * 0.6,
      vy: 2.1 + Math.random() * 0.8,
      vz: rightZ * (1.8 + Math.random() * 1.1) + (Math.random() - 0.5) * 0.6,
      gravity: 11.5,
      delay: delaySec,
      elapsed: 0,
      duration: 0.42,
      spinSpeed: 18,
    });
  }

  /**
   * 命中血雾（Blood Mist + 飞溅血珠 + 地面血渍贴花）：
   * 结合写实暗红雾气散开与漫画高对比色彩，命中/击杀时分层叠加
   */
  spawnBloodMist(
    x: number,
    z: number,
    dirX = 0,
    dirZ = 1,
    damage = 20,
    isKill = false,
    delaySec = 0
  ): void {
    if (!this.bloodMistEnabled) {
      this.spawnImpactSpark(x, z, true, delaySec);
      return;
    }

    const len = Math.hypot(dirX, dirZ) || 1;
    const ndx = dirX / len;
    const ndz = dirZ / len;
    const intensity = Math.min(1.8, Math.max(0.75, damage / 25)) * (isKill ? 1.45 : 1.0);

    // 1. 扩散血雾云团（2~4 团暗红/绯红雾团随受击矢量散开淡出）
    const puffCount = isKill ? 4 : 3;
    const mistPalette = [0xb91c1c, 0xdc2626, 0x7f1d1d, 0x991b1b];
    for (let i = 0; i < puffCount; i++) {
      if (this.mistPuffs.length >= 64) break;
      const mat = new THREE.MeshBasicMaterial({
        color: mistPalette[i % mistPalette.length]!,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.sharedMistGeo, mat);
      const jitterX = (Math.random() - 0.5) * 0.28;
      const jitterZ = (Math.random() - 0.5) * 0.28;
      mesh.position.set(x + jitterX, 0.92 + Math.random() * 0.32, z + jitterZ);
      mesh.visible = delaySec <= 0;
      this.scene.add(mesh);

      const speed = (1.1 + Math.random() * 1.5) * intensity;
      this.mistPuffs.push({
        mesh,
        mat,
        vx: ndx * speed + (Math.random() - 0.5) * 0.9,
        vy: 0.45 + Math.random() * 0.65,
        vz: ndz * speed + (Math.random() - 0.5) * 0.9,
        delay: delaySec,
        elapsed: 0,
        duration: (isKill ? 0.68 : 0.48) + Math.random() * 0.14,
        startScale: 0.48 * intensity,
        endScale: (isKill ? 2.6 : 1.85) * intensity,
        baseOpacity: isKill ? 0.78 : 0.64,
      });
    }

    // 2. 高速喷溅血滴粒子（沿弹道透出弧线飞溅）
    const dropCount = isKill ? 10 : 5;
    for (let i = 0; i < dropCount; i++) {
      if (this.particles.length >= 100) break;
      const mesh = new THREE.Mesh(this.sharedDropletGeo, this.sharedBloodDropMat);
      mesh.position.set(x, 0.98 + (Math.random() - 0.5) * 0.2, z);
      mesh.scale.setScalar(0.75 + Math.random() * 0.65);
      mesh.visible = delaySec <= 0;
      this.scene.add(mesh);

      const spreadAngle = (Math.random() - 0.5) * 1.1;
      const cosA = Math.cos(spreadAngle);
      const sinA = Math.sin(spreadAngle);
      const sx = ndx * cosA - ndz * sinA;
      const sz = ndx * sinA + ndz * cosA;
      const speed = (2.4 + Math.random() * 3.2) * intensity;
      this.particles.push({
        mesh,
        vx: sx * speed,
        vy: 1.5 + Math.random() * 2.2,
        vz: sz * speed,
        gravity: 13.0,
        delay: delaySec,
        elapsed: 0,
        duration: 0.34 + Math.random() * 0.14,
        spinSpeed: 0,
      });
    }

    // 3. 地面血渍贴花（上限 36 枚自动滚动回收）
    this.pushGroundDecal(
      x + ndx * 0.35,
      z + ndz * 0.35,
      isKill ? 0.95 : 0.55 + Math.random() * 0.25,
      0x7f1d1d,
      isKill ? 0.62 : 0.42,
      isKill ? 5.5 : 3.4
    );
  }

  private pushGroundDecal(
    x: number,
    z: number,
    radius: number,
    colorHex: number,
    baseOpacity: number,
    duration: number
  ): void {
    while (this.decals.length >= 36) {
      const oldest = this.decals.shift();
      if (oldest) {
        this.scene.remove(oldest.mesh);
        oldest.mat.dispose();
      }
    }
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: baseOpacity,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedDecalGeo, mat);
    mesh.position.set(x, 0.032, z);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    mesh.scale.set(radius * (0.85 + Math.random() * 0.35), 1, radius * (0.75 + Math.random() * 0.45));
    this.scene.add(mesh);
    this.decals.push({ mesh, mat, elapsed: 0, duration, baseOpacity });
  }

  spawnImpactSpark(x: number, z: number, isPlayerHit = false, delaySec = 0): void {
    const spark = this.acquireFlashMesh(
      isPlayerHit ? this.sharedSparkHitMat : this.sharedSparkWallMat
    );
    spark.position.set(x, 0.95, z);
    spark.scale.setScalar(0.8);
    spark.visible = delaySec <= 0;
    this.scene.add(spark);
    this.flashes.push({ mesh: spark, delay: delaySec, elapsed: 0, duration: 0.1 });
  }

  spawnMortarExplosion(x: number, z: number, radius: number): void {
    const ringGeo = new THREE.RingGeometry(0.4, 0.95, 36);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(x, 0.08, z);

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.9,
    });
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), coreMat);
    core.position.set(x, 0.7, z);

    this.scene.add(ring, core);
    this.shockwaves.push({
      ring,
      ringMat,
      core,
      coreMat,
      elapsed: 0,
      duration: 0.55,
      maxRadius: radius,
    });

    // 地面焦黑弹坑印记（持续 6 秒渐隐）
    this.pushGroundDecal(x, z, Math.max(1.8, radius * 0.72), 0x111827, 0.56, 6.0);
  }

  syncWorldProps(
    mortars: readonly MortarShellState[],
    smokes: readonly SmokeCloudState[],
    beacons: readonly ReconBeaconState[],
    spotterMarks: readonly SpotterMarkState[],
    localTeam: TeamId,
    simTime: number
  ): void {
    // 1. 迫击炮抛物线炮弹 + 地面红圈爆炸预警
    const activeMortars = new Set<number>();
    for (const m of mortars) {
      activeMortars.add(m.id);
      let entry = this.mortarVisuals.get(m.id);
      if (!entry) {
        const shellMesh = new THREE.Mesh(
          new THREE.CapsuleGeometry(0.14, 0.42, 4, 8),
          new THREE.MeshStandardMaterial({
            color: 0xf97316,
            emissive: 0xea580c,
            emissiveIntensity: 0.85,
          })
        );

        const warningGroup = new THREE.Group();
        warningGroup.position.set(m.targetX, 0.05, m.targetZ);

        const borderGeo = new THREE.RingGeometry(m.radius - 0.18, m.radius, 48);
        borderGeo.rotateX(-Math.PI / 2);
        const borderMesh = new THREE.Mesh(
          borderGeo,
          new THREE.MeshBasicMaterial({
            color: 0xef4444,
            transparent: true,
            opacity: 0.92,
            side: THREE.DoubleSide,
          })
        );

        const fillMat = new THREE.MeshBasicMaterial({
          color: 0xef4444,
          transparent: true,
          opacity: 0.28,
          side: THREE.DoubleSide,
        });
        const fillDisc = new THREE.Mesh(new THREE.CircleGeometry(m.radius, 40), fillMat);
        fillDisc.rotation.x = -Math.PI / 2;
        fillDisc.scale.setScalar(0.05);

        warningGroup.add(borderMesh, fillDisc);
        this.scene.add(shellMesh, warningGroup);
        entry = { shellMesh, warningGroup, fillDisc, fillMat };
        this.mortarVisuals.set(m.id, entry);
      }

      const u = Math.max(0, Math.min(1, (simTime - m.launchTime) / m.flightDuration));
      const x = m.startX + (m.targetX - m.startX) * u;
      const z = m.startZ + (m.targetZ - m.startZ) * u;
      const y = evalMortarParabolaY(u, m.peakHeight, 1.1, 0.15);

      const uNext = Math.min(1, u + 0.02);
      const nx = m.startX + (m.targetX - m.startX) * uNext;
      const nz = m.startZ + (m.targetZ - m.startZ) * uNext;
      const ny = evalMortarParabolaY(uNext, m.peakHeight, 1.1, 0.15);

      entry.shellMesh.position.set(x, y, z);
      entry.shellMesh.lookAt(nx, ny, nz);
      entry.shellMesh.rotateX(Math.PI * 0.5);

      entry.fillDisc.scale.setScalar(Math.max(0.05, u));
      entry.fillMat.opacity = 0.18 + u * 0.35;
    }

    for (const [id, entry] of this.mortarVisuals.entries()) {
      if (!activeMortars.has(id)) {
        this.scene.remove(entry.shellMesh, entry.warningGroup);
        entry.shellMesh.geometry.dispose();
        (entry.shellMesh.material as THREE.Material).dispose();
        this.mortarVisuals.delete(id);
      }
    }

    // 2. 烟雾弹 3D 表现
    const activeSmokes = new Set<number>();
    for (const s of smokes) {
      activeSmokes.add(s.id);
      let group = this.smokeVisuals.get(s.id);
      if (!group) {
        group = new THREE.Group();
        group.position.set(s.x, 0, s.z);
        const smokeMat = new THREE.MeshStandardMaterial({
          color: 0xcbd5e1,
          transparent: true,
          opacity: 0.58,
          roughness: 0.95,
          depthWrite: false,
        });
        const puffs = [
          [0, 1.2, 0, s.radius * 0.52],
          [s.radius * 0.42, 0.95, 0.3, s.radius * 0.38],
          [-s.radius * 0.4, 1.0, -0.35, s.radius * 0.4],
          [0.2, 1.05, -s.radius * 0.42, s.radius * 0.36],
        ] as const;
        for (const [px, py, pz, pr] of puffs) {
          const puff = new THREE.Mesh(new THREE.SphereGeometry(pr, 14, 12), smokeMat);
          puff.position.set(px, py, pz);
          group.add(puff);
        }
        this.scene.add(group);
        this.smokeVisuals.set(s.id, group);
      }
      group.rotation.y += 0.01;
      const fade = Math.min(1, s.remainingTime / 1.2);
      group.scale.setScalar(0.85 + 0.15 * fade);
    }
    for (const [id, group] of this.smokeVisuals.entries()) {
      if (!activeSmokes.has(id)) {
        this.scene.remove(group);
        this.smokeVisuals.delete(id);
      }
    }

    // 3. 侦察信标 3D 表现
    const activeBeacons = new Set<number>();
    for (const b of beacons) {
      activeBeacons.add(b.id);
      let group = this.beaconVisuals.get(b.id);
      if (!group) {
        group = new THREE.Group();
        group.position.set(b.x, 0, b.z);
        const color = b.team === 'blue' ? 0x22d3ee : 0xfb7185;
        const post = new THREE.Mesh(
          new THREE.CylinderGeometry(0.12, 0.18, 0.95, 10),
          new THREE.MeshStandardMaterial({
            color,
            emissive: color,
            emissiveIntensity: 0.7,
          })
        );
        post.position.y = 0.48;
        const ringGeo = new THREE.RingGeometry(b.radius - 0.15, b.radius, 48);
        ringGeo.rotateX(-Math.PI / 2);
        const areaRing = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.32,
            side: THREE.DoubleSide,
          })
        );
        areaRing.position.y = 0.04;
        group.add(post, areaRing);
        this.scene.add(group);
        this.beaconVisuals.set(b.id, group);
      }
      const pulse = 0.85 + 0.15 * Math.sin(simTime * 6);
      group.children[1]?.scale.setScalar(pulse);
    }
    for (const [id, group] of this.beaconVisuals.entries()) {
      if (!activeBeacons.has(id)) {
        this.scene.remove(group);
        this.beaconVisuals.delete(id);
      }
    }

    // 4. 观察手报点标记 3D 可视化（仅展示己方团队观察手报告的点位）
    const activeMarks = new Set<number>();
    for (const m of spotterMarks) {
      if (m.team !== localTeam) continue;
      activeMarks.add(m.id);
      let group = this.spotterVisuals.get(m.id);
      if (!group) {
        group = new THREE.Group();
        const markColor = m.lockedEnemyId ? 0x10b981 : 0x22d3ee;

        const ringGeo = new THREE.RingGeometry(1.15, 1.38, 36);
        ringGeo.rotateX(-Math.PI / 2);
        const ring = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({
            color: markColor,
            transparent: true,
            opacity: 0.9,
            side: THREE.DoubleSide,
          })
        );
        ring.position.y = 0.05;

        const crossMat = new THREE.MeshBasicMaterial({
          color: markColor,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
        });
        const barX = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 0.14), crossMat);
        barX.rotation.x = -Math.PI / 2;
        barX.position.y = 0.055;
        const barZ = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 2.8), crossMat);
        barZ.rotation.x = -Math.PI / 2;
        barZ.position.y = 0.055;

        const beam = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.28, 7.5, 12, 1, true),
          new THREE.MeshBasicMaterial({
            color: markColor,
            transparent: true,
            opacity: 0.26,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        beam.position.y = 3.75;

        group.add(ring, barX, barZ, beam);
        this.scene.add(group);
        this.spotterVisuals.set(m.id, group);
      }
      group.position.set(m.x, 0, m.z);
      const pulse = 0.9 + 0.14 * Math.sin(simTime * 7.5);
      group.children[0]?.scale.setScalar(pulse);
      group.rotation.y = simTime * 0.9;
    }
    for (const [id, group] of this.spotterVisuals.entries()) {
      if (!activeMarks.has(id)) {
        this.scene.remove(group);
        this.spotterVisuals.delete(id);
      }
    }
  }

  /**
   * 渲染敌方躲入掩体盲区后的“最后已知位置幽灵残影”(1.5s)
   */
  syncLastKnownGhosts(ghosts: readonly LastKnownGhostState[]): void {
    const activeIds = new Set<string>();
    for (const g of ghosts) {
      activeIds.add(g.playerId);
      let group = this.ghostVisuals.get(g.playerId);
      if (!group) {
        group = new THREE.Group();
        const ringGeo = new THREE.RingGeometry(0.45, 0.58, 28);
        ringGeo.rotateX(-Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xfb7185,
          transparent: true,
          opacity: 0.7,
          side: THREE.DoubleSide,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.y = 0.05;

        const pillarMat = new THREE.MeshBasicMaterial({
          color: 0xfda4af,
          transparent: true,
          opacity: 0.35,
          wireframe: true,
        });
        const silhouette = new THREE.Mesh(
          new THREE.CapsuleGeometry(0.32, 0.75, 4, 8),
          pillarMat
        );
        silhouette.position.y = 0.72;

        group.add(ring, silhouette);
        this.scene.add(group);
        this.ghostVisuals.set(g.playerId, group);
      }

      const alpha = Math.max(0, Math.min(1, g.remainingSec / g.durationSec));
      group.position.set(g.x, 0, g.z);
      group.rotation.y = g.aimYaw;
      ((group.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity =
        0.75 * alpha;
      ((group.children[1] as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity =
        0.4 * alpha;
    }

    for (const [id, group] of this.ghostVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(group);
        this.ghostVisuals.delete(id);
      }
    }
  }

  update(dt: number): void {
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i]!;
      if (f.delay > 0) {
        f.delay -= dt;
        if (f.delay <= 0) {
          f.mesh.visible = true;
          f.elapsed = -f.delay;
        }
        continue;
      }
      f.elapsed += dt;
      if (f.elapsed >= f.duration) {
        this.scene.remove(f.mesh);
        if (this.flashPool.length < 48) {
          this.flashPool.push(f.mesh);
        }
        this.flashes.splice(i, 1);
      }
    }

    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i]!;
      if (tr.delay > 0) {
        tr.delay -= dt;
        if (tr.delay <= 0) {
          tr.mesh.visible = true;
          tr.progress += -tr.delay / tr.duration;
        }
        continue;
      }
      tr.progress += dt / tr.duration;
      if (tr.progress >= 1) {
        this.scene.remove(tr.mesh);
        if (this.tracerPool.length < 48) {
          this.tracerPool.push(tr.mesh);
        }
        this.tracers.splice(i, 1);
      } else {
        const u = tr.progress;
        tr.mesh.position.set(
          tr.startX + (tr.endX - tr.startX) * u,
          tr.startY + (tr.endY - tr.startY) * u,
          tr.startZ + (tr.endZ - tr.startZ) * u
        );
      }
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i]!;
      sw.elapsed += dt;
      const u = Math.min(1, sw.elapsed / sw.duration);
      if (u >= 1) {
        this.scene.remove(sw.ring, sw.core);
        sw.ring.geometry.dispose();
        sw.ringMat.dispose();
        sw.core.geometry.dispose();
        sw.coreMat.dispose();
        this.shockwaves.splice(i, 1);
      } else {
        const scale = 0.5 + u * sw.maxRadius;
        sw.ring.scale.setScalar(scale);
        sw.ringMat.opacity = (1 - u) * 0.9;
        sw.core.scale.setScalar(1 + u * 2.2);
        sw.coreMat.opacity = (1 - u) * 0.85;
      }
    }

    for (let i = this.mistPuffs.length - 1; i >= 0; i--) {
      const mp = this.mistPuffs[i]!;
      if (mp.delay > 0) {
        mp.delay -= dt;
        if (mp.delay <= 0) mp.mesh.visible = true;
        continue;
      }
      mp.elapsed += dt;
      const u = mp.elapsed / mp.duration;
      if (u >= 1) {
        this.scene.remove(mp.mesh);
        mp.mat.dispose();
        this.mistPuffs.splice(i, 1);
      } else {
        const drag = Math.exp(-dt * 4.5);
        mp.vx *= drag;
        mp.vz *= drag;
        mp.vy *= drag;
        mp.mesh.position.x += mp.vx * dt;
        mp.mesh.position.y += mp.vy * dt;
        mp.mesh.position.z += mp.vz * dt;
        const s = mp.startScale + (mp.endScale - mp.startScale) * (1 - Math.pow(1 - u, 2));
        mp.mesh.scale.setScalar(s);
        mp.mat.opacity = mp.baseOpacity * (1 - u * u);
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i]!;
      if (pt.delay > 0) {
        pt.delay -= dt;
        if (pt.delay <= 0) pt.mesh.visible = true;
        continue;
      }
      pt.elapsed += dt;
      if (pt.elapsed >= pt.duration) {
        this.scene.remove(pt.mesh);
        this.particles.splice(i, 1);
      } else {
        pt.vy -= pt.gravity * dt;
        pt.mesh.position.x += pt.vx * dt;
        pt.mesh.position.y = Math.max(0.03, pt.mesh.position.y + pt.vy * dt);
        pt.mesh.position.z += pt.vz * dt;
        if (pt.spinSpeed !== 0) {
          pt.mesh.rotation.x += pt.spinSpeed * dt;
          pt.mesh.rotation.z += pt.spinSpeed * 0.7 * dt;
        }
      }
    }

    for (let i = this.decals.length - 1; i >= 0; i--) {
      const dc = this.decals[i]!;
      dc.elapsed += dt;
      const u = dc.elapsed / dc.duration;
      if (u >= 1) {
        this.scene.remove(dc.mesh);
        dc.mat.dispose();
        this.decals.splice(i, 1);
      } else if (u > 0.55) {
        dc.mat.opacity = dc.baseOpacity * (1 - (u - 0.55) / 0.45);
      }
    }
  }
}
