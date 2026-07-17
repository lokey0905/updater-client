# Physical Fastboot 人工驗證計畫

此文件只描述人工測試順序。CI、Vitest 與 Codex 不連接 WebUSB 裝置，也不執行實體 Fastboot write。任何 partition 都不得描述為「絕對安全」。

每個階段都必須使用自行持有、可恢復的開發裝置，並記錄裝置 `product`、ROM filename/version、瀏覽器版本、作業系統、ResolvedFlashPlan hash、結果、是否需要恢復及去識別錯誤 log。不得記錄 USB serial、IMEI、帳號或本機完整路徑。

## 階段 0：測試準備

- Bootloader 已由裝置所有者預先解鎖；工具不得自動解鎖。
- ROM 與 product assertion 完全匹配。
- 保存完整官方 ROM、現有資料備份與可用恢復路徑。
- 使用穩定 USB 線、USB port 與供電。
- Physical、destructive、Bootloader state 與 mode transition flags 依階段最小化開啟。

## 階段 1：唯讀 diagnostics

- 只讀取 product、unlocked、current-slot、slot-count、anti、crc、is-userspace。
- 驗證 chooser 取消、斷線及 unsupported getvar 分類。
- 不執行 reboot、OEM 或任何 write。

## 階段 2：Physical dry-run

- 完成 integrity evidence 與 archive inspection。
- 連接裝置並執行唯讀 preflight。
- 僅提取 resolved branch 引用的 image。
- 審查 script partition、resolved transport partition、image size 與 plan hash。
- 確認 physical execution flag 關閉時仍不可能送出 write。
- 在 UI Step 1 確認 File、版本、codename、integrity 與 canonical BAT；Step 2 只由按鈕要求 WebUSB；Step 3 檢查逐階段狀態；Step 4 記錄 frozen plan hash。
- 重新選擇相同檔名 TGZ、切換 mode 或重新掃描後，確認舊 dry-run 與 confirmation 已失效。

## 階段 3：已知 literal OEM

- 只從 immutable plan 選擇已知 literal OEM，例如 `oem cdms`。
- 顯示 exact command、source script/line 與風險分類。
- 不執行 image flash；FAIL、timeout 或 disconnect 必須停止。

## 階段 4：單一計畫內 operation

- Developer physical validation mode 只能選擇已存在於 immutable plan 的 operation。
- 不允許修改 partition、image、slot 或 command。
- 選擇已評估且可恢復的 operation；不鎖 Bootloader。
- 單一 operation 成功不等同完整 ROM 刷寫驗證。

## 階段 5：Fastbootd reconnect

- 從計畫內的 `reboot fastboot` 進入 reconnect。
- 使用明確使用者手勢重新授權裝置。
- 重新確認 product、is-userspace 與未變更的 plan hash。
- 不同 product 或逾時必須停止。
- Reconnect UI 出現前不得再次觸發 chooser；使用者按下「重新連接裝置」後才可 requestDevice。

## 階段 6：受控 clean-all

- 只使用 product 完全相符且完整性通過的官方 ROM。
- 先驗證所有 image、partition resolution 與 operation order。
- 不執行 lock。
- 在 format／`-w` 尚未單獨驗證前，不開啟 destructive capability。

## 階段 7：Format 與 `-w` 語義

- 分別驗證 format 與 `-w`；不得把兩者簡化為相同 erase。
- 記錄 bootloader／fastbootd 差異、回覆、userdata/metadata 結果與恢復需求。
- 完成前 production capability 維持關閉。

## 階段 8：flash_all_lock

- 最後才驗證 Bootloader lock。
- 所有 flash／erase／format 必須先成功。
- 重新讀取 product，輸入 codename 並完成獨立二次確認。
- 任何較早 operation 失敗時不得執行 lock 或自動 reboot。
