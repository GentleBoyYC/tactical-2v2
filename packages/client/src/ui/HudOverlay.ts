import * as THREE from 'three';
import {
  CHARACTER_SPECS,
  GADGET_SPECS,
  MAP_SPECS,
  MORTAR_CONFIG,
  WEAPON_SPECS,
  type CharacterId,
  type FairCameraParams,
  type MapId,
  type PlayerRosterSummary,
  type PlayerState,
  type TeamId,
  type WeaponId,
  type WorldState,
} from '@tactical/shared';
import type { AudioRegistry } from '../assets/AudioRegistry.js';
import type { LastKnownGhostState, SessionTelemetry } from '../net/GameSession.js';
import { resolveDefaultWsUrl, type OnlineConnectConfig } from '../net/NetworkSession.js';
import type { HudModePreference, InputManager } from '../platform/InputManager.js';
import { TacticalMinimap } from './TacticalMinimap.js';

export interface HudCallbacks {
  onRestart: () => void;
  onConnectOnline: (cfg: OnlineConnectConfig) => void;
  onDisconnectToLocal: () => void;
  onAddBot: (team?: TeamId) => void;
  onFillBots: () => void;
  onSwitchMap: (mapId: MapId) => void;
  onCycleSpectator: () => void;
  onOpenSettings: () => void;
  onReturnMenu: () => void;
  onToggleFullscreen?: () => void;
  onMuteChanged?: (muted: boolean) => void;
  onHudModeChanged?: (mode: HudModePreference) => void;
}

const WEAPON_ICON_URL: Record<WeaponId, string> = {
  assault_rifle: '/assets/ui/icons/ak47.svg',
  smg: '/assets/ui/icons/mp5.svg',
  dmr: '/assets/ui/icons/winchester-rifle.svg',
};

const FEED_ICON_URL: Record<'skull' | 'mortar' | 'spotter', string> = {
  skull: '/assets/ui/icons/skull-crossed-bones.svg',
  mortar: '/assets/ui/icons/mortar.svg',
  spotter: '/assets/ui/icons/binoculars.svg',
};

export class HudOverlay {
  private readonly weaponBtns = new Map<WeaponId, HTMLButtonElement>();
  private readonly charBtns = new Map<CharacterId, HTMLButtonElement>();
  private readonly mapBtns = new Map<MapId, HTMLButtonElement>();
  private readonly modeBtns = new Map<HudModePreference, HTMLButtonElement>();
  private readonly muteBtn: HTMLButtonElement;
  private readonly netToggleBtn: HTMLButtonElement;
  private readonly hostBotBarEl: HTMLDivElement;
  private readonly fillBotsBtn: HTMLButtonElement;
  private readonly addBlueBotBtn: HTMLButtonElement;
  private readonly addRedBotBtn: HTMLButtonElement;
  private readonly netTelemetryEl: HTMLDivElement;
  private readonly rosterTelemetryEl: HTMLDivElement;
  private readonly connectModalEl: HTMLDivElement;
  private readonly wsInputEl: HTMLInputElement;
  private readonly roomInputEl: HTMLInputElement;
  private readonly nameInputEl: HTMLInputElement;
  private readonly stateBannerEl: HTMLDivElement;
  private readonly stateBannerTextEl: HTMLSpanElement;
  private readonly switchSpecBtn: HTMLButtonElement;
  private readonly bannerEl: HTMLDivElement;
  private readonly bannerTitleEl: HTMLDivElement;
  private readonly scoreboardBodyEl: HTMLTableSectionElement;
  private readonly restartBtn: HTMLButtonElement;

  private readonly timerEl: HTMLSpanElement;
  private readonly contestedEl: HTMLSpanElement;
  private readonly blueFillEl: HTMLDivElement;
  private readonly redFillEl: HTMLDivElement;
  private readonly camInfoEl: HTMLDivElement;
  private readonly respawnsEl: HTMLSpanElement;

  private readonly pcBottomEl: HTMLDivElement;
  private readonly hpTextEl: HTMLSpanElement;
  private readonly ammoTextEl: HTMLSpanElement;
  private readonly weaponLabelEl: HTMLDivElement;
  private readonly pcWeaponIconEl: HTMLImageElement;
  private readonly keyHintsEl: HTMLDivElement;
  private readonly chipMortarEl: HTMLDivElement;
  private readonly chipMortarIconEl: HTMLImageElement;
  private readonly chipSpotterSnapEl: HTMLDivElement;
  private readonly chipPackMortarEl: HTMLDivElement;
  private readonly chipGadgetEl: HTMLDivElement;
  private readonly chipGadgetIconEl: HTMLImageElement;
  private readonly chipRollEl: HTMLDivElement;
  private readonly pcCrosshairEl: HTMLImageElement;
  private readonly pcHitmarkerEl: HTMLDivElement;
  private readonly dmgDirArcEl: HTMLDivElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly matchMenuBtn: HTMLButtonElement;
  private lastCrosshairMode: 'gun' | 'mortar' = 'gun';
  private crosshairStyle: 'dynamic' | 'static' = 'dynamic';
  private crosshairBloom = 0;
  private hitmarkerTimer = 0;
  private hitmarkerIsKill = false;
  private dmgDirTimer = 0;
  private dmgDirAngleDeg = 0;

  private readonly touchLayerEl: HTMLDivElement;
  private readonly touchMortarBtnEl: HTMLDivElement;
  private readonly touchMortarTitleEl: HTMLSpanElement;
  private readonly touchMortarCdEl: HTMLSpanElement;
  private readonly touchSpotterSnapBtnEl: HTMLDivElement;
  private readonly touchGadgetTitleEl: HTMLSpanElement;
  private readonly touchGadgetCdEl: HTMLSpanElement;
  private readonly touchRollCdEl: HTMLSpanElement;
  private readonly touchReloadCdEl: HTMLSpanElement;

  private readonly moveStickBase: HTMLDivElement;
  private readonly moveStickKnob: HTMLDivElement;
  private readonly aimStickBase: HTMLDivElement;
  private readonly aimStickKnob: HTMLDivElement;
  private readonly mortarDragRing: HTMLDivElement;
  private readonly mortarDragDot: HTMLDivElement;

  private readonly spotterOverlayTags = new Map<number, HTMLDivElement>();
  private readonly ghostOverlayTags = new Map<string, HTMLDivElement>();
  private readonly minimap: TacticalMinimap;
  private readonly minimapWrapEl: HTMLDivElement;
  private readonly muteIconEl: HTMLImageElement;
  private readonly muteTextEl: HTMLSpanElement;
  private showDamageNumbers = true;
  private readonly combatFeedEl: HTMLDivElement;
  private readonly dmgVignetteEl: HTMLDivElement;
  private readonly feedEntries: Array<{
    text: string;
    tone: 'blue' | 'red' | 'amber';
    icon?: 'skull' | 'mortar' | 'spotter';
    expiresAt: number;
  }> = [];
  private readonly dmgPopups: Array<{
    el: HTMLDivElement;
    x: number;
    z: number;
    elapsed: number;
    duration: number;
  }> = [];
  private dmgVignetteTimer = 0;
  private readonly projVec = new THREE.Vector3();

