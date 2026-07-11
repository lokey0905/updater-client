# Web Flasher 架構

## 責任邊界

`updater-client` 是唯一 Vue 前端，負責搜尋、metadata、下載狀態與未來刷機工作流程。`lokey0905/fastboot.js`、`lokey0905/libmjolnir`、`lokey0905/libamlburn` 是底層 protocol fork；目前功能沒有修改它們，也沒有從 Xiaomi 入口載入它們。

```text
DeviceIndexProvider ─┐
RomCatalogProvider ──┼─→ Pinia stores → ROM Browser UI
RomDetailProvider ───┘                    ↓ user click
                                  DownloadService → local TGZ
                                          ↓ second streaming pass
TGZ Inspector → FlashPlan → Preflight → FlashWorkflow → FastbootTransport
```

## 分層資料流

```text
Vue UI
  → Pinia stores
    → ROM Catalog Provider / ROM Detail Provider
    → DownloadService
    → TGZ Inspector Worker
    → FlashPlan Parser
    → Flash Session Workflow
      → FlashTransport interface
        → WebUsbFastbootTransport
          → dynamic import fastboot.js
            → WebUSB
```

Component 不直接呼叫 catalog/detail `fetch()` 或 fastboot.js。Provider、service、workflow 與 transport 分別負責資料取得、串流處理、安全決策與 protocol adapter，避免 UI 可以繞過 preflight。

## 機型索引與搜尋

`src/features/xiaomi/devices/` 讀取 XFU `data/names.yml`，使用正式 `yaml` parser 轉成小型 entry。Pinia 只保存解析結果，不保存原始 YAML。

搜尋服務將 codename、display name 與 aliases 正規化後，以完全相同、前綴、全部 token 與部分包含分級排序，最多回傳 12 筆。合法但索引不存在的 codename 仍可直接進入 Catalog Provider。

## ROM Catalog

`src/features/xiaomi/catalog/` 驗證 codename 後，同時讀取 MIUI／HyperOS GitHub Raw Archive。Parser 只接受 Fastboot row，並由版本尾碼優先辨識地區。地區、OS、分頁及 selected ROM 都是本機衍生狀態，不會重新取得 Archive。

Component 不直接呼叫 `fetch()`；來源 HTML 只在離線 `DOMParser` 中解析，不使用 `v-html` 或執行 script。

## ROM Details

`src/features/xiaomi/rom-details/` 只在使用者點擊後讀取 `pages/{miui,hyperos}/updates/<codename>/<version>.md`。Parser 逐 card 檢查 `Type`，只解析相同版本的 Fastboot card，避免誤取 Recovery ZIP。

安全規則包括：

- filename 必須是 `.tgz`。MD5 有提供時必須是 32 位十六進位；歷史資料明確標示 `Unknown` 時以 `null` 保存並顯示提醒，不誤判為來源格式損壞。
- URL protocol 必須是 HTTPS，不能有 username/password。
- hostname 必須位於固定 Xiaomi mirror allowlist。
- URL basename 必須與 filename 完全相同。

Parser 保留所有通過 allowlist 的上游 mirror metadata；真正的 DownloadService 呼叫另有一層限制，只接受 `bn.d.miui.com`。因此即使 UI 或呼叫端傳入其他合法但會限速的 mirror，store 也會在發出網路請求前拒絕。

缺少上游 MD5 的歷史 TGZ 仍可串流下載，應用會計算檔案 MD5 供記錄，但不宣稱已完成可信比對。這類檔案可做 inventory 與 FlashPlan preview，無法通過實際刷寫 preflight。

## 串流下載

`src/core/download/` 對 feature 提供通用 DownloadService。Browser 實作先呼叫 `showSaveFilePicker()`，再 `fetch()` ReadableStream；每個 chunk 直接寫入本機並更新增量 MD5，沒有 `arrayBuffer()` 或 `blob()`。

File handle 與 writable 只存在 runtime method scope。Pinia 保存純 progress/result；本機 `File` 使用 `shallowRef`。`node-forge` 只在開始下載後動態 import，因此一般 ROM 瀏覽不載入 MD5 chunk。

瀏覽器無法區分 CORS 與部分網路 TypeError；此情況不建立大型 proxy，而是提供安全 mirror 的官方新分頁下載與本機 TGZ fallback。

## TGZ inventory 與 FlashPlan

