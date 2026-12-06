import * as THREE from 'three';
import {
  MORTAR_CONFIG,
  clamp,
  dirToYaw,
  hasLineOfSight,
  type CharacterId,
  type MortarEmplacementState,
  type PlayerInputIntent,
  type PlayerState,
  type SpotterMarkState,
  type WeaponId,
  type WorldState,
} from '@tactical/shared';
import type { PlatformAdapter } from './PlatformAdapter.js';

export type HudModePreference = 'auto' | 'pc' | 'touch';

export interface VirtualStickUiState {
  active: boolean;
  originX: number;
  originY: number;
  currentX: number;
  currentY: number;
  dx: number;
  dy: number;
}

export interface MortarDragUiState {
  active: boolean;
  cancelled: boolean;
  originX: number;
  originY: number;
  currentX: number;
  currentY: number;
}

export interface InputUiSnapshot {
  activeMode: 'pc' | 'touch';
  preference: HudModePreference;
  mortarAiming: boolean;
  mortarOriginX: number;
  mortarOriginZ: number;
  mortarPreviewX: number;
  mortarPreviewZ: number;
  snappedToSpotter: boolean;
  pointerActive: boolean;
  pointerX: number;
  pointerY: number;
  moveStick: VirtualStickUiState;
  aimStick: VirtualStickUiState;
  mortarDrag: MortarDragUiState;
}

/**
 * 跨平台统一输入管理器：
 * - support 兵种：Q 部署/进入迫击炮阵地瞄准（F 一键校准观察手报点开炮，G 收回阵地）
 * - recon 观察手：Q 激光报点指示（向炮手报告敌情坐标），E 侦察扫描信标
 * - vanguard 突击手：Q 战术烟雾弹，E 前线报点
 * - 触屏适配：左动态摇杆、右瞄射/点按快锁、迫击炮拖拽选点松手发射 + 校准报点快捷按钮
 */
export class InputManager {
  private preference: HudModePreference = 'auto';
  private detectedTouch: boolean;

  private readonly keys = new Set<string>();
  private mouseScreenX = 0;
  private mouseScreenY = 0;
  private mouseDownLeft = false;
  private mouseHasMoved = false;

  private mortarAiming = false;
  private mortarOriginX = 0;
  private mortarOriginZ = 0;
  private mortarTargetX = 0;
  private mortarTargetZ = 0;
  private snappedToSpotter = false;

  private pendingReload = false;
  private pendingRoll = false;
  private pendingPrimarySkill = false;
  private pendingMortarToggleOrDeploy = false;
  private pendingMortarPack = false;
  private pendingFireAtSpotter = false;
  private pendingGadgetFire = false;
  private pendingSwitchWeapon: WeaponId | undefined;
  private pendingSwitchCharacter: CharacterId | undefined;

  private seq = 1;

  // 触屏状态
  private moveTouchId: number | null = null;
  private aimTouchId: number | null = null;
  private aimTouchStartTime = 0;
  private aimTouchMoved = false;
  private tapAutoFireTimer = 0;

  readonly moveStick: VirtualStickUiState = {
    active: false,
    originX: 0,
    originY: 0,
    currentX: 0,
    currentY: 0,
    dx: 0,
    dy: 0,
  };

  readonly aimStick: VirtualStickUiState = {
    active: false,
    originX: 0,
    originY: 0,
    currentX: 0,
    currentY: 0,
    dx: 0,
    dy: 0,
  };

  readonly mortarDrag: MortarDragUiState = {
    active: false,
    cancelled: false,
    originX: 0,
    originY: 0,
    currentX: 0,
    currentY: 0,
  };
  private mortarTouchId: number | null = null;
  private mortarTouchStartTime = 0;
  private mortarTouchMoved = false;