  constructor(
    root: HTMLElement,
    private readonly overlayLayer: HTMLElement,
    private readonly input: InputManager,
    private readonly audio: AudioRegistry,
    private readonly callbacks: HudCallbacks
  ) {
    root.innerHTML = `
      <div class="hud-top">
        <div class="hud-col-left">
          <div class="hud-panel loadout-bar">
            <div class="pill-row" id="weapon-pills"></div>
            <div class="pill-row" id="char-pills"></div>
            <div class="pill-row" id="map-pills"></div>
          </div>
          <div id="minimap-wrap" class="minimap-wrap">
            <canvas id="tactical-minimap" class="minimap-canvas" width="168" height="119"></canvas>
          </div>
        </div>

        <div class="hud-panel capture-hud">
          <div class="capture-title">
            <span id="hud-timer">04:00</span>
            <span id="hud-respawns">剩余复活: 5</span>
            <span id="hud-contested" class="contested-badge" style="display:none">争夺僵持</span>
          </div>
          <div class="capture-bars">
            <div class="cp-track"><div id="cp-blue-fill" class="cp-fill-blue"></div></div>
            <div class="cp-track"><div id="cp-red-fill" class="cp-fill-red"></div></div>
          </div>
          <div id="cam-telemetry" class="cam-telemetry">视野半径校验中...</div>
        </div>

        <div class="hud-col-right">
          <div class="hud-panel top-right-controls">
            <div class="pill-row" id="mode-pills"></div>
            <div class="pill-row">
              <button id="mute-btn" class="hud-btn btn-with-icon"><img id="mute-icon" class="hud-icon" src="/assets/ui/icons/speaker.svg" alt="" /><span>音效: 开</span></button>
              <button id="net-toggle-btn" class="hud-btn">联机对战</button>
              <button id="fullscreen-btn" class="hud-btn">全屏</button>
              <button id="settings-btn" class="hud-btn">设置</button>
              <button id="menu-btn" class="hud-btn">菜单</button>
            </div>
            <div id="host-bot-bar" class="pill-row" style="display:none;">
              <button id="fill-bots-btn" class="hud-btn active">一键补齐2v2</button>
              <button id="add-blue-bot-btn" class="hud-btn">+蓝AI</button>
              <button id="add-red-bot-btn" class="hud-btn">+红AI</button>
            </div>
            <div id="net-telemetry" class="net-telemetry">单机训练场 (20Hz 本地)</div>
            <div id="roster-telemetry" class="cam-telemetry">阵容: 蓝 0/2 vs 红 0/2</div>
          </div>
          <div id="combat-feed" class="combat-feed"></div>
        </div>
      </div>
      <div id="dmg-vignette" class="dmg-vignette"></div>
      <div id="dmg-dir-arc" class="dmg-dir-arc"></div>
      <div id="pc-hitmarker" class="pc-hitmarker"></div>
      <img id="pc-crosshair" class="pc-crosshair" src="/assets/ui/icons/crosshair.svg" alt="" style="display:none;" />

      <div id="state-banner" class="center-status-banner" style="display:none;">
        <span id="state-banner-text"></span>
        <button id="switch-spec-btn" class="hud-btn active" style="display:none;">切换观战视角</button>
      </div>

      <div id="hud-bottom-pc" class="hud-bottom-pc">
        <div class="hud-panel status-card">
          <div class="stat-box">
            <div class="skill-key"><img class="hud-icon sm" src="/assets/ui/icons/heart-armor.svg" alt="" />生命值</div>
            <span id="pc-hp" class="hp-big">120</span>
          </div>
          <div class="stat-box">
            <div class="skill-key"><img id="pc-weapon-icon" class="hud-icon sm" src="/assets/ui/icons/winchester-rifle.svg" alt="" /><span id="pc-weapon-label">SR-7 精确射手步枪</span></div>
            <span class="ammo-row"><img class="hud-icon sm amber-tint" src="/assets/ui/icons/heavy-bullets.svg" alt="" /><span id="pc-ammo" class="ammo-big">10 / 10</span></span>
          </div>
          <div id="pc-key-hints" class="key-hints">
            WASD移动 · 鼠标瞄准 · 左键开火 · Q部署/操炮 · F校准观察手报点 · G收起炮台 · E掩体 · Space翻滚
          </div>
        </div>

        <div class="skill-strip">
          <div id="chip-mortar" class="skill-chip ready clickable">
            <div class="chip-head"><img class="keycap-icon" src="/assets/ui/keys/key_q.png" alt="Q" /><img id="chip-mortar-icon" class="hud-icon" src="/assets/ui/icons/mortar.svg" alt="" /></div>
            <span class="skill-key">[Q] 迫击炮阵地</span>
            <span class="skill-val">按Q部署</span>
          </div>
          <div id="chip-spotter-snap" class="skill-chip spotter-ready" style="display:none">
            <div class="chip-head"><img class="keycap-icon" src="/assets/ui/keys/key_f.png" alt="F" /><img class="hud-icon" src="/assets/ui/icons/bullseye.svg" alt="" /></div>
            <span class="skill-key">[F] 校准报点</span>
            <span class="skill-val">一键开炮</span>
          </div>
          <div id="chip-pack-mortar" class="skill-chip clickable" style="display:none">
            <div class="chip-head"><img class="keycap-icon" src="/assets/ui/keys/key_g.png" alt="G" /><img class="hud-icon" src="/assets/ui/icons/mortar.svg" alt="" /></div>
            <span class="skill-key">[G] 收起炮台</span>
            <span class="skill-val">转移阵地</span>
          </div>
          <div id="chip-gadget" class="skill-chip ready">
            <div class="chip-head"><img class="keycap-icon" src="/assets/ui/keys/key_e.png" alt="E" /><img id="chip-gadget-icon" class="hud-icon" src="/assets/ui/icons/riot-shield.svg" alt="" /></div>
            <span class="skill-key">[E] 战术装备</span>
            <span class="skill-val">就绪</span>
          </div>
          <div id="chip-roll" class="skill-chip ready">
            <div class="chip-head"><img class="keycap-icon" src="/assets/ui/keys/key_space.png" alt="Space" /><img class="hud-icon" src="/assets/ui/icons/sprint.svg" alt="" /></div>
            <span class="skill-key">[Space] 翻滚</span>
            <span class="skill-val">就绪</span>
          </div>
        </div>
      </div>

      <div id="touch-layer" class="touch-layer">
        <div id="touch-left-zone" class="touch-left-zone"></div>
        <div id="touch-right-zone" class="touch-right-zone"></div>

        <div class="touch-actions">
          <div class="touch-btn touch-btn--fire-hint">拖拽瞄射<br/>点按锁敌</div>
          <div id="touch-btn-mortar" class="touch-btn touch-btn--mortar">
            <span id="touch-mortar-title">部署迫击炮</span>
            <span id="touch-mortar-cd" class="touch-cd">点按架设</span>
          </div>
          <div id="touch-btn-spotter-snap" class="touch-btn touch-btn--spotter-snap">
            <span>校准报点</span>
            <span class="touch-cd">开炮</span>
          </div>
          <div id="touch-btn-gadget" class="touch-btn touch-btn--gadget">
            <span id="touch-gadget-title">装备</span>
            <span id="touch-gadget-cd" class="touch-cd">就绪</span>
          </div>
          <div id="touch-btn-roll" class="touch-btn touch-btn--roll">
            <span>翻滚</span>
            <span id="touch-roll-cd" class="touch-cd">就绪</span>
          </div>
          <div id="touch-btn-reload" class="touch-btn touch-btn--reload">
            <span>换弹</span>
            <span id="touch-reload-cd" class="touch-cd">10/10</span>
          </div>
        </div>

        <div id="move-stick-base" class="stick-base"></div>
        <div id="move-stick-knob" class="stick-knob"></div>
        <div id="aim-stick-base" class="stick-base"></div>
        <div id="aim-stick-knob" class="stick-knob stick-knob--aim"></div>
        <div id="mortar-drag-ring" class="mortar-drag-ring"></div>
        <div id="mortar-drag-dot" class="mortar-drag-dot"></div>
      </div>

      <div id="match-banner" class="hud-panel" style="display:none; position:fixed; top:50%; left:50%; transform:translate(-50%,-50%); text-align:center; padding:18px 24px; min-width:540px; max-width:94vw; z-index:25;">
        <div id="match-banner-title" style="font-size:20px; font-weight:800; margin-bottom:6px;">对局结束</div>
        <table class="scoreboard-table">
          <thead>
            <tr>
              <th>队伍</th>
              <th>队员</th>
              <th>兵种</th>
              <th>K/D</th>
              <th>伤害</th>
              <th>命中率</th>
              <th>占点</th>
              <th>余命</th>
            </tr>
          </thead>
          <tbody id="scoreboard-body"></tbody>
        </table>
        <div class="pill-row" style="justify-content:center; gap:10px;">
          <button id="match-restart-btn" class="hud-btn active" style="font-size:13px; padding:7px 16px;">再来一局</button>
          <button id="match-menu-btn" class="hud-btn" style="font-size:13px; padding:7px 16px;">返回主菜单</button>
        </div>
      </div>

      <div id="connect-modal" class="hud-panel connect-modal" style="display:none;">
        <div style="font-size:14px; font-weight:800;">加入 20Hz 权威服务器房间</div>
        <label class="connect-field">
          <span>服务器 WebSocket 地址</span>
          <input id="input-ws-url" type="text" />
        </label>
        <label class="connect-field">
          <span>房间号 (Room ID)</span>
          <input id="input-room-id" type="text" value="alpha-1" />
        </label>
        <label class="connect-field">
          <span>队员代号</span>
          <input id="input-player-name" type="text" value="特战队员" />
        </label>
        <div class="pill-row" style="justify-content:flex-end; margin-top:4px;">
          <button id="connect-cancel-btn" class="hud-btn">取消</button>
          <button id="connect-confirm-btn" class="hud-btn active">连接并加入</button>
        </div>
      </div>
    `;

    const weaponPills = root.querySelector('#weapon-pills') as HTMLDivElement;
    (['assault_rifle', 'smg', 'dmr'] as WeaponId[]).forEach((wid, idx) => {
      const btn = document.createElement('button');
      btn.className = 'hud-btn';
      btn.innerHTML = `<img class="hud-icon sm" src="${WEAPON_ICON_URL[wid]}" alt="" /><span>[${idx + 1}] ${WEAPON_SPECS[wid].displayName.split(' ')[0]}</span>`;
      btn.addEventListener('click', () => this.input.requestWeaponSwitch(wid));
      weaponPills.appendChild(btn);
      this.weaponBtns.set(wid, btn);
    });

    const charPills = root.querySelector('#char-pills') as HTMLDivElement;
    (['vanguard', 'recon', 'support'] as CharacterId[]).forEach((cid, idx) => {
      const btn = document.createElement('button');
      btn.className = 'hud-btn';
      btn.textContent = `[F${idx + 1}] ${CHARACTER_SPECS[cid].displayName}`;
      btn.addEventListener('click', () => this.input.requestCharacterSwitch(cid));
      charPills.appendChild(btn);
      this.charBtns.set(cid, btn);
    });

    const mapPills = root.querySelector('#map-pills') as HTMLDivElement;
    (['freight_yard', 'oil_depot'] as MapId[]).forEach((mid) => {
      const btn = document.createElement('button');
      btn.className = 'hud-btn';
      btn.textContent = `地图: ${MAP_SPECS[mid].displayName}`;
      btn.title = MAP_SPECS[mid].subtitle;
      btn.addEventListener('click', () => this.callbacks.onSwitchMap(mid));
      mapPills.appendChild(btn);
      this.mapBtns.set(mid, btn);
    });

    const modePills = root.querySelector('#mode-pills') as HTMLDivElement;
    const modeLabels: Array<[HudModePreference, string]> = [
      ['auto', '自动'],
      ['pc', 'PC键鼠'],
      ['touch', '触屏UI'],
    ];
    for (const [m, label] of modeLabels) {
      const btn = document.createElement('button');
      btn.className = 'hud-btn';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        this.input.setModePreference(m);
        this.callbacks.onHudModeChanged?.(m);
      });
      modePills.appendChild(btn);
      this.modeBtns.set(m, btn);
    }

    this.muteBtn = root.querySelector('#mute-btn') as HTMLButtonElement;
    this.muteIconEl = root.querySelector('#mute-icon') as HTMLImageElement;
    this.muteTextEl = this.muteBtn.querySelector('span') as HTMLSpanElement;
    this.muteBtn.addEventListener('click', () => {
      const next = !this.audio.isMuted();
      this.audio.setMuted(next);
      this.syncMuteVisual();
      this.callbacks.onMuteChanged?.(next);
    });
    this.fullscreenBtn = root.querySelector('#fullscreen-btn') as HTMLButtonElement;
    this.fullscreenBtn.addEventListener('click', () => this.callbacks.onToggleFullscreen?.());
    (root.querySelector('#settings-btn') as HTMLButtonElement).addEventListener('click', () =>
      this.callbacks.onOpenSettings()
    );
    (root.querySelector('#menu-btn') as HTMLButtonElement).addEventListener('click', () =>
      this.callbacks.onReturnMenu()
    );

    this.netToggleBtn = root.querySelector('#net-toggle-btn') as HTMLButtonElement;
    this.hostBotBarEl = root.querySelector('#host-bot-bar') as HTMLDivElement;
    this.fillBotsBtn = root.querySelector('#fill-bots-btn') as HTMLButtonElement;
    this.addBlueBotBtn = root.querySelector('#add-blue-bot-btn') as HTMLButtonElement;
    this.addRedBotBtn = root.querySelector('#add-red-bot-btn') as HTMLButtonElement;
    this.netTelemetryEl = root.querySelector('#net-telemetry') as HTMLDivElement;
    this.rosterTelemetryEl = root.querySelector('#roster-telemetry') as HTMLDivElement;
    this.connectModalEl = root.querySelector('#connect-modal') as HTMLDivElement;
    this.wsInputEl = root.querySelector('#input-ws-url') as HTMLInputElement;
    this.roomInputEl = root.querySelector('#input-room-id') as HTMLInputElement;
    this.nameInputEl = root.querySelector('#input-player-name') as HTMLInputElement;
    this.stateBannerEl = root.querySelector('#state-banner') as HTMLDivElement;
    this.stateBannerTextEl = root.querySelector('#state-banner-text') as HTMLSpanElement;
    this.switchSpecBtn = root.querySelector('#switch-spec-btn') as HTMLButtonElement;
    this.minimapWrapEl = root.querySelector('#minimap-wrap') as HTMLDivElement;
    this.minimap = new TacticalMinimap(root.querySelector('#tactical-minimap') as HTMLCanvasElement);
    this.combatFeedEl = root.querySelector('#combat-feed') as HTMLDivElement;
    this.dmgVignetteEl = root.querySelector('#dmg-vignette') as HTMLDivElement;

    this.fillBotsBtn.addEventListener('click', () => this.callbacks.onFillBots());
    this.addBlueBotBtn.addEventListener('click', () => this.callbacks.onAddBot('blue'));
    this.addRedBotBtn.addEventListener('click', () => this.callbacks.onAddBot('red'));
    this.switchSpecBtn.addEventListener('click', () => this.callbacks.onCycleSpectator());

    const defaultWs = resolveDefaultWsUrl();
    this.wsInputEl.value = defaultWs;

    let lastNetMode: 'local' | 'online' = 'local';
    this.netToggleBtn.addEventListener('click', () => {
      if (lastNetMode === 'online') {
        this.callbacks.onDisconnectToLocal();
      } else {
        this.connectModalEl.style.display =
          this.connectModalEl.style.display === 'none' ? 'flex' : 'none';
      }
    });
    (root.querySelector('#connect-cancel-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.connectModalEl.style.display = 'none';
    });
    (root.querySelector('#connect-confirm-btn') as HTMLButtonElement).addEventListener(
      'click',
      () => {
        this.connectModalEl.style.display = 'none';
        this.callbacks.onConnectOnline({
          wsUrl: this.wsInputEl.value.trim() || defaultWs,
          roomId: this.roomInputEl.value.trim() || 'alpha-1',
          playerName: this.nameInputEl.value.trim() || '特战队员',
          characterId: 'support',
          weaponId: 'dmr',
        });
      }
    );
    this.setTelemetryModeHook = (mode) => {
      lastNetMode = mode;
    };

    this.timerEl = root.querySelector('#hud-timer') as HTMLSpanElement;
    this.respawnsEl = root.querySelector('#hud-respawns') as HTMLSpanElement;
    this.contestedEl = root.querySelector('#hud-contested') as HTMLSpanElement;
    this.blueFillEl = root.querySelector('#cp-blue-fill') as HTMLDivElement;
    this.redFillEl = root.querySelector('#cp-red-fill') as HTMLDivElement;
    this.camInfoEl = root.querySelector('#cam-telemetry') as HTMLDivElement;

    this.pcBottomEl = root.querySelector('#hud-bottom-pc') as HTMLDivElement;
    this.hpTextEl = root.querySelector('#pc-hp') as HTMLSpanElement;
    this.ammoTextEl = root.querySelector('#pc-ammo') as HTMLSpanElement;
    this.weaponLabelEl = root.querySelector('#pc-weapon-label') as HTMLDivElement;
    this.pcWeaponIconEl = root.querySelector('#pc-weapon-icon') as HTMLImageElement;
    this.keyHintsEl = root.querySelector('#pc-key-hints') as HTMLDivElement;
    this.chipMortarEl = root.querySelector('#chip-mortar') as HTMLDivElement;
    this.chipMortarIconEl = root.querySelector('#chip-mortar-icon') as HTMLImageElement;
    this.chipSpotterSnapEl = root.querySelector('#chip-spotter-snap') as HTMLDivElement;
    this.chipPackMortarEl = root.querySelector('#chip-pack-mortar') as HTMLDivElement;
    this.chipGadgetEl = root.querySelector('#chip-gadget') as HTMLDivElement;
    this.chipGadgetIconEl = root.querySelector('#chip-gadget-icon') as HTMLImageElement;
    this.chipRollEl = root.querySelector('#chip-roll') as HTMLDivElement;
    this.pcCrosshairEl = root.querySelector('#pc-crosshair') as HTMLImageElement;
    this.pcHitmarkerEl = root.querySelector('#pc-hitmarker') as HTMLDivElement;
    this.dmgDirArcEl = root.querySelector('#dmg-dir-arc') as HTMLDivElement;

    this.chipMortarEl.addEventListener('click', () => this.input.triggerPrimaryOrToggleMortar());
    this.chipSpotterSnapEl.addEventListener('click', () => this.input.triggerFireAtSpotter());
    this.chipPackMortarEl.addEventListener('click', () => this.input.triggerPackMortar());

    this.touchLayerEl = root.querySelector('#touch-layer') as HTMLDivElement;
    this.touchMortarBtnEl = root.querySelector('#touch-btn-mortar') as HTMLDivElement;
    this.touchMortarTitleEl = root.querySelector('#touch-mortar-title') as HTMLSpanElement;
    this.touchMortarCdEl = root.querySelector('#touch-mortar-cd') as HTMLSpanElement;
    this.touchSpotterSnapBtnEl = root.querySelector('#touch-btn-spotter-snap') as HTMLDivElement;
    this.touchGadgetTitleEl = root.querySelector('#touch-gadget-title') as HTMLSpanElement;
    this.touchGadgetCdEl = root.querySelector('#touch-gadget-cd') as HTMLSpanElement;
    this.touchRollCdEl = root.querySelector('#touch-roll-cd') as HTMLSpanElement;
    this.touchReloadCdEl = root.querySelector('#touch-reload-cd') as HTMLSpanElement;

    this.moveStickBase = root.querySelector('#move-stick-base') as HTMLDivElement;
    this.moveStickKnob = root.querySelector('#move-stick-knob') as HTMLDivElement;
    this.aimStickBase = root.querySelector('#aim-stick-base') as HTMLDivElement;
    this.aimStickKnob = root.querySelector('#aim-stick-knob') as HTMLDivElement;
    this.mortarDragRing = root.querySelector('#mortar-drag-ring') as HTMLDivElement;
    this.mortarDragDot = root.querySelector('#mortar-drag-dot') as HTMLDivElement;
    this.bannerEl = root.querySelector('#match-banner') as HTMLDivElement;
    this.bannerTitleEl = root.querySelector('#match-banner-title') as HTMLDivElement;
    this.scoreboardBodyEl = root.querySelector('#scoreboard-body') as HTMLTableSectionElement;
    this.restartBtn = root.querySelector('#match-restart-btn') as HTMLButtonElement;
    this.matchMenuBtn = root.querySelector('#match-menu-btn') as HTMLButtonElement;
    this.restartBtn.addEventListener('click', () => this.callbacks.onRestart());
    this.matchMenuBtn.addEventListener('click', () => this.callbacks.onReturnMenu());

    this.input.bindTouchControls({
      leftZone: root.querySelector('#touch-left-zone') as HTMLElement,
      aimZone: root.querySelector('#touch-right-zone') as HTMLElement,
      mortarBtn: this.touchMortarBtnEl,
      spotterSnapBtn: this.touchSpotterSnapBtnEl,
      gadgetBtn: root.querySelector('#touch-btn-gadget') as HTMLElement,
      reloadBtn: root.querySelector('#touch-btn-reload') as HTMLElement,
      rollBtn: root.querySelector('#touch-btn-roll') as HTMLElement,
    });
  }

  private setTelemetryModeHook: ((mode: 'local' | 'online') => void) | null = null;

  pushFeedEvent(
    text: string,
    tone: 'blue' | 'red' | 'amber' = 'blue',
    icon?: 'skull' | 'mortar' | 'spotter'
  ): void {
    const safe = text.replace(/[&<>"]/g, (ch) =>
      ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;'
    );
    this.feedEntries.unshift({ text: safe, tone, icon, expiresAt: performance.now() + 4500 });
    if (this.feedEntries.length > 4) this.feedEntries.length = 4;
  }

  triggerDamageFlash(sourceX?: number, sourceZ?: number, localX?: number, localZ?: number): void {
    this.dmgVignetteTimer = 0.25;
    if (
      sourceX !== undefined &&
      sourceZ !== undefined &&
      localX !== undefined &&
      localZ !== undefined
    ) {
      const dx = sourceX - localX;
      const dz = sourceZ - localZ;
      if (dx * dx + dz * dz > 0.04) {
        // 屏幕上方 (-Z) 为 0deg，顺时针 (+X) 为 90deg
        this.dmgDirAngleDeg = (Math.atan2(dx, -dz) * 180) / Math.PI;
        this.dmgDirTimer = 0.65;
      }
    }
  }

  triggerHitmarker(isKill = false): void {
    this.hitmarkerTimer = isKill ? 0.24 : 0.14;
    this.hitmarkerIsKill = isKill;
  }

  triggerCrosshairBloom(amount = 0.22): void {
    this.crosshairBloom = Math.min(0.48, this.crosshairBloom + amount);
  }

  syncFullscreenVisual(supported: boolean, active: boolean): void {
    this.fullscreenBtn.style.display = supported ? 'inline-flex' : 'none';
    this.fullscreenBtn.textContent = active ? '退出全屏' : '全屏';
    this.fullscreenBtn.classList.toggle('active', active);
  }

  syncMuteVisual(): void {
    const muted = this.audio.isMuted();
    this.muteTextEl.textContent = muted ? '音效: 关' : '音效: 开';
    this.muteIconEl.src = muted ? '/assets/ui/icons/mute.svg' : '/assets/ui/icons/speaker.svg';
  }

  applyDisplaySettings(opts: {
    showMinimap: boolean;
    showDamageNumbers: boolean;
    crosshairStyle?: 'dynamic' | 'static';
  }): void {
    this.minimapWrapEl.style.display = opts.showMinimap ? 'block' : 'none';
    this.showDamageNumbers = opts.showDamageNumbers;
    if (opts.crosshairStyle) this.crosshairStyle = opts.crosshairStyle;
  }

  spawnDamageNumber(x: number, z: number, damage: number, isSelf: boolean): void {
    if (!this.showDamageNumbers) return;
    const el = document.createElement('div');
    el.className = `dmg-float${isSelf ? ' self' : ''}`;
    el.textContent = `-${damage}`;
    this.overlayLayer.appendChild(el);
    this.dmgPopups.push({ el, x, z, elapsed: 0, duration: 0.75 });
  }

  update(
    world: WorldState,
    local: PlayerState,
    telemetry: SessionTelemetry,
    roster: readonly PlayerRosterSummary[],
    lastKnownGhosts: readonly LastKnownGhostState[],
    spectatingPlayer: PlayerState | null,
    camParams: FairCameraParams,
    camera: THREE.PerspectiveCamera,
    viewportWidth: number,
    viewportHeight: number,
    dt = 0.016
  ): void {
    this.minimap.render(world, local, lastKnownGhosts);

    const nowMs = performance.now();
    for (let i = this.feedEntries.length - 1; i >= 0; i--) {
      if (this.feedEntries[i]!.expiresAt <= nowMs) {
        this.feedEntries.splice(i, 1);
      }
    }
    this.combatFeedEl.innerHTML = this.feedEntries
      .map((f) => {
        const iconHtml = f.icon
          ? `<img class="feed-icon" src="${FEED_ICON_URL[f.icon]}" alt="" />`
          : '';
        return `<div class="feed-item ${f.tone}">${iconHtml}<span>${f.text}</span></div>`;
      })
      .join('');

    if (this.dmgVignetteTimer > 0) {
      this.dmgVignetteTimer = Math.max(0, this.dmgVignetteTimer - dt);
      this.dmgVignetteEl.style.opacity = `${Math.min(1, this.dmgVignetteTimer / 0.25).toFixed(2)}`;
    } else {
      this.dmgVignetteEl.style.opacity = '0';
    }

    if (this.dmgDirTimer > 0) {
      this.dmgDirTimer = Math.max(0, this.dmgDirTimer - dt);
      this.dmgDirArcEl.style.opacity = `${Math.min(1, this.dmgDirTimer / 0.45).toFixed(2)}`;
      this.dmgDirArcEl.style.transform = `translate(-50%, -50%) rotate(${this.dmgDirAngleDeg.toFixed(1)}deg)`;
    } else {
      this.dmgDirArcEl.style.opacity = '0';
    }

    if (this.hitmarkerTimer > 0) {
      this.hitmarkerTimer = Math.max(0, this.hitmarkerTimer - dt);
      this.pcHitmarkerEl.classList.toggle('kill', this.hitmarkerIsKill);
      this.pcHitmarkerEl.style.opacity = `${Math.min(1, this.hitmarkerTimer / 0.12).toFixed(2)}`;
      const hScale = this.hitmarkerIsKill ? 1.32 : 1.05;
      this.pcHitmarkerEl.style.transform = `translate(-50%, -50%) scale(${hScale})`;
    } else {
      this.pcHitmarkerEl.style.opacity = '0';
    }

    this.crosshairBloom = Math.max(0, this.crosshairBloom - dt * 1.45);

    for (let i = this.dmgPopups.length - 1; i >= 0; i--) {
      const pop = this.dmgPopups[i]!;
      pop.elapsed += dt;
      const u = pop.elapsed / pop.duration;
      if (u >= 1) {
        pop.el.remove();
        this.dmgPopups.splice(i, 1);
        continue;
      }
      this.projVec.set(pop.x, 1.5 + u * 1.1, pop.z).project(camera);
      if (this.projVec.z > 1) {
        pop.el.style.display = 'none';
      } else {
        pop.el.style.display = 'block';
        const sx = (this.projVec.x * 0.5 + 0.5) * viewportWidth;
        const sy = (-this.projVec.y * 0.5 + 0.5) * viewportHeight;
        pop.el.style.transform = `translate(-50%, -100%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
        pop.el.style.opacity = `${(1 - u).toFixed(2)}`;
      }
    }
    this.setTelemetryModeHook?.(telemetry.mode);
    const activeRoster = roster.length > 0 ? roster : world.players;
    const blueCount = activeRoster.filter((p) => p.team === 'blue').length;
    const redCount = activeRoster.filter((p) => p.team === 'red').length;
    this.rosterTelemetryEl.textContent = `阵容: 蓝 ${blueCount}/2 vs 红 ${redCount}/2${
      telemetry.mode === 'online' && telemetry.isHost ? ' · 房主' : ''
    }`;

    if (telemetry.mode === 'local') {
      this.netToggleBtn.textContent = '联机对战';
      this.netToggleBtn.classList.remove('active');
      this.hostBotBarEl.style.display = 'none';
      this.netTelemetryEl.className = 'net-telemetry';
      this.netTelemetryEl.textContent = `单机训练场 · Tick ${telemetry.serverTick}`;
    } else {
      this.netToggleBtn.textContent = '退出联机';
      this.netToggleBtn.classList.add('active');
      const canAddBots =
        telemetry.status === 'connected' && telemetry.isHost && (blueCount < 2 || redCount < 2);
      this.hostBotBarEl.style.display = canAddBots ? 'flex' : 'none';
      this.addBlueBotBtn.style.display = blueCount < 2 ? 'inline-block' : 'none';
      this.addRedBotBtn.style.display = redCount < 2 ? 'inline-block' : 'none';

      if (telemetry.status === 'connected') {
        this.netTelemetryEl.className = 'net-telemetry';
        const teamLabel = telemetry.team === 'blue' ? '蓝队' : '红队';
        this.netTelemetryEl.textContent = `房:${telemetry.roomId}(${teamLabel}) · ${telemetry.pingMs}ms · 队列:${telemetry.pendingInputCount} · 纠偏:${telemetry.lastReconcileErrM.toFixed(2)}m`;
      } else if (telemetry.status === 'reconnecting' || telemetry.status === 'connecting') {
        this.netTelemetryEl.className = 'net-telemetry warn';
        this.netTelemetryEl.textContent =
          telemetry.status === 'reconnecting' ? '断线重连中...' : '正在连接权威服务器...';
      } else {
        this.netTelemetryEl.className = 'net-telemetry err';
        this.netTelemetryEl.textContent = telemetry.errorMessage ?? '连接异常';
      }
    }
    for (const [wid, btn] of this.weaponBtns.entries()) {
      btn.classList.toggle('active', local.weaponId === wid);
    }
    for (const [cid, btn] of this.charBtns.entries()) {
      btn.classList.toggle('active', local.characterId === cid);
    }
    const activeMapId = world.mapId ?? 'freight_yard';
    for (const [mid, btn] of this.mapBtns.entries()) {
      btn.classList.toggle('map-active', activeMapId === mid);
      btn.disabled = telemetry.mode === 'online' && !telemetry.isHost;
    }
    const pref = this.input.getPreference();
    for (const [m, btn] of this.modeBtns.entries()) {
      btn.classList.toggle('active', pref === m);
    }

    const totalSec = Math.ceil(world.matchTimeRemaining);
    const min = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const sec = String(totalSec % 60).padStart(2, '0');
    this.timerEl.textContent = telemetry.overtime ? '加时争夺' : `${min}:${sec}`;
    this.respawnsEl.textContent = local.eliminated ? '已淘汰(0复活)' : `剩余复活: ${local.respawnsLeft}`;
    this.contestedEl.style.display = world.capturePoint.contested || telemetry.overtime ? 'inline-block' : 'none';
    this.contestedEl.textContent = telemetry.overtime ? '加时僵持' : '争夺僵持';

    // 阵亡复活倒计时 / 5次复活耗尽观战提示
    if (!world.matchEnded && !local.alive) {
      this.stateBannerEl.style.display = 'flex';
      if (local.eliminated) {
        this.stateBannerEl.className = 'center-status-banner spectator';
        this.stateBannerTextEl.textContent = spectatingPlayer
          ? `5次复活已耗尽 · 观战视角: ${spectatingPlayer.name} (HP ${spectatingPlayer.hp}/${spectatingPlayer.maxHp})`
          : '5次复活已耗尽 · 等待本局结算';
        this.switchSpecBtn.style.display = spectatingPlayer ? 'inline-block' : 'none';
      } else {
        this.stateBannerEl.className = 'center-status-banner';
        this.stateBannerTextEl.textContent = `阵亡复活中 ${local.respawnTimer.toFixed(1)}s（剩余复活机会: ${local.respawnsLeft}）`;
        this.switchSpecBtn.style.display = 'none';
      }
    } else {
      this.stateBannerEl.style.display = 'none';
    }

    this.blueFillEl.style.width = `${world.capturePoint.blueProgress.toFixed(1)}%`;
    this.redFillEl.style.width = `${world.capturePoint.redProgress.toFixed(1)}%`;
    this.camInfoEl.textContent = `公平视野 Rx:${camParams.visibleRadiusX.toFixed(1)}m × Rz:${camParams.visibleRadiusZ.toFixed(1)}m`;

    const ui = this.input.getUiSnapshot();
    const isTouch = ui.activeMode === 'touch';

    if (world.matchEnded) {
      this.bannerEl.style.display = 'block';
      const winText =
        world.winner === 'blue' ? '蓝方胜利' : world.winner === 'red' ? '红方胜利' : '平局';
      const reasonText =
        world.winReason === 'capture'
          ? '（占领据点 100%）'
          : world.winReason === 'elimination'
            ? '（全歼对手且复活耗尽）'
            : '（时间耗尽）';
      this.bannerTitleEl.textContent = `${winText} ${reasonText}`;

      const scoreOf = (p: PlayerRosterSummary | PlayerState): number =>
        p.kills * 100 + (p.damageDealt ?? 0) * 0.4 + (p.captureSec ?? 0) * 12;

      let mvpId = '';
      let bestScore = -1;
      for (const p of activeRoster) {
        const sc = scoreOf(p);
        if (sc > bestScore) {
          bestScore = sc;
          mvpId = p.id;
        }
      }

      const sorted = [...activeRoster].sort((a, b) => {
        if (a.team !== b.team) return a.team === 'blue' ? -1 : 1;
        return scoreOf(b) - scoreOf(a);
      });
      this.scoreboardBodyEl.innerHTML = sorted
        .map((p) => {
          const isMvp = p.id === mvpId && bestScore > 0;
          const dmg = Math.round(p.damageDealt ?? 0);
          const fired = p.shotsFired ?? 0;
          const hit = p.shotsHit ?? 0;
          const acc = fired > 0 ? `${Math.round((hit / fired) * 100)}%` : '--';
          const cap = `${Math.round(p.captureSec ?? 0)}s`;
          return `<tr class="${p.team === 'blue' ? 'blue-row' : 'red-row'}${isMvp ? ' mvp-row' : ''}">
              <td>${p.team === 'blue' ? '蓝队' : '红队'}</td>
              <td>${p.name}${isMvp ? '<span class="mvp-badge">MVP</span>' : ''}</td>
              <td>${CHARACTER_SPECS[p.characterId].displayName}</td>
              <td>${p.kills} / ${p.deaths}</td>
              <td>${dmg}</td>
              <td>${acc}</td>
              <td>${cap}</td>
              <td>${p.eliminated ? '已淘汰' : `${p.respawnsLeft} 次`}</td>
            </tr>`;
        })
        .join('');
    } else {
      this.bannerEl.style.display = 'none';
    }

    const deployedMortar =
      local.characterId === 'support'
        ? world.mortarEmplacements.find((m) => m.ownerId === local.id)
        : undefined;
    const inMortarRange =
      deployedMortar !== undefined &&
      Math.hypot(local.x - deployedMortar.x, local.z - deployedMortar.z) <=
        MORTAR_CONFIG.operateRadius;
    const teamSpotterMark = world.spotterMarks.find((m) => m.team === local.team);
    const canSnapSpotter =
      local.characterId === 'support' &&
      deployedMortar !== undefined &&
      inMortarRange &&
      deployedMortar.setupTimer <= 0 &&
      deployedMortar.fireCooldown <= 0 &&
      teamSpotterMark !== undefined;

    this.syncSpotterOverlayTags(world, local, camera, viewportWidth, viewportHeight);
    this.syncGhostOverlayTags(lastKnownGhosts, camera, viewportWidth, viewportHeight);

    this.pcBottomEl.style.display = isTouch ? 'none' : 'flex';
    this.touchLayerEl.classList.toggle('visible', isTouch);

    if (!isTouch && ui.pointerActive && !world.matchEnded) {
      this.pcCrosshairEl.style.display = 'block';
      this.pcCrosshairEl.style.left = `${ui.pointerX}px`;
      this.pcCrosshairEl.style.top = `${ui.pointerY}px`;
      const moveScale =
        this.crosshairStyle === 'dynamic' && Math.hypot(local.vx, local.vz) > 1.2 ? 0.14 : 0;
      const dynScale = this.crosshairStyle === 'dynamic' ? 1 + this.crosshairBloom + moveScale : 1;
      this.pcCrosshairEl.style.setProperty('--crosshair-scale', dynScale.toFixed(2));
      this.pcHitmarkerEl.style.left = `${ui.pointerX}px`;
      this.pcHitmarkerEl.style.top = `${ui.pointerY}px`;
      const desiredMode = ui.mortarAiming ? 'mortar' : 'gun';
      if (desiredMode !== this.lastCrosshairMode) {
        this.lastCrosshairMode = desiredMode;
        this.pcCrosshairEl.src =
          desiredMode === 'mortar'
            ? '/assets/ui/icons/bullseye.svg'
            : '/assets/ui/icons/crosshair.svg';
        this.pcCrosshairEl.classList.toggle('mortar-mode', desiredMode === 'mortar');
      }
    } else {
      this.pcCrosshairEl.style.display = 'none';
      this.pcHitmarkerEl.style.left = '50%';
      this.pcHitmarkerEl.style.top = '50%';
    }

    if (!isTouch) {
      this.hpTextEl.textContent = local.alive ? `${local.hp}` : `复活 ${local.respawnTimer.toFixed(1)}s`;
      this.weaponLabelEl.textContent = WEAPON_SPECS[local.weaponId].displayName;
      const desiredWeaponIcon = WEAPON_ICON_URL[local.weaponId];
      if (!this.pcWeaponIconEl.src.endsWith(desiredWeaponIcon)) {
        this.pcWeaponIconEl.src = desiredWeaponIcon;
      }
      this.ammoTextEl.textContent = local.reloading
        ? `换弹中 ${local.reloadTimer.toFixed(1)}s`
        : `${local.ammo} / ${local.maxAmmo}`;

      const mortarKeyEl = this.chipMortarEl.querySelector('.skill-key') as HTMLSpanElement;
      const mortarValEl = this.chipMortarEl.querySelector('.skill-val') as HTMLSpanElement;
      const desiredPrimaryIcon =
        local.characterId === 'support'
          ? '/assets/ui/icons/mortar.svg'
          : local.characterId === 'recon'
            ? '/assets/ui/icons/binoculars.svg'
            : '/assets/ui/icons/smoke-bomb.svg';
      if (!this.chipMortarIconEl.src.endsWith(desiredPrimaryIcon)) {
        this.chipMortarIconEl.src = desiredPrimaryIcon;
      }
      const desiredGadgetIcon =
        local.characterId === 'support'
          ? '/assets/ui/icons/riot-shield.svg'
          : local.characterId === 'recon'
            ? '/assets/ui/icons/radar-dish.svg'
            : '/assets/ui/icons/binoculars.svg';
      if (!this.chipGadgetIconEl.src.endsWith(desiredGadgetIcon)) {
        this.chipGadgetIconEl.src = desiredGadgetIcon;
      }

      if (local.characterId === 'support') {
        this.keyHintsEl.textContent =
          'WASD移动 · 鼠标瞄准 · Q部署/瞄准迫击炮 · F一键校准观察手报点开炮 · G收起炮台 · E掩体 · Space翻滚';
        if (!deployedMortar) {
          mortarKeyEl.textContent = '[Q] 部署迫击炮';
          this.chipMortarEl.className = `skill-chip clickable ${local.mortarCooldown <= 0 ? 'ready' : ''}`;
          mortarValEl.textContent =
            local.mortarCooldown <= 0 ? '按Q原地架设' : `重建 ${local.mortarCooldown.toFixed(1)}s`;
        } else if (!inMortarRange) {
          mortarKeyEl.textContent = '[Q] 迁移迫击炮';
          this.chipMortarEl.className = 'skill-chip ready clickable';
          mortarValEl.textContent = '超出操炮圈(按Q迁移)';
        } else {
          mortarKeyEl.textContent = '[Q] 迫击炮开炮';
          this.chipMortarEl.className = `skill-chip clickable ${
            ui.mortarAiming
              ? 'aiming'
              : deployedMortar.fireCooldown <= 0 && deployedMortar.setupTimer <= 0
                ? 'ready'
                : ''
          }`;
          mortarValEl.textContent =
            deployedMortar.setupTimer > 0
              ? `架设中 ${deployedMortar.setupTimer.toFixed(1)}s`
              : ui.mortarAiming
                ? ui.snappedToSpotter
                  ? '已吸附报点·点击开炮'
                  : '点击落点发射'
                : deployedMortar.fireCooldown <= 0
                  ? '就绪(Q瞄准)'
                  : `装填 ${deployedMortar.fireCooldown.toFixed(1)}s`;
        }
        this.chipPackMortarEl.style.display = deployedMortar ? 'flex' : 'none';
        this.chipSpotterSnapEl.style.display =
          deployedMortar && inMortarRange && teamSpotterMark ? 'flex' : 'none';
        this.chipSpotterSnapEl.className = `skill-chip ${
          canSnapSpotter ? 'spotter-ready' : ''
        }`;
        (this.chipSpotterSnapEl.querySelector('.skill-val') as HTMLSpanElement).textContent =
          canSnapSpotter
            ? '报点已就绪·按F轰炸'
            : deployedMortar && deployedMortar.fireCooldown > 0
              ? `冷却 ${deployedMortar.fireCooldown.toFixed(1)}s`
              : '等待架设';
      } else if (local.characterId === 'recon') {
        this.keyHintsEl.textContent =
          'WASD移动 · 鼠标瞄准 · Q激光报告点位给炮手 · E侦察扫描信标 · R换弹 · Space翻滚';
        mortarKeyEl.textContent = '[Q] 激光报点';
        this.chipMortarEl.className = `skill-chip clickable ${local.mortarCooldown <= 0 ? 'ready' : ''}`;
        mortarValEl.textContent =
          local.mortarCooldown <= 0 ? '就绪(指哪报哪)' : `${local.mortarCooldown.toFixed(1)}s`;
        this.chipPackMortarEl.style.display = 'none';
        this.chipSpotterSnapEl.style.display = 'none';
      } else {
        this.keyHintsEl.textContent =
          'WASD移动 · 鼠标瞄准 · Q战术烟雾弹 · E前线报点给炮手 · R换弹 · Space翻滚';
        mortarKeyEl.textContent = '[Q] 战术烟雾';
        this.chipMortarEl.className = `skill-chip clickable ${local.mortarCooldown <= 0 ? 'ready' : ''}`;
        mortarValEl.textContent =
          local.mortarCooldown <= 0 ? '就绪' : `${local.mortarCooldown.toFixed(1)}s`;
        this.chipPackMortarEl.style.display = 'none';
        this.chipSpotterSnapEl.style.display = 'none';
      }

      const gLabel =
        local.characterId === 'vanguard' ? '前线报点' : GADGET_SPECS[local.gadgetId].displayName;
      (this.chipGadgetEl.querySelector('.skill-key') as HTMLSpanElement).textContent = `[E] ${gLabel}`;
      this.chipGadgetEl.className = `skill-chip ${local.gadgetCooldown <= 0 ? 'ready' : ''}`;
      (this.chipGadgetEl.querySelector('.skill-val') as HTMLSpanElement).textContent =
        local.gadgetCooldown <= 0 ? '就绪' : `${local.gadgetCooldown.toFixed(1)}s`;

      this.chipRollEl.className = `skill-chip ${local.rollCooldown <= 0 ? 'ready' : ''}`;
      (this.chipRollEl.querySelector('.skill-val') as HTMLSpanElement).textContent =
        local.rollCooldown <= 0 ? '就绪' : `${local.rollCooldown.toFixed(1)}s`;
    } else {
      if (local.characterId === 'support') {
        if (!deployedMortar) {
          this.touchMortarTitleEl.textContent = '部署迫击炮';
          this.touchMortarCdEl.textContent =
            local.mortarCooldown <= 0 ? '点按架设' : `${local.mortarCooldown.toFixed(1)}s`;
        } else if (!inMortarRange) {
          this.touchMortarTitleEl.textContent = '迁移迫击炮';
          this.touchMortarCdEl.textContent = '点按重部署';
        } else {
          this.touchMortarTitleEl.textContent = '迫击炮开炮';
          this.touchMortarCdEl.textContent =
            deployedMortar.fireCooldown <= 0 ? '拖拽选点' : `${deployedMortar.fireCooldown.toFixed(1)}s`;
        }
      } else if (local.characterId === 'recon') {
        this.touchMortarTitleEl.textContent = '激光报点';
        this.touchMortarCdEl.textContent =
          local.mortarCooldown <= 0 ? '点按报点' : `${local.mortarCooldown.toFixed(1)}s`;
      } else {
        this.touchMortarTitleEl.textContent = '烟雾弹';
        this.touchMortarCdEl.textContent =
          local.mortarCooldown <= 0 ? '点按投掷' : `${local.mortarCooldown.toFixed(1)}s`;
      }

      this.touchSpotterSnapBtnEl.classList.toggle('visible', canSnapSpotter);
      this.touchGadgetTitleEl.textContent =
        local.characterId === 'vanguard'
          ? '前线报点'
          : local.characterId === 'recon'
            ? '扫描信标'
            : '防弹掩体';
      this.touchGadgetCdEl.textContent =
        local.gadgetCooldown <= 0 ? '就绪' : `${local.gadgetCooldown.toFixed(1)}s`;
      this.touchRollCdEl.textContent =
        local.rollCooldown <= 0 ? '就绪' : `${local.rollCooldown.toFixed(1)}s`;
      this.touchReloadCdEl.textContent = local.reloading
        ? `${local.reloadTimer.toFixed(1)}s`
        : `${local.ammo}/${local.maxAmmo}`;

      this.updateStickDom(this.moveStickBase, this.moveStickKnob, ui.moveStick);
      this.updateStickDom(this.aimStickBase, this.aimStickKnob, ui.aimStick);

      if (ui.mortarDrag.active && deployedMortar && inMortarRange) {
        this.mortarDragRing.style.display = 'block';
        this.mortarDragRing.style.left = `${ui.mortarDrag.originX}px`;
        this.mortarDragRing.style.top = `${ui.mortarDrag.originY}px`;
        this.mortarDragDot.style.display = 'block';
        this.mortarDragDot.style.left = `${ui.mortarDrag.currentX}px`;
        this.mortarDragDot.style.top = `${ui.mortarDrag.currentY}px`;
        this.mortarDragDot.style.opacity = ui.mortarDrag.cancelled ? '0.35' : '1';
      } else {
        this.mortarDragRing.style.display = 'none';
        this.mortarDragDot.style.display = 'none';
      }
    }
  }

  private syncSpotterOverlayTags(
    world: WorldState,
    local: PlayerState,
    camera: THREE.PerspectiveCamera,
    viewportWidth: number,
    viewportHeight: number
  ): void {
    const activeIds = new Set<number>();
    for (const m of world.spotterMarks) {
      if (m.team !== local.team) continue;
      activeIds.add(m.id);
      let el = this.spotterOverlayTags.get(m.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'spotter-tag';
        this.overlayLayer.appendChild(el);
        this.spotterOverlayTags.set(m.id, el);
      }

      this.projVec.set(m.x, 1.5, m.z).project(camera);
      const rawSx = (this.projVec.x * 0.5 + 0.5) * viewportWidth;
      const rawSy = (-this.projVec.y * 0.5 + 0.5) * viewportHeight;
      const behind = this.projVec.z > 1;
      const padX = 76;
      const padTop = 74;
      const padBottom = 86;
      const clampedX = behind
        ? rawSx < viewportWidth * 0.5
          ? viewportWidth - padX
          : padX
        : Math.max(padX, Math.min(viewportWidth - padX, rawSx));
      const clampedY = behind
        ? viewportHeight - padBottom
        : Math.max(padTop, Math.min(viewportHeight - padBottom, rawSy));
      const offscreen =
        behind ||
        rawSx < padX ||
        rawSx > viewportWidth - padX ||
        rawSy < padTop ||
        rawSy > viewportHeight - padBottom;

      el.style.display = 'block';
      el.style.transform = `translate(-50%, -100%) translate(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px)`;
      const distM = Math.round(Math.hypot(m.x - local.x, m.z - local.z));
      const baseLabel = m.lockedEnemyId
        ? `观察手锁定 (${m.remainingTime.toFixed(0)}s)`
        : `观察手报点 (${m.remainingTime.toFixed(0)}s)`;
      el.textContent = offscreen ? `➔ ${baseLabel} ${distM}m` : baseLabel;
    }

    for (const [id, el] of this.spotterOverlayTags.entries()) {
      if (!activeIds.has(id)) {
        el.remove();
        this.spotterOverlayTags.delete(id);
      }
    }
  }

  private syncGhostOverlayTags(
    ghosts: readonly LastKnownGhostState[],
    camera: THREE.PerspectiveCamera,
    viewportWidth: number,
    viewportHeight: number
  ): void {
    const activeIds = new Set<string>();
    for (const g of ghosts) {
      activeIds.add(g.playerId);
      let el = this.ghostOverlayTags.get(g.playerId);
      if (!el) {
        el = document.createElement('div');
        el.className = 'ghost-tag';
        this.overlayLayer.appendChild(el);
        this.ghostOverlayTags.set(g.playerId, el);
      }

      this.projVec.set(g.x, 1.75, g.z).project(camera);
      if (this.projVec.z > 1) {
        el.style.display = 'none';
      } else {
        el.style.display = 'block';
        const sx = (this.projVec.x * 0.5 + 0.5) * viewportWidth;
        const sy = (-this.projVec.y * 0.5 + 0.5) * viewportHeight;
        el.style.transform = `translate(-50%, -100%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
        el.style.opacity = `${Math.max(0.25, g.remainingSec / g.durationSec).toFixed(2)}`;
        el.textContent = `? ${g.name} 最后目击`;
      }
    }

    for (const [id, el] of this.ghostOverlayTags.entries()) {
      if (!activeIds.has(id)) {
        el.remove();
        this.ghostOverlayTags.delete(id);
      }
    }
  }

  private updateStickDom(
    baseEl: HTMLDivElement,
    knobEl: HTMLDivElement,
    stick: { active: boolean; originX: number; originY: number; currentX: number; currentY: number }
  ): void {
    if (!stick.active) {
      baseEl.style.display = 'none';
      knobEl.style.display = 'none';
      return;
    }
    baseEl.style.display = 'block';
    baseEl.style.left = `${stick.originX}px`;
    baseEl.style.top = `${stick.originY}px`;
    knobEl.style.display = 'block';
    knobEl.style.left = `${stick.currentX}px`;
    knobEl.style.top = `${stick.currentY}px`;
  }
}
