import './ui/styles.css';
import * as THREE from 'three';
import {
  WEAPON_SPECS,
  type CharacterId,
  type MapId,
  type PlayerState,
  type TeamId,
  type WeaponId,
  type WorldSimEvent,
  type WorldState,
} from '@tactical/shared';
import { applyProductionAssetManifest, DEFAULT_PRODUCTION_MANIFEST } from './assets/AssetManifest.js';
import { AudioRegistry } from './assets/AudioRegistry.js';
import { registerProceduralAudioDefaults } from './assets/ProceduralAudio.js';
import { registerProceduralVisualDefaults } from './assets/ProceduralVisuals.js';
import { VisualRegistry } from './assets/VisualRegistry.js';
import type { GameSession } from './net/GameSession.js';
import { LocalLoopbackSession } from './net/LocalLoopbackSession.js';
import { NetworkSession, resolveDefaultWsUrl, type OnlineConnectConfig } from './net/NetworkSession.js';
import {
  loadGameSettings,
  saveGameSettings,
  type GameSettings,
} from './platform/GameSettings.js';
import { InputManager } from './platform/InputManager.js';
import { WebPlatformAdapter } from './platform/WebPlatformAdapter.js';
import { EntityRenderer } from './render/EntityRenderer.js';
import { TacticalScene } from './render/TacticalScene.js';
import { VfxManager } from './render/VfxManager.js';
import { HudOverlay } from './ui/HudOverlay.js';
import { MenuAndSettingsOverlay } from './ui/MenuAndSettingsOverlay.js';

