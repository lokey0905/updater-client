# Web Flasher — Xiaomi Fastboot ROM Browser

Web Flasher 是以 Vue 3、TypeScript、Pinia 與 Vite 開發的瀏覽器韌體工具。目前可搜尋 Xiaomi 機型、瀏覽歷史 Fastboot ROM、串流下載與檢查 TGZ，並預覽經安全正規化的 `flash_all` 計畫。實體 Fastboot 執行仍屬實驗功能，正式建置預設關閉。

## 已完成功能

- 從 XiaomiFirmwareUpdater `data/names.yml` 建立機型索引，可搜尋名稱或 codename。
- 合併 MIUI／HyperOS Archive，只保留 Fastboot ROM。
- 從版本碼辨識 Global、China、EEA、India、Taiwan 等地區。
- 地區與 OS 本機篩選、URL query 保存、手機卡片、桌面表格與每次 20 筆版本。
- 讀取 Fastboot detail card，解析 `.tgz` filename、MD5、mirror 與 changelog。
- 歷史版本的上游 MD5 若為 `Unknown`，會標記為 `reference-unavailable`；只有建置時明確啟用人工授權、完成本機 MD5/SHA-256 與全部不可覆寫預檢後，才可繼續非 lock 模式。
- 僅接受 HTTPS、白名單 hostname、相同 basename 且無 credentials 的下載 URL。
- 上游 mirrors 會先經安全解析；站內下載以 1 byte Range request 逐 ROM 探測 CORS，優先使用 `cdnorg.d.miui.com`，再由可讀取的官方鏡像執行單一 `Range: bytes=0-` 串流。瀏覽器下載 fallback 固定使用 `bn.d.miui.com`。
- 使用者只需選擇一次 ROM 工作目錄；之後以 `ReadableStream` 分塊寫入該目錄，並以增量 MD5 與 SHA-256 計算完整性證據。
- 站內串流可暫停與繼續；暫停會中止目前 response 並保存已寫入位元組，繼續時使用 HTTP Range 續傳，同時顯示滑動平均速度與預估剩餘時間。
- 下載完成後直接將工作目錄中的 `File` 交給 TGZ inventory 與 FlashPlan 預覽；手動選擇的 TGZ 會先完成增量 MD5，再進入相同流程。
- CORS 不允許程式讀取時，可開啟官方下載並選擇本機 TGZ。
- 串流掃描 USTAR／PAX／GNU TAR，只將小型 `flash_all` 腳本讀入記憶體。
- 以 `flash_all*.bat` 作為唯一 canonical execution source，抽取 literal Fastboot 操作並辨識 product、anti-rollback 與 CRC guard；SH 只提供 semantic diff 與人工審查警告。
- 第二次單趟串流只提取所選 FlashPlan 引用的 image。
- Fastboot 套件動態載入，執行前檢查 product、unlocked、MD5、計畫與映像。
- Physical runtime 已接入瀏覽器六步驟 UI：真實 `File`／integrity evidence／inspection／ParsedFlashPlan 會組合成 session input，完成使用者手勢連線、唯讀 dry-run、immutable plan 審查、風險確認、進度、停止與 reconnect 畫面。
- 執行確認由 orchestration service 建立，並同時綁定目前 `fileToken` 與 `ResolvedFlashPlan hash`；重新選檔、切換模式、重新掃描或斷線都會使確認失效。
- 分區操作依序執行、失敗立即停止；lock 需要刷寫全數成功後再次檢查與確認。
- 進度、取消與預設不含 USB serial 的 JSON log 匯出。

WebUSB 權限只會由使用者點擊「連接 Fastboot 裝置」後要求。FlashPlan parser 不會直接執行 BAT／SH；實驗流程只會執行經過標準化、預檢且由使用者確認的操作。checksum mismatch、未知 BAT/Fastboot 命令、product 不符、locked bootloader、anti-rollback failure 或缺少映像都會永久阻止執行。BAT／SH 差異會顯示為 warning/high-severity warning，但不會改寫 canonical BAT 的操作或順序。Fastboot 實體裝置流程尚未完成驗證，WebADB、Odin 與 Amlogic 不在目前實作範圍。

