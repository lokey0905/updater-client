# Web Flasher — Xiaomi Fastboot ROM Browser

Web Flasher 是以 Vue 3、TypeScript、Pinia 與 Vite 開發的瀏覽器韌體工具。目前可搜尋 Xiaomi 機型、瀏覽歷史 Fastboot ROM、串流下載與檢查 TGZ，並預覽經安全正規化的 `flash_all` 計畫。實體 Fastboot 執行仍屬實驗功能，正式建置預設關閉。

## 已完成功能

- 從 XiaomiFirmwareUpdater `data/names.yml` 建立機型索引，可搜尋名稱或 codename。
- 合併 MIUI／HyperOS Archive，只保留 Fastboot ROM。
- 從版本碼辨識 Global、China、EEA、India、Taiwan 等地區。
- 地區與 OS 本機篩選、URL query 保存、手機卡片、桌面表格與每次 20 筆版本。
- 讀取 Fastboot detail card，解析 `.tgz` filename、MD5、mirror 與 changelog。
- 歷史版本的上游 MD5 若為 `Unknown`，仍允許下載與預覽，但會提醒且不開放實際刷寫。
- 僅接受 HTTPS、白名單 hostname、相同 basename 且無 credentials 的下載 URL。
- 上游 mirrors 仍會接受安全解析，但互動式下載固定使用 `bn.d.miui.com`，避免其他限速來源。
- `showSaveFilePicker()` 後使用 `ReadableStream` 分塊寫入，並以增量 MD5 驗證。
- CORS 不允許程式讀取時，可開啟官方下載並選擇本機 TGZ。
- 串流掃描 USTAR／PAX／GNU TAR，只將小型 `flash_all` 腳本讀入記憶體。
- 解析 BAT／SH 允許清單並比較一致性，未知語法、缺檔或不一致時禁止執行。
- 第二次單趟串流只提取所選 FlashPlan 引用的 image。
- Fastboot 套件動態載入，執行前檢查 product、unlocked、MD5、計畫與映像。
- 分區操作依序執行、失敗立即停止；lock 需要刷寫全數成功後再次檢查與確認。
- 進度、取消與預設不含 USB serial 的 JSON log 匯出。

WebUSB 權限只會由使用者點擊「連接 Fastboot 裝置」後要求。FlashPlan parser 不會直接執行 BAT／SH；實驗流程只會執行經過標準化、預檢且由使用者確認的操作。未知命令、BAT／SH 不一致、product 不符、locked bootloader、缺少映像或 MD5 未驗證都會阻止執行。Fastboot 實體裝置流程尚未完成驗證，WebADB、Odin 與 Amlogic 不在目前實作範圍。

`format` 與 `fastboot -w` 目前保留為不同 FlashPlan operation，可解析與預覽；在實體裝置語義驗證完成前，preflight 與 WebUSB adapter 都會拒絕執行。

完整安全政策請參閱 [Security](docs/SECURITY.md)。

## 開發環境

- Node.js 22
- pnpm 11

```bash
pnpm install --frozen-lockfile
pnpm run dev
```

開發頁面預設位於 `http://localhost:5173/#/xiaomi/roms`。

```bash
pnpm run type-check
pnpm run lint
pnpm run test
pnpm run build
```

Xiaomi 功能不依賴 `VITE_API_HOSTNAME`；未設定舊 LineageOS API 變數仍可開發、測試及建置。

## 支援瀏覽器

- ROM 搜尋、metadata 與 FlashPlan 預覽：現代 Chromium、Firefox、Safari。
- 串流儲存與暫存目錄：需要 File System Access API，建議使用最新版 Chromium、Chrome 或 Edge。
- 實驗性 WebUSB Fastboot：需要支援 WebUSB 的 Chromium 系瀏覽器、安全來源（HTTPS 或 localhost）及桌面作業系統。

不支援 WebUSB 或 File System Access API 時，ROM catalog 仍可使用，下載可退回官方新分頁與本機 TGZ 選擇。

## Feature flags

正式建置預設：

```dotenv
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false
VITE_BASE_PATH=/
```

- `VITE_ENABLE_FASTBOOT_DIAGNOSTICS=true`：只開放連線、逐項讀取 getvar 與去識別 JSON 匯出，不需要啟用刷寫。
- `VITE_ENABLE_EXPERIMENTAL_FLASHING=false`：保留 ROM 查詢、下載、MD5、TGZ inventory 與 FlashPlan preview，但不顯示實體刷寫 UI。
- `VITE_ENABLE_EXPERIMENTAL_FLASHING=true`：顯示「實驗性 Fastboot 刷寫」，仍必須通過既有 product、unlocked、MD5、檔案與計畫 preflight。

本機唯讀實機測試建議使用：

```dotenv
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=true
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
```

旗標只在 Vite 建置時由環境變數決定，不能透過 URL query、localStorage 或 console 開啟。範例設定見 [`.env.example`](.env.example)。

## XiaomiFirmwareUpdater 設定

預設來源：

```text
XiaomiFirmwareUpdater/xmfirmwareupdater.github.io@master
```

部署者可在建置時覆寫：

```dotenv
VITE_XFU_REPO_OWNER=XiaomiFirmwareUpdater
VITE_XFU_REPO_NAME=xmfirmwareupdater.github.io
VITE_XFU_REPO_REF=master
VITE_XFU_RAW_BASE_URL=https://raw.githubusercontent.com
```

應用不使用 Xiaomi 官方 ROM API、GitHub API 或網站 HTML scraping。

## 資料來源與 attribution

ROM metadata is sourced from the open-source [XiaomiFirmwareUpdater/xmfirmwareupdater.github.io](https://github.com/XiaomiFirmwareUpdater/xmfirmwareupdater.github.io) repository.

ROM 檔案由解析出的 Xiaomi 官方 mirror 提供；網頁下載固定使用 `bn.d.miui.com`。本專案會驗證 URL 與 MD5，但不擁有或修改 ROM。

## 瀏覽器下載行為

串流儲存需要支援 File System Access API 的瀏覽器。Mirror 若封鎖跨來源 JavaScript，畫面會提供官方新分頁下載與本機 TGZ 選擇；專案不建立大型 CORS proxy。

上游有 MD5 時，下載完成代表 TGZ MD5 符合來源資料；上游標示 `Unknown` 時只計算本機 MD5，不宣稱驗證成功。開始刷寫前仍須重新選擇本機 TGZ、串流驗證、檢查腳本、提取映像、連接裝置並通過預檢。

## 部署

GitHub Pages workflow 使用：

```dotenv
VITE_BASE_PATH=/updater-client/
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false
```

預期網址：

```text
https://<user>.github.io/updater-client/#/xiaomi/roms
```

Cloudflare Pages 或自訂 domain 可使用 `VITE_BASE_PATH=/`。Router 採 hash history，不需要 SPA rewrite。

更多設計請參閱 [Architecture](docs/ARCHITECTURE.md)、[Project Status](docs/PROJECT_STATUS.md) 與 [Roadmap](docs/ROADMAP.md)。
