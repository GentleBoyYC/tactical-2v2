import type { CharacterId, TeamId, WeaponId } from '@tactical/shared';
import type { AudioCueId, AudioRegistry } from './AudioRegistry.js';
import type {
  GltfCharacterAssetSpec,
  GltfCoverAssetSpec,
  GltfMortarAssetSpec,
  GltfWeaponAssetSpec,
  VisualRegistry,
} from './VisualRegistry.js';

export interface ProductionAssetManifest {
  characters?: Partial<Record<CharacterId, GltfCharacterAssetSpec>>;
  weapons?: Partial<Record<WeaponId, GltfWeaponAssetSpec>>;
  covers?: Record<string, GltfCoverAssetSpec>;
  mortars?: Partial<Record<TeamId | 'default', string | GltfMortarAssetSpec>>;
  textures?: Record<string, string>;
  audio?: Partial<Record<AudioCueId, string>>;
}

const SOLDIER_BASE_SPEC: GltfCharacterAssetSpec = {
  url: '/assets/models/characters/Soldier.glb',
  scale: 1.0,
  rotationOffsetY: Math.PI,
  comicOutlineThickness: 2.35,
  clipMap: {
    idle: 'Idle',
    aim: 'Idle',
    move: 'Run',
    fire: 'Idle',
    reload: 'Idle',
    mortar_cast: 'Idle',
    hit: 'Idle',
  },
};

/**
 * 已实装的互联网开源写实+漫画描边资源包配置：
 * - 角色：Three.js Mixamo Soldier.glb（真实单兵骨架 + 漫画动态黑边轮廓 + 阵营护目镜/背囊）
 * - 武器：Kenney Weapon Pack CC0（突击步枪 machinegun / 微冲 uziLong / 狙击枪 sniperSand）
 * - 迫击炮：Kenney Tower Defense Cannon CC0
 * - 掩体：Kenney Retro-Urban & Survival & City-Industrial CC0（混凝土路障、军需木箱、钢板护盾、工业墙、储油罐）
 * - 地表：Poly Haven CC0 1K 柏油与混凝土 PBR 贴图
 */
