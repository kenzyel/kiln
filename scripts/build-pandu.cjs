// Build the locked DeskDive sources without network or installing a global tool.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const cwd = path.resolve(__dirname, '..');
const target = path.join(cwd,'vendor','deskdive','target');
const result = spawnSync('cargo',['build','--locked','--offline','--manifest-path','pandu-engine/Cargo.toml','--target-dir',target],{
 cwd,stdio:'inherit',env:{...process.env,CARGO_PROFILE_DEV_DEBUG:'0'}
});
if (result.status !== 0) process.exit(result.status ?? 1);
const out = path.join(cwd,'src-tauri','target','debug');
fs.mkdirSync(out,{recursive:true});
fs.copyFileSync(path.join(target,'debug','kiln-deskdive.exe'),path.join(out,'kiln-deskdive.exe'));

