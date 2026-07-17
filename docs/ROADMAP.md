# Web Flasher Roadmap

## 已完成 — ROM Browser 與安全下載

- 機型名稱／codename 搜尋與鍵盤 combobox。
- MIUI／HyperOS Fastboot Archive、地區與 OS 瀏覽。
- URL query、selected ROM、手機卡片與 20 筆分頁。
- Fastboot detail filename、MD5、mirror、changelog parser。
- File System Access 串流下載、增量 MD5 與 CORS／本機檔 fallback。

## 已完成 — TGZ inventory 與 FlashPlan preview

- 對本機 TGZ 做 GZIP/TAR 串流 inventory。
- 限制 entry 數量、路徑長度與總解壓大小，拒絕 path traversal。
- 解析 `flash_all.bat`、`flash_all_except_storage.bat`、`flash_all_lock.bat`。
- 將允許的命令轉成可預覽、可驗證的 FlashPlan。
- BAT 是唯一 canonical execution source；SH 只做 semantic diff。未知 BAT/Fastboot 語法仍阻止執行，已知差異以 warning/high-severity warning 顯示。
- 只解析腳本內容，不執行 archive 內的 script。

## 已實作、待實體裝置驗證 — Fastboot

- 使用者明確操作後才要求 WebUSB permission。
- 動態 import fastboot.js，讀取 product、unlocked、secure、slot、anti、is-userspace 與 max-download-size。
- 第二次單趟串流提取、mock transport、依序執行、失敗停止、進度與去識別 log。
- 將 bootloader lock 延後到 product 重查、codename 輸入與第二次明確確認之後。
- Physical readiness report 與只讀 dry-run：裝置 preflight、CRC resolve、image extraction、partition resolution、immutable plan hash。
- 四層 runtime capability gate、序列 executor、cancel-requested、fastbootd reconnect product/hash revalidation。
- OPAL 與 Cepheus fixture 可建立 physical dry-run plan；尚未代表實體刷寫成功。
- Physical runtime 已接入六步驟 browser UI，使用真實 File/evidence/inspection/plan、使用者手勢 WebUSB 連線、final plan table、fileToken+plan hash confirmation、進度、停止、reconnect、wake lock 與去識別 log。

## 下一階段 — 分階段實體 Fastboot 驗證與 WebADB

- 先以受控測試裝置驗證 bootloader/fastbootd reconnect 與各廠牌回應差異。
- 依 `PHYSICAL_FASTBOOT_VALIDATION.md` 從唯讀 diagnostics、dry-run、單一計畫內 operation 開始，不直接測完整 flash_all。
- 實作 `adb reboot bootloader`／`adb reboot fastboot`，ADB 不參與 partition flash。
- ADB 使用者操作後才動態 import Yume 套件。

## Samsung Odin 與 Amlogic

- 動態 import libmjolnir，加入 PIT 預檢與 BL/AP/CP/CSC。
- 動態 import libamlburn，沿用 FirmwareSource、FlashTransport 與 FlashWorkflow 邊界。