  private readonly raycaster = new THREE.Raycaster();
  private readonly aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.0);
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();

  private lastAimYaw = Math.PI * 0.5;
  private lastTargetX = 6;
  private lastTargetZ = 0;
  private paused = false;
  private readonly cleanupFns: Array<() => void> = [];

  constructor(
    private readonly platform: PlatformAdapter,
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly onUserGesture?: () => void,
    private readonly onEscape?: () => void
  ) {
    this.detectedTouch = platform.supportsTouch() && window.innerWidth < 1024;
    this.bindEvents();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.keys.clear();
      this.mouseDownLeft = false;
      this.mortarAiming = false;
      this.moveStick.active = false;
      this.moveStick.dx = 0;
      this.moveStick.dy = 0;
      this.aimStick.active = false;
      this.aimStick.dx = 0;
      this.aimStick.dy = 0;
      this.mortarDrag.active = false;
    }
  }

  getActiveMode(): 'pc' | 'touch' {
    if (this.preference !== 'auto') return this.preference;
    return this.detectedTouch ? 'touch' : 'pc';
  }

  getPreference(): HudModePreference {
    return this.preference;
  }

  setModePreference(mode: HudModePreference): void {
    this.preference = mode;
    this.mortarAiming = false;
    this.mouseDownLeft = false;
    this.moveStick.active = false;
    this.aimStick.active = false;
    this.mortarDrag.active = false;
  }

  requestWeaponSwitch(weaponId: WeaponId): void {
    this.pendingSwitchWeapon = weaponId;
  }

  requestCharacterSwitch(characterId: CharacterId): void {
    this.pendingSwitchCharacter = characterId;
    this.mortarAiming = false;
  }

  triggerFireAtSpotter(): void {
    this.pendingFireAtSpotter = true;
    this.mortarAiming = false;
  }

  triggerPackMortar(): void {
    this.pendingMortarPack = true;
    this.mortarAiming = false;
  }

  triggerPrimaryOrToggleMortar(): void {
    this.pendingMortarToggleOrDeploy = true;
  }

  bindTouchControls(opts: {
    leftZone: HTMLElement;
    aimZone: HTMLElement;
    mortarBtn: HTMLElement;
    gadgetBtn: HTMLElement;
    reloadBtn: HTMLElement;
    rollBtn: HTMLElement;
    spotterSnapBtn: HTMLElement;
  }): void {
    const stickRadius = 56;

    const onLeftStart = (e: PointerEvent) => {
      e.preventDefault();
      this.onUserGesture?.();
      this.detectedTouch = true;
      if (this.moveTouchId !== null) return;
      this.moveTouchId = e.pointerId;
      opts.leftZone.setPointerCapture(e.pointerId);
      this.moveStick.active = true;
      this.moveStick.originX = e.clientX;
      this.moveStick.originY = e.clientY;
      this.moveStick.currentX = e.clientX;
      this.moveStick.currentY = e.clientY;
      this.moveStick.dx = 0;
      this.moveStick.dy = 0;
    };
    const onLeftMove = (e: PointerEvent) => {
      if (e.pointerId !== this.moveTouchId) return;
      const vx = e.clientX - this.moveStick.originX;
      const vy = e.clientY - this.moveStick.originY;
      const len = Math.hypot(vx, vy);
      const clamped = Math.min(len, stickRadius);
      const scale = len > 1e-4 ? clamped / len : 0;
      this.moveStick.currentX = this.moveStick.originX + vx * scale;
      this.moveStick.currentY = this.moveStick.originY + vy * scale;
      this.moveStick.dx = (vx * scale) / stickRadius;
      this.moveStick.dy = (vy * scale) / stickRadius;
    };
    const onLeftEnd = (e: PointerEvent) => {
      if (e.pointerId !== this.moveTouchId) return;
      this.moveTouchId = null;
      this.moveStick.active = false;
      this.moveStick.dx = 0;
      this.moveStick.dy = 0;
    };

    const onAimStart = (e: PointerEvent) => {
      e.preventDefault();
      this.onUserGesture?.();
      this.detectedTouch = true;
      if (this.aimTouchId !== null) return;
      this.aimTouchId = e.pointerId;
      opts.aimZone.setPointerCapture(e.pointerId);
      this.aimTouchStartTime = performance.now();
      this.aimTouchMoved = false;
      this.aimStick.active = true;
      this.aimStick.originX = e.clientX;
      this.aimStick.originY = e.clientY;
      this.aimStick.currentX = e.clientX;
      this.aimStick.currentY = e.clientY;
      this.aimStick.dx = 0;
      this.aimStick.dy = 0;
    };
    const onAimMove = (e: PointerEvent) => {
      if (e.pointerId !== this.aimTouchId) return;
      const vx = e.clientX - this.aimStick.originX;
      const vy = e.clientY - this.aimStick.originY;
      const len = Math.hypot(vx, vy);
      if (len > 10) this.aimTouchMoved = true;
      const clamped = Math.min(len, stickRadius);
      const scale = len > 1e-4 ? clamped / len : 0;
      this.aimStick.currentX = this.aimStick.originX + vx * scale;
      this.aimStick.currentY = this.aimStick.originY + vy * scale;
      this.aimStick.dx = (vx * scale) / stickRadius;
      this.aimStick.dy = (vy * scale) / stickRadius;
    };
    const onAimEnd = (e: PointerEvent) => {
      if (e.pointerId !== this.aimTouchId) return;
      const elapsed = performance.now() - this.aimTouchStartTime;
      if (!this.aimTouchMoved && elapsed < 220) {
        this.tapAutoFireTimer = 0.2;
      }
      this.aimTouchId = null;
      this.aimStick.active = false;
      this.aimStick.dx = 0;
      this.aimStick.dy = 0;
    };

    const onMortarDown = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.onUserGesture?.();
      this.detectedTouch = true;
      if (this.mortarTouchId !== null) return;
      this.mortarTouchId = e.pointerId;
      this.mortarTouchStartTime = performance.now();
      this.mortarTouchMoved = false;
      opts.mortarBtn.setPointerCapture(e.pointerId);
      const rect = opts.mortarBtn.getBoundingClientRect();
      this.mortarDrag.active = true;
      this.mortarDrag.cancelled = false;
      this.mortarDrag.originX = rect.left + rect.width * 0.5;
      this.mortarDrag.originY = rect.top + rect.height * 0.5;
      this.mortarDrag.currentX = e.clientX;
      this.mortarDrag.currentY = e.clientY;
      this.mortarAiming = true;
    };
    const onMortarMove = (e: PointerEvent) => {
      if (e.pointerId !== this.mortarTouchId) return;
      this.mortarDrag.currentX = e.clientX;
      this.mortarDrag.currentY = e.clientY;
      const dist = Math.hypot(
        e.clientX - this.mortarDrag.originX,
        e.clientY - this.mortarDrag.originY
      );
      if (dist > 20) this.mortarTouchMoved = true;
      this.mortarDrag.cancelled = this.mortarTouchMoved && dist < 24;
    };
    const onMortarUp = (e: PointerEvent) => {
      if (e.pointerId !== this.mortarTouchId) return;
      this.mortarTouchId = null;
      const elapsed = performance.now() - this.mortarTouchStartTime;
      // 短按（用于部署迫击炮或直接朝前方报点/烟雾），或者拖拽到选点区域松手（用于迫击炮瞄准开炮）
      if ((!this.mortarTouchMoved && elapsed < 260) || !this.mortarDrag.cancelled) {
        this.pendingPrimarySkill = true;
      }
      this.mortarDrag.active = false;
      this.mortarAiming = false;
    };

    const onSpotterSnapDown = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      this.onUserGesture?.();
      this.pendingFireAtSpotter = true;
    };
    const onGadgetDown = (e: PointerEvent) => {
      e.preventDefault();
      this.onUserGesture?.();
      this.pendingGadgetFire = true;
    };
    const onReloadDown = (e: PointerEvent) => {
      e.preventDefault();
      this.onUserGesture?.();
      this.pendingReload = true;
    };
    const onRollDown = (e: PointerEvent) => {
      e.preventDefault();
      this.onUserGesture?.();
      this.pendingRoll = true;
    };

    opts.leftZone.addEventListener('pointerdown', onLeftStart);
    opts.leftZone.addEventListener('pointermove', onLeftMove);
    opts.leftZone.addEventListener('pointerup', onLeftEnd);
    opts.leftZone.addEventListener('pointercancel', onLeftEnd);

    opts.aimZone.addEventListener('pointerdown', onAimStart);
    opts.aimZone.addEventListener('pointermove', onAimMove);
    opts.aimZone.addEventListener('pointerup', onAimEnd);
    opts.aimZone.addEventListener('pointercancel', onAimEnd);

    opts.mortarBtn.addEventListener('pointerdown', onMortarDown);
    opts.mortarBtn.addEventListener('pointermove', onMortarMove);
    opts.mortarBtn.addEventListener('pointerup', onMortarUp);
    opts.mortarBtn.addEventListener('pointercancel', onMortarUp);

    opts.spotterSnapBtn.addEventListener('pointerdown', onSpotterSnapDown);
    opts.gadgetBtn.addEventListener('pointerdown', onGadgetDown);
    opts.reloadBtn.addEventListener('pointerdown', onReloadDown);
    opts.rollBtn.addEventListener('pointerdown', onRollDown);

    this.cleanupFns.push(() => {
      opts.leftZone.removeEventListener('pointerdown', onLeftStart);
      opts.leftZone.removeEventListener('pointermove', onLeftMove);
      opts.leftZone.removeEventListener('pointerup', onLeftEnd);
      opts.leftZone.removeEventListener('pointercancel', onLeftEnd);
      opts.aimZone.removeEventListener('pointerdown', onAimStart);
      opts.aimZone.removeEventListener('pointermove', onAimMove);
      opts.aimZone.removeEventListener('pointerup', onAimEnd);
      opts.aimZone.removeEventListener('pointercancel', onAimEnd);
      opts.mortarBtn.removeEventListener('pointerdown', onMortarDown);
      opts.mortarBtn.removeEventListener('pointermove', onMortarMove);
      opts.mortarBtn.removeEventListener('pointerup', onMortarUp);
      opts.mortarBtn.removeEventListener('pointercancel', onMortarUp);
      opts.spotterSnapBtn.removeEventListener('pointerdown', onSpotterSnapDown);
      opts.gadgetBtn.removeEventListener('pointerdown', onGadgetDown);
      opts.reloadBtn.removeEventListener('pointerdown', onReloadDown);
      opts.rollBtn.removeEventListener('pointerdown', onRollDown);
    });
  }

  private bindEvents(): void {
    const onKeyDown = (e: KeyboardEvent) => {
      const targetTag = (e.target as HTMLElement | null)?.tagName;
      if (targetTag === 'INPUT' || targetTag === 'TEXTAREA') return;
      const code = e.code;
      if (code === 'Escape') {
        if (this.mortarAiming) {
          this.mortarAiming = false;
        } else {
          this.onEscape?.();
        }
        return;
      }
      if (this.paused) return;
      this.onUserGesture?.();
      if (this.preference === 'auto') this.detectedTouch = false;
      this.keys.add(code);

      if (code === 'KeyR') this.pendingReload = true;
      if (code === 'Space') {
        e.preventDefault();
        this.pendingRoll = true;
      }
      if (code === 'KeyQ') {
        this.pendingMortarToggleOrDeploy = true;
      }
      if (code === 'KeyF') {
        this.pendingFireAtSpotter = true;
      }
      if (code === 'KeyG') {
        this.pendingMortarPack = true;
        this.mortarAiming = false;
      }
      if (code === 'KeyE') {
        this.pendingGadgetFire = true;
      }
      if (code === 'Digit1') this.pendingSwitchWeapon = 'assault_rifle';
      if (code === 'Digit2') this.pendingSwitchWeapon = 'smg';
      if (code === 'Digit3') this.pendingSwitchWeapon = 'dmr';
      if (code === 'F1') {
        this.pendingSwitchCharacter = 'vanguard';
        this.mortarAiming = false;
      }
      if (code === 'F2') {
        this.pendingSwitchCharacter = 'recon';
        this.mortarAiming = false;
      }
      if (code === 'F3') {
        this.pendingSwitchCharacter = 'support';
        this.mortarAiming = false;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    const onMouseMove = (e: MouseEvent) => {
      if (this.preference === 'auto') this.detectedTouch = false;
      this.mouseScreenX = e.clientX;
      this.mouseScreenY = e.clientY;
      this.mouseHasMoved = true;
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.target !== this.canvas || this.paused) return;
      this.onUserGesture?.();
      if (this.preference === 'auto') this.detectedTouch = false;
      this.mouseScreenX = e.clientX;
      this.mouseScreenY = e.clientY;
      this.mouseHasMoved = true;

      if (e.button === 0) {
        if (this.mortarAiming) {
          this.pendingPrimarySkill = true;
          this.mortarAiming = false;
        } else {
          this.mouseDownLeft = true;
        }
      } else if (e.button === 2) {
        this.mortarAiming = false;
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 0) {
        this.mouseDownLeft = false;
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      if (e.target === this.canvas) e.preventDefault();
    };

    const onBlur = () => {
      this.keys.clear();
      this.mouseDownLeft = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('blur', onBlur);

    this.cleanupFns.push(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('blur', onBlur);
    });
  }

  private raycastScreenToPlane(
    screenX: number,
    screenY: number,
    plane: THREE.Plane
  ): boolean {
    const vp = this.platform.getViewportSize();
    this.ndc.set((screenX / vp.width) * 2 - 1, -(screenY / vp.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return this.raycaster.ray.intersectPlane(plane, this.hitPoint) !== null;
  }

  private findNearestVisibleEnemy(
    localPlayer: PlayerState,
    world: WorldState
  ): PlayerState | null {
    let best: PlayerState | null = null;
    let bestDistSq = Infinity;
    for (const p of world.players) {
      if (!p.alive || p.team === localPlayer.team) continue;
      const dx = p.x - localPlayer.x;
      const dz = p.z - localPlayer.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > 26 * 26) continue;
      if (!hasLineOfSight(localPlayer.x, localPlayer.z, p.x, p.z, world.covers, world.smokes)) {
        continue;
      }
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = p;
      }
    }
    return best;
  }

  private findDeployedMortar(
    localPlayer: PlayerState,
    world: WorldState
  ): MortarEmplacementState | undefined {
    return world.mortarEmplacements.find((m) => m.ownerId === localPlayer.id);
  }

  private findLatestTeamSpotterMark(
    localPlayer: PlayerState,
    world: WorldState
  ): SpotterMarkState | undefined {
    for (let i = world.spotterMarks.length - 1; i >= 0; i--) {
      const m = world.spotterMarks[i]!;
      if (m.team === localPlayer.team) return m;
    }
    return undefined;
  }

  sampleIntent(localPlayer: PlayerState, world: WorldState, dt: number): PlayerInputIntent {
    if (this.paused) {
      return {
        seq: this.seq++,
        dt,
        moveX: 0,
        moveZ: 0,
        aimYaw: localPlayer.aimYaw,
        aimTargetX: this.lastTargetX,
        aimTargetZ: this.lastTargetZ,
        firing: false,
        reload: false,
        mortarFire: false,
        mortarPack: false,
        gadgetFire: false,
        roll: false,
      };
    }

    const mode = this.getActiveMode();
    let moveX = 0;
    let moveZ = 0;
    let firing = false;

    const deployedMortar =
      localPlayer.characterId === 'support' ? this.findDeployedMortar(localPlayer, world) : undefined;
    const inMortarOperateRange =
      deployedMortar !== undefined &&
      Math.hypot(localPlayer.x - deployedMortar.x, localPlayer.z - deployedMortar.z) <=
        MORTAR_CONFIG.operateRadius;

    // 处理 Q 键/按钮在 support 兵种下的智能切换：未部署直接架炮；已部署在旁则进入/退出瞄准态；远离则迁移部署
    if (this.pendingMortarToggleOrDeploy) {
      this.pendingMortarToggleOrDeploy = false;
      if (localPlayer.characterId === 'support') {
        if (!deployedMortar || !inMortarOperateRange) {
          this.pendingPrimarySkill = true;
          this.mortarAiming = false;
        } else if (this.mortarAiming) {
          this.pendingPrimarySkill = true;
          this.mortarAiming = false;
        } else {
          this.mortarAiming = true;
        }
      } else {
        this.pendingPrimarySkill = true;
      }
    }

    if (mode === 'pc') {
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ += 1;

      if (this.mouseHasMoved) {
        if (this.raycastScreenToPlane(this.mouseScreenX, this.mouseScreenY, this.aimPlane)) {
          const dx = this.hitPoint.x - localPlayer.x;
          const dz = this.hitPoint.z - localPlayer.z;
          if (dx * dx + dz * dz > 0.04) {
            this.lastAimYaw = dirToYaw(dx, dz);
          }
        }
        if (this.raycastScreenToPlane(this.mouseScreenX, this.mouseScreenY, this.groundPlane)) {
          this.lastTargetX = this.hitPoint.x;
          this.lastTargetZ = this.hitPoint.z;
        }
      }

      firing = this.mouseDownLeft && !this.mortarAiming;
    } else {
      moveX = this.moveStick.dx;
      moveZ = this.moveStick.dy;

      const aimMag = Math.hypot(this.aimStick.dx, this.aimStick.dy);
      if (this.aimStick.active && aimMag > 0.14) {
        this.lastAimYaw = dirToYaw(this.aimStick.dx, this.aimStick.dy);
        this.lastTargetX = localPlayer.x + Math.sin(this.lastAimYaw) * 11;
        this.lastTargetZ = localPlayer.z + Math.cos(this.lastAimYaw) * 11;
        if (aimMag > 0.3) {
          firing = true;
        }
      } else if (this.tapAutoFireTimer > 0) {
        this.tapAutoFireTimer = Math.max(0, this.tapAutoFireTimer - dt);
        const locked = this.findNearestVisibleEnemy(localPlayer, world);
        if (locked) {
          this.lastAimYaw = dirToYaw(locked.x - localPlayer.x, locked.z - localPlayer.z);
          this.lastTargetX = locked.x;
          this.lastTargetZ = locked.z;
        }
        firing = true;
      } else if (Math.hypot(moveX, moveZ) > 0.25 && !this.mortarDrag.active) {
        this.lastAimYaw = dirToYaw(moveX, moveZ);
        this.lastTargetX = localPlayer.x + Math.sin(this.lastAimYaw) * 10;
        this.lastTargetZ = localPlayer.z + Math.cos(this.lastAimYaw) * 10;
      }

      if (this.mortarDrag.active && deployedMortar && inMortarOperateRange) {
        const vx = this.mortarDrag.currentX - this.mortarDrag.originX;
        const vy = this.mortarDrag.currentY - this.mortarDrag.originY;
        const maxDragPx = 120;
        const nx = clamp(vx / maxDragPx, -1, 1);
        const nz = clamp(vy / maxDragPx, -1, 1);
        const len = Math.hypot(nx, nz);
        const dist =
          MORTAR_CONFIG.minRange +
          Math.min(1, len) * (MORTAR_CONFIG.maxRange - MORTAR_CONFIG.minRange);
        if (len > 0.05) {
          this.lastTargetX = deployedMortar.x + (nx / len) * dist;
          this.lastTargetZ = deployedMortar.z + (nz / len) * dist;
          this.lastAimYaw = dirToYaw(nx, nz);
        }
      }
    }

    // 迫击炮发射起点始终是已部署迫击炮阵地坐标
    this.mortarOriginX = deployedMortar ? deployedMortar.x : localPlayer.x;
    this.mortarOriginZ = deployedMortar ? deployedMortar.z : localPlayer.z;

    // 观察手报点吸附：如果处于瞄准态且光标靠近队友报点，磁吸到报点坐标；或按 F 直接锁定报点开炮
    const teamMark = this.findLatestTeamSpotterMark(localPlayer, world);
    this.snappedToSpotter = false;

    if (this.pendingFireAtSpotter) {
      this.pendingFireAtSpotter = false;
      if (teamMark && localPlayer.characterId === 'support' && deployedMortar && inMortarOperateRange) {
        this.lastTargetX = teamMark.x;
        this.lastTargetZ = teamMark.z;
        this.pendingPrimarySkill = true;
        this.snappedToSpotter = true;
      }
    } else if (this.mortarAiming && teamMark) {
      const distToMark = Math.hypot(this.lastTargetX - teamMark.x, this.lastTargetZ - teamMark.z);
      if (distToMark < 3.4) {
        this.lastTargetX = teamMark.x;
        this.lastTargetZ = teamMark.z;
        this.snappedToSpotter = true;
      }
    }

    // 计算合法射程内落点预览
    const tdx = this.lastTargetX - this.mortarOriginX;
    const tdz = this.lastTargetZ - this.mortarOriginZ;
    const tDist = Math.hypot(tdx, tdz);
    if (tDist > 1e-4) {
      const clampedDist = clamp(tDist, MORTAR_CONFIG.minRange, MORTAR_CONFIG.maxRange);
      this.mortarTargetX = this.mortarOriginX + (tdx / tDist) * clampedDist;
      this.mortarTargetZ = this.mortarOriginZ + (tdz / tDist) * clampedDist;
    } else {
      this.mortarTargetX = this.mortarOriginX + Math.sin(this.lastAimYaw) * 10;
      this.mortarTargetZ = this.mortarOriginZ + Math.cos(this.lastAimYaw) * 10;
    }

    const intent: PlayerInputIntent = {
      seq: this.seq++,
      dt,
      moveX,
      moveZ,
      aimYaw: this.lastAimYaw,
      aimTargetX: this.mortarAiming || this.pendingPrimarySkill ? this.mortarTargetX : this.lastTargetX,
      aimTargetZ: this.mortarAiming || this.pendingPrimarySkill ? this.mortarTargetZ : this.lastTargetZ,
      firing,
      reload: this.pendingReload,
      mortarFire: this.pendingPrimarySkill,
      mortarPack: this.pendingMortarPack,
      gadgetFire: this.pendingGadgetFire,
      roll: this.pendingRoll,
      switchWeapon: this.pendingSwitchWeapon,
      switchCharacter: this.pendingSwitchCharacter,
    };

    this.pendingReload = false;
    this.pendingPrimarySkill = false;
    this.pendingMortarPack = false;
    this.pendingGadgetFire = false;
    this.pendingRoll = false;
    this.pendingSwitchWeapon = undefined;
    this.pendingSwitchCharacter = undefined;

    return intent;
  }

  getUiSnapshot(): InputUiSnapshot {
    return {
      activeMode: this.getActiveMode(),
      preference: this.preference,
      mortarAiming: this.mortarAiming,
      mortarOriginX: this.mortarOriginX,
      mortarOriginZ: this.mortarOriginZ,
      mortarPreviewX: this.mortarTargetX,
      mortarPreviewZ: this.mortarTargetZ,
      snappedToSpotter: this.snappedToSpotter,
      pointerActive: this.mouseHasMoved,
      pointerX: this.mouseScreenX,
      pointerY: this.mouseScreenY,
      moveStick: { ...this.moveStick },
      aimStick: { ...this.aimStick },
      mortarDrag: { ...this.mortarDrag },
    };
  }

  dispose(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns.length = 0;
  }
}
