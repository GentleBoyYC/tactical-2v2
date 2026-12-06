import * as THREE from 'three';
import type { AnimState, CharacterId, CoverBox, TeamId, WeaponId } from '@tactical/shared';
import type {
  CharacterVisualHandle,
  CoverVisualHandle,
  MortarEmplacementVisualHandle,
  VisualRegistry,
  WeaponVisualHandle,
} from './VisualRegistry.js';

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else {
        mesh.material.dispose();
      }
    }
  });
}

class ProceduralWeaponVisual implements WeaponVisualHandle {
  readonly root = new THREE.Group();
  readonly muzzleAnchor = new THREE.Object3D();
  private readonly bodyGroup = new THREE.Group();
  private recoilOffset = 0;

  constructor(weaponId: WeaponId) {
    const darkMetal = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.4,
      metalness: 0.65,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: weaponId === 'dmr' ? 0xf59e0b : weaponId === 'smg' ? 0x38bdf8 : 0x94a3b8,
      roughness: 0.35,
      metalness: 0.5,
    });

    if (weaponId === 'smg') {
      const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.42), darkMetal);
      receiver.position.set(0, 0, 0.14);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.22, 8), accentMat);
      barrel.rotation.x = Math.PI * 0.5;
      barrel.position.set(0, 0.01, 0.42);
      const mag = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.22, 0.07), accentMat);
      mag.position.set(0, -0.14, 0.2);
      mag.rotation.x = 0.2;
      this.bodyGroup.add(receiver, barrel, mag);
      this.muzzleAnchor.position.set(0, 0.01, 0.54);
    } else if (weaponId === 'dmr') {
      const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.58), darkMetal);
      receiver.position.set(0, 0, 0.2);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.52, 8), darkMetal);
      barrel.rotation.x = Math.PI * 0.5;
      barrel.position.set(0, 0.02, 0.72);
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.26, 10), accentMat);
      scope.rotation.x = Math.PI * 0.5;
      scope.position.set(0, 0.11, 0.24);
      this.bodyGroup.add(receiver, barrel, scope);
      this.muzzleAnchor.position.set(0, 0.02, 0.99);
    } else {
      // assault_rifle
      const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.15, 0.54), darkMetal);
      receiver.position.set(0, 0, 0.18);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.34, 8), darkMetal);
      barrel.rotation.x = Math.PI * 0.5;
      barrel.position.set(0, 0.015, 0.58);
      const optic = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.14), accentMat);
      optic.position.set(0, 0.1, 0.18);
      const mag = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.19, 0.08), accentMat);
      mag.position.set(0, -0.13, 0.24);
      mag.rotation.x = 0.18;
      this.bodyGroup.add(receiver, barrel, optic, mag);
      this.muzzleAnchor.position.set(0, 0.015, 0.76);
    }

    this.bodyGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
      }
    });
    this.bodyGroup.add(this.muzzleAnchor);
    this.root.add(this.bodyGroup);
  }

  triggerRecoil(intensity = 0.1): void {
    this.recoilOffset = Math.min(0.18, this.recoilOffset + intensity);
  }

  update(dt: number): void {
    if (this.recoilOffset > 0.001) {
      this.recoilOffset = Math.max(0, this.recoilOffset - dt * 1.1);
      this.bodyGroup.position.z = -this.recoilOffset;
    } else {
      this.bodyGroup.position.z = 0;
    }
  }

  dispose(): void {
    disposeObjectTree(this.root);
  }
}

class ProceduralCharacterVisual implements CharacterVisualHandle {
  readonly root = new THREE.Group();
  readonly weaponMount = new THREE.Group();

  private readonly rig = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  private readonly leftArm = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly leftLeg = new THREE.Group();
  private readonly rightLeg = new THREE.Group();
  private readonly teamMat: THREE.MeshStandardMaterial;
  private readonly armorMat: THREE.MeshStandardMaterial;
  private readonly shieldMesh: THREE.Mesh;
  private attachedWeapon: WeaponVisualHandle | null = null;
  private currentAnim: AnimState = 'idle';

