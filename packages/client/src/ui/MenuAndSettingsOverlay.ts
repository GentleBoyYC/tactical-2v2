import {
  CHARACTER_SPECS,
  MAP_SPECS,
  WEAPON_SPECS,
  type CharacterId,
  type MapId,
  type WeaponId,
} from '@tactical/shared';
import { resolveDefaultWsUrl, type OnlineConnectConfig } from '../net/NetworkSession.js';
import {
  DEFAULT_GAME_SETTINGS,
  type GameSettings,
} from '../platform/GameSettings.js';
import type { HudModePreference } from '../platform/InputManager.js';

export interface MenuCallbacks {
  onPlayLocal: (settings: GameSettings) => void;
  onPlayOnline: (cfg: OnlineConnectConfig, settings: GameSettings) => void;
  onReturnToMenu: () => void;
  onSettingsChanged: (next: GameSettings) => void;
  onModalStateChange: (anyModalOpen: boolean) => void;
  onToggleFullscreen?: () => void;
  onUiClick?: () => void;
}

const WEAPON_ICON_URL: Record<WeaponId, string> = {
  assault_rifle: '/assets/ui/icons/ak47.svg',
  smg: '/assets/ui/icons/mp5.svg',
  dmr: '/assets/ui/icons/winchester-rifle.svg',
};

const CHAR_ICON_URL: Record<CharacterId, string> = {
  vanguard: '/assets/ui/icons/smoke-bomb.svg',
  recon: '/assets/ui/icons/binoculars.svg',
  support: '/assets/ui/icons/mortar.svg',
};

const CHAR_ROLE_DESC: Record<CharacterId, string> = {
  vanguard: '烟雾遮蔽 + 前线报点 · 高机动突破抢点',
  recon: '激光锁定报点 + 扫描信标 · 全队共享盲区视野',
  support: '部署迫击炮 + 便携防弹盾 · 越墙定点轰炸',
};

/**
 * 漫画战术风格开始菜单、游戏设置弹窗与兵种键位指南：
 * 与战场 HUD 共享统一的 2.5px 黑墨描边、硬投影与半调网点质感。
 */
export class MenuAndSettingsOverlay {
  private readonly root: HTMLDivElement;
  private readonly startMenuEl: HTMLDivElement;
  private readonly settingsModalEl: HTMLDivElement;
  private readonly guideModalEl: HTMLDivElement;
  private readonly returnMenuBtn: HTMLButtonElement;

  private readonly nameInputEl: HTMLInputElement;
  private readonly wsUrlInputEl: HTMLInputElement;
  private readonly roomInputEl: HTMLInputElement;

  private readonly charCards = new Map<CharacterId, HTMLButtonElement>();
  private readonly weaponCards = new Map<WeaponId, HTMLButtonElement>();
  private readonly mapCards = new Map<MapId, HTMLButtonElement>();

  private readonly volSliderEl: HTMLInputElement;
  private readonly volLabelEl: HTMLSpanElement;
  private readonly muteBtnEl: HTMLButtonElement;
  private readonly fullscreenBtnEl: HTMLButtonElement;
  private readonly shadowsBtnEl: HTMLButtonElement;
  private readonly shakeBtnEl: HTMLButtonElement;
  private readonly dprBtnEl: HTMLButtonElement;
  private readonly minimapBtnEl: HTMLButtonElement;
  private readonly dmgNumsBtnEl: HTMLButtonElement;
  private readonly bloodBtnEl: HTMLButtonElement;
  private readonly crosshairBtnEl: HTMLButtonElement;
  private readonly colorblindBtnEl: HTMLButtonElement;
  private readonly preloadLabelEl: HTMLSpanElement;
  private readonly preloadFillEl: HTMLDivElement;
  private readonly roomListEl: HTMLDivElement;
  private readonly hudModeBtns = new Map<HudModePreference, HTMLButtonElement>();

  private settings: GameSettings;
  private menuVisible = false;
  private settingsVisible = false;
  private guideVisible = false;
  private inActiveMatch = false;

