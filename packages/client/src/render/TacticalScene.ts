import * as THREE from 'three';
import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  CAPTURE_POINT_CONFIG,
  FAIR_CAMERA_CONFIG,
  TEAM_SPAWNS,
  computeFairCameraParams,
  type CapturePointState,
  type CoverBox,
  type FairCameraParams,
  type MapId,
  type MortarEmplacementState,
} from '@tactical/shared';
import type {
  CoverVisualHandle,
  MortarEmplacementVisualHandle,
  VisualRegistry,
} from '../assets/VisualRegistry.js';
import type { PlatformAdapter } from '../platform/PlatformAdapter.js';

/**
 * Three.js 真 3D 俯斜视角战场（写实比例 + 硬朗漫画描边风格）：
 * - Poly Haven CC0 柏油/混凝土 PBR 地表贴图（双地图随 mapId 热切换）
 * - 场地外围实景工业建筑、储油罐、钢制防爆护栏（北/东/西高景深，南侧保持低矮绝不遮挡 58° 俯斜镜头）
 * - 中央据点停机坪光柱与环形占领进度可视化
 * - 掩体通过 VisualRegistry 自动拟合 2D AABB 并叠加漫画墨线
 */
export class TacticalScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;

  private readonly coverHandles = new Map<string, CoverVisualHandle>();
  private readonly mortarHandles = new Map<
    number,
    { ownerId: string; handle: MortarEmplacementVisualHandle }
  >();
  private readonly camTarget = new THREE.Vector3(0, 0, 0);
  private readonly horizonRing: THREE.Mesh;
  private fairCamParams: FairCameraParams;
  private shakeIntensity = 0;

  private floorMat!: THREE.MeshStandardMaterial;
  private activeMapTheme: MapId = 'freight_yard';
  private sunLight!: THREE.DirectionalLight;
  private screenShakeEnabled = true;
  private renderScaleMode: 'low' | 'high' = 'high';

  // 中央据点 3D 表现对象
  private readonly captureBeamMesh: THREE.Mesh;
  private readonly captureBeamMat: THREE.MeshBasicMaterial;
  private readonly captureBaseRingMat: THREE.MeshBasicMaterial;
  private captureProgressMesh: THREE.Mesh;
  private readonly captureProgressMat: THREE.MeshBasicMaterial;
  private lastBuiltProgress = -1;
  private lastProgressTeam: string = 'none';

  constructor(
    private readonly platform: PlatformAdapter,
    canvas: HTMLCanvasElement,
    private readonly visualRegistry: VisualRegistry
  ) {
    // 略带暖灰青的战术薄暮天光底色，让黑线漫画轮廓与写实掩体清晰分离
    this.scene.background = new THREE.Color(0x1b2432);
    this.scene.fog = new THREE.FogExp2(0x1b2432, 0.008);

    const vp = platform.getViewportSize();
    this.fairCamParams = computeFairCameraParams(
      vp.width / vp.height,
      FAIR_CAMERA_CONFIG.coreVisibleRadius,
      FAIR_CAMERA_CONFIG.cameraPitchDeg,
      FAIR_CAMERA_CONFIG.refFovYDeg,
      FAIR_CAMERA_CONFIG.refVisibleDepthRadius
    );

    this.camera = new THREE.PerspectiveCamera(
      this.fairCamParams.fovYDeg,
      vp.width / vp.height,
      0.5,
      160
    );

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(vp.dpr);
    this.renderer.setSize(vp.width, vp.height, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;

    this.setupLighting();
    this.setupArenaFloor();
    void this.setupIndustrialPerimeter();

    // 中央据点混凝土停机坪 + 光柱与进度圆环
    const cpRadius = CAPTURE_POINT_CONFIG.radius;
    const padTex = this.visualRegistry.loadTexture('floor_concrete_diff', 3, 3, true);
    const padGeo = new THREE.CircleGeometry(cpRadius + 0.35, 48);
    padGeo.rotateX(-Math.PI / 2);
    const padMat = new THREE.MeshStandardMaterial({
      color: padTex ? 0xdbe2ea : 0x475569,
      map: padTex ?? null,
      roughness: 0.85,
      metalness: 0.1,
    });
    const centerPad = new THREE.Mesh(padGeo, padMat);
    centerPad.position.set(CAPTURE_POINT_CONFIG.x, 0.014, CAPTURE_POINT_CONFIG.z);
    centerPad.receiveShadow = true;
    this.scene.add(centerPad);

    // 据点外圈漫画黑墨描边环
    const inkRingGeo = new THREE.RingGeometry(cpRadius + 0.28, cpRadius + 0.42, 56);
    inkRingGeo.rotateX(-Math.PI / 2);
    const inkRing = new THREE.Mesh(
      inkRingGeo,
      new THREE.MeshBasicMaterial({ color: 0x090d16, side: THREE.DoubleSide })
    );
    inkRing.position.set(CAPTURE_POINT_CONFIG.x, 0.025, CAPTURE_POINT_CONFIG.z);
    this.scene.add(inkRing);

    const outerRingGeo = new THREE.RingGeometry(cpRadius - 0.18, cpRadius, 56);
    outerRingGeo.rotateX(-Math.PI / 2);
    this.captureBaseRingMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
    });
    const outerRing = new THREE.Mesh(outerRingGeo, this.captureBaseRingMat);
    outerRing.position.set(CAPTURE_POINT_CONFIG.x, 0.04, CAPTURE_POINT_CONFIG.z);
    this.scene.add(outerRing);

    this.captureProgressMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
    });
    this.captureProgressMesh = new THREE.Mesh(
      new THREE.RingGeometry(cpRadius - 0.62, cpRadius - 0.22, 48, 1, 0, 0.01),
      this.captureProgressMat
    );
    this.captureProgressMesh.rotation.x = -Math.PI / 2;
    this.captureProgressMesh.position.set(CAPTURE_POINT_CONFIG.x, 0.045, CAPTURE_POINT_CONFIG.z);
    this.scene.add(this.captureProgressMesh);

    this.captureBeamMat = new THREE.MeshBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.captureBeamMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(cpRadius * 0.45, cpRadius * 0.72, 9.5, 28, 1, true),
      this.captureBeamMat
    );
    this.captureBeamMesh.position.set(CAPTURE_POINT_CONFIG.x, 4.75, CAPTURE_POINT_CONFIG.z);
    this.scene.add(this.captureBeamMesh);

    // 逻辑公平视距边界参考圆环
    const horizonGeo = new THREE.RingGeometry(
      FAIR_CAMERA_CONFIG.visionHorizonRadius - 0.08,
      FAIR_CAMERA_CONFIG.visionHorizonRadius,
      72
    );
    horizonGeo.rotateX(-Math.PI / 2);
    this.horizonRing = new THREE.Mesh(
      horizonGeo,
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.horizonRing.position.y = 0.025;
    this.scene.add(this.horizonRing);

    this.updateCameraTransform(0, 0, 1);
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x334155, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4e0, 1.8);
    sun.position.set(20, 36, 18);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 4;
    sun.shadow.camera.far = 92;
    sun.shadow.camera.left = -30;
    sun.shadow.camera.right = 30;
    sun.shadow.camera.top = 26;
    sun.shadow.camera.bottom = -26;
    sun.shadow.bias = -0.0005;
    this.sunLight = sun;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x93c5fd, 0.55);
    rim.position.set(-22, 16, -20);
    this.scene.add(rim);
  }

  private setupArenaFloor(): void {
    const floorW = ARENA_HALF_WIDTH * 2;
    const floorD = ARENA_HALF_DEPTH * 2;

    // 外围混凝土地基广场
    const outerTex = this.visualRegistry.loadTexture('floor_concrete_diff', 18, 14, true);
    const outerFloorGeo = new THREE.PlaneGeometry(floorW + 52, floorD + 44);
    outerFloorGeo.rotateX(-Math.PI / 2);
    const outerFloor = new THREE.Mesh(
      outerFloorGeo,
      new THREE.MeshStandardMaterial({
        color: outerTex ? 0x64748b : 0x1e293b,
        map: outerTex ?? null,
        roughness: 0.92,
        metalness: 0.05,
      })
    );
    outerFloor.position.y = -0.02;
    outerFloor.receiveShadow = true;
    this.scene.add(outerFloor);

    // 战场内场主地板（默认柏油路面，可随地图切为混凝土）
    const floorGeo = new THREE.PlaneGeometry(floorW, floorD);
    floorGeo.rotateX(-Math.PI / 2);
    this.floorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.08,
    });
    this.applyMapFloorTextures('freight_yard');
    const floor = new THREE.Mesh(floorGeo, this.floorMat);
    floor.receiveShadow = true;
    this.scene.add(floor);

    // 柔和战术刻度参考网格（提升测距手感和漫画图面感）
    const grid = new THREE.GridHelper(floorW, 24, 0x090d16, 0x1e293b);
    grid.position.y = 0.01;
    grid.scale.z = floorD / floorW;
    const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
    for (const m of gridMats) {
      m.transparent = true;
      m.opacity = 0.16;
    }
    this.scene.add(grid);

    // 中央战斗区域警示斜线与东西战线中轴线
    const laneStripeMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.42,
    });
    const centerLineGeo = new THREE.PlaneGeometry(0.18, floorD - 2);
    centerLineGeo.rotateX(-Math.PI / 2);
    const centerLine = new THREE.Mesh(centerLineGeo, laneStripeMat);
    centerLine.position.y = 0.012;
    this.scene.add(centerLine);

    // 蓝方 / 红方出生点高亮战术坪（黑边漫画圆环）
    const addSpawnPad = (x: number, z: number, color: number) => {
      const baseGeo = new THREE.CircleGeometry(1.65, 28);
      baseGeo.rotateX(-Math.PI / 2);
      const base = new THREE.Mesh(
        baseGeo,
        new THREE.MeshBasicMaterial({ color: 0x090d16, transparent: true, opacity: 0.68 })
      );
      base.position.set(x, 0.018, z);

      const innerGeo = new THREE.RingGeometry(1.18, 1.52, 28);
      innerGeo.rotateX(-Math.PI / 2);
      const inner = new THREE.Mesh(
        innerGeo,
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.72, side: THREE.DoubleSide })
      );
      inner.position.set(x, 0.024, z);
      this.scene.add(base, inner);
    };
    for (const s of TEAM_SPAWNS.blue) addSpawnPad(s.x, s.z, 0x38bdf8);
    for (const s of TEAM_SPAWNS.red) addSpawnPad(s.x, s.z, 0xfb7185);
  }

  private applyMapFloorTextures(mapId: MapId): void {
    const prefix = mapId === 'oil_depot' ? 'floor_concrete' : 'floor_asphalt';
    const diff = this.visualRegistry.loadTexture(`${prefix}_diff`, 12, 9, true);
    const nor = this.visualRegistry.loadTexture(`${prefix}_nor`, 12, 9, false);
    const rough = this.visualRegistry.loadTexture(`${prefix}_rough`, 12, 9, false);

    this.floorMat.map = diff;
    this.floorMat.normalMap = nor;
    this.floorMat.roughnessMap = rough;
    this.floorMat.color.setHex(
      diff ? (mapId === 'oil_depot' ? 0xcad3de : 0xb0bccb) : mapId === 'oil_depot' ? 0x334155 : 0x1e293b
    );
    this.floorMat.needsUpdate = true;
  }

  syncMapTheme(mapId: MapId | undefined): void {
    const next = mapId ?? 'freight_yard';
    if (next !== this.activeMapTheme) {
      this.activeMapTheme = next;
      this.applyMapFloorTextures(next);
    }
  }

  private async setupIndustrialPerimeter(): Promise<void> {
    const placements: Array<{
      url: string;
      x: number;
      z: number;
      scale: number;
      rotY: number;
    }> = [
      // 北侧工业天际线厂房与储罐（绝不挡南侧斜视角镜头）
      { url: '/assets/models/props/city-industrial/building-a.glb', x: -16, z: -24.5, scale: 4.5, rotY: 0 },
      { url: '/assets/models/props/city-industrial/building-d.glb', x: -3, z: -25.2, scale: 4.8, rotY: 0 },
      { url: '/assets/models/props/city-industrial/detail-tank.glb', x: 9, z: -23.5, scale: 5.5, rotY: Math.PI * 0.5 },
      { url: '/assets/models/props/city-industrial/building-g.glb', x: 19, z: -24.5, scale: 4.4, rotY: Math.PI },
      { url: '/assets/models/props/city-industrial/chimney-large.glb', x: 13.5, z: -26.5, scale: 4.2, rotY: 0 },

      // 西侧与东侧后勤区仓库与储油罐
      { url: '/assets/models/props/city-industrial/building-a.glb', x: -31, z: -6, scale: 4.6, rotY: Math.PI * 0.5 },
      { url: '/assets/models/props/city-industrial/detail-tank.glb', x: -30, z: 7.5, scale: 5.2, rotY: 0 },
      { url: '/assets/models/props/city-industrial/building-d.glb', x: 31, z: 6, scale: 4.6, rotY: -Math.PI * 0.5 },
      { url: '/assets/models/props/city-industrial/detail-tank.glb', x: 30, z: -7.5, scale: 5.2, rotY: Math.PI },

      // 场地四角油桶群与低矮围栏（南侧保持低矮避免遮挡镜头）
      { url: '/assets/models/props/survival/barrel.glb', x: -26.5, z: -16.5, scale: 3.4, rotY: 0.4 },
      { url: '/assets/models/props/survival/barrel.glb', x: 26.5, z: 16.5, scale: 3.4, rotY: 1.2 },
      { url: '/assets/models/props/survival/fence-fortified.glb', x: -12, z: 20.0, scale: 3.2, rotY: 0 },
      { url: '/assets/models/props/survival/fence-fortified.glb', x: 12, z: 20.0, scale: 3.2, rotY: 0 },
    ];

    await Promise.all(
      placements.map(async (item) => {
        try {
          const prop = await this.visualRegistry.loadEnvironmentProp(item.url, 0.5);
          prop.scale.setScalar(item.scale);
          prop.rotation.y = item.rotY;
          prop.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(prop);
          prop.position.set(item.x, -box.min.y, item.z);
          this.scene.add(prop);
        } catch {
          // 装饰性建筑加载失败不影响核心对局
        }
      })
    );
  }

  applyGraphicsSettings(opts: {
    shadowsEnabled: boolean;
    screenShakeEnabled: boolean;
    renderScale: 'low' | 'high';
  }): void {
    this.screenShakeEnabled = opts.screenShakeEnabled;
    if (!opts.screenShakeEnabled) this.shakeIntensity = 0;

    if (this.renderer.shadowMap.enabled !== opts.shadowsEnabled) {
      this.renderer.shadowMap.enabled = opts.shadowsEnabled;
      this.sunLight.castShadow = opts.shadowsEnabled;
      this.renderer.shadowMap.needsUpdate = true;
    }
    if (this.renderScaleMode !== opts.renderScale) {
      this.renderScaleMode = opts.renderScale;
      const vp = this.platform.getViewportSize();
      const pr = opts.renderScale === 'low' ? 1 : vp.dpr;
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(vp.width, vp.height, false);
    }
  }

  updateMenuOrbitCamera(timeSec: number): void {
    const angle = timeSec * 0.14;
    const tx = Math.cos(angle) * 4.5;
    const tz = Math.sin(angle) * 2.8;
    this.camTarget.set(tx, 0, tz);
    this.horizonRing.position.set(tx, 0.025, tz);

    const pitchRad = (FAIR_CAMERA_CONFIG.cameraPitchDeg * Math.PI) / 180;
    const dist = this.fairCamParams.distance * 1.06;
    const camY = Math.sin(pitchRad) * dist;
    const camZOffset = Math.cos(pitchRad) * dist;
    this.camera.position.set(tx, camY, tz + camZOffset);
    this.camera.lookAt(tx, 0.5, tz);
  }

  resize(): void {
    const vp = this.platform.getViewportSize();
    const aspect = vp.width / vp.height;
    this.fairCamParams = computeFairCameraParams(
      aspect,
      FAIR_CAMERA_CONFIG.coreVisibleRadius,
      FAIR_CAMERA_CONFIG.cameraPitchDeg,
      FAIR_CAMERA_CONFIG.refFovYDeg,
      FAIR_CAMERA_CONFIG.refVisibleDepthRadius
    );
    this.camera.fov = this.fairCamParams.fovYDeg;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.renderScaleMode === 'low' ? 1 : vp.dpr);
    this.renderer.setSize(vp.width, vp.height, false);
  }

  getFairCameraParams(): FairCameraParams {
    return this.fairCamParams;
  }

  addShake(amount: number): void {
    if (!this.screenShakeEnabled) return;
    this.shakeIntensity = Math.min(0.65, this.shakeIntensity + amount);
  }

  syncCovers(covers: readonly CoverBox[]): void {
    const activeIds = new Set<string>();
    for (const c of covers) {
      activeIds.add(c.id);
      let handle = this.coverHandles.get(c.id);
      if (!handle) {
        handle = this.visualRegistry.createCoverVisual(c);
        this.coverHandles.set(c.id, handle);
        this.scene.add(handle.root);
      }
      if (c.destructible && c.maxHp > 0) {
        handle.updateHealthRatio(c.hp / c.maxHp);
      }
    }

    for (const [id, handle] of this.coverHandles.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(handle.root);
        handle.dispose();
        this.coverHandles.delete(id);
      }
    }
  }

  syncMortarEmplacements(emplacements: readonly MortarEmplacementState[], dt: number): void {
    const activeIds = new Set<number>();
    for (const emp of emplacements) {
      activeIds.add(emp.id);
      let entry = this.mortarHandles.get(emp.id);
      if (!entry) {
        const handle = this.visualRegistry.createMortarVisual(emp.team);
        entry = { ownerId: emp.ownerId, handle };
        this.mortarHandles.set(emp.id, entry);
        this.scene.add(handle.root);
      }
      entry.handle.root.position.set(emp.x, 0, emp.z);
      entry.handle.setAimYaw(emp.yaw);
      entry.handle.setHealthRatio(emp.hp / emp.maxHp);
      entry.handle.setSetupState(emp.setupTimer > 0);
      entry.handle.update(dt);
    }

    for (const [id, entry] of this.mortarHandles.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(entry.handle.root);
        entry.handle.dispose();
        this.mortarHandles.delete(id);
      }
    }
  }

  triggerMortarEmplacementKick(ownerId: string): void {
    for (const entry of this.mortarHandles.values()) {
      if (entry.ownerId === ownerId) {
        entry.handle.triggerFireKick();
      }
    }
  }

  updateCapturePointVisual(cp: CapturePointState, simTime: number): void {
    const dominantTeam =
      cp.blueProgress >= cp.redProgress ? ('blue' as const) : ('red' as const);
    const dominantProgress = Math.max(cp.blueProgress, cp.redProgress);

    let colorHex = 0xfbbf24;
    if (cp.contested) {
      colorHex = 0xf59e0b;
    } else if (cp.controllingTeam === 'blue' || (dominantProgress > 0 && dominantTeam === 'blue')) {
      colorHex = 0x22d3ee;
    } else if (cp.controllingTeam === 'red' || (dominantProgress > 0 && dominantTeam === 'red')) {
      colorHex = 0xfb7185;
    }

    this.captureBaseRingMat.color.setHex(colorHex);
    this.captureBeamMat.color.setHex(colorHex);
    this.captureProgressMat.color.setHex(colorHex);

    const pulse = cp.contested
      ? 0.2 + Math.sin(simTime * 12) * 0.1
      : cp.occupantsBlue > 0 || cp.occupantsRed > 0
        ? 0.2 + Math.sin(simTime * 5) * 0.05
        : 0.11;
    this.captureBeamMat.opacity = pulse;

    const quantProgress = Math.round(dominantProgress);
    if (quantProgress !== this.lastBuiltProgress || dominantTeam !== this.lastProgressTeam) {
      this.lastBuiltProgress = quantProgress;
      this.lastProgressTeam = dominantTeam;
      const theta = Math.max(0.01, (quantProgress / 100) * Math.PI * 2);
      const cpRadius = CAPTURE_POINT_CONFIG.radius;
      this.captureProgressMesh.geometry.dispose();
      this.captureProgressMesh.geometry = new THREE.RingGeometry(
        cpRadius - 0.62,
        cpRadius - 0.22,
        48,
        1,
        Math.PI * 0.5,
        theta
      );
      this.captureProgressMesh.visible = quantProgress > 0.2;
    }
  }

  updateCameraTransform(targetX: number, targetZ: number, dt: number): void {
    const smooth = 1 - Math.exp(-dt * 9);
    this.camTarget.x += (targetX - this.camTarget.x) * smooth;
    this.camTarget.z += (targetZ - this.camTarget.z) * smooth;

    this.horizonRing.position.x = this.camTarget.x;
    this.horizonRing.position.z = this.camTarget.z;

    const pitchRad = (FAIR_CAMERA_CONFIG.cameraPitchDeg * Math.PI) / 180;
    const dist = this.fairCamParams.distance;
    const camY = Math.sin(pitchRad) * dist;
    const camZOffset = Math.cos(pitchRad) * dist;

    let shakeX = 0;
    let shakeZ = 0;
    if (this.shakeIntensity > 0.002) {
      shakeX = (Math.random() - 0.5) * this.shakeIntensity;
      shakeZ = (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 1.9);
    }

    this.camera.position.set(
      this.camTarget.x + shakeX,
      camY,
      this.camTarget.z + camZOffset + shakeZ
    );
    this.camera.lookAt(this.camTarget.x, 0.4, this.camTarget.z);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const h of this.coverHandles.values()) {
      h.dispose();
    }
    this.coverHandles.clear();
    for (const m of this.mortarHandles.values()) {
      m.handle.dispose();
    }
    this.mortarHandles.clear();
    this.renderer.dispose();
  }
}