`src/features/xiaomi/package/` 使用 `File.stream()`、`DecompressionStream` 與逐塊 TAR reader。Reader 支援 USTAR、PAX path、GNU long name 與 512-byte alignment；拒絕 traversal、絕對路徑、Windows drive path、link、重複 path 與不合理大小。第一次掃描只將六種 `flash_all` 小型腳本讀入記憶體，大型 image 只保留 path 與 size。

`src/features/xiaomi/flash-plan/` 是允許清單 parser，不是 CMD 或 shell interpreter。未知且可能影響刷寫流程的語法、遺失 image、缺少 product assertion 或 BAT／SH 不一致都會使 `executable=false`。

`format` 與 `wipe` 保留原始 typed semantics，不互相轉換。由於 fastboot.js 1.1.6 沒有已在本專案完成實體驗證的通用 host-side 映射，preflight 與 `WebUsbFastbootTransport` 現階段都拒絕執行這兩類操作；preview 仍會如實呈現。

## Fastboot adapter 與執行工作階段

`WebUsbFastbootTransport` 是 `@lineageos-infra/android-fastboot@1.1.6` 的 adapter，套件只在使用者按下連線按鈕後動態 import。Vue component 不直接呼叫 fastboot.js，也沒有任意 Fastboot command 輸入框。

執行前必須同時通過 product、unlocked、FlashPlan、提取檔案與 TGZ MD5 檢查。第二次 TGZ 解壓只掃描一次，將所選計畫引用的 image 串流寫入使用者選定的暫存目錄；`File` 與 `Map<string, File>` 保存在非 reactive runtime session。

Executor 逐筆等待成功後才進入下一筆，失敗立即停止。`flash_all_lock` 的 lock 從主要流程切開，只有所有主要操作成功、再次檢查 product、輸入 codename 並第二次確認後才執行。Log 預設不包含 USB serial。

舊 `/flash` 工具含任意命令輸入，與 FlashPlan allowlist 不相容，因此路由只保留相容 redirect，不會載入舊工具 bundle；舊程式碼暫時保留，避免在此階段擴大重構。

實體 Fastboot UI 另受 `VITE_ENABLE_EXPERIMENTAL_FLASHING` 建置旗標控制。預設 `false` 時，FlashPlan preview 仍可使用，但 `XiaomiFlashSessionPanel` 不會掛載，因此沒有可觸發 WebUSB 的操作。旗標集中在 `src/config/features.ts`，不讀取 query、localStorage 或其他 runtime override。

## Fastboot 唯讀診斷

`src/features/fastboot-diagnostics/` 與刷寫 workflow 分離。`FastbootDiagnosticService` 是唯一可建立 WebUSB adapter 的 diagnostics 模組，並立即將它包裝成 frozen `ReadonlyFastbootProbe` facade。Store 與 Vue component 只能取得 connect、disconnect、isConnected 與 getVariable，無法取得 flash、erase、format、wipe、setActive、reboot 或 lockBootloader。

必要的 product 與每個選擇性變數都獨立讀取。選擇性 getvar 失敗只會留下 error category；product 缺失或實體斷線才會令整體診斷失敗。匯出器以固定變數與欄位 allowlist 重建 JSON，不序列化 transport、USB device、serial、ROM 或本機檔案資訊。

`VITE_ENABLE_FASTBOOT_DIAGNOSTICS` 與 `VITE_ENABLE_EXPERIMENTAL_FLASHING` 彼此獨立。前者只控制 `/diagnostics/fastboot` 路由與導覽入口；正式 Pages 部署將兩者都固定為 `false`。

## Protocol adapters

`src/core/transports/`、`firmware/`、`workflow/` 與 `errors/` 定義穩定邊界。Fastboot 已有 WebUSB adapter；未來 ADB、Odin 或 Amlogic adapter 仍必須在使用者明確開始對應流程時才動態 import。Catalog、Detail、Download、TGZ inspection 與 FlashPlan preview 不會要求 USB permission。

## GitHub Pages

Router 使用 hash history，公開路徑為 `/updater-client/#/xiaomi/roms`。Vite 透過 `VITE_BASE_PATH` 設定資產 base，不要求靜態伺服器提供 SPA rewrite。

Pages workflow 固定 `VITE_ENABLE_EXPERIMENTAL_FLASHING=false` 與 `VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false`，避免尚未完成實體裝置驗證的流程出現在正式靜態部署。