export const DEFAULT_PRODUCTION_MANIFEST: ProductionAssetManifest = {
  characters: {
    vanguard: SOLDIER_BASE_SPEC,
    recon: SOLDIER_BASE_SPEC,
    support: SOLDIER_BASE_SPEC,
  },
  weapons: {
    assault_rifle: {
      url: '/assets/models/weapons/machinegun.glb',
      targetLengthZ: 0.64,
      rotationOffsetY: 0,
    },
    smg: {
      url: '/assets/models/weapons/uziLong.glb',
      targetLengthZ: 0.52,
      rotationOffsetY: 0,
    },
    dmr: {
      url: '/assets/models/weapons/sniperSand.glb',
      targetLengthZ: 0.80,
      rotationOffsetY: Math.PI,
    },
  },
  mortars: {
    default: {
      url: '/assets/models/mortar/weapon-cannon.glb',
      barrelNodeName: 'barrel',
      targetDiameter: 0.98,
      barrelElevationRad: -0.62,
    },
  },
  covers: {
    // 默认按 CoverKind 匹配
    high_wall: {
      url: '/assets/models/props/retro-urban/wall-a-painted.glb',
      edgeOpacity: 0.65,
    },
    half_cover: {
      url: '/assets/models/props/retro-urban/detail-barrier-strong-type-a.glb',
      edgeOpacity: 0.68,
    },
    deployable: {
      url: '/assets/models/props/survival/metal-panel-screws.glb',
      edgeOpacity: 0.72,
    },
    // 按掩体 ID 子串赋予丰富地图道具变化（注意优先匹配具体前缀）
    'mid_crate*': {
      url: '/assets/models/props/retro-urban/detail-barrier-strong-type-a.glb',
      edgeOpacity: 0.68,
    },
    'barrier*': {
      url: '/assets/models/props/retro-urban/detail-barrier-strong-type-a.glb',
      edgeOpacity: 0.68,
    },
    'crate*': {
      url: '/assets/models/props/survival/box-large.glb',
      edgeOpacity: 0.68,
    },
    'baffle*': {
      url: '/assets/models/props/retro-urban/wall-a.glb',
      edgeOpacity: 0.62,
    },
    'tank*': {
      url: '/assets/models/props/city-industrial/detail-tank.glb',
      edgeOpacity: 0.65,
    },
    'barrel*': {
      url: '/assets/models/props/survival/barrel.glb',
      edgeOpacity: 0.65,
    },
    'dumpster*': {
      url: '/assets/models/props/retro-urban/detail-dumpster-closed.glb',
      edgeOpacity: 0.65,
    },
  },
  textures: {
    floor_asphalt_diff: '/assets/textures/asphalt_diff.jpg',
    floor_asphalt_nor: '/assets/textures/asphalt_nor.jpg',
    floor_asphalt_rough: '/assets/textures/asphalt_rough.jpg',
    floor_concrete_diff: '/assets/textures/concrete_diff.jpg',
    floor_concrete_nor: '/assets/textures/concrete_nor.jpg',
    floor_concrete_rough: '/assets/textures/concrete_rough.jpg',
  },
  audio: {
    fire_assault_rifle: '/assets/audio/fire_assault_rifle.mp3',
    fire_smg: '/assets/audio/fire_smg.mp3',
    fire_dmr: '/assets/audio/fire_dmr.mp3',
    reload_start: '/assets/audio/reload_start.mp3',
    reload_done: '/assets/audio/reload_done.mp3',
    hit_confirm: '/assets/audio/hit_confirm.mp3',
    kill_confirm: '/assets/audio/kill_confirm.mp3',
    flesh_hit: '/assets/audio/flesh_hit.mp3',
    cover_hit: '/assets/audio/cover_hit.mp3',
    mortar_deploy: '/assets/audio/mortar_deploy.mp3',
    mortar_launch: '/assets/audio/mortar_launch.mp3',
    mortar_explode: '/assets/audio/mortar_explode.mp3',
    smoke_pop: '/assets/audio/smoke_pop.mp3',
    cover_deploy: '/assets/audio/cover_deploy.mp3',
    roll_dash: '/assets/audio/roll_dash.mp3',
    footstep_0: '/assets/audio/footstep_0.mp3',
    footstep_1: '/assets/audio/footstep_1.mp3',
    ui_click: '/assets/audio/ui_click.mp3',
  },
};

export function applyProductionAssetManifest(
  manifest: ProductionAssetManifest,
  visualRegistry: VisualRegistry,
  audioRegistry: AudioRegistry
): void {
  if (manifest.characters) {
    for (const [id, spec] of Object.entries(manifest.characters)) {
      if (spec) visualRegistry.registerGltfCharacter(id as CharacterId, spec);
    }
  }
  if (manifest.weapons) {
    for (const [id, spec] of Object.entries(manifest.weapons)) {
      if (spec) visualRegistry.registerGltfWeapon(id as WeaponId, spec);
    }
  }
  if (manifest.covers) {
    for (const [key, spec] of Object.entries(manifest.covers)) {
      if (spec) visualRegistry.registerGltfCover(key, spec);
    }
  }
  if (manifest.mortars) {
    for (const [team, spec] of Object.entries(manifest.mortars)) {
      if (spec) visualRegistry.registerGltfMortar(team as TeamId | 'default', spec);
    }
  }
  if (manifest.textures) {
    for (const [key, url] of Object.entries(manifest.textures)) {
      visualRegistry.registerTextureAsset(key, url);
    }
  }
  if (manifest.audio) {
    for (const [cue, url] of Object.entries(manifest.audio)) {
      if (url) audioRegistry.registerAudioAsset(cue as AudioCueId, url);
    }
  }
}
