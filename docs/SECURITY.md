# Web Flasher 安全政策

## 實驗功能開關

實體 Fastboot 執行尚未完成裝置矩陣驗證，正式建置必須使用：

```dotenv
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=false
```

兩個旗標彼此獨立，且只接受精確字串 `true`。不得透過 URL query、localStorage、console command 或隱藏按鍵繞過。`VITE_ENABLE_FASTBOOT_DIAGNOSTICS=true` 只掛載唯讀 getvar 頁面；不會啟用刷寫 UI。`VITE_ENABLE_EXPERIMENTAL_FLASHING=false` 時仍可查詢 ROM、下載或選擇 TGZ、驗證 MD5、掃描 archive 及預覽 FlashPlan。

唯讀診斷透過 `ReadonlyFastbootProbe` facade 限制能力，Vue component 與 Pinia store 不持有完整 Fastboot transport。允許的方法只有 connect、disconnect、isConnected 與 getVariable；匯出使用固定欄位 allowlist，不包含 USB serial、USB device object 或本機路徑。

## 腳本 allowlist

BAT／SH parser 不是完整 command interpreter，只辨識：

- `fastboot getvar`
- `fastboot flash`
- `fastboot erase`
- `fastboot format`
- `fastboot -w`
- `fastboot set_active`
- `fastboot reboot [bootloader|fastboot]`
- `fastboot flashing lock`
- `fastboot oem lock`

註解、`echo`、`pause`、`set` 與已知的失敗停止 guard 可記錄為 ignored line。任何其他可能影響流程的命令、pipeline、條件控制、Bootloader unlock 或參數格式都會成為 `unsupportedLines`，令 FlashPlan `executable=false`。

BAT 與 SH 同時存在時，標準化後的操作類型、partition、順序與檔案必須一致；不一致時禁止執行。`format` 與 `wipe` 保留不同 typed operation，不因名稱相近而合併。

雖然 parser 會辨識 `format` 與 `fastboot -w`，兩者在完成實體裝置語義驗證前只允許預覽。Preflight 會回報 `unverified-write-semantics`，WebUSB adapter 也會回報 `unsupported`；不會把它們簡化成 `erase userdata`。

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
- TGZ 已與可信上游 MD5 完成比對。
- 使用者已選擇明確腳本模式。

`secure`、`current-slot`、`anti`、`is-userspace` 與 `max-download-size` 會讀取並顯示；裝置不提供非必要值時標記 unknown。

## MD5 政策

- 上游提供合法 32 位 MD5：下載與本機 TGZ 必須串流計算並完全相符。
- 上游標示 `Unknown`：允許下載、計算本機 MD5、archive inventory 與 FlashPlan preview，但禁止實際刷寫。
- 不提供「忽略 checksum」或使用者自行輸入 MD5 的例外模式。

## ROM mirror

Parser 只接受 HTTPS、無 username/password、basename 與 TGZ filename 相同且 hostname 位於 allowlist 的 URL：

- `cdnorg.d.miui.com`
- `bkt-sgp-miui-ota-update-alisgp.oss-ap-southeast-1.aliyuncs.com`
- `bn.d.miui.com`
- `bigota.d.miui.com`
- `hugeota.d.miui.com`

互動式 DownloadService 另限制只使用 `bn.d.miui.com`；其他 mirror 只保留 metadata。CORS 失敗時提供官方新分頁及本機 TGZ fallback，不建立大型 CORS proxy。

## WebUSB 權限

- fastboot.js 使用 dynamic import。
- WebUSB permission 只可由使用者點擊「連接 Fastboot 裝置」觸發。
- Catalog、detail、download、archive inspection 與 FlashPlan preview 不可要求 USB 權限。
- 沒有任意 Fastboot console 或 raw command 輸入框。

## 執行、錯誤與重新鎖定

- Operations 依腳本順序逐筆執行，上一筆成功後才進入下一筆。
- 任一 operation 失敗立即停止，不執行後續 flash、lock 或自動 reboot。
- 模式切換後必須由使用者重新選擇裝置，並再次驗證 product；fastbootd 還必須確認 `is-userspace=yes`。
- `flash_all_lock` 的 lock 從主要流程分離。只有全部主要操作成功、再次讀取 product、輸入正確 codename 並完成第二次明確確認後才可執行。

## Log 與秘密

- Log 包含 timestamp、operation index/type、partition、status、duration 與 error category。
- 預設不讀取或匯出 USB serial；匯出前也會遮蔽常見 serial 欄位格式。
- Repository 不得提交 ROM、partition image、USB dump、下載暫存、私鑰、token、cookie、`.env` 或本機 flash log。
- 真實安全問題請以 private channel 回報 repository owner，不要在公開 issue 附上裝置 serial、USB dump 或憑證。
