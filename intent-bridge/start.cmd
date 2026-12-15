@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul

REM 切换到脚本所在目录（兼容含中文与空格的路径）
pushd "%~dp0" >nul 2>nul
if errorlevel 1 goto :err_pushd

REM 检查本机是否已安装 Node.js
where node.exe >nul 2>nul
if errorlevel 1 goto :err_no_node

REM 检查 Node.js 主版本号是否 >= 22
node.exe -e "process.exit(parseInt(process.versions.node,10)>=22?0:22)" >nul 2>nul
if errorlevel 22 goto :err_low_node
if errorlevel 1 goto :err_node_exec

REM 启动 Intent Bridge 连续中文预览控制台
node.exe "%~dp0run.mjs" chat
set "IB_EXIT=%errorlevel%"
if not "%IB_EXIT%"=="0" goto :abnormal_exit

echo.
echo Intent Bridge 预览已正常结束。按任意键关闭此窗口...
pause >nul
popd
endlocal
exit /b 0

:err_pushd
echo.
echo [启动失败] 无法切换到插件所在目录，请确认文件夹已完整解压且路径可访问。
echo 处理方法：请将整个 intent-bridge 文件夹解压到本机磁盘后，重新双击 start.cmd。
echo.
pause
endlocal
exit /b 1

:err_no_node
echo.
echo [启动失败] 未检测到 Node.js 环境（找不到 node.exe）。
echo 处理方法：
echo   1. 请前往 https://nodejs.org/ 下载并安装 Node.js 22 或更高版本。
echo   2. 安装完成后关闭本窗口，重新双击 start.cmd。
echo.
pause
popd
endlocal
exit /b 1

:err_low_node
echo.
echo [启动失败] 当前 Node.js 版本过低，本工具需要 Node.js 22 或更高版本。
for /f "delims=" %%V in ('node.exe -v 2^>nul') do echo 当前检测到版本：%%V
echo 处理方法：
echo   1. 请前往 https://nodejs.org/ 升级至 Node.js 22 或更高版本。
echo   2. 升级完成后关闭本窗口，重新双击 start.cmd。
echo.
pause
popd
endlocal
exit /b 1

:err_node_exec
echo.
echo [启动失败] 无法正常执行 node.exe，请检查本机 Node.js 安装是否完整。
echo 处理方法：请重新安装 Node.js 22 或更高版本后，再双击 start.cmd。
echo.
pause
popd
endlocal
exit /b 1

:abnormal_exit
echo.
echo [异常退出] Intent Bridge 进程异常结束（退出码：%IB_EXIT%）。
echo 请查看上方中文提示信息，按任意键关闭此窗口...
pause >nul
popd
endlocal
exit /b %IB_EXIT%
