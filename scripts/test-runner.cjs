const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.dirname(__dirname);
const fromCargo = process.argv[1] !== __filename;
const args = process.argv.slice(2);
const mode = fromCargo ? 'cargo' : args.shift();
const ps = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const script = path.join(__dirname,'clean-build.ps1');
function cleanup(testHash) {
  if (process.platform !== 'win32') return;
  const options = ['-NoProfile','-NonInteractive','-File',script];
  // Keep any other test executables Cargo still has queued.
  if (testHash) options.push('-FinishedTest',testHash);
  const result=spawnSync(ps,options,{stdio:'inherit',windowsHide:true,cwd:root});
  if(result.status!==0)console.warn('Build cleanup failed:',result.error?.message ?? result.status);
}
if (mode === 'clean') {
  cleanup();
} else {
  let bin;
  if(fromCargo) bin=process.argv[1];
  else if(mode==='vitest') {
    bin=process.execPath;
    args.unshift(path.join(root,'node_modules','vitest','vitest.mjs'));
    if(Number(process.versions.node.split('.')[0])>=25)
      process.env.NODE_OPTIONS=[process.env.NODE_OPTIONS,'--no-experimental-webstorage'].filter(Boolean).join(' ');
  } else if(mode==='rust') {
    bin='cargo';
    process.env.KILN_PARENT_CLEANUP='1';
    args.unshift('test','--manifest-path',path.join(root,'src-tauri','Cargo.toml'));
  } else throw new Error('Unknown test command');
  const testBinary=fromCargo && /-([a-f0-9]{16})\.exe$/i.exec(path.basename(bin));
  const child=spawn(bin,args,{stdio:'inherit',shell:false,windowsHide:!fromCargo || !!testBinary});
  child.on('error',e=>console.error(e.message));
  child.on('close',code=>{
    if (testBinary && !process.env.KILN_PARENT_CLEANUP) cleanup(testBinary[1]);
    if (!fromCargo) cleanup();
    process.exitCode=code ?? 1;
  });
}
