import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { AnimState, CharacterId, CoverBox, CoverKind, TeamId, WeaponId } from '@tactical/shared';

export interface WeaponVisualHandle {
  readonly root: THREE.Group;
  readonly muzzleAnchor: THREE.Object3D;
  triggerRecoil(intensity?: number): void;
  update(dt: number): void;
  dispose(): void;
}

export interface CharacterVisualHandle {
  readonly root: THREE.Group;
  readonly weaponMount: THREE.Object3D;
  setAnimState(state: AnimState, timeSec: number, moveSpeedRatio?: number): void;
  setTeamColor(team: TeamId): void;
  setSpawnProtected(active: boolean): void;
  setWallTuck?(ratio: number): void;
  attachWeapon(weapon: WeaponVisualHandle | null): void;
  update(dt: number): void;
  dispose(): void;
}

export interface CoverVisualHandle {
  readonly root: THREE.Group;
  updateHealthRatio(ratio: number): void;
  dispose(): void;
}

export interface MortarEmplacementVisualHandle {
  readonly root: THREE.Group;
  readonly muzzleAnchor: THREE.Object3D;
  setAimYaw(yawRad: number): void;
  setHealthRatio(ratio: number): void;
  setSetupState(settingUp: boolean): void;
  triggerFireKick(): void;
  update(dt: number): void;
  dispose(): void;
}

export type CharacterVisualFactory = (
  characterId: CharacterId,
  team: TeamId
) => CharacterVisualHandle;

export type WeaponVisualFactory = (weaponId: WeaponId) => WeaponVisualHandle;

export type CoverVisualFactory = (cover: CoverBox) => CoverVisualHandle;

export type MortarEmplacementVisualFactory = (team: TeamId) => MortarEmplacementVisualHandle;

export interface GltfCharacterAssetSpec {
  url: string;
  scale?: number;
  rotationOffsetY?: number;
  weaponBoneName?: string;
  /** 写实骨架上的局部漫画描边粗细（模型局部坐标单位，Soldier cm 骨架下约 2.2） */
  comicOutlineThickness?: number;
  clipMap: Partial<Record<AnimState, string>>;
}

export interface GltfWeaponAssetSpec {
  url: string;
  scale?: number;
  targetLengthZ?: number;
  rotationOffsetY?: number;
  muzzleNodeName?: string;
}

export interface GltfCoverAssetSpec {
  url: string;
  rotationOffsetY?: number;
  edgeOpacity?: number;
}

export interface GltfMortarAssetSpec {
  url: string;
  barrelNodeName?: string;
  targetDiameter?: number;
  barrelElevationRad?: number;
}

/**
 * 为静态写实网格附加漫画墨线轮廓（EdgesGeometry 仅勾勒 24° 以上硬折角，清晰利落）
 */
export function addComicInkEdges(
  root: THREE.Object3D,
  thresholdAngle = 24,
  opacity = 0.58,
  color = 0x090d16
): void {
  const lineMat = new THREE.LineBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
  });

  const meshes: THREE.Mesh[] = [];
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && !(mesh as THREE.SkinnedMesh).isSkinnedMesh) {
      meshes.push(mesh);
    }
  });

  for (const mesh of meshes) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const edges = new THREE.EdgesGeometry(mesh.geometry, thresholdAngle);
    const line = new THREE.LineSegments(edges, lineMat);
    line.name = '__comic_edge';
    mesh.add(line);
  }
}

/**
 * 为带骨骼蒙皮的写实角色生成跟随动作的漫画黑线外轮廓壳
 */
