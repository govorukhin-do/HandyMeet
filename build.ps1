$ErrorActionPreference='Stop'
$root=$PSScriptRoot
Set-Location -LiteralPath $root
$expected='debd6179b9948beba5c60c0944285e577f732610dd50dee1233884e4b46e3e29'
$model=Join-Path $root 'portable/Data/models/gigaam-v4-e2e-rnnt-Q8_0.gguf'
if((Get-FileHash $model).Hash -ne $expected){throw 'GigaAM Q8_0 missing or corrupt'}
if((Get-FileHash 'tools/handy-release.exe').Hash -ne 'aefe94ed92b2caa89813827fbc08e230b2809edda9c381a0f7e576353d7d437a'){throw 'Unexpected Handy binaries'}
$root=(Get-Location).Path
$env:CARGO_HOME="$root\tools\cargo"
$env:RUSTUP_HOME="$root\tools\rustup"
$env:CARGO_NET_GIT_FETCH_WITH_CLI='true'
$env:CARGO_TARGET_DIR="$root\tools\target"
$env:CARGO_PROFILE_DEV_DEBUG='0'
$env:CARGO_BUILD_JOBS='6'
$env:CMAKE_GENERATOR='Ninja'
$vc='C:\Program Files (x86)\Microsoft Visual Studio\2017\BuildTools\VC\Tools\MSVC\14.16.27023'
$sdk='C:\Program Files (x86)\Windows Kits\10'
$env:Path="$root\tools\cargo\bin;$vc\bin\Hostx64\x64;$sdk\bin\10.0.17763.0\x64;$root\tools\python\cmake\data\bin;$root\tools\python\ninja\data\bin;$root\tools\node_modules\@oven\bun-windows-x64\bin;$root\tools\official;$env:Path"
$env:LIB="$vc\lib\x64;$sdk\Lib\10.0.17763.0\um\x64;$sdk\Lib\10.0.17763.0\ucrt\x64"
$inc="$sdk\Include\10.0.17763.0"
$env:INCLUDE="$vc\include;$inc\ucrt;$inc\um;$inc\shared;$inc\winrt"
$env:CC='cl.exe'
$env:CXX='cl.exe'
$env:CMAKE_POLICY_VERSION_MINIMUM='3.5'
$env:VCToolsInstallDir="$vc\"
$env:VSCMD_ARG_TGT_ARCH='x64'
$env:VSINSTALLDIR='C:\Program Files (x86)\Microsoft Visual Studio\2017\BuildTools\'
$env:WindowsSdkDir="$sdk\"
$env:WindowsSDKVersion='10.0.17763.0\'
$env:HANDY_VC_REDIST_DIRS="$root\tools\official"
$env:CARGO_PROFILE_DEV_INCREMENTAL='false'
$env:CARGO_PROFILE_DEV_DEBUG_ASSERTIONS='false'
$env:PYTHONPATH="$root\tools\python"
$env:Path="$env:Path;$root\tools\python\bin"
$symbols=dumpbin.exe /nologo /exports tools\official\transcribe.dll|ForEach-Object { if($_ -match '^\s+\d+\s+[0-9a-fA-F]+\s+[0-9a-fA-F]+\s+(transcribe_\w+)\s*$'){ $matches[1] } }
if ($symbols.Count -lt 20) { throw "exports $($symbols.Count)" }
@('LIBRARY transcribe.dll','EXPORTS')+$symbols | Set-Content -Encoding Ascii tools\transcribe.def
lib.exe /NOLOGO /MACHINE:X64 /DEF:tools\transcribe.def /OUT:tools\official\transcribe.lib
$native="$root/tools/official".Replace('\','/')
@"
[target.x86_64-pc-windows-msvc.transcribe]
rustc-link-search = ["native=$native"]
rustc-link-lib = ["dylib=transcribe"]
runtime_dir = "$native"
module_dir = "$native"
include_dir = "$root/tools/transcribe-cpp-sys-0.6.0/include"
lib_dir = "$native"
"@.Replace('\','/')|Set-Content -Encoding ASCII tools/engine.toml
Get-Command cmake,ninja,cargo|Select-Object -ExpandProperty Source

Set-Location app
bun run build
if ($LASTEXITCODE){throw 'Frontend build failed'}
Set-Location src-tauri
cargo --config ../../tools/engine.toml build --locked --features tauri/custom-protocol --bin handy
if ($LASTEXITCODE){throw 'Windows build failed'}
Set-Location $root
Copy-Item -Path 'tools/official/*.dll' -Destination portable/
Copy-Item -Path 'app/src-tauri/resources' -Destination portable/ -Recurse -Force
Copy-Item -LiteralPath 'tools/target/debug/handy.exe' -Destination 'portable/HandyMeet.exe'
Copy-Item -LiteralPath 'app/LICENSE' -Destination 'portable/Handy-LICENSE.txt'
Copy-Item -LiteralPath 'tools/transcribe-cpp-sys-0.6.0/LICENSE' -Destination 'portable/transcribe-LICENSE.txt'
Copy-Item -LiteralPath 'tools/transcribe-cpp-sys-0.6.0/THIRD-PARTY-LICENSES.md' -Destination 'portable/transcribe-THIRD-PARTY-LICENSES.md'
if (!(Test-Path 'portable/Data/settings_store.json')){ Copy-Item -LiteralPath 'profile.json' -Destination 'portable/Data/settings_store.json'}
Get-FileHash portable/HandyMeet.exe