function bootstrap(): void {
  const appEl = document.getElementById('app') as HTMLDivElement;
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const overlayEl = document.getElementById('entity-overlay') as HTMLDivElement;
  const hudRootEl = document.getElementById('hud-root') as HTMLDivElement;

  const platform = new WebPlatformAdapter();
  let settings = loadGameSettings(platform);

  const visualRegistry = new VisualRegistry();
  registerProceduralVisualDefaults(visualRegistry);

  const audioRegistry = new AudioRegistry(platform);
  registerProceduralAudioDefaults(audioRegistry);
  applyProductionAssetManifest(DEFAULT_PRODUCTION_MANIFEST, visualRegistry, audioRegistry);

  const tacticalScene = new TacticalScene(platform, canvas, visualRegistry);
  const entityRenderer = new EntityRenderer(tacticalScene.scene, visualRegistry, overlayEl);
  const vfxManager = new VfxManager(tacticalScene.scene);

  let menuOverlay!: MenuAndSettingsOverlay;

  const inputManager = new InputManager(
    platform,
    canvas,
    tacticalScene.camera,
    () => audioRegistry.unlock(),
    () => menuOverlay?.toggleEscape()
  );

  // 支持 URL 查询参数直接启动联机房间 (?mode=online&room=alpha-1&name=Blue1&char=support)
  const params = new URLSearchParams(window.location.search);
  const directOnline = params.get('mode') === 'online';

  let session: GameSession;
  if (directOnline) {
    session = new NetworkSession(platform, {
      wsUrl: params.get('ws') || resolveDefaultWsUrl(),
      roomId: params.get('room') || 'alpha-1',
      playerName: params.get('name') || settings.playerName,
      characterId: (params.get('char') as CharacterId) || settings.characterId,
      weaponId: (params.get('weapon') as WeaponId) || settings.weaponId,
    });
  } else {
    session = new LocalLoopbackSession({
      playerName: settings.playerName,
      characterId: settings.characterId,
      weaponId: settings.weaponId,
      mapId: settings.mapId,
    });
  }

  const switchSession = (next: GameSession) => {
    session.dispose();
    session = next;
  };

  let spectatorOffset = 0;

  const hud = new HudOverlay(hudRootEl, overlayEl, inputManager, audioRegistry, {
    onRestart: () => session.reset(),
    onConnectOnline: (cfg: OnlineConnectConfig) => {
      const local = session.getLocalPlayer();
      spectatorOffset = 0;
      switchSession(
        new NetworkSession(platform, {
          ...cfg,
          characterId: local.characterId,
          weaponId: local.weaponId,
        })
      );
    },
    onDisconnectToLocal: () => {
      spectatorOffset = 0;
      switchSession(
        new LocalLoopbackSession({
          playerName: settings.playerName,
          characterId: settings.characterId,
          weaponId: settings.weaponId,
          mapId: settings.mapId,
        })
      );
    },
    onAddBot: (team?: TeamId) => {
      session.addBot?.(team);
    },
    onFillBots: () => {
      session.fillBots?.();
    },
    onSwitchMap: (mapId: MapId) => {
      session.switchMap?.(mapId);
    },
    onCycleSpectator: () => {
      spectatorOffset += 1;
    },
    onOpenSettings: () => {
      menuOverlay.openSettings(true);
    },
    onToggleFullscreen: () => {
      void toggleFullscreen();
    },
    onReturnMenu: () => {
      spectatorOffset = 0;
      switchSession(
        new LocalLoopbackSession({
          playerName: settings.playerName,
          characterId: settings.characterId,
          weaponId: settings.weaponId,
          mapId: settings.mapId,
        })
      );
      setMatchHudVisible(false);
      menuOverlay.setMenuVisible(true);
    },
    onMuteChanged: (muted) => {
      settings = { ...settings, muted };
      saveGameSettings(platform, settings);
      menuOverlay.updateExternalSettings({ muted });
    },
    onHudModeChanged: (hudMode) => {
      settings = { ...settings, hudMode };
      saveGameSettings(platform, settings);
      menuOverlay.updateExternalSettings({ hudMode });
    },
  });

  const syncFullscreenButtons = () => {
    const supported = platform.supportsFullscreen?.() ?? false;
    const active = platform.isFullscreen?.() ?? false;
    hud.syncFullscreenVisual(supported, active);
    menuOverlay?.syncFullscreenVisual(supported, active);
  };

  const toggleFullscreen = async () => {
    const active = platform.isFullscreen?.() ?? false;
    await platform.setFullscreen?.(!active);
    syncFullscreenButtons();
  };

  const applyAllSettings = (next: GameSettings) => {
    settings = { ...next };
    saveGameSettings(platform, settings);
    audioRegistry.setMasterVolume(settings.masterVolume);
    audioRegistry.setMuted(settings.muted);
    inputManager.setModePreference(settings.hudMode);
    tacticalScene.applyGraphicsSettings({
      shadowsEnabled: settings.shadowsEnabled,
      screenShakeEnabled: settings.screenShakeEnabled,
      renderScale: settings.renderScale,
    });
    vfxManager.setBloodMistEnabled(settings.bloodMistEnabled);
    hud.applyDisplaySettings({
      showMinimap: settings.showMinimap,
      showDamageNumbers: settings.showDamageNumbers,
      crosshairStyle: settings.crosshairStyle,
    });
    document.body.classList.toggle('colorblind', settings.colorblindMode);
    hud.syncMuteVisual();
  };

  const setMatchHudVisible = (visible: boolean) => {
    hudRootEl.style.display = visible ? '' : 'none';
    overlayEl.style.display = visible ? '' : 'none';
  };

  menuOverlay = new MenuAndSettingsOverlay(appEl, settings, {
    onPlayLocal: (chosen) => {
      applyAllSettings(chosen);
      spectatorOffset = 0;
      switchSession(
        new LocalLoopbackSession({
          playerName: chosen.playerName,
          characterId: chosen.characterId,
          weaponId: chosen.weaponId,
          mapId: chosen.mapId,
        })
      );
      setMatchHudVisible(true);
      menuOverlay.setInActiveMatch(true);
    },
    onPlayOnline: (cfg, chosen) => {
      applyAllSettings(chosen);
      spectatorOffset = 0;
      switchSession(new NetworkSession(platform, cfg));
      setMatchHudVisible(true);
      menuOverlay.setInActiveMatch(true);
    },
    onReturnToMenu: () => {
      spectatorOffset = 0;
      switchSession(
        new LocalLoopbackSession({
          playerName: settings.playerName,
          characterId: settings.characterId,
          weaponId: settings.weaponId,
          mapId: settings.mapId,
        })
      );
      setMatchHudVisible(false);
    },
    onSettingsChanged: (next) => {
      applyAllSettings(next);
      if (menuOverlay.isMenuVisible() && session instanceof LocalLoopbackSession) {
        tacticalScene.syncMapTheme(next.mapId);
        if (session.world.mapId !== next.mapId) {
          session.switchMap(next.mapId);
        }
      }
    },
    onModalStateChange: (anyOpen) => {
      inputManager.setPaused(anyOpen);
    },
    onToggleFullscreen: () => {
      void toggleFullscreen();
    },
    onUiClick: () => {
      audioRegistry.play('ui_click', 0.38);
    },
  });

  applyAllSettings(settings);
  syncFullscreenButtons();
  platform.onFullscreenChange?.(() => syncFullscreenButtons());

  // 首屏并发预加载 3D GLB 模型与真实 CC0 音效流并驱动进度条
  const totalAudioFiles = audioRegistry.getRegisteredAssetCount();
  let glbDone = 0;
  let glbTotal = 1;
  let audioDone = 0;
  let lastLabel = '初始化资源';
  const emitPreload = () => {
    menuOverlay.setPreloadProgress(glbDone + audioDone, glbTotal + totalAudioFiles, lastLabel);
  };
  void visualRegistry.preloadAssets((loaded, total, label) => {
    glbDone = loaded;
    glbTotal = total;
    lastLabel = label;
    emitPreload();
  });
  void audioRegistry.preloadAssets((cue) => {
    audioDone += 1;
    lastLabel = `${cue}.mp3`;
    emitPreload();
  });
  void menuOverlay.refreshLobbyRooms();
  if (directOnline) {
    menuOverlay.setMenuVisible(false);
    menuOverlay.setInActiveMatch(true);
    setMatchHudVisible(true);
  } else {
    menuOverlay.setMenuVisible(true);
    setMatchHudVisible(false);
  }

  const resolveSpectateTarget = (world: WorldState, local: PlayerState): PlayerState | null => {
    if (!local.eliminated) return null;
    const teammates = world.players.filter(
      (p) => p.team === local.team && p.alive && p.id !== local.id
    );
    if (teammates.length > 0) {
      return teammates[spectatorOffset % teammates.length]!;
    }
    const others = world.players.filter((p) => p.alive && p.id !== local.id);
    if (others.length > 0) {
      return others[spectatorOffset % others.length]!;
    }
    return null;
  };

  const muzzleTmp = new THREE.Vector3();

  const resolvePlayerDisplay = (playerId: string): { name: string; team: TeamId | null } => {
    const inWorld = session.world.players.find((p) => p.id === playerId);
    if (inWorld) return { name: inWorld.name, team: inWorld.team };
    const inRoster = session.getRoster().find((r) => r.id === playerId);
    if (inRoster) return { name: inRoster.name, team: inRoster.team };
    return { name: playerId, team: null };
  };

  const handleEvents = (events: readonly WorldSimEvent[]) => {
    const localId = session.getLocalPlayer().id;
    const localTeam = session.getLocalPlayer().team;
    const inMatchUi = !menuOverlay.isMenuVisible();

    for (const ev of events) {
      switch (ev.type) {
        case 'bullet_fired': {
          entityRenderer.triggerWeaponRecoil(ev.playerId);
          let sx = ev.startX;
          let sy = 1.05;
          let sz = ev.startZ;
          if (entityRenderer.getMuzzleWorldPos(ev.playerId, muzzleTmp)) {
            sx = muzzleTmp.x;
            sy = muzzleTmp.y;
            sz = muzzleTmp.z;
          }
          const shooter = session.world.players.find((p) => p.id === ev.playerId);
          const delaySec = ev.subTickDelaySec ?? 0;
          vfxManager.spawnBulletTracer(
            sx,
            sy,
            sz,
            ev.endX,
            ev.endZ,
            ev.tracerSpeed,
            ev.team === 'blue',
            delaySec
          );
          if (inMatchUi) {
            vfxManager.spawnShellCasing(sx, sy - 0.04, sz, shooter?.aimYaw ?? 0, delaySec);
          }
          if (ev.hitCoverId) {
            vfxManager.spawnImpactSpark(ev.endX, ev.endZ, false, delaySec);
            if (inMatchUi) {
              audioRegistry.playAt('cover_hit', ev.endX, ev.endZ, 0.5, delaySec, 0.14);
            }
          } else if (
            ev.hitEntityId &&
            ev.playerId === localId &&
            session instanceof NetworkSession
          ) {
            vfxManager.spawnImpactSpark(ev.endX, ev.endZ, true, delaySec);
          }
          if (inMatchUi) {
            if (ev.playerId === localId) {
              audioRegistry.play(`fire_${ev.weaponId}`, 0.58, delaySec, 0.08);
              hud.triggerCrosshairBloom(ev.weaponId === 'dmr' ? 0.34 : 0.16);
            } else {
              audioRegistry.playAt(`fire_${ev.weaponId}`, ev.startX, ev.startZ, 0.54, delaySec, 0.1);
            }
          }
          break;
        }
        case 'player_hit': {
          vfxManager.spawnBloodMist(
            ev.x,
            ev.z,
            ev.dirX ?? 0,
            ev.dirZ ?? 1,
            ev.damage,
            false
          );
          if (inMatchUi) {
            audioRegistry.playAt('flesh_hit', ev.x, ev.z, 0.56, 0, 0.12);
          }
          if (ev.attackerId === localId) {
            if (inMatchUi) audioRegistry.play('hit_confirm', 0.62, 0, 0.06);
            hud.triggerHitmarker(false);
            hud.spawnDamageNumber(ev.x, ev.z, Math.round(ev.damage), false);
          }
          if (ev.targetId === localId) {
            if (inMatchUi) audioRegistry.play('damage_taken', 0.65);
            tacticalScene.addShake(0.14);
            const lp = session.getLocalPlayer();
            hud.triggerDamageFlash(ev.sourceX, ev.sourceZ, lp.x, lp.z);
            hud.spawnDamageNumber(ev.x, ev.z, Math.round(ev.damage), true);
          }
          break;
        }
        case 'player_killed': {
          vfxManager.spawnBloodMist(ev.x, ev.z, 0, 1, 90, true);
          if (ev.attackerId === localId) {
            if (inMatchUi) audioRegistry.play('kill_confirm', 0.72);
            hud.triggerHitmarker(true);
          } else if (inMatchUi) {
            audioRegistry.playAt('kill_confirm', ev.x, ev.z, 0.42);
          }
          const attacker = resolvePlayerDisplay(ev.attackerId);
          const victim = resolvePlayerDisplay(ev.targetId);
          const weaponTag =
            ev.source === 'mortar'
              ? '[迫击炮]'
              : ev.weaponId
                ? `[${WEAPON_SPECS[ev.weaponId].displayName.split(' ')[0]}]`
                : '';
          if (ev.attackerId === ev.targetId) {
            hud.pushFeedEvent(`${victim.name} 误伤阵亡 ${weaponTag}`.trim(), 'amber', 'skull');
          } else {
            const tone: 'blue' | 'red' | 'amber' =
              attacker.team === 'blue' ? 'blue' : attacker.team === 'red' ? 'red' : 'amber';
            hud.pushFeedEvent(
              `${attacker.name} ${weaponTag} 击倒 ${victim.name}`,
              tone,
              ev.source === 'mortar' ? 'mortar' : 'skull'
            );
          }
          break;
        }
        case 'reload_started': {
          if (!inMatchUi) break;
          const p = session.world.players.find((pl) => pl.id === ev.playerId);
          if (ev.playerId === localId) audioRegistry.play('reload_start', 0.5);
          else if (p) audioRegistry.playAt('reload_start', p.x, p.z, 0.35);
          break;
        }
        case 'reload_finished': {
          if (!inMatchUi) break;
          const p = session.world.players.find((pl) => pl.id === ev.playerId);
          if (ev.playerId === localId) audioRegistry.play('reload_done', 0.55);
          else if (p) audioRegistry.playAt('reload_done', p.x, p.z, 0.38);
          break;
        }
        case 'mortar_deployed': {
          if (inMatchUi) audioRegistry.playAt('mortar_deploy', ev.emplacement.x, ev.emplacement.z, 0.65);
          if (ev.emplacement.team === localTeam) {
            const owner = resolvePlayerDisplay(ev.emplacement.ownerId);
            hud.pushFeedEvent(
              `${owner.name} 部署了迫击炮阵地`,
              localTeam === 'blue' ? 'blue' : 'red',
              'mortar'
            );
          }
          break;
        }
        case 'spotter_marked': {
          if (ev.mark.team === localTeam) {
            if (inMatchUi) audioRegistry.play('spotter_ping', 0.55);
            const spotterName =
              ev.mark.ownerName || resolvePlayerDisplay(ev.mark.ownerId).name;
            hud.pushFeedEvent(`${spotterName} 报告了目标点位`, 'amber', 'spotter');
          }
          break;
        }
        case 'mortar_launched': {
          tacticalScene.triggerMortarEmplacementKick(ev.shell.ownerId);
          if (inMatchUi) {
            audioRegistry.playAt('mortar_launch', ev.shell.startX, ev.shell.startZ, 0.72);
            setTimeout(() => {
              if (!menuOverlay.isMenuVisible()) {
                audioRegistry.playAt('mortar_whistle', ev.shell.targetX, ev.shell.targetZ, 0.48);
              }
            }, 650);
          }
          break;
        }
        case 'mortar_exploded': {
          vfxManager.spawnMortarExplosion(ev.x, ev.z, ev.radius);
          tacticalScene.addShake(0.32);
          if (inMatchUi) audioRegistry.playAt('mortar_explode', ev.x, ev.z, 0.85);
          break;
        }
        case 'smoke_deployed': {
          if (inMatchUi) audioRegistry.playAt('smoke_pop', ev.smoke.x, ev.smoke.z, 0.6);
          break;
        }
        case 'beacon_deployed': {
          if (inMatchUi) audioRegistry.playAt('beacon_scan', ev.beacon.x, ev.beacon.z, 0.6);
          break;
        }
        case 'cover_deployed': {
          const cx = (ev.cover.minX + ev.cover.maxX) * 0.5;
          const cz = (ev.cover.minZ + ev.cover.maxZ) * 0.5;
          if (inMatchUi) audioRegistry.playAt('cover_deploy', cx, cz, 0.65);
          break;
        }
        case 'roll_started': {
          if (!inMatchUi) break;
          if (ev.playerId === localId) audioRegistry.play('roll_dash', 0.52);
          else audioRegistry.playAt('roll_dash', ev.x, ev.z, 0.42);
          break;
        }
      }
    }
  };

  platform.onResize(() => tacticalScene.resize());
  const footstepTimers = new Map<string, number>();
  let footstepFlip = false;

  let lastTime = performance.now();
  const loop = (now: number) => {
    if (document.hidden) {
      lastTime = now;
      requestAnimationFrame(loop);
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    session.stepFrame(
      dt,
      (local, world, stepDt) => inputManager.sampleIntent(local, world, stepDt),
      handleEvents
    );

    const world = session.world;
    const local = session.getLocalPlayer();
    const ghosts = session.getLastKnownGhosts();
    const roster = session.getRoster();
    const spectateTarget = resolveSpectateTarget(world, local);
    const camFocus = spectateTarget ?? local;
    const vp = platform.getViewportSize();

    audioRegistry.setListenerPose(camFocus.x, camFocus.z);
    if (!menuOverlay.isMenuVisible()) {
      for (const p of world.players) {
        if (!p.alive || p.rollTimer > 0) {
          footstepTimers.delete(p.id);
          continue;
        }
        const speed = Math.hypot(p.vx, p.vz);
        if (speed > 1.5) {
          const next = (footstepTimers.get(p.id) ?? 0.12) - dt;
          if (next <= 0) {
            footstepTimers.set(p.id, 0.34);
            footstepFlip = !footstepFlip;
            const cue = footstepFlip ? 'footstep_0' : 'footstep_1';
            audioRegistry.playAt(cue, p.x, p.z, p.id === local.id ? 0.32 : 0.25, 0, 0.14);
          } else {
            footstepTimers.set(p.id, next);
          }
        } else {
          footstepTimers.set(p.id, 0.1);
        }
      }
    }

    tacticalScene.syncMapTheme(world.mapId);
    tacticalScene.syncCovers(world.covers);
    tacticalScene.syncMortarEmplacements(world.mortarEmplacements, dt);
    tacticalScene.updateCapturePointVisual(world.capturePoint, world.simTime);

    if (menuOverlay.isMenuVisible()) {
      tacticalScene.updateMenuOrbitCamera(now * 0.001);
    } else {
      tacticalScene.updateCameraTransform(camFocus.x, camFocus.z, dt);
    }

    entityRenderer.syncPlayers(
      world.players,
      world.simTime,
      dt,
      tacticalScene.camera,
      vp.width,
      vp.height,
      (id) => session.getPlayerMeta(id),
      world.covers
    );

    const uiSnap = inputManager.getUiSnapshot();
    vfxManager.updateMortarAimPreview(
      !menuOverlay.isMenuVisible() && uiSnap.mortarAiming && local.alive,
      uiSnap.mortarOriginX,
      uiSnap.mortarOriginZ,
      uiSnap.mortarPreviewX,
      uiSnap.mortarPreviewZ
    );
    vfxManager.syncWorldProps(
      world.mortars,
      world.smokes,
      world.beacons,
      world.spotterMarks,
      local.team,
      world.simTime
    );
    vfxManager.syncLastKnownGhosts(ghosts);
    vfxManager.update(dt);

    if (!menuOverlay.isMenuVisible()) {
      hud.update(
        world,
        local,
        session.getTelemetry(),
        roster,
        ghosts,
        spectateTarget,
        tacticalScene.getFairCameraParams(),
        tacticalScene.camera,
        vp.width,
        vp.height,
        dt
      );
    }
    tacticalScene.render();
    requestAnimationFrame(loop);
  };

  requestAnimationFrame(loop);
}

bootstrap();
