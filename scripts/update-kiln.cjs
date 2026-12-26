// Publish one Windows desktop app. Do not touch the Kiln user profile.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname,'..');
const target = path.join(root,'src-tauri','target');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function run(bin,args) {
  const child = spawnSync(bin,args,{cwd:root,stdio:'inherit'});
  if(child.status !== 0) throw child.error || Error(bin+' failed');
}
function publish(app) {
  if(!['kiln.exe','kiln-pandu.exe'].includes(app)) throw Error('Unexpected application');
  const dir = path.join(target,'release');
  fs.mkdirSync(dir,{recursive:true});
  const files = [[app,'kiln.exe'],['kiln-deskdive.exe','kiln-deskdive.exe']].map(([from,to])=>{
    const src=path.join(target,'debug',from), dest=path.join(dir,to);
    return {src,dest,tmp:dest+'.updating',backup:dest+'.rollback',digest:hash(src)};
  });
  for(const f of files) {
    if(fs.existsSync(f.tmp)||fs.existsSync(f.backup)) throw Error('Unfinished previous update in '+dir);
  }
  try {
    for(const f of files) {
      fs.copyFileSync(f.src,f.tmp,fs.constants.COPYFILE_EXCL);
      if(hash(f.tmp)!==f.digest) throw Error('Copy failed');
    }
    for(const f of files) {
      if(fs.existsSync(f.dest)) {fs.renameSync(f.dest,f.backup);f.saved=true;}
      fs.renameSync(f.tmp,f.dest);
      f.installed=true;
      if(hash(f.dest)!==f.digest) throw Error('Verification failed');
    }
  } catch(err) {
    for(const f of files.reverse()) {
      if(f.installed) fs.unlinkSync(f.dest);
      if(f.saved) fs.renameSync(f.backup,f.dest);
      if(fs.existsSync(f.tmp)) fs.unlinkSync(f.tmp);
    }
    throw err;
  }
  for(const f of files) if(f.saved) fs.unlinkSync(f.backup);
  if(app==='kiln.exe') fs.unlinkSync(files[0].src);
  console.log('Kiln updated',files[0].dest,files[0].digest);
}
if(require.main===module){
  run(process.execPath,[process.env.npm_execpath,'run','build']);
  run(process.execPath,['scripts/build-pandu.cjs']);
  run('cargo',['build','--offline','--locked','--manifest-path','src-tauri/Cargo.toml','--features','tauri/custom-protocol','--bin','kiln']);
  publish('kiln.exe');
}
module.exports=publish;