  constructor(
    container: HTMLElement,
    initialSettings: GameSettings,
    private readonly callbacks: MenuCallbacks
  ) {
    this.settings = { ...initialSettings };
    this.root = document.createElement('div');
    this.root.className = 'comic-menu-layer';

    this.root.innerHTML = `
      <div id="start-menu" class="start-menu-backdrop" style="display:none;">
        <div class="start-menu-shell">
          <div class="comic-hero-header">
            <div class="comic-tag-pill">2V2 权威防透视 · 真 3D 俯视角战术竞技</div>
            <h1 class="comic-title">代号：交叉火力</h1>
            <p class="comic-subtitle">观察手激光锁定 × 迫击炮越墙轰炸 · 5 次复活淘汰制 · 键鼠/触屏公平视野</p>
            <div id="preload-wrap" class="preload-wrap">
              <span id="preload-label" class="preload-label">战备资源加载中...</span>
              <div class="preload-track"><div id="preload-fill" class="preload-fill"></div></div>
            </div>
          </div>

          <div class="menu-grid">
            <div class="hud-panel comic-card">
              <div class="comic-section-title">出战小队配置</div>
              <label class="connect-field">
                <span>队员代号</span>
                <input id="menu-player-name" type="text" maxlength="16" placeholder="输入游戏代号" />
              </label>

              <div class="menu-sublabel">选择战术兵种</div>
              <div id="menu-char-grid" class="menu-choice-col"></div>

              <div class="menu-sublabel">选择主战枪械</div>
              <div id="menu-weapon-grid" class="menu-choice-row"></div>

              <div class="menu-sublabel">选择战术地图</div>
              <div id="menu-map-grid" class="menu-choice-row"></div>
            </div>

            <div class="hud-panel comic-card menu-actions-card">
              <div class="comic-section-title">选择行动模式</div>
              <button id="menu-play-local-btn" class="comic-cta comic-cta--amber">
                <img class="hud-icon" src="/assets/ui/icons/crosshair.svg" alt="" />
                <div>
                  <div class="cta-main">进入单机训练场</div>
                  <div class="cta-sub">立即体验 2v2 观察手+迫击炮 AI 协同实战</div>
                </div>
              </button>

              <div class="online-box">
                <div class="menu-sublabel" style="margin-top:0;">多人联机对战（20Hz 权威房间）</div>
                <label class="connect-field">
                  <span>服务器 WebSocket 地址</span>
                  <input id="menu-ws-url" type="text" />
                </label>
                <label class="connect-field">
                  <span>房间号 (Room ID)</span>
                  <input id="menu-room-id" type="text" value="alpha-1" />
                </label>
                <div class="pill-row">
                  <button id="menu-quick-match-btn" class="hud-btn active" type="button">快速匹配空位</button>
                  <button id="menu-refresh-rooms-btn" class="hud-btn" type="button">刷新房间列表</button>
                </div>
                <div id="menu-room-list" class="room-list-bar"></div>
                <button id="menu-play-online-btn" class="comic-cta comic-cta--blue">
                  <img class="hud-icon" src="/assets/ui/icons/radar-dish.svg" alt="" />
                  <div>
                    <div class="cta-main">加入 / 创建联机房间</div>
                    <div class="cta-sub">进房后房主可一键补齐 2v2 AI Bot</div>
                  </div>
                </button>
              </div>

              <div class="menu-footer-btns">
                <button id="menu-settings-btn" class="hud-btn">游戏设置</button>
                <button id="menu-guide-btn" class="hud-btn">兵种与键位指南</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div id="settings-modal" class="modal-backdrop" style="display:none;">
        <div class="hud-panel comic-card modal-box">
          <div class="modal-head">
            <span class="comic-section-title" style="margin:0;">系统与实战设置</span>
            <button id="settings-close-x" class="hud-btn">关闭 [Esc]</button>
          </div>

          <div class="setting-row">
            <span>主音量</span>
            <div class="setting-ctrl">
              <input id="setting-volume" type="range" min="0" max="100" step="5" />
              <span id="setting-volume-val" class="setting-val">85%</span>
              <button id="setting-mute-btn" class="hud-btn">静音: 关</button>
            </div>
          </div>

          <div class="setting-row">
            <span>操作模式</span>
            <div id="setting-hud-modes" class="pill-row"></div>
          </div>

          <div class="setting-row">
            <span>全屏显示</span>
            <button id="setting-fullscreen-btn" class="hud-btn">开启全屏</button>
          </div>

          <div class="setting-row">
            <span>实时阴影</span>
            <button id="setting-shadows-btn" class="hud-btn active">开启</button>
          </div>

          <div class="setting-row">
            <span>渲染精度</span>
            <button id="setting-dpr-btn" class="hud-btn active">高清 (1.5x)</button>
          </div>

          <div class="setting-row">
            <span>爆炸与受击震动</span>
            <button id="setting-shake-btn" class="hud-btn active">开启</button>
          </div>

          <div class="setting-row">
            <span>命中血雾特效</span>
            <button id="setting-blood-btn" class="hud-btn active">开启</button>
          </div>

          <div class="setting-row">
            <span>准星样式</span>
            <button id="setting-crosshair-btn" class="hud-btn active">动态扩散</button>
          </div>

          <div class="setting-row">
            <span>左上角战术雷达</span>
            <button id="setting-minimap-btn" class="hud-btn active">显示</button>
          </div>

          <div class="setting-row">
            <span>命中浮动伤害数字</span>
            <button id="setting-dmg-btn" class="hud-btn active">显示</button>
          </div>

          <div class="setting-row">
            <span>高对比色盲模式</span>
            <button id="setting-colorblind-btn" class="hud-btn">关闭 (红/蓝)</button>
          </div>

          <div class="modal-foot">
            <button id="settings-return-menu-btn" class="hud-btn" style="display:none; background:#7f1d1d;">返回主菜单</button>
            <button id="settings-reset-btn" class="hud-btn">恢复默认</button>
            <button id="settings-save-btn" class="hud-btn active">完成并应用</button>
          </div>
        </div>
      </div>

      <div id="guide-modal" class="modal-backdrop" style="display:none;">
        <div class="hud-panel comic-card modal-box" style="max-width:560px;">
          <div class="modal-head">
            <span class="comic-section-title" style="margin:0;">2v2 战术配合与操作指南</span>
            <button id="guide-close-btn" class="hud-btn active">明白了</button>
          </div>
          <div class="guide-list">
            <div class="guide-item"><b>胜负与复活：</b>占领地图中央据点至 100% 获胜（敌我同在则争夺僵持）。每人每局仅限 <b>5 次复活</b>，耗尽淘汰切换队友观战。</div>
            <div class="guide-item"><b>火力支援 × 观察手协同：</b>观察手按 <code>Q</code> 激光锁定掩体后敌军并全队共享；炮手按 <code>Q</code> 原地架设迫击炮，再按 <code>F</code> 一键校准观察手报点越墙炮击！</div>
            <div class="guide-item"><b>PC 键鼠键位：</b><code>WASD</code> 移动 · 鼠标瞄准/左键射击 · <code>1/2/3</code> 切枪 · <code>F1/F2/F3</code> 切兵种 · <code>Q</code> 主技能 · <code>E</code> 副装备 · <code>R</code> 换弹 · <code>Space</code> 翻滚 · <code>Esc</code> 设置。</div>
            <div class="guide-item"><b>手机触屏操作：</b>左半屏摇杆走位，右半屏拖拽瞄射（短按自动锁敌），迫击炮按钮按住拖拽地面准星选点松手即发射。</div>
          </div>
        </div>
      </div>
    `;

    container.appendChild(this.root);

    this.startMenuEl = this.root.querySelector('#start-menu') as HTMLDivElement;
    this.settingsModalEl = this.root.querySelector('#settings-modal') as HTMLDivElement;
    this.guideModalEl = this.root.querySelector('#guide-modal') as HTMLDivElement;
    this.returnMenuBtn = this.root.querySelector('#settings-return-menu-btn') as HTMLButtonElement;

    this.nameInputEl = this.root.querySelector('#menu-player-name') as HTMLInputElement;
    this.wsUrlInputEl = this.root.querySelector('#menu-ws-url') as HTMLInputElement;
    this.roomInputEl = this.root.querySelector('#menu-room-id') as HTMLInputElement;
    this.wsUrlInputEl.value = resolveDefaultWsUrl();

    this.nameInputEl.addEventListener('input', () => {
      const cleaned = this.nameInputEl.value.trim().slice(0, 16) || '特战队员';
      this.settings.playerName = cleaned;
      this.callbacks.onSettingsChanged({ ...this.settings });
    });

    // 兵种选择卡
    const charGrid = this.root.querySelector('#menu-char-grid') as HTMLDivElement;
    (['vanguard', 'recon', 'support'] as CharacterId[]).forEach((cid) => {
      const btn = document.createElement('button');
      btn.className = 'menu-choice-btn';
      btn.innerHTML = `
        <img class="hud-icon" src="${CHAR_ICON_URL[cid]}" alt="" />
        <div class="choice-text">
          <div class="choice-title">${CHARACTER_SPECS[cid].displayName}</div>
          <div class="choice-desc">${CHAR_ROLE_DESC[cid]}</div>
        </div>
      `;
      btn.addEventListener('click', () => {
        this.settings.characterId = cid;
        this.settings.weaponId = CHARACTER_SPECS[cid].defaultWeapon;
        this.syncUiFromSettings();
        this.callbacks.onSettingsChanged({ ...this.settings });
      });
      charGrid.appendChild(btn);
      this.charCards.set(cid, btn);
    });

    // 武器选择卡
    const weaponGrid = this.root.querySelector('#menu-weapon-grid') as HTMLDivElement;
    (['assault_rifle', 'smg', 'dmr'] as WeaponId[]).forEach((wid) => {
      const btn = document.createElement('button');
      btn.className = 'hud-btn choice-pill';
      btn.innerHTML = `<img class="hud-icon sm" src="${WEAPON_ICON_URL[wid]}" alt="" /><span>${WEAPON_SPECS[wid].displayName.split(' ')[0]} · ${WEAPON_SPECS[wid].roleLabel}</span>`;
      btn.addEventListener('click', () => {
        this.settings.weaponId = wid;
        this.syncUiFromSettings();
        this.callbacks.onSettingsChanged({ ...this.settings });
      });
      weaponGrid.appendChild(btn);
      this.weaponCards.set(wid, btn);
    });

    // 地图选择卡
    const mapGrid = this.root.querySelector('#menu-map-grid') as HTMLDivElement;
    (['freight_yard', 'oil_depot'] as MapId[]).forEach((mid) => {
      const btn = document.createElement('button');
      btn.className = 'hud-btn choice-pill';
      btn.textContent = `${MAP_SPECS[mid].displayName}（${MAP_SPECS[mid].subtitle}）`;
      btn.addEventListener('click', () => {
        this.settings.mapId = mid;
        this.syncUiFromSettings();
        this.callbacks.onSettingsChanged({ ...this.settings });
      });
      mapGrid.appendChild(btn);
      this.mapCards.set(mid, btn);
    });

    (this.root.querySelector('#menu-play-local-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.settings.playerName = this.nameInputEl.value.trim().slice(0, 16) || '特战队员';
      this.callbacks.onSettingsChanged({ ...this.settings });
      this.setMenuVisible(false);
      this.inActiveMatch = true;
      this.callbacks.onPlayLocal({ ...this.settings });
    });

    (this.root.querySelector('#menu-play-online-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.settings.playerName = this.nameInputEl.value.trim().slice(0, 16) || '特战队员';
      this.callbacks.onSettingsChanged({ ...this.settings });
      this.setMenuVisible(false);
      this.inActiveMatch = true;
      this.callbacks.onPlayOnline(
        {
          wsUrl: this.wsUrlInputEl.value.trim() || resolveDefaultWsUrl(),
          roomId: this.roomInputEl.value.trim() || 'alpha-1',
          playerName: this.settings.playerName,
          characterId: this.settings.characterId,
          weaponId: this.settings.weaponId,
        },
        { ...this.settings }
      );
    });

    (this.root.querySelector('#menu-settings-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.openSettings(false);
    });
    (this.root.querySelector('#menu-guide-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.guideVisible = true;
      this.guideModalEl.style.display = 'flex';
      this.notifyModalState();
    });
    (this.root.querySelector('#guide-close-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.guideVisible = false;
      this.guideModalEl.style.display = 'none';
      this.notifyModalState();
    });

    // 设置面板控件
    this.preloadLabelEl = this.root.querySelector('#preload-label') as HTMLSpanElement;
    this.preloadFillEl = this.root.querySelector('#preload-fill') as HTMLDivElement;
    this.roomListEl = this.root.querySelector('#menu-room-list') as HTMLDivElement;

    this.volSliderEl = this.root.querySelector('#setting-volume') as HTMLInputElement;
    this.volLabelEl = this.root.querySelector('#setting-volume-val') as HTMLSpanElement;
    this.muteBtnEl = this.root.querySelector('#setting-mute-btn') as HTMLButtonElement;
    this.fullscreenBtnEl = this.root.querySelector('#setting-fullscreen-btn') as HTMLButtonElement;
    this.shadowsBtnEl = this.root.querySelector('#setting-shadows-btn') as HTMLButtonElement;
    this.shakeBtnEl = this.root.querySelector('#setting-shake-btn') as HTMLButtonElement;
    this.dprBtnEl = this.root.querySelector('#setting-dpr-btn') as HTMLButtonElement;
    this.minimapBtnEl = this.root.querySelector('#setting-minimap-btn') as HTMLButtonElement;
    this.dmgNumsBtnEl = this.root.querySelector('#setting-dmg-btn') as HTMLButtonElement;
    this.bloodBtnEl = this.root.querySelector('#setting-blood-btn') as HTMLButtonElement;
    this.crosshairBtnEl = this.root.querySelector('#setting-crosshair-btn') as HTMLButtonElement;
    this.colorblindBtnEl = this.root.querySelector('#setting-colorblind-btn') as HTMLButtonElement;

    (this.root.querySelector('#menu-refresh-rooms-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.callbacks.onUiClick?.();
      void this.refreshLobbyRooms();
    });
    (this.root.querySelector('#menu-quick-match-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.callbacks.onUiClick?.();
      void this.joinQuickMatch();
    });

    const hudModesWrap = this.root.querySelector('#setting-hud-modes') as HTMLDivElement;
    (['auto', 'pc', 'touch'] as HudModePreference[]).forEach((m) => {
      const btn = document.createElement('button');
      btn.className = 'hud-btn';
      btn.textContent = m === 'auto' ? '自动' : m === 'pc' ? 'PC键鼠' : '触屏';
      btn.addEventListener('click', () => {
        this.settings.hudMode = m;
        this.emitSettings();
      });
      hudModesWrap.appendChild(btn);
      this.hudModeBtns.set(m, btn);
    });

    this.volSliderEl.addEventListener('input', () => {
      this.settings.masterVolume = Number(this.volSliderEl.value) / 100;
      this.emitSettings();
    });
    this.muteBtnEl.addEventListener('click', () => {
      this.settings.muted = !this.settings.muted;
      this.emitSettings();
    });
    this.fullscreenBtnEl.addEventListener('click', () => {
      this.callbacks.onUiClick?.();
      this.callbacks.onToggleFullscreen?.();
    });
    this.shadowsBtnEl.addEventListener('click', () => {
      this.settings.shadowsEnabled = !this.settings.shadowsEnabled;
      this.emitSettings();
    });
    this.dprBtnEl.addEventListener('click', () => {
      this.settings.renderScale = this.settings.renderScale === 'high' ? 'low' : 'high';
      this.emitSettings();
    });
    this.shakeBtnEl.addEventListener('click', () => {
      this.settings.screenShakeEnabled = !this.settings.screenShakeEnabled;
      this.emitSettings();
    });
    this.minimapBtnEl.addEventListener('click', () => {
      this.settings.showMinimap = !this.settings.showMinimap;
      this.emitSettings();
    });
    this.dmgNumsBtnEl.addEventListener('click', () => {
      this.settings.showDamageNumbers = !this.settings.showDamageNumbers;
      this.emitSettings();
    });
    this.bloodBtnEl.addEventListener('click', () => {
      this.settings.bloodMistEnabled = !this.settings.bloodMistEnabled;
      this.emitSettings();
    });
    this.crosshairBtnEl.addEventListener('click', () => {
      this.settings.crosshairStyle =
        this.settings.crosshairStyle === 'dynamic' ? 'static' : 'dynamic';
      this.emitSettings();
    });
    this.colorblindBtnEl.addEventListener('click', () => {
      this.settings.colorblindMode = !this.settings.colorblindMode;
      this.emitSettings();
    });

    const closeSettings = () => {
      this.settingsVisible = false;
      this.settingsModalEl.style.display = 'none';
      this.notifyModalState();
    };
    (this.root.querySelector('#settings-close-x') as HTMLButtonElement).addEventListener('click', closeSettings);
    (this.root.querySelector('#settings-save-btn') as HTMLButtonElement).addEventListener('click', closeSettings);
    (this.root.querySelector('#settings-reset-btn') as HTMLButtonElement).addEventListener('click', () => {
      this.settings = { ...DEFAULT_GAME_SETTINGS, playerName: this.settings.playerName };
      this.emitSettings();
    });
    this.returnMenuBtn.addEventListener('click', () => {
      closeSettings();
      this.setMenuVisible(true);
      this.callbacks.onReturnToMenu();
    });

    this.syncUiFromSettings();
  }