  constructor(characterId: CharacterId, team: TeamId) {
    const teamHex = team === 'blue' ? 0x22d3ee : 0xfb7185;
    this.teamMat = new THREE.MeshStandardMaterial({
      color: teamHex,
      emissive: teamHex,
      emissiveIntensity: 0.35,
      roughness: 0.3,
      metalness: 0.4,
    });

    const armorTint =
      characterId === 'support' ? 0x334155 : characterId === 'recon' ? 0x1e293b : 0x273549;
    this.armorMat = new THREE.MeshStandardMaterial({
      color: armorTint,
      roughness: 0.55,
      metalness: 0.35,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.7,
      metalness: 0.2,
    });

    // 脚底团队光环（清晰识别敌我阵营与方向）
    const baseRingGeo = new THREE.RingGeometry(0.46, 0.56, 28);
    baseRingGeo.rotateX(-Math.PI / 2);
    const baseRing = new THREE.Mesh(
      baseRingGeo,
      new THREE.MeshBasicMaterial({
        color: teamHex,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
      })
    );
    baseRing.position.y = 0.03;
    this.root.add(baseRing);

    // 出生保护护盾球壳（默认隐藏）
    this.shieldMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.75, 18, 12),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.25,
        wireframe: true,
      })
    );
    this.shieldMesh.position.y = 0.95;
    this.shieldMesh.visible = false;
    this.root.add(this.shieldMesh);

    // 腿部
    const legGeo = new THREE.CapsuleGeometry(0.11, 0.34, 4, 8);
    const lLegMesh = new THREE.Mesh(legGeo, darkMat);
    lLegMesh.position.y = -0.25;
    this.leftLeg.add(lLegMesh);
    this.leftLeg.position.set(-0.16, 0.54, 0);

    const rLegMesh = new THREE.Mesh(legGeo, darkMat);
    rLegMesh.position.y = -0.25;
    this.rightLeg.add(rLegMesh);
    this.rightLeg.position.set(0.16, 0.54, 0);

    // 躯干装甲
    const torsoW = characterId === 'support' ? 0.58 : characterId === 'recon' ? 0.46 : 0.52;
    const torsoMesh = new THREE.Mesh(
      new THREE.BoxGeometry(torsoW, 0.58, 0.32),
      this.armorMat
    );
    torsoMesh.position.y = 0.28;
    const chestStripe = new THREE.Mesh(
      new THREE.BoxGeometry(torsoW + 0.03, 0.12, 0.35),
      this.teamMat
    );
    chestStripe.position.y = 0.4;
    this.torso.add(torsoMesh, chestStripe);
    this.torso.position.set(0, 0.58, 0);

    // 兵种特色背包与迫击炮管
    const backpack = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.42, 0.22),
      darkMat
    );
    backpack.position.set(0, 0.3, -0.24);
    this.torso.add(backpack);

    const mortarTube = new THREE.Mesh(
      new THREE.CylinderGeometry(0.065, 0.075, 0.62, 10),
      this.armorMat
    );
    mortarTube.position.set(-0.14, 0.45, -0.28);
    mortarTube.rotation.x = -0.25;
    const mortarRim = new THREE.Mesh(
      new THREE.CylinderGeometry(0.078, 0.078, 0.06, 10),
      this.teamMat
    );
    mortarRim.position.set(-0.14, 0.74, -0.35);
    mortarRim.rotation.x = -0.25;
    this.torso.add(mortarTube, mortarRim);

    if (characterId === 'recon') {
      const antenna = new THREE.Mesh(
        new THREE.CylinderGeometry(0.014, 0.014, 0.55, 6),
        this.teamMat
      );
      antenna.position.set(0.13, 0.7, -0.26);
      this.torso.add(antenna);
    }

    // 头部与战术护目镜
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), this.armorMat);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.16), this.teamMat);
    visor.position.set(0, 0.02, 0.14);
    this.headGroup.add(helmet, visor);
    this.headGroup.position.set(0, 0.74, 0);
    this.torso.add(this.headGroup);

    // 手臂与右侧武器挂点
    const armGeo = new THREE.CapsuleGeometry(0.085, 0.28, 4, 8);
    const lArmMesh = new THREE.Mesh(armGeo, this.armorMat);
    lArmMesh.position.set(0, -0.15, 0.14);
    lArmMesh.rotation.x = -0.9;
    this.leftArm.add(lArmMesh);
    this.leftArm.position.set(-torsoW * 0.58, 0.48, 0.04);

    const rArmMesh = new THREE.Mesh(armGeo, this.armorMat);
    rArmMesh.position.set(0, -0.15, 0.16);
    rArmMesh.rotation.x = -1.1;
    this.rightArm.add(rArmMesh);
    this.rightArm.position.set(torsoW * 0.58, 0.48, 0.04);

    this.weaponMount.position.set(0.18, 0.4, 0.22);
    this.torso.add(this.leftArm, this.rightArm, this.weaponMount);

    this.rig.add(this.leftLeg, this.rightLeg, this.torso);
    this.rig.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    this.root.add(this.rig);
  }

  setAnimState(state: AnimState, timeSec: number, moveSpeedRatio = 1): void {
    this.currentAnim = state;

    // 复位骨骼局部姿态
    this.rig.position.set(0, 0, 0);
    this.rig.rotation.set(0, 0, 0);
    this.torso.rotation.set(0, 0, 0);
    this.torso.position.y = 0.58;
    this.leftLeg.rotation.x = 0;
    this.rightLeg.rotation.x = 0;
    this.leftArm.rotation.set(0, 0, 0);
    this.rightArm.rotation.set(0, 0, 0);
    this.armorMat.emissive.setHex(0x000000);
    this.armorMat.emissiveIntensity = 0;

    switch (state) {
      case 'dead': {
        this.rig.rotation.x = -Math.PI * 0.46;
        this.rig.position.y = 0.22;
        break;
      }
      case 'hit': {
        this.torso.rotation.x = -0.24;
        this.armorMat.emissive.setHex(0xffffff);
        this.armorMat.emissiveIntensity = 0.75;
        break;
      }
      case 'mortar_cast': {
        // 架设迫击炮半蹲姿态
        this.torso.position.y = 0.42;
        this.torso.rotation.x = 0.28;
        this.leftLeg.rotation.x = -0.7;
        this.rightLeg.rotation.x = 0.65;
        break;
      }
      case 'reload': {
        const pulse = Math.sin(timeSec * 10);
        this.torso.rotation.y = 0.25;
        this.leftArm.rotation.x = -0.45 + pulse * 0.2;
        this.weaponMount.rotation.x = 0.35;
        break;
      }
      case 'fire': {
        this.torso.rotation.x = -0.06;
        this.weaponMount.rotation.x = 0;
        break;
      }
      case 'move': {
        const swing = Math.sin(timeSec * 12) * 0.65 * Math.min(1.4, Math.max(0.4, moveSpeedRatio));
        this.leftLeg.rotation.x = swing;
        this.rightLeg.rotation.x = -swing;
        this.torso.position.y = 0.58 + Math.abs(Math.cos(timeSec * 12)) * 0.05;
        this.torso.rotation.x = 0.08;
        this.weaponMount.rotation.x = 0;
        break;
      }
      case 'aim':
      case 'idle':
      default: {
        const breath = Math.sin(timeSec * 2.4) * 0.015;
        this.torso.position.y = 0.58 + breath;
        this.weaponMount.rotation.x = 0;
        break;
      }
    }
  }

  setTeamColor(team: TeamId): void {
    const hex = team === 'blue' ? 0x22d3ee : 0xfb7185;
    this.teamMat.color.setHex(hex);
    this.teamMat.emissive.setHex(hex);
  }

  setSpawnProtected(active: boolean): void {
    this.shieldMesh.visible = active;
  }

  attachWeapon(weapon: WeaponVisualHandle | null): void {
    if (this.attachedWeapon) {
      this.weaponMount.remove(this.attachedWeapon.root);
    }
    this.attachedWeapon = weapon;
    if (weapon) {
      this.weaponMount.add(weapon.root);
    }
  }

  update(dt: number): void {
    if (this.shieldMesh.visible) {
      this.shieldMesh.rotation.y += dt * 1.8;
    }
    this.attachedWeapon?.update(dt);
    void this.currentAnim;
  }

  dispose(): void {
    disposeObjectTree(this.root);
  }
}

