# Web Flasher 安全政策

## 實驗功能開關

實體 Fastboot 執行尚未完成裝置矩陣驗證，正式建置必須使用：

```dotenv
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false
VITE_ALLOW_UNVERIFIED_ROM_OVERRIDE=false
VITE_ENABLE_MIFLASH_COMPATIBILITY=false
VITE_ENABLE_PHYSICAL_FASTBOOT_FLASHING=false
VITE_ENABLE_DESTRUCTIVE_FASTBOOT_OPERATIONS=false
VITE_ENABLE_BOOTLOADER_STATE_CHANGES=false
VITE_ENABLE_FASTBOOT_MODE_TRANSITIONS=false
```

所有旗標都只接受精確字串 `true`，不得透過 URL query、localStorage、console command 或隱藏按鍵繞過。Physical flags 是累加式 capability：一般實體寫入需要 experimental 與 physical 同時開啟；erase／format／wipe、Bootloader state change 與 EDL/mode transition 還需要各自旗標。UI 隱藏不是安全邊界，readiness service 與 executor 會在送出每個 operation 前再次檢查。

唯讀診斷透過 `ReadonlyFastbootProbe` facade 限制能力，Vue component 與 Pinia store 不持有完整 Fastboot transport。允許的方法只有 connect、disconnect、isConnected 與 getVariable；匯出使用固定欄位 allowlist，不包含 USB serial、USB device object 或本機路徑。

## 腳本 allowlist

BAT parser 不是完整 command interpreter。它先辨識完整 product／anti／CRC guard，再依原始行序抽取 literal：

- `fastboot getvar`
- `fastboot flash`
- `fastboot erase`
- `fastboot format`
- `fastboot -w`
- `fastboot set_active`
- `fastboot reboot [bootloader|fastboot]`
- `fastboot flashing <literal command> [literal args...]`
- `fastboot oem <literal command> <literal args...>`
- 其他 fastboot.js `runCommand()` 可表達、且不需要主機資料交換的 literal device command

註解、`echo`、`pause`、`title`、`color`、未被裝置命令使用的 `set` 與已知的失敗停止 guard 可記錄為 host no-op。未知主機行若不影響裝置操作只保留 warning；動態 Fastboot／ADB 參數、會改變裝置操作的未解析 if/for/goto/exit、會產生或修改必要 image 的主機工具，以及外部 shell／script 才成為 `unsupportedLines`，令 FlashPlan `executable=false`。瀏覽器永遠不啟動 cmd、PowerShell、主機 fastboot/adb、curl、certutil 或其他 executable。

BAT 與 SH 同時存在時，以 BAT 作為唯一 canonical execution source。SH semantic diff 會列出 BAT-only、SH-only、reordered、conflicting、assertion 與 conditional 差異並顯示警告，但不會重排或刪除 BAT operation。`format` 與 `wipe` 保留不同 typed operation，不因名稱相近而合併。

`format` 與 `fastboot -w` 維持不同 typed operation，不會簡化成 `erase userdata`。它們以及 erase、Bootloader lock/unlock、EDL、userdata/metadata wipe、critical partition flash 都是高風險 warning，而不是 parser hard block；正式 Pages 的實驗性刷寫旗標仍固定為 false。若實驗建置允許執行，精確操作會先出現在 immutable ResolvedFlashPlan 與額外確認畫面。

## Archive 安全

- 串流處理 GZIP/TAR，不將大型 ROM 放入單一 ArrayBuffer 或 Blob。
- 支援 USTAR、PAX path、GNU long name 與 512-byte alignment。
- 拒絕 traversal、絕對路徑、Windows drive path、control character、symbolic/hard link、重複 path、過長 path、過多 entry 與不合理解壓大小。
- 第一次掃描只讀取小型 `flash_all` 腳本；大型 image 只記錄 metadata。
- 第二次解壓只寫出所選 FlashPlan 引用的 image，且整個 TGZ 只掃描一次。

## 裝置預檢

實驗執行前必須：

- FlashPlan `executable=true`。
- 裝置 `product` 位於腳本 `expectedProducts`。
- `unlocked` 明確表示 Bootloader 已解鎖；unknown 或 locked 都禁止開始。
- 所有引用 image 已提取且存在。
- TGZ 為 `trusted-match`，或在獨立旗標開啟時完成 `reference-unavailable` 人工授權；`trusted-mismatch` 與 `not-calculated` 永遠阻止。
- 使用者已選擇明確腳本模式。

`secure`、`current-slot`、`anti`、`is-userspace` 與 `max-download-size` 會讀取並顯示；裝置不提供非必要值時標記 unknown。

## ROM 完整性政策

- `trusted-match`：上游提供合法 32 位 MD5 且本機計算完全相符，正常進入既有 preflight。
- `trusted-mismatch`：永久 hard block，不提供任何 override。
- `not-calculated`：尚未完成本機 MD5/SHA-256，禁止進入刷寫。
- `reference-unavailable`：只有專用建置旗標開啟、來源/大小/TGZ/腳本/image/product/unlocked/anti-rollback 等 hard checks 全部通過、三個獨立 checkbox 與 codename 確認完成後，才可繼續。
- `reference-unavailable` 永遠不能選擇 `flash_all_lock`，也不能執行 `flashing lock`、`oem lock` 或其他 relock operation。
- package anti 從 TGZ 內經大小、文字與非負整數驗證的 `images/anti_version.txt` 取得。裝置 anti 空值依 canonical BAT 語義視為 0；非空但無法解析或 `device anti > package anti` 形成不可覆寫的 hard block。
- 本機 SHA-256 只作檔案識別與去識別 log，不標示為官方驗證成功。
- 不提供全域「忽略所有安全檢查」或使用者自行輸入 checksum 的例外模式。

