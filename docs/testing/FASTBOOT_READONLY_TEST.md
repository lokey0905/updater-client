# Fastboot 唯讀實機測試紀錄

本文件只用於 connect、disconnect 與 allowlist getvar 診斷。測試期間不得執行 flash、erase、format、wipe、set_active、reboot、unlock 或 lock。

## 測試建置

```dotenv
VITE_ENABLE_FASTBOOT_DIAGNOSTICS=true
VITE_ENABLE_EXPERIMENTAL_FLASHING=false
```

使用 HTTPS 或 localhost 開啟 `#/diagnostics/fastboot`，並由測試人員點擊「連接 Fastboot 裝置」觸發 USB chooser。

## 測試紀錄範本

| 欄位 | 紀錄 |
| --- | --- |
| 日期 | 待填 |
| 瀏覽器及版本 | 待填 |
| 作業系統 | 待填 |
| 裝置銷售型號 | 待填 |
| Codename / product | 待填 |
| SoC | 待填 |
| 模式 | Bootloader Fastboot / fastbootd / unknown |
| Bootloader 狀態 | locked / unlocked / unknown |
| 成功讀取的變數 | 待填 |
| 不支援的變數 | 待填 |
| 連線行為 | 待填 |
| 斷線行為 | 待填 |
| 已知錯誤 | 待填 |

## 建議步驟

1. 確認 experimental flashing 為關閉，畫面沒有任何刷寫操作。
2. 檢查瀏覽器 WebUSB 與 secure context 狀態。
3. 連接處於 Bootloader Fastboot 的裝置，讀取一次資訊並匯出 JSON。
4. 重新讀取，確認相同裝置不會再次觸發寫入或重新啟動。
5. 在讀取期間拔除 USB，確認查詢停止並分類為 device-disconnected。
6. 正常中斷連線；如裝置支援 fastbootd，可在測試前由外部人工切換模式後另開一次診斷，不得由此頁面執行 reboot。

## 資料最小化

禁止在本文件、issue、commit 或匯出附件中記錄：

- USB serial 或 USB 唯一識別資訊
- IMEI
- Xiaomi／Google 或其他帳號資訊
- USB device dump
- 本機檔案路徑

若瀏覽器或外部工具顯示上述資料，請在保存紀錄前移除。診斷頁的 JSON 匯出預設只包含 product、model、allowlist Fastboot variables、瀏覽器能力、模式、錯誤分類、時間與應用版本。