class ProceduralCoverVisual implements CoverVisualHandle {
  readonly root = new THREE.Group();
  private readonly mainMesh: THREE.Mesh;
  private readonly accentMesh: THREE.Mesh;
  private readonly mainMat: THREE.MeshStandardMaterial;

  constructor(cover: CoverBox) {
    const w = cover.maxX - cover.minX;
    const d = cover.maxZ - cover.minZ;
    const h = cover.height;
    const cx = (cover.minX + cover.maxX) * 0.5;
    const cz = (cover.minZ + cover.maxZ) * 0.5;

    const isHigh = cover.kind === 'high_wall';
    const isDeployable = cover.kind === 'deployable';

    this.mainMat = new THREE.MeshStandardMaterial({
      color: isHigh ? 0x1e293b : isDeployable ? 0x0f766e : 0x334155,
      roughness: isHigh ? 0.65 : 0.45,
      metalness: isHigh ? 0.25 : 0.45,
    });

    this.mainMesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), this.mainMat);
    this.mainMesh.position.set(cx, h * 0.5, cz);
    this.mainMesh.castShadow = true;
    this.mainMesh.receiveShadow = true;

    const accentMat = new THREE.MeshStandardMaterial({
      color: isHigh ? 0x475569 : isDeployable ? 0x2dd4bf : 0xf59e0b,
      emissive: isDeployable ? 0x14b8a6 : isHigh ? 0x0f172a : 0x78350f,
      emissiveIntensity: isDeployable ? 0.45 : 0.25,
      roughness: 0.4,
    });
    this.accentMesh = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(0.1, w - 0.08), 0.12, Math.max(0.1, d - 0.08)),
      accentMat
    );
    this.accentMesh.position.set(cx, h - 0.04, cz);
    this.accentMesh.castShadow = true;

    this.root.add(this.mainMesh, this.accentMesh);
  }

  updateHealthRatio(ratio: number): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    this.mainMat.emissive.setHex(clamped < 0.45 ? 0x991b1b : 0x000000);
    this.mainMat.emissiveIntensity = clamped < 0.45 ? (1 - clamped) * 0.55 : 0;
  }

  dispose(): void {
    disposeObjectTree(this.root);
  }
}

