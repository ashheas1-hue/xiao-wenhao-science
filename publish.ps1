<#
.SYNOPSIS
  一键构建《小问号科学屋》静态 PWA（dist/），支持本地预览或一键推送到 GitHub 自动上线。

.EXAMPLE
  # 仅构建 dist/ 并检查所有集数与封面
  powershell -ExecutionPolicy Bypass -File .\publish.ps1 -BuildOnly

.EXAMPLE
  # 构建并在本地浏览器预览（http://localhost:8080）
  powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Preview

.EXAMPLE
  # 构建并一键提交推送到 GitHub（触发 GitHub Actions / EdgeOne Pages 自动上线）
  powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Message "新增：为什么会打雷"
#>
param(
  [string]$Message = "",
  [switch]$BuildOnly,
  [switch]$Preview,
  [int]$Port = 8080
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $RootDir

try {
  Write-Host "[1/2] Building static PWA into dist/ ..." -ForegroundColor Cyan
  & python (Join-Path $RootDir "build_app.py")
  if ($LASTEXITCODE -ne 0) {
    throw "build_app.py failed with exit code $LASTEXITCODE."
  }

  if ($Preview) {
    Write-Host ""
    Write-Host "[Preview] Serving dist/ at http://localhost:$Port (Ctrl+C to stop)..." -ForegroundColor Green
    & python -m http.server $Port --directory (Join-Path $RootDir "dist")
    return
  }

  if ($BuildOnly) {
    Write-Host "[OK] Build-only complete." -ForegroundColor Green
    return
  }

  if (-not (Test-Path -LiteralPath (Join-Path $RootDir ".git"))) {
    Write-Host ""
    Write-Host "[Info] 本目录尚未初始化 Git 仓库。首次发布到 GitHub 只需执行以下 4 行：" -ForegroundColor Yellow
    Write-Host "  cd `"$RootDir`""
    Write-Host "  git init -b main"
    Write-Host "  git remote add origin https://github.com/<你的用户名>/<仓库名>.git"
    Write-Host "  powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Message `"初次发布小问号科学屋`""
    Write-Host ""
    Write-Host "提示：在 GitHub 仓库 Settings -> Pages -> Source 选择 'GitHub Actions' 即可自动上线；"
    Write-Host "      如果希望仓库保持私有且国内秒开，推荐把此仓库免费绑到「腾讯云 EdgeOne Pages」（构建命令 python3 build_app.py，输出目录 dist）。"
    return
  }

  Write-Host "[2/2] Checking Git branch, committing & pushing to GitHub ..." -ForegroundColor Cyan
  $Branch = (& git branch --show-current | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $Branch) { throw "Failed to detect current git branch." }
  if ($Branch -ne "main") {
    throw "Current git branch is '$Branch'; switch to 'main' before publishing so GitHub Actions deploys."
  }

  & git add -A
  if ($LASTEXITCODE -ne 0) { throw "git add failed." }

  & git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    $CommitMsg = if ($Message) { $Message } else { "Update episodes ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))" }
    & git commit -m $CommitMsg
    if ($LASTEXITCODE -ne 0) { throw "git commit failed." }
  } else {
    Write-Host "      No new file changes to commit; checking for unpushed commits..." -ForegroundColor DarkCyan
  }

  $aheadCount = (& git rev-list --count "@{u}..HEAD" 2>$null | Out-String).Trim()
  $hasUpstream = ($LASTEXITCODE -eq 0)
  if ($hasUpstream -and $aheadCount -eq "0") {
    Write-Host "[OK] 本地与远端已经完全同步，没有待推送的新提交。" -ForegroundColor Green
    return
  }

  & git push -u origin main
  if ($LASTEXITCODE -ne 0) { throw "git push failed." }

  Write-Host "[OK] 已推送到 GitHub！几十秒后安卓平板打开《小问号科学屋》即可同步新集数。" -ForegroundColor Green
} finally {
  Pop-Location
}