## ROM mirror

Parser 只接受 HTTPS、無 username/password、basename 與 TGZ filename 相同且 hostname 位於 allowlist 的 URL：

- `cdnorg.d.miui.com`
- `bkt-sgp-miui-ota-update-alisgp.oss-ap-southeast-1.aliyuncs.com`
- `bn.d.miui.com`
- `bigota.d.miui.com`
- `hugeota.d.miui.com`

站內串流只會探測已通過相同 URL 安全驗證的官方 mirror。每個候選來源先以 `Range: bytes=0-0`、`credentials: omit` 讀取 1 byte；選定後 DownloadService 才以 `Range: bytes=0-` 串流完整檔案。候選優先序由程式固定，不能由使用者 URL 控制。`bn.d.miui.com` 只作為一般瀏覽器下載 fallback；使用者重新選取 TGZ 後必須先完成增量 MD5，才會進入 archive inspection。專案不建立大型 CORS proxy。

下載暫停後只允許以已寫入 offset 發出新的 Range request；續傳 response 必須是 HTTP 206，若可讀取 `Content-Range` 則起點也必須完全相符。取消、續傳失敗或 MD5 不符時會盡力清空部分檔案，且不會將未驗證 TGZ 交給 archive inspection。

## WebUSB 權限

- fastboot.js 使用 dynamic import。
- WebUSB permission 只可由使用者點擊「連接 Fastboot 裝置」觸發。
- Catalog、detail、download、archive inspection 與 FlashPlan preview 不可要求 USB 權限。
- 沒有任意 Fastboot console 或 raw command 輸入框。
- 初次 transport 建立與 `requestDevice()` 只能是「連接 Fastboot 裝置」按鈕的直接結果；fastbootd／bootloader reconnect 也必須由重新連接按鈕觸發。頁面載入、watcher 與背景程序不得要求權限。

## Browser session 與確認 token

- Physical session input 必須引用完成 integrity／inspection 的同一個 `File`；同名或相同大小的另一個 File 不能沿用 evidence。
- `fileToken` 必須與 `RomArchiveIntegrityEvidence` 完全相同，inspection 必須包含所選 mode 對應的 canonical BAT。
- Confirmation 只能由 `PhysicalFastbootUiOrchestrator` 對目前 dry-run result 簽發，並同時綁定 `fileToken` 與 immutable plan hash。重建物件、localStorage、URL query 或舊 confirmation 都不能放行 executor。
- 重新選 ROM/TGZ、切換 mode、重新掃描、evidence 或 parser plan 改變、裝置斷線及 product 改變都會清除 dry-run、confirmation 與暫存 image。
- Vue component 不持有 transport，也不直接呼叫任何 Fastboot write API；Pinia 只保存可序列化 UI state。

## 執行、錯誤與重新鎖定

Physical dry-run 只允許 getvar，依序完成 product、unlocked、anti、CRC、slot、fastbootd mode、image extraction、partition resolution 與 immutable plan hash。Dry-run 不會送出 flash、erase、format、wipe、set_active、OEM state change 或 reboot。

實體 executor 只接受 immutable `PhysicalResolvedFastbootPlan`；UI 無法傳入任意 command。每個 operation 必須等到 OKAY 才進入下一項，不自動重試 write operation。FAIL、timeout、disconnect 或 protocol error 會停止所有後續 operation，且不自動 reboot。取消只設定 `cancel-requested`；已送出的 operation 會等待回覆後停止，工具不會宣稱可安全中斷裝置端 data phase。

執行期間頁面會註冊 `beforeunload` 並嘗試取得 screen wake lock；wake lock 失敗只顯示警告。Reconnect 後必須重新驗證 exact product、目標 mode 與未變更的 plan hash，不能從 UI 強制略過。

`format`、`-w`、lock、unlock、critical state change 與 EDL 雖可解析及顯示，但尚未完成實體語義驗證，production capability 預設關閉。Fixture 與 mock 通過不等同實體裝置驗證。

- Operations 依腳本順序逐筆執行，上一筆成功後才進入下一筆。
- 任一 operation 失敗立即停止，不執行後續 flash、lock 或自動 reboot。
- 模式切換後必須由使用者重新選擇裝置，並再次驗證 product；fastbootd 還必須確認 `is-userspace=yes`。
- `flash_all_lock` 的 lock 從主要流程分離。只有全部主要操作成功、再次讀取 product、輸入正確 codename 並完成第二次明確確認後才可執行。

## Log 與秘密

- Log 包含 timestamp、operation index/type、partition、status、duration 與 error category。
- 預設不讀取或匯出 USB serial；匯出前也會遮蔽常見 serial 欄位格式。
- Repository 不得提交 ROM、partition image、USB dump、下載暫存、私鑰、token、cookie、`.env` 或本機 flash log。
- 真實安全問題請以 private channel 回報 repository owner，不要在公開 issue 附上裝置 serial、USB dump 或憑證。
