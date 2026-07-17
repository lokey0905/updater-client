# Web Flasher 專案現況

更新日期：2026-07-17

## 專案定位

`lokey0905/updater-client` 是唯一前端主專案，技術棧為 Vue 3、TypeScript、Vite、Pinia、Vue Router、Tailwind CSS、pnpm 與 Vitest。目標是將 Xiaomi Fastboot ROM 的查詢、下載、封裝檢查、FlashPlan 預覽及受控 WebUSB 執行整合在同一個瀏覽器流程。

底層 protocol 套件維持既有鎖定版本，目前使用 `@lineageos-infra/android-fastboot@1.1.6`。`fastboot.js`、`libmjolnir`、`libamlburn` fork 沒有在這些階段被修改。

## 已完成範圍

### ROM 搜尋與瀏覽

- 從 XiaomiFirmwareUpdater GitHub Raw `data/names.yml` 建立機型索引。
- 支援機型名稱、alias 與 codename 搜尋及鍵盤 combobox。
- 同時取得 MIUI／HyperOS 歷史 Archive，只解析 Fastboot row。
- 辨識 Global、China、EEA、India、Taiwan 等地區。
- 地區與 OS 篩選、URL query 保存、手機卡片、桌面表格與分段載入。
- 選取 ROM 後保存明確 selected state。

### ROM 詳細資料與下載

- 從 `pages/{miui,hyperos}/updates/<codename>/<version>.md` 找出同版本的 Fastboot card，不誤取 Recovery。
- 解析 TGZ filename、大小、日期、MD5、changelog 與官方 mirrors。
- URL 必須是 HTTPS、無 credentials、hostname 位於 allowlist，且 basename 與 TGZ filename 相同。
- 站內串流會先以 1 byte Range request 逐 ROM 探測官方鏡像，優先使用 `cdnorg.d.miui.com`；選定後以單一 `Range: bytes=0-` request 串流。`bn.d.miui.com` 只作為一般瀏覽器下載 fallback。
- 使用者只需選擇一次 ROM 工作目錄；後續以 ReadableStream 與增量 MD5 直接串流寫入，不會逐次要求另存，也不會把 ROM 整包放進記憶體。
- 站內串流支援暫停／Range 續傳，並顯示目前速度與預估剩餘時間；來源未回傳 HTTP 206 時拒絕接續。
- 工作目錄下載完成後會自動進入 TGZ inventory 與 FlashPlan 建立；瀏覽器下載後重新選取的本機 TGZ 會先完成 MD5，才進入同一流程。
- CORS 失敗時提供官方新分頁下載及選擇本機 TGZ，不建立大型 proxy。
- 歷史頁面若標示 `MD5: Unknown`，會成為 `reference-unavailable`。預設仍只開放下載與預覽；專用建置旗標開啟後，只有本機 MD5/SHA-256、大小、來源、TGZ、腳本、image、product、unlocked 與 anti-rollback 全部通過，才可進入三重人工授權，且永遠禁止 lock。

### TGZ 與 FlashPlan

- Web Worker 內串流 GZIP/TAR inventory。
- TAR reader 支援 USTAR、PAX path、GNU long name 及 512-byte alignment。
- 阻擋 traversal、絕對路徑、Windows drive path、control characters、hard/symbolic link、重複 path 與不合理大小。
- 只把六種 `flash_all*.bat/.sh` 小型腳本讀入記憶體；大型 image 只保存 path 與 size。
- BAT parser 採 literal operation extraction + known guard recognizer，不是完整 cmd.exe interpreter；BAT 是唯一 canonical execution source。
- 動態 Fastboot/OEM、遺失 image、缺少 product assertion，或會改變裝置操作的未解析 control flow 會令 FlashPlan 不可執行；literal OEM 可進入風險確認，SH mismatch 則是 advisory/high-severity semantic diff，不會改寫 BAT 順序。
- 預覽三種模式：清除全部、保留使用者資料、清除全部並重新鎖定。

### Fastboot 執行架構

