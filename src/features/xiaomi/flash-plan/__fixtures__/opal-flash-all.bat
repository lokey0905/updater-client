:: Reduced OPAL fixture. This is intentionally not a complete upstream flash script.
:: anti_version check
if exist %~dp0images\anti_version.txt (for /f "delims==" %%a in (%~dp0images\anti_version.txt) do (set CURRENT_ANTI_VER=%%a))
if [%CURRENT_ANTI_VER%] EQU [] set CURRENT_ANTI_VER=0
for /f "tokens=2 delims=: " %%i in ('fastboot %* getvar anti 2^>^&1 ^| findstr /r /c:"anti:"') do (set version=%%i)
if [%version%] EQU [] set version=0
set anticheck="antirollback check pass"
if %version% GTR %CURRENT_ANTI_VER% set anticheck="Current device antirollback version is greater than this pakcage"
echo %anticheck% | findstr /r /c:"pass" || @echo "Antirollback check error" && exit /B 1

:: product check
fastboot %* getvar product 2>&1 | findstr "opal" || @echo "Missmatching image and device" && exit /B 1

:: crc check
fastboot %* getvar crc 2>&1 | findstr /r /c:"^crc: 1" && if %errorlevel% equ 0 (
fastboot %* flash crclist %~dp0images\crclist.txt || @echo "Flash crclist error" && exit /B 1
fastboot %* flash sparsecrclist %~dp0images\sparsecrclist.txt || @echo "Flash sparsecrclist error" && exit /B 1
)

fastboot %* erase misc || @echo "Erase misc error" && exit /B 1
fastboot %* flash md1img_b %~dp0\images\md1img.img || @echo "Flash md1img_b error" && exit /B 1
fastboot %* set_active a || @echo "boot from slot a" && exit /B 1
fastboot %* oem cdms
