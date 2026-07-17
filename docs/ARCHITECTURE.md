# Web Flasher 架構

## 責任邊界

`updater-client` 是唯一 Vue 前端，負責搜尋、metadata、下載狀態與未來刷機工作流程。`lokey0905/fastboot.js`、`lokey0905/libmjolnir`、`lokey0905/libamlburn` 是底層 protocol fork；目前功能沒有修改它們，也沒有從 Xiaomi 入口載入它們。

```text
DeviceIndexProvider ─┐
RomCatalogProvider ──┼─→ Pinia stores → ROM Browser UI
RomDetailProvider ───┘                    ↓ user click
                         ROM workspace → DownloadService → local TGZ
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
      → PhysicalFastbootUiOrchestrator
        → File token + ResolvedFlashPlan hash confirmation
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

Parser 保留所有通過 allowlist 的上游 mirror metadata。`XiaomiStreamingMirrorSelector` 會依固定優先序，以 `Range: bytes=0-0`、`credentials: omit` 探測該 ROM 物件是否能被瀏覽器讀取；優先使用 `cdnorg.d.miui.com`，失敗時才嘗試其他白名單官方鏡像。選定後 DownloadService 固定送出單一 `Range: bytes=0-` 與 `credentials: omit`。`bn.d.miui.com` 只會成為一般瀏覽器下載連結，不能由 store 當成站內 fetch URL。

缺少上游 MD5 的歷史 TGZ 仍可串流下載，應用會計算本機 MD5 與 SHA-256，但不宣稱已完成官方驗證。`evaluateRomFlashPolicy()` 將 `trusted-match`、`trusted-mismatch`、`reference-unavailable` 與 `not-calculated` 分開處理；只有獨立旗標開啟且所有 hard checks 通過時，`reference-unavailable` 才能進入三重確認，並永遠禁止 lock。

## 串流下載

`src/core/download/` 對 feature 提供通用 DownloadService。`BrowserRomWorkspace` 只在使用者點擊時呼叫 `showDirectoryPicker()`，並在目前瀏覽器工作階段保存非 reactive directory handle。之後每次下載都在同一目錄建立 TGZ；`fetch()` 的每個 ReadableStream chunk 直接寫入本機並更新增量 MD5，沒有 `arrayBuffer()` 或 `blob()`，也不再逐次開啟另存對話框。

暫停時 DownloadService 取消目前 response、關閉 writable 以提交已寫入資料，且不繼續讀取或在記憶體緩衝。繼續時以 `Range: bytes=<已寫入位元組>-` 重新連線、要求 HTTP 206，並以 `keepExistingData` 與 `seek()` 從相同 offset 續寫。MD5 state 只保留在目前頁面 session；重新整理頁面後必須重新開始。速度以短時間滑動平均計算，ETA 只在來源提供完整大小時顯示。

Directory handle、file handle 與 writable 只存在 runtime service／method scope。Pinia 保存目錄名稱、純 progress/result；本機 `File` 使用 `shallowRef`。站內下載會在串流寫入時驗證 MD5；瀏覽器下載 fallback 重新選檔後，則先由 `BrowserFileMd5Verifier` 串流驗證。只有驗證完成後才設定 `localFile`，交給既有 TGZ Inspector 與 FlashPlan service。`node-forge` 只在開始驗證後動態 import，因此一般 ROM 瀏覽不載入 MD5 chunk。

瀏覽器無法區分 CORS 與部分網路 TypeError，而且同一 CDN 的 CORS 可依 ROM 物件不同。Selector 只讀取每個候選來源的 1 byte；全部候選均不可讀時不建立大型 proxy，而是提供 `bn.d.miui.com` 官方新分頁下載與本機 TGZ fallback。替代鏡像可能受到上游速度限制，UI 會顯示實際選定的 hostname。

## TGZ inventory 與 FlashPlan

`src/features/xiaomi/package/` 使用 `File.stream()`、`DecompressionStream` 與逐塊 TAR reader。Reader 支援 USTAR、PAX path、GNU long name 與 512-byte alignment；拒絕 traversal、絕對路徑、Windows drive path、link、重複 path 與不合理大小。第一次掃描只將六種 `flash_all` 小型腳本讀入記憶體，大型 image 只保留 path 與 size。

`src/features/xiaomi/flash-plan/` 採「permissive literal operation extraction + known guard recognizer」，不是 CMD 或 shell interpreter。`flash_all*.bat` 是唯一 canonical execution source；product、anti-rollback 與 CRC 必須通過完整模板 recognizer，已辨識區塊會記錄 source range 並從逐行 unsupported 檢查中消耗。SH 只產生 semantic diff 與警告，不會重排、刪除或取代 BAT operation。純顯示／錯誤訊息與不影響裝置操作的主機行只記錄 warning；動態裝置參數、會改變裝置操作的未解析控制流程、必要主機執行、遺失 image 或缺少 product assertion 才使 `executable=false`。

Preflight 讀取 product、anti 與 crc 後才展開 conditional，建立 frozen `ResolvedFlashPlan` 與穩定 resolution hash。UI 顯示完整最終操作清單並記錄使用者確認的 hash；實體寫入前會再次讀取裝置狀態與快速驗證檔案 evidence，但只能確認重新解析出的 hash 完全相同，不能改寫已確認的 operation list。executor 本身不查詢 crc、不重新解析腳本，也不更動 operation list。所有純字面 OEM 與其他可由 fastboot.js `runCommand()` 表達的命令都轉為 immutable typed operation；adapter 只接受分離後的 namespace、command 與 literal args，沒有任意 raw Fastboot/OEM 輸入 UI。

`format` 與 `wipe` 保留原始 typed semantics，不互相轉換。Parser 不因其風險永久阻止；它們會連同 erase、unlock、EDL、userdata／metadata wipe 與 critical partition 標記為高風險，只有 `VITE_ENABLE_EXPERIMENTAL_FLASHING=true` 的建置才顯示實體執行 UI，最終確認畫面仍會列出 canonical BAT 的精確順序與效果。

## Fastboot adapter 與執行工作階段

`WebUsbFastbootTransport` 是 `@lineageos-infra/android-fastboot@1.1.6` 的 adapter，套件只在使用者按下連線按鈕後動態 import。Vue component 不直接呼叫 fastboot.js，也沒有任意 Fastboot command 輸入框。

執行前由集中 policy 同時檢查完整性狀態、HTTPS/mirror/basename、檔案大小、TGZ、FlashPlan、提取檔案、product、unlocked 與 anti-rollback。人工授權只解除缺少可信 checksum 參考這一項，不會解除任何 hard block。TGZ Inspector 以小型文字檔限制讀取 `images/anti_version.txt`；preflight 依 canonical BAT 語義檢查 `device anti <= package anti`，真正空值視為 0，非空但無法解析或 device anti 較高時 hard block。第二次 TGZ 解壓只掃描一次，將所選計畫引用的 image 串流寫入使用者選定的暫存目錄；`File` 與 `Map<string, File>` 保存在非 reactive runtime session。

Executor 逐筆等待成功後才進入下一筆，失敗立即停止。`flash_all_lock` 的 lock 從主要流程切開，只有所有主要操作成功、再次檢查 product、輸入 codename 並第二次確認後才執行。Log 預設不包含 USB serial。

舊 `/flash` 工具含任意命令輸入，與 FlashPlan allowlist 不相容，因此路由只保留相容 redirect，不會載入舊工具 bundle；舊程式碼暫時保留，避免在此階段擴大重構。

實體 Fastboot UI 另受 `VITE_ENABLE_EXPERIMENTAL_FLASHING` 與 physical capability 建置旗標控制。預設 `false` 時，FlashPlan preview 仍可使用，但 `XiaomiPhysicalFastbootWorkflow` 不會提供實體寫入入口。`VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE` 與 `VITE_ENABLE_MIFLASH_COMPATIBILITY` 是彼此獨立且預設關閉的建置旗標。後者只改變 BAT dialect policy，不會略過 checksum、product、Bootloader、anti-rollback、archive 或 image hard checks。旗標集中在 `src/config/features.ts`，不讀取 query、localStorage 或其他 runtime override。

### Physical readiness、dry-run 與 execution

實體層分為三個邊界：`PhysicalFastbootDryRunService` 只連線與讀取 getvar，接著串流提取 resolved branch 所需 image；`FastbootPartitionResolver` 對 flash、erase、format 共用同一份 slot resolution；`PhysicalFastbootReadinessService` 重新計算 archive、plan、device 與 runtime capability。最後只有 `PhysicalFastbootExecutor` 能接受 immutable physical plan 並呼叫受限 transport API。

瀏覽器整合由 `PhysicalFastbootUiOrchestrator` 負責。它在使用者點擊連線時才建立 transport，驗證目前 `File`、`fileToken`、integrity evidence、inspection、mode 與 canonical plan 的一致性，保存非 reactive extraction directory、transport、image sources 與已簽發 confirmation。Pinia UI store 只保存連線摘要、階段、數值進度、readiness／plan 摘要、錯誤與去識別 log；不保存 `USBDevice`、`FileSystemHandle`、transport 或大型 Blob。

六步驟 UI 依序收集 ROM、連線、dry-run、計畫審查、確認與執行。Confirmation token 由 service 建立並綁定同一個 `fileToken` 與 immutable physical plan hash；重建相同 JSON、URL/localStorage、舊 checkbox 或另一個同名 File 都不能取得執行授權。Component 不包含 operation loop，也不能呼叫 `flashPartition`、`erasePartition`、`formatPartition`、`runLiteralCommand` 或 reboot。

映像以 `FlashImageSource` 表示。每個 operation 才開啟對應 Blob，並重新確認 size；不會同時載入所有 image，也不使用完整 TGZ `arrayBuffer()`。暫存來源在取消或 session reset 時清理，原始 TGZ 不會被刪除。

Resolved physical plan 同時保存 canonical script partition 與實際 transport partition。若 `has-slot:<partition>` 為 yes，resolver 必須取得 current-slot；無法取得時 hard block。Explicit `_a`/`_b` 保持 literal。確認畫面與 log 使用同一 resolved partition，SH 不參與 execution order。

fastboot.js 只在使用者操作後動態 import。Image flash 使用 `flashBlob` data phase；沒有任意 raw command UI。Literal OEM／Fastboot operation 來自 canonical BAT 並通過 parser literal validation，再由 private adapter method送出。

## Fastboot 唯讀診斷

`src/features/fastboot-diagnostics/` 與刷寫 workflow 分離。`FastbootDiagnosticService` 是唯一可建立 WebUSB adapter 的 diagnostics 模組，並立即將它包裝成 frozen `ReadonlyFastbootProbe` facade。Store 與 Vue component 只能取得 connect、disconnect、isConnected 與 getVariable，無法取得 flash、erase、format、wipe、setActive、reboot 或 lockBootloader。

必要的 product 與每個選擇性變數都獨立讀取。選擇性 getvar 失敗只會留下 error category；product 缺失或實體斷線才會令整體診斷失敗。匯出器以固定變數與欄位 allowlist 重建 JSON，不序列化 transport、USB device、serial、ROM 或本機檔案資訊。

`VITE_ENABLE_FASTBOOT_DIAGNOSTICS`、`VITE_ENABLE_EXPERIMENTAL_FLASHING` 與 `VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE` 彼此獨立。diagnostics 只控制 `/diagnostics/fastboot` 路由與導覽入口；正式 Pages 部署將三者都固定為 `false`。

## Protocol adapters

`src/core/transports/`、`firmware/`、`workflow/` 與 `errors/` 定義穩定邊界。Fastboot 已有 WebUSB adapter；未來 ADB、Odin 或 Amlogic adapter 仍必須在使用者明確開始對應流程時才動態 import。Catalog、Detail、Download、TGZ inspection 與 FlashPlan preview 不會要求 USB permission。

## GitHub Pages

Router 使用 hash history，公開路徑為 `/updater-client/#/xiaomi/roms`。Vite 透過 `VITE_BASE_PATH` 設定資產 base，不要求靜態伺服器提供 SPA rewrite。

Pages workflow 固定 `VITE_ENABLE_EXPERIMENTAL_FLASHING=false`、`VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false` 與 `VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE=false`，避免尚未完成實體裝置驗證的流程出現在正式靜態部署。
