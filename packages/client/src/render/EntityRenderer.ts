import * as THREE from 'three';
import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  PLAYER_MOVE_SPEED,
  PLAYER_RADIUS,
  createRaycastHit,
  raycastCovers,
  resolveCircleArena,
  type CharacterId,
  type CoverBox,
  type PlayerState,
  type TeamId,
  type WeaponId,
} from '@tactical/shared';
import type {
  CharacterVisualHandle,
  VisualRegistry,
  WeaponVisualHandle,
} from '../assets/VisualRegistry.js';
import type { PlayerMetaInfo } from '../net/GameSession.js';

interface EntityVisualRecord {
  id: string;
  team: TeamId;
  characterId: CharacterId;
  weaponId: WeaponId;
  charHandle: CharacterVisualHandle;
  weaponHandle: WeaponVisualHandle;
  renderX: number;
  renderZ: number;
  renderYaw: number;
  hudTagEl: HTMLDivElement;
  hpFillEl: HTMLDivElement;
  nameEl: HTMLDivElement;
}

/**
 * 实体视觉管理层：
 * 严禁触碰任何具体 THREE.BoxGeometry，完全依据实体 characterId / weaponId / animState
 * 通过 VisualRegistry 工厂接口实例化并驱动动画状态机。
 */
const _clampRenderPos = { x: 0, z: 0 };
const _wallPokeHit = createRaycastHit();