class ProceduralMortarEmplacementVisual implements MortarEmplacementVisualHandle {
  readonly root = new THREE.Group();
  readonly muzzleAnchor = new THREE.Object3D();

  private readonly turretGroup = new THREE.Group();
  private readonly tubeGroup = new THREE.Group();
  private readonly baseMat: THREE.MeshStandardMaterial;
  private readonly accentMat: THREE.MeshStandardMaterial;
  private readonly operateRingMat: THREE.MeshBasicMaterial;
  private kickOffset = 0;

  constructor(team: TeamId) {
    const teamHex = team === 'blue' ? 0x22d3ee : 0xfb7185;
    this.baseMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.45,
      metalness: 0.55,
    });
    this.accentMat = new THREE.MeshStandardMaterial({
      color: teamHex,
      emissive: teamHex,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    });

    // 圆形底盘 + 三脚架支撑
    const basePlate = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.52, 0.1, 14),
      this.baseMat
    );
    basePlate.position.y = 0.05;

    const legGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.62, 6);
    const legL = new THREE.Mesh(legGeo, this.baseMat);
    legL.position.set(-0.22, 0.28, 0.14);
    legL.rotation.set(0.35, 0, -0.38);
    const legR = new THREE.Mesh(legGeo, this.baseMat);
    legR.position.set(0.22, 0.28, 0.14);
    legR.rotation.set(0.35, 0, 0.38);

    // 可旋转炮管组件（沿 Z 方向仰起 62°）
    const tube = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.13, 0.96, 12),
      this.baseMat
    );
    tube.position.set(0, 0.48, 0);
    const muzzleRim = new THREE.Mesh(
      new THREE.CylinderGeometry(0.135, 0.135, 0.09, 12),
      this.accentMat
    );
    muzzleRim.position.set(0, 0.94, 0);

    this.muzzleAnchor.position.set(0, 0.99, 0);
    this.tubeGroup.add(tube, muzzleRim, this.muzzleAnchor);
    this.tubeGroup.position.set(0, 0.14, -0.08);
    this.tubeGroup.rotation.x = 0.48;

    this.turretGroup.add(legL, legR, this.tubeGroup);

    // 操炮有效半径虚线光圈（提示炮手站在此圈内可直接操炮）
    const opRingGeo = new THREE.RingGeometry(2.85, 3.0, 44);
    opRingGeo.rotateX(-Math.PI / 2);
    this.operateRingMat = new THREE.MeshBasicMaterial({
      color: teamHex,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const opRing = new THREE.Mesh(opRingGeo, this.operateRingMat);
    opRing.position.y = 0.025;

    this.root.add(basePlate, this.turretGroup, opRing);
    this.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj !== opRing) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
  }

  setAimYaw(yawRad: number): void {
    this.turretGroup.rotation.y = yawRad;
  }

  setHealthRatio(ratio: number): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    this.baseMat.emissive.setHex(clamped < 0.4 ? 0x991b1b : 0x000000);
    this.baseMat.emissiveIntensity = clamped < 0.4 ? (1 - clamped) * 0.6 : 0;
  }

  setSetupState(settingUp: boolean): void {
    this.operateRingMat.opacity = settingUp ? 0.08 : 0.22;
    this.accentMat.emissiveIntensity = settingUp ? 0.15 : 0.5;
  }

  triggerFireKick(): void {
    this.kickOffset = 0.18;
  }

  update(dt: number): void {
    if (this.kickOffset > 0.001) {
      this.kickOffset = Math.max(0, this.kickOffset - dt * 0.9);
      this.tubeGroup.position.y = 0.14 - this.kickOffset;
    } else {
      this.tubeGroup.position.y = 0.14;
    }
  }

  dispose(): void {
    disposeObjectTree(this.root);
  }
}

/**
 * 向 VisualRegistry 注册默认程序化几何体占位实现
 */
export function registerProceduralVisualDefaults(registry: VisualRegistry): void {
  registry.registerCharacterFactory(
    'default',
    (characterId, team) => new ProceduralCharacterVisual(characterId, team)
  );
  registry.registerWeaponFactory('default', (weaponId) => new ProceduralWeaponVisual(weaponId));
  registry.registerCoverFactory('default', (cover) => new ProceduralCoverVisual(cover));
  registry.registerMortarFactory('default', (team) => new ProceduralMortarEmplacementVisual(team));
}
