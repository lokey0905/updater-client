fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *cepheus" || echo Missmatching image and device
fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *cepheus" || exit /B 1
fastboot %* flash boot %~dp0images\boot.img || exit /B 1
