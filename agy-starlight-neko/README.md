# agy-starlight-neko（星喵深空星空主题 + 输入框动态 Q 版挂件）

将 **Starlight Neko** 曜石黑深空星空原生主题与 **输入框实时跟随 Q 版挂件** 打包为一个统一补丁模块，支持通过 `repatch-all.mjs` 或独立命令一键安装、升级与无损卸载。

## 包含能力

1. **曜石黑深空星空原生主题（`starlight-neko-theme`）**：
   - 自动同步真实目录至 `~/.gemini/config/plugins/starlight-neko-theme/`；
   - 深邃漆黑夜空背景（`#06070B`）、配套高对比度 WCAG AA+ 界面与代码高亮配色、2K 银河流星星空壁纸（`home.webp` 与 `chat.webp`）。
2. **输入框动态 DOM 挂件（注入 `dist/preload.js`）**：
   - 实时追踪 `[data-testid="agent-input-box"]` 输入框圆角顶边，通过 `ResizeObserver` + `MutationObserver` 零延迟跟随；
   - **永不遮挡**：输入框多行输入或粘贴图片变高时，哈基米实时随顶边上移；
   - **100% 凝实**：独立于壁纸图层，即使开启「强对比度」也不受 55% 遮罩影响，小爪子自然搭在输入框靠右上沿；
   - **无打扰**：`pointer-events: none`，低层级 `z-index: 15` 绝不挡弹窗/菜单/周期表，切到设置/插件页时自动隐藏。

## 注入标记

- `dist/preload.js`：`/*AGY-STARLIGHT-NEKO-BEGIN*/ ... /*AGY-STARLIGHT-NEKO-END*/`

## 常用命令

```bash
npm.cmd test
npm.cmd run check
npm.cmd run dry
npm.cmd run patch
npm.cmd run restore
```