  private emitSettings(): void {
    this.callbacks.onUiClick?.();
    this.syncUiFromSettings();
    this.callbacks.onSettingsChanged({ ...this.settings });
  }

  private resolveRoomsApiUrl(): string {
    const raw = (this.wsUrlInputEl.value.trim() || resolveDefaultWsUrl()).replace(/\/+$/, '');
    const httpBase = raw
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/ws$/i, '');
    return `${httpBase}/api/rooms`;
  }

  async refreshLobbyRooms(): Promise<void> {
    this.roomListEl.innerHTML = `<span class="choice-desc">查询在线房间中...</span>`;
    try {
      const resp = await fetch(this.resolveRoomsApiUrl(), { cache: 'no-store' });
      if (!resp.ok) throw new Error('status');
      const data = (await resp.json()) as {
        rooms: Array<{ roomId: string; humanCount: number; totalPlayers: number; maxHumans: number }>;
        quickRoomId?: string;
      };
      this.roomListEl.innerHTML = '';
      if (data.rooms.length === 0) {
        this.roomListEl.innerHTML = `<span class="choice-desc">暂无活跃房间，可直接使用「快速匹配」建房</span>`;
        return;
      }
      for (const rm of data.rooms.slice(0, 6)) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'room-pill';
        pill.textContent = `${rm.roomId} (${rm.humanCount}/${rm.maxHumans}人)`;
        pill.addEventListener('click', () => {
          this.callbacks.onUiClick?.();
          this.roomInputEl.value = rm.roomId;
        });
        this.roomListEl.appendChild(pill);
      }
    } catch {
      this.roomListEl.innerHTML = `<span class="choice-desc">本地单机或权威服未启动，可使用单机训练场</span>`;
    }
  }

  private async joinQuickMatch(): Promise<void> {
    try {
      const resp = await fetch(this.resolveRoomsApiUrl(), { cache: 'no-store' });
      if (resp.ok) {
        const data = (await resp.json()) as { quickRoomId?: string };
        if (data.quickRoomId) {
          this.roomInputEl.value = data.quickRoomId;
        }
      }
    } catch {
      // 无法拉取列表时沿用输入框房号直接直连
    }
    this.settings.playerName = this.nameInputEl.value.trim().slice(0, 16) || '特战队员';
    this.callbacks.onSettingsChanged({ ...this.settings });
    this.setMenuVisible(false);
    this.inActiveMatch = true;
    this.callbacks.onPlayOnline(
      {
        wsUrl: this.wsUrlInputEl.value.trim() || resolveDefaultWsUrl(),
        roomId: this.roomInputEl.value.trim() || 'alpha-1',
        playerName: this.settings.playerName,
        characterId: this.settings.characterId,
        weaponId: this.settings.weaponId,
      },
      { ...this.settings }
    );
  }

  setPreloadProgress(loaded: number, total: number, label: string): void {
    const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 100;
    this.preloadFillEl.style.width = `${pct}%`;
    this.preloadLabelEl.textContent =
      pct >= 100 ? '全量 3D 模型与实录音效已就绪 (100%)' : `加载战备资产 ${pct}% · ${label}`;
  }

  syncFullscreenVisual(supported: boolean, active: boolean): void {
    this.fullscreenBtnEl.disabled = !supported;
    this.fullscreenBtnEl.textContent = !supported
      ? '浏览器不支持'
      : active
        ? '退出全屏'
        : '开启全屏';
    this.fullscreenBtnEl.classList.toggle('active', active);
  }

  private notifyModalState(): void {
    this.callbacks.onModalStateChange(this.menuVisible || this.settingsVisible || this.guideVisible);
  }

  updateExternalSettings(partial: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...partial };
    this.syncUiFromSettings();
  }

  setInActiveMatch(active: boolean): void {
    this.inActiveMatch = active;
    this.returnMenuBtn.style.display = active && !this.menuVisible ? 'inline-flex' : 'none';
  }

  setMenuVisible(visible: boolean): void {
    this.menuVisible = visible;
    this.startMenuEl.style.display = visible ? 'flex' : 'none';
    if (visible) {
      this.inActiveMatch = false;
      this.returnMenuBtn.style.display = 'none';
    }
    this.notifyModalState();
  }

  isMenuVisible(): boolean {
    return this.menuVisible;
  }

  openSettings(inMatch = this.inActiveMatch): void {
    this.inActiveMatch = inMatch;
    this.settingsVisible = true;
    this.settingsModalEl.style.display = 'flex';
    this.returnMenuBtn.style.display = inMatch && !this.menuVisible ? 'inline-flex' : 'none';
    this.syncUiFromSettings();
    this.notifyModalState();
  }

  toggleEscape(): void {
    if (this.guideVisible) {
      this.guideVisible = false;
      this.guideModalEl.style.display = 'none';
      this.notifyModalState();
      return;
    }
    if (this.settingsVisible) {
      this.settingsVisible = false;
      this.settingsModalEl.style.display = 'none';
      this.notifyModalState();
      return;
    }
    if (!this.menuVisible) {
      this.openSettings(true);
    }
  }

  private syncUiFromSettings(): void {
    this.nameInputEl.value = this.settings.playerName;
    for (const [cid, btn] of this.charCards.entries()) {
      btn.classList.toggle('active', this.settings.characterId === cid);
    }
    for (const [wid, btn] of this.weaponCards.entries()) {
      btn.classList.toggle('active', this.settings.weaponId === wid);
    }
    for (const [mid, btn] of this.mapCards.entries()) {
      btn.classList.toggle('map-active', this.settings.mapId === mid);
    }

    const pct = Math.round(this.settings.masterVolume * 100);
    this.volSliderEl.value = `${pct}`;
    this.volLabelEl.textContent = `${pct}%`;
    this.muteBtnEl.textContent = this.settings.muted ? '静音: 开' : '静音: 关';
    this.muteBtnEl.classList.toggle('active', this.settings.muted);

    for (const [m, btn] of this.hudModeBtns.entries()) {
      btn.classList.toggle('active', this.settings.hudMode === m);
    }

    this.shadowsBtnEl.textContent = this.settings.shadowsEnabled ? '开启' : '关闭';
    this.shadowsBtnEl.classList.toggle('active', this.settings.shadowsEnabled);
    this.dprBtnEl.textContent = this.settings.renderScale === 'high' ? '高清 (1.5x)' : '流畅 (1.0x)';
    this.dprBtnEl.classList.toggle('active', this.settings.renderScale === 'high');
    this.shakeBtnEl.textContent = this.settings.screenShakeEnabled ? '开启' : '关闭';
    this.shakeBtnEl.classList.toggle('active', this.settings.screenShakeEnabled);
    this.minimapBtnEl.textContent = this.settings.showMinimap ? '显示' : '隐藏';
    this.minimapBtnEl.classList.toggle('active', this.settings.showMinimap);
    this.dmgNumsBtnEl.textContent = this.settings.showDamageNumbers ? '显示' : '隐藏';
    this.dmgNumsBtnEl.classList.toggle('active', this.settings.showDamageNumbers);
    this.bloodBtnEl.textContent = this.settings.bloodMistEnabled ? '开启' : '关闭';
    this.bloodBtnEl.classList.toggle('active', this.settings.bloodMistEnabled);
    this.crosshairBtnEl.textContent =
      this.settings.crosshairStyle === 'dynamic' ? '动态扩散' : '静态固定';
    this.crosshairBtnEl.classList.toggle('active', this.settings.crosshairStyle === 'dynamic');
    this.colorblindBtnEl.textContent = this.settings.colorblindMode ? '开启 (青/橙)' : '关闭 (红/蓝)';
    this.colorblindBtnEl.classList.toggle('active', this.settings.colorblindMode);
  }
}