`format` 與 `fastboot -w` 保留為不同 FlashPlan operation，不會簡化成 `erase userdata`。它們與 erase、unlock、EDL、critical partition 等高風險操作都會在最終 ResolvedFlashPlan 中明列，且只在實驗性刷寫建置內經額外確認後執行。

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
VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE=false
VITE_ENABLE_MIFLASH_COMPATIBILITY=false
VITE_ENABLE_PHYSICAL_FASTBOOT_FLASHING=false
VITE_ENABLE_DESTRUCTIVE_FASTBOOT_OPERATIONS=false
VITE_ENABLE_BOOTLOADER_STATE_CHANGES=false
VITE_ENABLE_FASTBOOT_MODE_TRANSITIONS=false
VITE_BASE_PATH=/
```

- `VITE_ENABLE_FASTBOOT_DIAGNOSTICS=true`：只開放連線、逐項讀取 getvar 與去識別 JSON 匯出，不需要啟用刷寫。
- `VITE_ENABLE_EXPERIMENTAL_FLASHING=false`：保留 ROM 查詢、下載、MD5、TGZ inventory 與 FlashPlan preview，但不顯示實體刷寫 UI。
- `VITE_ENABLE_EXPERIMENTAL_FLASHING=true`：顯示「實驗性 Fastboot 刷寫」，仍必須通過既有 product、unlocked、MD5、檔案與計畫 preflight。
- `VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE=true`：只對 `reference-unavailable` 開放三重確認與 codename 輸入；不會覆寫 checksum mismatch、來源、大小、TGZ、腳本、image、product、解鎖或 anti-rollback 阻擋，也永遠禁止 lock。
- `VITE_ENABLE_MIFLASH_COMPATIBILITY=true`：BAT 為唯一 canonical source，採 permissive parser + constrained executor。所有純字面 OEM／Fastboot 裝置命令可進入預覽與風險確認；動態參數、會改變裝置操作的未解析控制流程、必要主機執行、缺檔或 preflight 失敗仍是 hard block。
- `VITE_ENABLE_PHYSICAL_FASTBOOT_FLASHING=true`：與 `VITE_ENABLE_EXPERIMENTAL_FLASHING=true` 同時開啟時，允許一般 image flash、set_active、reboot 及經確認的 literal OEM；service 與 executor 都會再次檢查。
- `VITE_ENABLE_DESTRUCTIVE_FASTBOOT_OPERATIONS=true`：額外允許 erase、format、`-w` 與 userdata／metadata 覆寫，仍需 destructive confirmation。
- `VITE_ENABLE_BOOTLOADER_STATE_CHANGES=true`：額外允許 lock／unlock／critical lock state change，仍需獨立二次確認。
- `VITE_ENABLE_FASTBOOT_MODE_TRANSITIONS=true`：額外允許 EDL 等特殊模式切換，仍需獨立確認。

實體 Fastboot runtime 雖已接入 UI，仍未完成裝置矩陣驗證。Fixture、mock、type-check 與 production build 通過不代表任何實體分區已驗證安全。工具不會啟動主機端 `fastboot.exe`、`adb.exe`、cmd、PowerShell 或 archive 內腳本；所有裝置寫入只能經由 `PhysicalFastbootUiOrchestrator`、`PhysicalFastbootExecutor` 與動態載入的 fastboot.js／WebUSB adapter，且不提供任意 Fastboot console。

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

ROM 檔案由解析出的 Xiaomi 官方 mirror 提供；站內串流優先使用 `cdnorg.d.miui.com`，但會依每個 ROM 物件的實際 CORS 結果改用其他白名單鏡像。一般瀏覽器下載使用 `bn.d.miui.com`。本專案會驗證 URL 與 MD5，但不擁有或修改 ROM。

## 瀏覽器下載行為

串流儲存需要支援 File System Access API 的瀏覽器。下載前以 CORS safelisted 的 `Range: bytes=0-0` 依優先序探測官方鏡像；選定後以 Range request 串流。暫停會提交目前的部分檔案，繼續時以 `Range: bytes=<offset>-` 續寫；來源若沒有回傳 `206 Partial Content` 就拒絕接續，以免形成損壞檔案。CORS 可能依 ROM 物件不同，替代鏡像也可能限速；全部不可讀時提供 `bn.d.miui.com` 新分頁下載與本機 TGZ 選擇，專案不建立大型 CORS proxy。

上游有 MD5 時，下載完成代表 TGZ MD5 符合來源資料；上游標示 `Unknown` 時會計算本機 MD5 與 SHA-256，但不宣稱官方驗證成功。人工授權只在獨立建置旗標開啟時可用，且不能用 URL、localStorage 或單一 checkbox 繞過。

## 部署

GitHub Pages workflow 使用：

```dotenv
VITE_BASE_PATH=/updater-client/
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false
VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE=false
VITE_ENABLE_MIFLASH_COMPATIBILITY=false
```

預期網址：

```text
https://<user>.github.io/updater-client/#/xiaomi/roms
```

Cloudflare Pages 或自訂 domain 可使用 `VITE_BASE_PATH=/`。Router 採 hash history，不需要 SPA rewrite。

更多設計請參閱 [Architecture](docs/ARCHITECTURE.md)、[Project Status](docs/PROJECT_STATUS.md) 與 [Roadmap](docs/ROADMAP.md)。
