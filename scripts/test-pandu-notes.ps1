# Offline, isolated Windows integration. Never route to the normal desktop driver.
$ErrorActionPreference = 'Stop'
$prior = @{}
foreach ($key in 'KILN_NOTES','KILN_INTERACTIVE_FIXTURE','PYTHONDONTWRITEBYTECODE','CARGO_PROFILE_DEV_DEBUG') {
    $prior[$key] = [Environment]::GetEnvironmentVariable($key)
}
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $env:CARGO_PROFILE_DEV_DEBUG='0'
    cargo build --manifest-path vendor/deskdive/Cargo.toml --locked --offline --features kiln-fixture
    if ($LASTEXITCODE) { throw 'DeskDive fixture build failed' }
    New-Item -ItemType Directory -Force src-tauri/target/debug | Out-Null
    Copy-Item -LiteralPath vendor/deskdive/target/debug/deskdive.exe -Destination src-tauri/target/debug/kiln-notes-test.exe
    & "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo "/out:$pwd\src-tauri\target\debug\PanduNotes.exe" "$pwd\src-tauri\tests\fixtures\PanduNotes.cs"
    if ($LASTEXITCODE) { throw 'Notes fixture build failed' }
    Remove-Item Env:CARGO_PROFILE_DEV_DEBUG
    & node_modules\.bin\vite.cmd build
    if ($LASTEXITCODE) { throw 'UI build failed' }
    $env:KILN_NOTES='1'
    $env:KILN_INTERACTIVE_FIXTURE='1'
    $env:PYTHONDONTWRITEBYTECODE='1'
    cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --lib pandu_overlay_native -- --ignored --nocapture
    if ($LASTEXITCODE) { throw 'Notes integration failed' }
} finally {
    foreach ($key in $prior.Keys) { [Environment]::SetEnvironmentVariable($key, $prior[$key]) }
    Pop-Location
}