export class EntityRenderer {
  private readonly records = new Map<string, EntityVisualRecord>();
  private readonly projVec = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly visualRegistry: VisualRegistry,
    private readonly overlayLayer: HTMLElement
  ) {}

  syncPlayers(
    players: readonly PlayerState[],
    simTime: number,
    dt: number,
    camera: THREE.PerspectiveCamera,
    viewportWidth: number,
    viewportHeight: number,
    getMeta?: (playerId: string) => PlayerMetaInfo | undefined,
    covers: readonly CoverBox[] = []
  ): void {
    const activeIds = new Set<string>();

    for (const p of players) {
      activeIds.add(p.id);
      let rec = this.records.get(p.id);

      if (!rec || rec.characterId !== p.characterId || rec.team !== p.team) {
        if (rec) {
          this.removeRecord(p.id, rec);
        }
        const charHandle = this.visualRegistry.createCharacterVisual(p.characterId, p.team);
        const weaponHandle = this.visualRegistry.createWeaponVisual(p.weaponId);
        charHandle.attachWeapon(weaponHandle);
        charHandle.root.position.set(p.x, 0, p.z);
        charHandle.root.rotation.y = p.aimYaw;
        this.scene.add(charHandle.root);

        const tag = document.createElement('div');
        tag.className = `entity-tag entity-tag--${p.team}`;
        tag.innerHTML = `<div class="entity-name"></div><div class="entity-hp-bg"><div class="entity-hp-fill"></div></div>`;
        this.overlayLayer.appendChild(tag);

        const nameEl = tag.querySelector('.entity-name') as HTMLDivElement;
        const hpFillEl = tag.querySelector('.entity-hp-fill') as HTMLDivElement;
        nameEl.textContent = p.name;

        rec = {
          id: p.id,
          team: p.team,
          characterId: p.characterId,
          weaponId: p.weaponId,
          charHandle,
          weaponHandle,
          renderX: p.x,
          renderZ: p.z,
          renderYaw: p.aimYaw,
          hudTagEl: tag,
          hpFillEl,
          nameEl,
        };
        this.records.set(p.id, rec);
      }

      if (rec.weaponId !== p.weaponId) {
        rec.charHandle.attachWeapon(null);
        rec.weaponHandle.dispose();
        rec.weaponHandle = this.visualRegistry.createWeaponVisual(p.weaponId);
        rec.charHandle.attachWeapon(rec.weaponHandle);
        rec.weaponId = p.weaponId;
      }

      // 平滑插值位置与朝向
      const lerpAlpha = 1 - Math.exp(-dt * 22);
      const jumpDistSq = (p.x - rec.renderX) ** 2 + (p.z - rec.renderZ) ** 2;
      if (jumpDistSq > 16) {
        // 出生复活瞬移直接对齐
        rec.renderX = p.x;
        rec.renderZ = p.z;
      } else {
        rec.renderX += (p.x - rec.renderX) * lerpAlpha;
        rec.renderZ += (p.z - rec.renderZ) * lerpAlpha;
      }
      if (p.alive && covers.length > 0) {
        resolveCircleArena(
          rec.renderX,
          rec.renderZ,
          PLAYER_RADIUS,
          covers,
          ARENA_HALF_WIDTH,
          ARENA_HALF_DEPTH,
          _clampRenderPos
        );
        rec.renderX = _clampRenderPos.x;
        rec.renderZ = _clampRenderPos.z;
      }

      let angleDiff = Number.isFinite(p.aimYaw) ? p.aimYaw - rec.renderYaw : 0;
      angleDiff = ((angleDiff + Math.PI) % (Math.PI * 2));
      if (angleDiff < 0) angleDiff += Math.PI * 2;
      angleDiff -= Math.PI;
      rec.renderYaw += angleDiff * lerpAlpha;

      rec.charHandle.root.position.set(rec.renderX, 0, rec.renderZ);
      rec.charHandle.root.rotation.y = rec.renderYaw;
      rec.charHandle.setSpawnProtected(p.alive && p.spawnProtectTimer > 0);

      if (p.alive && covers.length > 0) {
        const hit = raycastCovers(
          rec.renderX,
          rec.renderZ,
          Math.sin(rec.renderYaw),
          Math.cos(rec.renderYaw),
          0.95,
          covers,
          'bullets',
          _wallPokeHit
        );
        const tuck = hit ? Math.max(0, Math.min(1, (0.95 - _wallPokeHit.dist) / 0.42)) : 0;
        rec.charHandle.setWallTuck?.(tuck);
      } else {
        rec.charHandle.setWallTuck?.(0);
      }

      const speedRatio = Math.hypot(p.vx, p.vz) / PLAYER_MOVE_SPEED;
      rec.charHandle.setAnimState(p.animState, simTime, speedRatio);
      rec.charHandle.update(dt);

      // 更新头顶血条
      if (!p.alive) {
        rec.hudTagEl.style.display = 'none';
      } else {
        this.projVec.set(rec.renderX, 1.95, rec.renderZ).project(camera);
        if (this.projVec.z > 1) {
          rec.hudTagEl.style.display = 'none';
        } else {
          rec.hudTagEl.style.display = 'block';
          const sx = (this.projVec.x * 0.5 + 0.5) * viewportWidth;
          const sy = (-this.projVec.y * 0.5 + 0.5) * viewportHeight;
          rec.hudTagEl.style.transform = `translate(-50%, -100%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
          const pct = Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100));
          rec.hpFillEl.style.width = `${pct}%`;
          const meta = getMeta?.(p.id);
          let suffix = '';
          if (meta && !p.isBot && !meta.connected && meta.botControlled) {
            suffix = ' [AI托管]';
          } else if (meta?.spottedByBeacon) {
            suffix = ' [已侦测]';
          }
          rec.nameEl.textContent = `${p.name}${suffix}`;
        }
      }
    }

    for (const [id, rec] of this.records.entries()) {
      if (!activeIds.has(id)) {
        this.removeRecord(id, rec);
      }
    }
  }

  triggerWeaponRecoil(playerId: string): void {
    const rec = this.records.get(playerId);
    rec?.weaponHandle.triggerRecoil(0.11);
  }

  getMuzzleWorldPos(playerId: string, out: THREE.Vector3): boolean {
    const rec = this.records.get(playerId);
    if (!rec) return false;
    rec.weaponHandle.muzzleAnchor.getWorldPosition(out);
    return true;
  }

  private removeRecord(id: string, rec: EntityVisualRecord): void {
    this.scene.remove(rec.charHandle.root);
    rec.charHandle.attachWeapon(null);
    rec.weaponHandle.dispose();
    rec.charHandle.dispose();
    rec.hudTagEl.remove();
    this.records.delete(id);
  }

  dispose(): void {
    for (const [id, rec] of this.records.entries()) {
      this.removeRecord(id, rec);
    }
  }
}