- `WebUsbFastbootTransport` 只在使用者點擊連線後動態 import fastboot.js。
- Vue component 不直接存取底層 library，也沒有任意 Fastboot command 輸入框。
- Preflight 讀取 product、unlocked、secure、current-slot、anti、is-userspace、max-download-size。
- 集中 `evaluateRomFlashPolicy()` 必須同時通過完整性狀態、來源、大小、TGZ、product、Bootloader unlocked、anti-rollback、FlashPlan executable 與引用檔案完整檢查。
- 第二次 TGZ 解壓只掃描一次，只將所選 plan 引用的 image 寫入使用者選擇的暫存目錄。
- Operations 依腳本順序逐筆執行；任一失敗立即停止，不執行後續 flash、lock 或自動 reboot。
- fastbootd／bootloader 模式切換需要使用者重新選擇裝置，並再次確認 product。
- `flash_all_lock` 的 lock 與主要流程分離；全部主要操作成功後，仍須重讀 product、輸入 codename 並第二次明確確認。
- 提供分區進度、取消後續操作與去除 serial 的 JSON log 匯出。
- Physical runtime 已接入六步驟 browser UI。`PhysicalFastbootUiOrchestrator` 將同一個 File/fileToken/evidence、inspection、mode、ParsedFlashPlan 與使用者手勢建立的 transport 組成 session；Pinia 只保存可序列化 UI state。
- Dry-run 後顯示 immutable physical plan、resolved partition、image size、來源 BAT 行與 plan hash；confirmation token 同時綁定 fileToken 與 plan hash。
- UI 已提供逐階段 dry-run、獨立風險確認、operation/bytes 進度、stop-after-current、fastbootd reconnect、beforeunload、wake lock warning 與去識別 log。
- 舊 `/flash` 任意命令工具已改為 redirect，不會進入可達 bundle。

## 目前資料與執行流程

```text
names.yml
  → 機型／codename 搜尋
  → MIUI + HyperOS Fastboot Archive
  → 選擇 ROM
  → Detail Markdown
  → 選擇一次 ROM 工作目錄
  → 1 byte CORS 探測，優先 cdnorg.d.miui.com
  → 可讀取的官方 mirror Range 串流
     或 bn.d.miui.com 瀏覽器下載後選擇本機 TGZ
  → MD5 驗證（若上游有提供）
  → TGZ inventory + FlashPlan preview
  → 使用者點擊連接 WebUSB Fastboot
  → 唯讀 preflight + 第二次單趟提取所需 images
  → immutable ResolvedFlashPlan + fileToken/hash confirmation
  → feature-gated executor 逐筆執行
  → 可選的獨立 lock confirmation
```

## 重要安全決策

- Catalog、detail 與機型資料只讀 GitHub Raw，不使用 Xiaomi 官方 API、GitHub API 或網站 HTML scraping。
- Codename 使用 allowlist regex，使用者不能控制完整來源 URL。
- 不使用 `v-html`，來源 HTML 只交給離線 DOMParser。
- 不執行 TGZ 內的 BAT／SH，只執行 parser 產生且通過檢查的 typed operations。
- File、FileSystem handle、WritableStream、USB device 與 image Map 不放入一般 Pinia deep-reactive state。
- checksum mismatch 與缺少可信 checksum 是不同狀態；前者永久阻止，後者只有專用旗標與三重人工授權可放行非 lock 模式。
- USB permission 只在使用者明確點擊後要求。
- Vue component 不直接呼叫 transport write API；只有 orchestrator 可將有效 confirmation 交給 executor。
- 正式建置的 `VITE_ENABLE_EXPERIMENTAL_FLASHING` 預設為 `false`；關閉時只保留下載、檢查與預覽，不掛載實體 Fastboot UI。
- `VITE_ENABLE_FASTBOOT_DIAGNOSTICS` 獨立控制只讀 getvar 頁面；正式建置預設關閉，開啟時也不會啟用刷寫 UI。
- `VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE` 獨立且預設關閉，URL、localStorage 與單一 checkbox 都不能繞過。

## 品質狀態

- `pnpm run type-check`：通過。
- `pnpm run lint`：通過。
- `pnpm run test`：42 個 test files、318 個測試通過。
- `pnpm run build`：通過，fastboot.js 產生獨立動態 chunk。
- Build 仍有兩則來自既有 `@vueuse/core` 的 Rolldown pure-annotation 警告，不影響輸出。

