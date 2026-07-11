# Web Flasher 專案現況

更新日期：2026-07-11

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
- 互動式下載固定使用 `bn.d.miui.com`；其他安全 mirrors 只保留為 metadata，store 會拒絕對它們發出下載請求。
- 使用 `showSaveFilePicker()`、ReadableStream 與增量 MD5，ROM 不會整包進入記憶體。
- CORS 失敗時提供官方新分頁下載及選擇本機 TGZ，不建立大型 proxy。
- 歷史頁面若標示 `MD5: Unknown`，仍可讀取 detail、下載 TGZ 及預覽封裝；UI 會提示無可信上游校驗值，實際刷寫 preflight 仍會阻擋。

### TGZ 與 FlashPlan

- Web Worker 內串流 GZIP/TAR inventory。
- TAR reader 支援 USTAR、PAX path、GNU long name 及 512-byte alignment。
- 阻擋 traversal、絕對路徑、Windows drive path、control characters、hard/symbolic link、重複 path 與不合理大小。
- 只把六種 `flash_all*.bat/.sh` 小型腳本讀入記憶體；大型 image 只保存 path 與 size。
- BAT／SH parser 只接受明確 Fastboot allowlist，不是完整 shell interpreter。
- 未知命令、遺失 image、缺少 product assertion 或 BAT／SH 不一致都會令 FlashPlan 不可執行。
- 預覽三種模式：清除全部、保留使用者資料、清除全部並重新鎖定。

### Fastboot 執行架構

- `WebUsbFastbootTransport` 只在使用者點擊連線後動態 import fastboot.js。
- Vue component 不直接存取底層 library，也沒有任意 Fastboot command 輸入框。
- Preflight 讀取 product、unlocked、secure、current-slot、anti、is-userspace、max-download-size。
- 必須同時通過 product、Bootloader unlocked、FlashPlan executable、引用檔案完整與 TGZ MD5 驗證。
- 第二次 TGZ 解壓只掃描一次，只將所選 plan 引用的 image 寫入使用者選擇的暫存目錄。
- Operations 依腳本順序逐筆執行；任一失敗立即停止，不執行後續 flash、lock 或自動 reboot。
- fastbootd／bootloader 模式切換需要使用者重新選擇裝置，並再次確認 product。
- `flash_all_lock` 的 lock 與主要流程分離；全部主要操作成功後，仍須重讀 product、輸入 codename 並第二次明確確認。
- 提供分區進度、取消後續操作與去除 serial 的 JSON log 匯出。
- 舊 `/flash` 任意命令工具已改為 redirect，不會進入可達 bundle。

## 目前資料與執行流程

```text
names.yml
  → 機型／codename 搜尋
  → MIUI + HyperOS Fastboot Archive
  → 選擇 ROM
  → Detail Markdown
  → bn.d.miui.com 串流下載或本機 TGZ
  → MD5 驗證（若上游有提供）
  → TGZ inventory + FlashPlan preview
  → 第二次單趟提取所需 images
  → 使用者點擊連接 WebUSB Fastboot
  → preflight
  → 逐筆執行
  → 可選的獨立 lock confirmation
```

## 重要安全決策

- Catalog、detail 與機型資料只讀 GitHub Raw，不使用 Xiaomi 官方 API、GitHub API 或網站 HTML scraping。
- Codename 使用 allowlist regex，使用者不能控制完整來源 URL。
- 不使用 `v-html`，來源 HTML 只交給離線 DOMParser。
- 不執行 TGZ 內的 BAT／SH，只執行 parser 產生且通過檢查的 typed operations。
- File、FileSystem handle、WritableStream、USB device 與 image Map 不放入一般 Pinia deep-reactive state。
- 沒有可信上游 MD5 時允許下載，但不允許進入實際刷寫。
- USB permission 只在使用者明確點擊後要求。
- 正式建置的 `VITE_ENABLE_EXPERIMENTAL_FLASHING` 預設為 `false`；關閉時只保留下載、檢查與預覽，不掛載實體 Fastboot UI。
- `VITE_ENABLE_FASTBOOT_DIAGNOSTICS` 獨立控制只讀 getvar 頁面；正式建置預設關閉，開啟時也不會啟用刷寫 UI。

## 品質狀態

- `pnpm run type-check`：通過。
- `pnpm run lint`：通過。
- `pnpm run test`：24 個 test files、148 個測試通過。
- `pnpm run build`：通過，fastboot.js 產生獨立動態 chunk。
- Build 仍有兩則來自既有 `@vueuse/core` 的 Rolldown pure-annotation 警告，不影響輸出。

## 尚未完成與已知限制

- 尚未以實體裝置驗證完整 Fastboot 流程；目前執行測試使用 mock transport。
- Fastboot 唯讀診斷已具備 mock 回歸與去識別匯出，但本分支尚未取得實體裝置測試結果。
- `format`、`fastboot -w`、不同 bootloader 的回應格式、超大型 sparse image 與 fastbootd reconnect 需要受控實機測試。
- `format` 與 `fastboot -w` 已保留為可解析／可預覽 operation，但 preflight 與實際 adapter 會在完成上述驗證前拒絕執行。
- File System Access API 與 WebUSB 主要依賴 Chromium 系瀏覽器。
- 尚未加入 WebADB；未來只用於偵測 Android 模式及 reboot bootloader/fastboot，不參與 partition flash。
- Odin、Amlogic 尚未進入實作階段。
- 尚未實作下載續傳、跨重新整理 session 恢復或暫存目錄自動清理。

## 建議下一輪討論題目

1. 實體 Fastboot 測試矩陣：A-only、A/B、dynamic partitions、fastbootd、不同廠牌 USB ID。
2. `format` 與 `-w` 應如何對應 fastboot.js 1.1.6 的低階 API，哪些情況應直接標記不可執行。
3. 無上游 MD5 的歷史 ROM 是否永久禁止刷寫，或未來加入第二個可信 checksum/signature 來源。
4. 大型 TGZ 下載續傳、暫存空間預估與瀏覽器 quota UX。
5. FlashPlan 是否需要額外的 critical partition policy、anti-rollback policy 與 slot policy。
6. 實機測試完成前，Fastboot 執行 UI 是否應由 feature flag 控制。
7. WebADB 應如何保持成獨立 transport，避免擴大 Fastboot workflow 的測試面。
8. GitHub Pages production 部署後的 CORS、COOP/COEP、WebUSB browser support 提示與錯誤遙測策略。

## 可直接交給 GPT 的摘要

本專案是一個 Vue 3 + TypeScript 的 Xiaomi Web Flasher。ROM catalog、機型搜尋、MIUI/HyperOS 合併、地區/OS UI、Fastboot detail parser、`bn.d.miui.com` 串流下載、增量 MD5、TGZ/TAR streaming inventory、BAT/SH allowlist FlashPlan、動態載入 fastboot.js、preflight、mock executor、reconnect、lock 二次確認與 log 匯出皆已完成。未知語法、腳本不一致、product 不符、locked bootloader、缺檔或 MD5 未驗證都會阻止刷寫。歷史 ROM 若上游 MD5 為 Unknown，仍可下載與預覽，但不開放實際刷寫。下一步重點是受控實機 Fastboot 測試、確認 `format/-w` 語意、fastbootd reconnect，以及決定實機驗證前是否用 feature flag 隱藏執行入口。