function attachSkinnedComicOutline(skinnedMesh: THREE.SkinnedMesh, thickness: number): void {
  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x090d16,
    side: THREE.BackSide,
  });
  outlineMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\ntransformed += normalize(objectNormal) * ${thickness.toFixed(3)};`
    );
  };
  const outline = new THREE.SkinnedMesh(skinnedMesh.geometry, outlineMat);
  outline.bind(skinnedMesh.skeleton, skinnedMesh.bindMatrix);
  outline.castShadow = false;
  outline.receiveShadow = false;
  outline.frustumCulled = false;
  skinnedMesh.parent?.add(outline);
}

/**
 * 将加载出的道具对齐脚底中心并按目标盒子精确适配缩放
 */
function fitModelToDimensions(
  model: THREE.Object3D,
  targetW: number,
  targetH: number,
  targetD: number
): void {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  if (box.isEmpty()) return;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const sx = size.x > 1e-4 ? targetW / size.x : 1;
  const sy = size.y > 1e-4 ? targetH / size.y : 1;
  const sz = size.z > 1e-4 ? targetD / size.z : 1;
  model.scale.set(model.scale.x * sx, model.scale.y * sy, model.scale.z * sz);
  model.updateMatrixWorld(true);

  const fitted = new THREE.Box3().setFromObject(model);
  fitted.getCenter(center);
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= fitted.min.y;
}

/**
 * 写实骨骼士兵 + 漫画描边 + 兵种 Tactical Backpack 包装器：
 * - 加载完成前先挂载程序化模型（零卡顿）
 * - 加载完成后自动切入真实 Soldier.glb 骨骼动画，保留阵营光环与兵种肩背挂件
 */
class GltfSwappableCharacterHandle implements CharacterVisualHandle {
  readonly root = new THREE.Group();
  readonly weaponMount = new THREE.Group();

  private activeHandle: CharacterVisualHandle | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private gltfScene: THREE.Object3D | null = null;
  private actions = new Map<AnimState, THREE.AnimationAction>();
  private runAction: THREE.AnimationAction | null = null;
  private currentAction: THREE.AnimationAction | null = null;
  private currentState: AnimState = 'idle';
  private attachedWeapon: WeaponVisualHandle | null = null;
  private shieldRing: THREE.Mesh | null = null;
  private teamRingMat: THREE.MeshBasicMaterial | null = null;
  private visorMat: THREE.MeshStandardMaterial | null = null;
  private badgeMat: THREE.MeshStandardMaterial | null = null;
  private rigBadgeGroup: THREE.Group | null = null;
  private baseSceneY = 0;
  private wallTuck = 0;
  private disposed = false;

  constructor(
    fallback: CharacterVisualHandle,
    private readonly characterId: CharacterId,
    private readonly spec: GltfCharacterAssetSpec,
    private team: TeamId,
    loadGlb: (url: string) => Promise<GLTF>
  ) {
    this.activeHandle = fallback;
    this.root.add(fallback.root);
    void this.loadAsync(loadGlb);
  }

  private async loadAsync(loadGlb: (url: string) => Promise<GLTF>): Promise<void> {
    try {
      const gltf = await loadGlb(this.spec.url);
      if (this.disposed) return;

      if (this.activeHandle) {
        this.activeHandle.attachWeapon(null);
        this.root.remove(this.activeHandle.root);
        this.activeHandle.dispose();
        this.activeHandle = null;
      }

      const model = SkeletonUtils.clone(gltf.scene);
      model.scale.setScalar(this.spec.scale ?? 1);
      model.rotation.y = this.spec.rotationOffsetY ?? 0;

      // 归一化模型脚底至 y = 0，确保身高约 1.8m
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      if (!box.isEmpty()) {
        this.baseSceneY = -box.min.y;
        model.position.y = this.baseSceneY;
      }

      const outlineThickness = this.spec.comicOutlineThickness ?? 2.3;
      const clonedSkinned: THREE.SkinnedMesh[] = [];
      model.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map((m) => m.clone());
        } else if (mesh.material) {
          mesh.material = mesh.material.clone();
        }

        if (obj.name.toLowerCase().includes('visor')) {
          const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
          if (mat && mat.isMeshStandardMaterial) {
            this.visorMat = mat;
          }
        }
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
          clonedSkinned.push(mesh as THREE.SkinnedMesh);
        }
      });

      for (const sm of clonedSkinned) {
        attachSkinnedComicOutline(sm, outlineThickness);
      }

      this.gltfScene = model;
      this.root.add(model);

      // 脚底团队战术识别圈 + 兵种战术背包（让 45° 俯视角也能一眼区分蓝/红队与兵种）
      this.buildTacticalAccessories();

      // 武器挂点处于前胸实战举枪位置并锁定朝向 +Z，保证射击弹道与枪口火光严格同轴
      this.weaponMount.position.set(0.22, 1.09, 0.16);
      this.root.add(this.weaponMount);
      if (this.attachedWeapon) {
        this.weaponMount.add(this.attachedWeapon.root);
      }

      const mixer = new THREE.AnimationMixer(model);
      this.mixer = mixer;
      for (const [state, clipName] of Object.entries(this.spec.clipMap)) {
        if (!clipName) continue;
        const clip = THREE.AnimationClip.findByName(gltf.animations, clipName);
        if (clip) {
          this.actions.set(state as AnimState, mixer.clipAction(clip));
        }
      }
      const runClip = THREE.AnimationClip.findByName(gltf.animations, 'Run');
      if (runClip) {
        this.runAction = mixer.clipAction(runClip);
      }
      this.setTeamColor(this.team);
      this.setAnimState(this.currentState, 0, 0);
    } catch {
      // 资源加载异常时保持程序化占位角色
    }
  }

  private buildTacticalAccessories(): void {
    const ringGeo = new THREE.RingGeometry(0.46, 0.62, 28);
    ringGeo.rotateX(-Math.PI / 2);
    this.teamRingMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    });
    const teamRing = new THREE.Mesh(ringGeo, this.teamRingMat);
    teamRing.position.y = 0.03;

    const gearGroup = new THREE.Group();
    this.badgeMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: 0x0e7490,
      emissiveIntensity: 0.4,
      roughness: 0.4,
    });
    const darkGearMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.55,
      metalness: 0.3,
    });

    if (this.characterId === 'support') {
      // 重装炮手战术炮弹背囊
      const pack = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.48, 0.24), darkGearMat);
      pack.position.set(0, 1.24, -0.24);
      const ammoStripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.26), this.badgeMat);
      ammoStripe.position.set(0, 1.32, -0.25);
      gearGroup.add(pack, ammoStripe);
    } else if (this.characterId === 'recon') {
      // 侦察观察手雷达天线背架
      const radio = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.34, 0.16), darkGearMat);
      radio.position.set(0, 1.26, -0.21);
      const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.58, 6), this.badgeMat);
      antenna.position.set(-0.1, 1.62, -0.22);
      gearGroup.add(radio, antenna);
    } else {
      // 突击先锋双肩战术防弹护板
      const shoulderL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.24), this.badgeMat);
      shoulderL.position.set(-0.27, 1.44, 0);
      const shoulderR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.24), this.badgeMat);
      shoulderR.position.set(0.27, 1.44, 0);
      gearGroup.add(shoulderL, shoulderR);
    }

    addComicInkEdges(gearGroup, 25, 0.65);
    this.rigBadgeGroup = gearGroup;
    this.root.add(teamRing, gearGroup);
  }

  setAnimState(state: AnimState, timeSec: number, moveSpeedRatio = 1): void {
    this.currentState = state;
    if (this.activeHandle) {
      this.activeHandle.setAnimState(state, timeSec, moveSpeedRatio);
      return;
    }

    if (!this.mixer) return;

    if (state === 'dead') {
      if (this.gltfScene) {
        this.gltfScene.rotation.x = Math.PI * 0.47;
        this.gltfScene.position.y = 0.22;
      }
      if (this.rigBadgeGroup) this.rigBadgeGroup.visible = false;
      this.weaponMount.visible = false;
      this.currentAction?.stop();
      return;
    }

    if (this.gltfScene) {
      this.gltfScene.rotation.x = 0;
      this.gltfScene.position.y = this.baseSceneY;
    }
    if (this.rigBadgeGroup) this.rigBadgeGroup.visible = true;
    this.weaponMount.visible = true;

    let nextAction =
      moveSpeedRatio > 0.22 && this.runAction
        ? this.runAction
        : this.actions.get(state) ?? this.actions.get('idle') ?? null;

    if (nextAction && nextAction !== this.currentAction) {
      this.currentAction?.fadeOut(0.12);
      nextAction.reset().fadeIn(0.12).play();
      this.currentAction = nextAction;
    }
    if (this.currentAction && this.currentAction === this.runAction) {
      this.currentAction.timeScale = Math.max(0.75, Math.min(1.45, moveSpeedRatio * 1.15));
    }

    // 轻微持枪呼吸与奔跑起伏 + 贴墙自动收枪防穿模
    const bob = moveSpeedRatio > 0.2 ? Math.sin(timeSec * 14) * 0.035 : Math.sin(timeSec * 2.5) * 0.01;
    this.weaponMount.position.y = 1.09 + bob + this.wallTuck * 0.08;
    this.weaponMount.position.z = 0.16 - this.wallTuck * 0.18;
    this.weaponMount.rotation.x = -this.wallTuck * 0.45;
  }

  setWallTuck(ratio: number): void {
    this.wallTuck = Math.max(0, Math.min(1, ratio));
  }

  setTeamColor(team: TeamId): void {
    this.team = team;
    this.activeHandle?.setTeamColor(team);

    const primaryHex = team === 'blue' ? 0x0ea5e9 : 0xf43f5e;
    const brightHex = team === 'blue' ? 0x38bdf8 : 0xfb7185;
    if (this.teamRingMat) this.teamRingMat.color.setHex(brightHex);
    if (this.visorMat) {
      this.visorMat.color.setHex(brightHex);
      this.visorMat.emissive.setHex(primaryHex);
      this.visorMat.emissiveIntensity = 0.85;
    }
    if (this.badgeMat) {
      this.badgeMat.color.setHex(primaryHex);
      this.badgeMat.emissive.setHex(primaryHex);
      this.badgeMat.emissiveIntensity = 0.35;
    }
  }

  setSpawnProtected(active: boolean): void {
    if (this.activeHandle) {
      this.activeHandle.setSpawnProtected(active);
      return;
    }
    if (active && !this.shieldRing) {
      const geo = new THREE.RingGeometry(0.68, 0.84, 24);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
      });
      this.shieldRing = new THREE.Mesh(geo, mat);
      this.shieldRing.position.y = 0.06;
      this.root.add(this.shieldRing);
    } else if (!active && this.shieldRing) {
      this.root.remove(this.shieldRing);
      this.shieldRing.geometry.dispose();
      (this.shieldRing.material as THREE.Material).dispose();
      this.shieldRing = null;
    }
  }

  attachWeapon(weapon: WeaponVisualHandle | null): void {
    if (this.attachedWeapon) {
      this.weaponMount.remove(this.attachedWeapon.root);
    }
    this.attachedWeapon = weapon;
    if (this.activeHandle) {
      this.activeHandle.attachWeapon(weapon);
    } else if (weapon) {
      this.weaponMount.add(weapon.root);
    }
  }

  update(dt: number): void {
    if (this.activeHandle) {
      this.activeHandle.update(dt);
    } else {
      this.mixer?.update(dt);
    }
    this.attachedWeapon?.update(dt);
  }

  dispose(): void {
    this.disposed = true;
    this.activeHandle?.dispose();
    this.mixer?.stopAllAction();
    if (this.gltfScene) {
      this.root.remove(this.gltfScene);
    }
    if (this.rigBadgeGroup) {
      this.root.remove(this.rigBadgeGroup);
    }
    if (this.shieldRing) {
      this.shieldRing.geometry.dispose();
      (this.shieldRing.material as THREE.Material).dispose();
    }
  }
}

class GltfSwappableCoverHandle implements CoverVisualHandle {
  readonly root = new THREE.Group();
  private activeFallback: CoverVisualHandle | null;
  private gltfMats: THREE.MeshStandardMaterial[] = [];
  private disposed = false;

  constructor(
    fallback: CoverVisualHandle,
    cover: CoverBox,
    spec: GltfCoverAssetSpec,
    loadGlb: (url: string) => Promise<GLTF>
  ) {
    this.activeFallback = fallback;
    this.root.add(fallback.root);
    addComicInkEdges(fallback.root, 24, 0.55);

    const w = cover.maxX - cover.minX;
    const d = cover.maxZ - cover.minZ;
    const h = cover.height;
    const cx = (cover.minX + cover.maxX) * 0.5;
    const cz = (cover.minZ + cover.maxZ) * 0.5;

    void loadGlb(spec.url)
      .then((gltf) => {
        if (this.disposed) return;
        const model = SkeletonUtils.clone(gltf.scene);
        model.rotation.y =
          spec.rotationOffsetY !== undefined
            ? spec.rotationOffsetY
            : d > w * 1.15
              ? Math.PI * 0.5
              : 0;
        fitModelToDimensions(model, w, h, d);
        model.position.x += cx;
        model.position.z += cz;

        model.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((m) => m.clone());
            mesh.material.forEach((m) => {
              if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
                this.gltfMats.push(m as THREE.MeshStandardMaterial);
              }
            });
          } else if (mesh.material) {
            mesh.material = mesh.material.clone();
            if ((mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              this.gltfMats.push(mesh.material as THREE.MeshStandardMaterial);
            }
          }
        });
        addComicInkEdges(model, 24, spec.edgeOpacity ?? 0.62);

        if (this.activeFallback) {
          this.root.remove(this.activeFallback.root);
          this.activeFallback.dispose();
          this.activeFallback = null;
        }
        this.root.add(model);
      })
      .catch(() => {});
  }

  updateHealthRatio(ratio: number): void {
    if (this.activeFallback) {
      this.activeFallback.updateHealthRatio(ratio);
      return;
    }
    const clamped = Math.max(0, Math.min(1, ratio));
    const dmgIntensity = clamped < 0.45 ? (1 - clamped) * 0.55 : 0;
    for (const mat of this.gltfMats) {
      mat.emissive.setHex(clamped < 0.45 ? 0x991b1b : 0x000000);
      mat.emissiveIntensity = dmgIntensity;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.activeFallback?.dispose();
    this.root.traverse((obj) => {
      const m = (obj as THREE.Mesh).material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else m?.dispose();
    });
  }
}

class GltfSwappableMortarHandle implements MortarEmplacementVisualHandle {
  readonly root = new THREE.Group();
  readonly muzzleAnchor = new THREE.Object3D();

  private activeFallback: MortarEmplacementVisualHandle | null;
  private readonly turretPivot = new THREE.Group();
  private readonly opRingMat: THREE.MeshBasicMaterial;
  private gltfMats: THREE.MeshStandardMaterial[] = [];
  private kickOffset = 0;
  private currentYaw = 0;
  private disposed = false;

  constructor(
    fallback: MortarEmplacementVisualHandle,
    team: TeamId,
    spec: GltfMortarAssetSpec,
    loadGlb: (url: string) => Promise<GLTF>
  ) {
    this.activeFallback = fallback;
    this.root.add(fallback.root);

    const teamHex = team === 'blue' ? 0x22d3ee : 0xfb7185;
    const opRingGeo = new THREE.RingGeometry(2.85, 3.0, 44);
    opRingGeo.rotateX(-Math.PI / 2);
    this.opRingMat = new THREE.MeshBasicMaterial({
      color: teamHex,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const opRing = new THREE.Mesh(opRingGeo, this.opRingMat);
    opRing.position.y = 0.025;
    opRing.visible = false;
    this.root.add(opRing);

    void loadGlb(spec.url)
      .then((gltf) => {
        if (this.disposed) return;
        const model = SkeletonUtils.clone(gltf.scene);
        fitModelToDimensions(model, spec.targetDiameter ?? 0.96, 0.98, spec.targetDiameter ?? 0.96);
        if (spec.barrelNodeName) {
          const barrel = model.getObjectByName(spec.barrelNodeName);
          if (barrel) {
            barrel.rotation.x = spec.barrelElevationRad ?? -0.58;
          }
        }
        model.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((m) => m.clone());
            mesh.material.forEach((m) => {
              if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
                this.gltfMats.push(m as THREE.MeshStandardMaterial);
              }
            });
          } else if (mesh.material) {
            mesh.material = mesh.material.clone();
            if ((mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              this.gltfMats.push(mesh.material as THREE.MeshStandardMaterial);
            }
          }
        });
        addComicInkEdges(model, 24, 0.65);

        this.turretPivot.add(model);
        this.muzzleAnchor.position.set(0, 0.96, 0.14);
        this.turretPivot.add(this.muzzleAnchor);
        this.turretPivot.rotation.y = this.currentYaw;

        if (this.activeFallback) {
          this.root.remove(this.activeFallback.root);
          this.activeFallback.dispose();
          this.activeFallback = null;
        }
        opRing.visible = true;
        this.root.add(this.turretPivot);
      })
      .catch(() => {});
  }

  setAimYaw(yawRad: number): void {
    this.currentYaw = yawRad;
    this.activeFallback?.setAimYaw(yawRad);
    this.turretPivot.rotation.y = yawRad;
  }

  setHealthRatio(ratio: number): void {
    this.activeFallback?.setHealthRatio(ratio);
    const clamped = Math.max(0, Math.min(1, ratio));
    const dmg = clamped < 0.4 ? (1 - clamped) * 0.6 : 0;
    for (const mat of this.gltfMats) {
      mat.emissive.setHex(clamped < 0.4 ? 0x991b1b : 0x000000);
      mat.emissiveIntensity = dmg;
    }
  }

  setSetupState(settingUp: boolean): void {
    this.activeFallback?.setSetupState(settingUp);
    this.opRingMat.opacity = settingUp ? 0.08 : 0.24;
  }

  triggerFireKick(): void {
    this.activeFallback?.triggerFireKick();
    this.kickOffset = 0.16;
  }

  update(dt: number): void {
    if (this.activeFallback) {
      this.activeFallback.update(dt);
      return;
    }
    if (this.kickOffset > 0.001) {
      this.kickOffset = Math.max(0, this.kickOffset - dt * 0.9);
      this.turretPivot.position.y = -this.kickOffset;
    } else {
      this.turretPivot.position.y = 0;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.activeFallback?.dispose();
    this.opRingMat.dispose();
  }
}

/**
 * 统一视觉资源注册表：
 * 逻辑层与 EntityRenderer 仅传递 characterId / weaponId / animState，
 * 绝不直接触碰具体模型路径或 THREE.BoxGeometry。
 */
export class VisualRegistry {
  private readonly characterFactories = new Map<CharacterId | 'default', CharacterVisualFactory>();
  private readonly weaponFactories = new Map<WeaponId | 'default', WeaponVisualFactory>();
  private readonly coverFactories = new Map<CoverKind | 'default', CoverVisualFactory>();
  private readonly mortarFactories = new Map<TeamId | 'default', MortarEmplacementVisualFactory>();

  private readonly gltfCharacters = new Map<CharacterId, GltfCharacterAssetSpec>();
  private readonly gltfWeapons = new Map<WeaponId, GltfWeaponAssetSpec>();
  private readonly gltfCovers = new Map<string, GltfCoverAssetSpec>();
  private readonly gltfMortars = new Map<TeamId | 'default', GltfMortarAssetSpec>();
  private readonly textures = new Map<string, string>();
  private readonly textureCache = new Map<string, THREE.Texture>();
  private readonly glbPromiseCache = new Map<string, Promise<GLTF>>();

  private readonly gltfLoader = new GLTFLoader();
  private readonly textureLoader = new THREE.TextureLoader();

  private loadGlbCached = (url: string): Promise<GLTF> => {
    let p = this.glbPromiseCache.get(url);
    if (!p) {
      p = new Promise<GLTF>((resolve, reject) => {
        this.gltfLoader.load(url, resolve, undefined, reject);
      });
      this.glbPromiseCache.set(url, p);
    }
    return p;
  };

  /**
   * 首屏批量预加载全部注册的 GLB 模型，返回加载进度供启动条显示
   */
  async preloadAssets(onProgress?: (loaded: number, total: number, label: string) => void): Promise<void> {
    const urls = new Set<string>();
    for (const c of this.gltfCharacters.values()) urls.add(c.url);
    for (const w of this.gltfWeapons.values()) urls.add(w.url);
    for (const cv of this.gltfCovers.values()) urls.add(cv.url);
    for (const m of this.gltfMortars.values()) urls.add(m.url);

    const list = Array.from(urls);
    const total = list.length;
    if (total === 0) {
      onProgress?.(1, 1, '就绪');
      return;
    }

    let loaded = 0;
    await Promise.all(
      list.map((url) =>
        this.loadGlbCached(url)
          .catch(() => null)
          .finally(() => {
            loaded += 1;
            const fileName = url.split('/').pop() ?? url;
            onProgress?.(loaded, total, fileName);
          })
      )
    );
  }

  registerCharacterFactory(id: CharacterId | 'default', factory: CharacterVisualFactory): void {
    this.characterFactories.set(id, factory);
  }

  registerWeaponFactory(id: WeaponId | 'default', factory: WeaponVisualFactory): void {
    this.weaponFactories.set(id, factory);
  }

  registerCoverFactory(kind: CoverKind | 'default', factory: CoverVisualFactory): void {
    this.coverFactories.set(kind, factory);
  }

  registerMortarFactory(team: TeamId | 'default', factory: MortarEmplacementVisualFactory): void {
    this.mortarFactories.set(team, factory);
  }

  registerGltfMortar(team: TeamId | 'default', spec: string | GltfMortarAssetSpec): void {
    this.gltfMortars.set(team, typeof spec === 'string' ? { url: spec } : spec);
  }

  registerGltfCharacter(characterId: CharacterId, spec: GltfCharacterAssetSpec): void {
    this.gltfCharacters.set(characterId, spec);
  }

  registerGltfWeapon(weaponId: WeaponId, spec: GltfWeaponAssetSpec): void {
    this.gltfWeapons.set(weaponId, spec);
  }

  /**
   * 为掩体 ID 前缀或 CoverKind 注册正式 GLB 模型（自动贴合 2D AABB + 漫画墨线）
   */
  registerGltfCover(coverKey: string, spec: GltfCoverAssetSpec): void {
    this.gltfCovers.set(coverKey, spec);
  }

  registerTextureAsset(key: string, url: string): void {
    this.textures.set(key, url);
  }

  loadTexture(key: string, repeatX = 1, repeatY = 1, isColor = true): THREE.Texture | null {
    const cacheKey = `${key}:${repeatX}:${repeatY}:${isColor}`;
    const existing = this.textureCache.get(cacheKey);
    if (existing) return existing;

    const url = this.textures.get(key);
    if (!url) return null;
    const tex = this.textureLoader.load(url);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    if (isColor) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    this.textureCache.set(cacheKey, tex);
    return tex;
  }

  createCharacterVisual(characterId: CharacterId, team: TeamId): CharacterVisualHandle {
    const factory =
      this.characterFactories.get(characterId) ?? this.characterFactories.get('default');
    if (!factory) {
      throw new Error(`No CharacterVisualFactory registered for ${characterId}`);
    }
    const baseHandle = factory(characterId, team);
    const gltfSpec = this.gltfCharacters.get(characterId);
    if (gltfSpec) {
      return new GltfSwappableCharacterHandle(baseHandle, characterId, gltfSpec, team, this.loadGlbCached);
    }
    return baseHandle;
  }

  createWeaponVisual(weaponId: WeaponId): WeaponVisualHandle {
    const factory = this.weaponFactories.get(weaponId) ?? this.weaponFactories.get('default');
    if (!factory) {
      throw new Error(`No WeaponVisualFactory registered for ${weaponId}`);
    }
    const handle = factory(weaponId);
    const gltfSpec = this.gltfWeapons.get(weaponId);
    if (gltfSpec) {
      void this.loadGlbCached(gltfSpec.url)
        .then((gltf) => {
          const holder = handle.root.children[0] ?? handle.root;
          holder.clear();

          const model = SkeletonUtils.clone(gltf.scene);
          if (gltfSpec.rotationOffsetY) {
            model.rotation.y = gltfSpec.rotationOffsetY;
          }
          model.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(model);
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);

          const targetZ = gltfSpec.targetLengthZ ?? 0.72;
          const uniformScale =
            gltfSpec.scale ?? (size.z > 1e-4 ? targetZ / size.z : 1);
          model.scale.multiplyScalar(uniformScale);
          model.updateMatrixWorld(true);

          const fitted = new THREE.Box3().setFromObject(model);
          fitted.getCenter(center);
          model.position.x -= center.x;
          model.position.y -= center.y;
          model.position.z -= fitted.min.z - 0.04;

          addComicInkEdges(model, 28, 0.55);
          holder.add(model);

          const finalBox = new THREE.Box3().setFromObject(model);
          handle.muzzleAnchor.position.set(0, 0.03, Math.max(0.42, finalBox.max.z));
          holder.add(handle.muzzleAnchor);
        })
        .catch(() => {});
    }
    return handle;
  }

  private resolveCoverSpec(cover: CoverBox): GltfCoverAssetSpec | undefined {
    // 1. 优先精确 ID 匹配（如 tank / barrier / crate）
    const exact = this.gltfCovers.get(cover.id);
    if (exact) return exact;

    // 2. 次优匹配子串规则（例如 tank_ / crate_ / barrier_ / dumpster_）
    for (const [key, spec] of this.gltfCovers.entries()) {
      if (key.endsWith('*') && cover.id.includes(key.slice(0, -1))) {
        return spec;
      }
    }

    // 3. 回退到 CoverKind 默认模型
    return this.gltfCovers.get(cover.kind);
  }

  /**
   * 为场景外围建筑/装饰加载真实 GLB 并统一叠加漫画墨线
   */
  async loadEnvironmentProp(url: string, comicEdgeOpacity = 0.55): Promise<THREE.Object3D> {
    const gltf = await this.loadGlbCached(url);
    const clone = SkeletonUtils.clone(gltf.scene);
    addComicInkEdges(clone, 24, comicEdgeOpacity);
    return clone;
  }

  createCoverVisual(cover: CoverBox): CoverVisualHandle {
    const factory = this.coverFactories.get(cover.kind) ?? this.coverFactories.get('default');
    if (!factory) {
      throw new Error(`No CoverVisualFactory registered for ${cover.kind}`);
    }
    const baseHandle = factory(cover);
    const gltfSpec = this.resolveCoverSpec(cover);

    // 外围长封边墙使用程序化分段混凝土边界墙；所有室内掩体与短墙替换成真实 GLB 掩体模型
    if (gltfSpec && !cover.id.startsWith('wall_')) {
      return new GltfSwappableCoverHandle(baseHandle, cover, gltfSpec, this.loadGlbCached);
    }
    addComicInkEdges(baseHandle.root, 24, 0.55);
    return baseHandle;
  }

  createMortarVisual(team: TeamId): MortarEmplacementVisualHandle {
    const factory = this.mortarFactories.get(team) ?? this.mortarFactories.get('default');
    if (!factory) {
      throw new Error(`No MortarEmplacementVisualFactory registered for ${team}`);
    }
    const baseHandle = factory(team);
    const spec = this.gltfMortars.get(team) ?? this.gltfMortars.get('default');
    if (spec) {
      return new GltfSwappableMortarHandle(baseHandle, team, spec, this.loadGlbCached);
    }
    return baseHandle;
  }
}