## 尚未完成與已知限制

- 已完成 physical readiness report、只讀 dry-run workflow、FlashImageSource、統一 partition resolver、feature-gated executor、browser UI orchestration、confirmation token、cancel-requested、reconnect product/hash 驗證與 mock 測試。
- Production 的 physical、destructive、Bootloader state change 與 mode transition capability 預設全部關閉。
- 尚未對實體裝置執行 partition write；OPAL 與 Cepheus 目前僅為 fixture／mock dry-run 結果。
- `format`、`-w`、lock、unlock、critical state change 與 EDL 仍需依人工驗證計畫逐階段測試。

- 尚未以實體裝置驗證完整 Fastboot 流程；目前執行測試使用 mock transport。
- Fastboot 唯讀診斷已具備 mock 回歸與去識別匯出，但本分支尚未取得實體裝置測試結果。
- `format`、`fastboot -w`、不同 bootloader 的回應格式、超大型 sparse image 與 fastbootd reconnect 需要受控實機測試。
- `format` 與 `fastboot -w` 已保留為不同 typed operation；permissive policy 將其列為高風險 warning，正式 Pages 仍由關閉的實驗性刷寫旗標隔離，實驗建置則必須在 immutable ResolvedFlashPlan 中明列並確認。
- File System Access API 與 WebUSB 主要依賴 Chromium 系瀏覽器。
- 尚未加入 WebADB；未來只用於偵測 Android 模式及 reboot bootloader/fastboot，不參與 partition flash。
- Odin、Amlogic 尚未進入實作階段。
- 已支援同一頁面工作階段內的暫停與 HTTP Range 續傳；尚未支援跨重新整理 session 恢復或暫存目錄自動清理。

## 建議下一輪討論題目

1. 實體 Fastboot 測試矩陣：A-only、A/B、dynamic partitions、fastbootd、不同廠牌 USB ID。
2. `format` 與 `-w` 應如何對應 fastboot.js 1.1.6 的低階 API，哪些情況應直接標記不可執行。
3. 是否建立經人工審核的 checksum manifest，逐步降低 `reference-unavailable` 的使用需求。
4. 大型 TGZ 下載續傳、暫存空間預估與瀏覽器 quota UX。
5. FlashPlan 是否需要額外的 critical partition policy、anti-rollback policy 與 slot policy。
6. 實機測試完成前，Fastboot 執行 UI 是否應由 feature flag 控制。
7. WebADB 應如何保持成獨立 transport，避免擴大 Fastboot workflow 的測試面。
8. GitHub Pages production 部署後的 CORS、COOP/COEP、WebUSB browser support 提示與錯誤遙測策略。

## 可直接交給 GPT 的摘要

本專案是一個 Vue 3 + TypeScript 的 Xiaomi Web Flasher。ROM catalog、機型搜尋、MIUI/HyperOS 合併、地區/OS UI、Fastboot detail parser、逐 ROM CORS 探測與 Range 串流、`bn.d.miui.com` 瀏覽器 fallback、增量 MD5/SHA-256、TGZ/TAR streaming inventory、canonical BAT FlashPlan、動態載入 fastboot.js、集中 Flash policy、physical browser orchestration、mock executor、reconnect 與去識別 log 匯出皆已完成。瀏覽器 UI 會把同一個 File/fileToken/evidence 與 immutable plan hash 綁定後才可呼叫 executor；Component 不直接持有或呼叫 transport。BAT parser 已結構化 product、anti-rollback 與 CRC guard，保留 literal Fastboot 原始順序，並將 SH 差異降為人工審查警告。checksum mismatch、動態命令、product 不符、locked bootloader、anti-rollback failure 或缺檔仍永久阻止刷寫。上游 MD5 為 Unknown 時只有獨立建置旗標與三重人工授權能放行非 lock 模式；正式建置預設關閉。下一步是依人工驗證文件進行受控實機 dry-run、單一 operation 與 fastbootd reconnect，而不是直接執行完整 flash_all。
