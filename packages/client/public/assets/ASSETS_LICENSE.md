# 第三方开源美术与 UI 资源清单说明

本项目中 `packages/client/public/assets/` 下的所有 3D 模型、PBR 贴图、漫画风 SVG 图标与键盘键帽均来自公开开源仓库：

1. **写实特战士兵骨骼模型（`models/characters/Soldier.glb`）**
   - 来源：`mrdoob/three.js` 官方示例模型 (`examples/models/gltf/Soldier.glb`)
   - 协议：MIT / Three.js Examples
   - 用途：主角/队友/对手写实单兵（`Idle` / `Run` / `Walk` 骨骼动画），结合客户端动态漫画黑墨轮廓渲染与阵营标识。

2. **现代实弹枪械、迫击炮炮台、都市防爆路障、木箱、工业建筑与键帽图标**
   - 来源：Kenney (`kenney.nl` / `shorepine/kenney`) — Weapon Pack, Tower Defense Kit, Retro Urban Kit, Survival Kit, City Industrial Kit, Input Prompts
   - 协议：**CC0 1.0 Universal (Public Domain)**，可免费用于商业及非商业项目且无需署名。

3. **地表 PBR 柏油与混凝土贴图（`textures/asphalt_*`, `textures/concrete_*`）**
   - 来源：Poly Haven (`asphalt_floor`, `concrete_floor` 1K JPG)
   - 协议：**CC0 1.0 Universal (Public Domain)**。

4. **漫画手绘线稿武器与战术图标（`ui/icons/*.svg`）**
   - 来源：Game-Icons.net (`seiyria/gameicons-font` SVG 集合)
   - 协议：**CC BY 3.0**（作者包含 Lorc、Delapouite、sbed、Skoll 等，已在本文档中标明出处）。

5. **枪械实录、爆炸冲击、脚步与交互音效（`audio/*.mp3`）**
   - 枪械采样来源：OpenGameArt (`The Free Firearm Sound Library` — Ben Jaszczak 等；`Gunshot Sounds` — Tabasco)
   - 爆炸、物理撞击、脚步声与 UI 交互来源：Kenney (`Impact Sounds`, `Interface Sounds`, `RPG Audio`, `Sci-Fi Sounds`)
   - 协议：均为 **CC0 1.0 Universal (Public Domain)**，已按瞬态裁切标准化并转为通用 MP3 格式用于商业与非商业项目。
