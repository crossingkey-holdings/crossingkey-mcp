import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
const activeLocks=new Set();

export function readState(file){
 try{return JSON.parse(fs.readFileSync(file,'utf8'));}
 catch(error){
  if(error.code==='ENOENT')return {version:1,idempotency:{},replayKeys:{},entitlements:{},receipts:{}};
  const wrapped=new Error(error instanceof SyntaxError?'STORE_CORRUPT_JSON':'STORE_READ_FAILED',{cause:error});
  wrapped.code=wrapped.message;wrapped.file=path.resolve(file);throw wrapped;
 }
}
export function durableWrite(file,state){
 fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=`${file}.${crypto.randomUUID()}.tmp`;
 const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(state));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(tmp,file);const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
// Kernel-held ownership: elapsed time never evicts a live owner. Parent death closes
// the pipe, the guardian exits, and the kernel releases flock. Shared by marketplace.
export async function withProcessLock(file,operation,{waitMs=Number(process.env.CK_GATE1B_LOCK_WAIT_MS||180000)}={}){
 if(!Number.isSafeInteger(waitMs)||waitMs<1000)throw new Error('Invalid Gate1B lock wait');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 if(fs.existsSync(`${file}.lock`))throw new Error('Legacy store lock present; operator reconciliation required');
 const lockKey=path.resolve(file);
 if(activeLocks.has(lockKey))throw new Error('STORE_BUSY');
 activeLocks.add(lockKey);
 const token=crypto.randomUUID(),frame=`LOCKED ${token}`;
 // Synchronous descriptor I/O is intentional: readiness cannot be buffered,
 // and the kernel lock remains held until the parent's control pipe closes.
 const program=`import fs from 'node:fs';fs.writeSync(1,${JSON.stringify(frame+'\n')});const b=Buffer.alloc(1);while(fs.readSync(0,b,0,1,null)>0){}`;
 const guard=spawn('/usr/bin/flock',['--exclusive','--wait',String(Math.max(1,Math.ceil(waitMs/1000))),`${file}.gate1b.lock`,process.execPath,'--input-type=module','-e',program],{stdio:['pipe','pipe','pipe']});
 guard.stdin.on('error',()=>{});
 let owned=false,closed=false,output='',errors='';
 guard.stderr.setEncoding('utf8');guard.stderr.on('data',d=>{errors+=d;});
 const done=new Promise(resolve=>guard.once('close',(code,signal)=>{closed=true;owned=false;resolve({code,signal});}));
 try{
  await new Promise((resolve,reject)=>{
   let settled=false;
   const timer=setTimeout(()=>finish(new Error('Lock guardian readiness timed out')),waitMs+1000);timer.unref?.();
   const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve();};
   guard.once('error',error=>finish(error));
   guard.once('close',(code,signal)=>{if(!owned)finish(new Error(`Lock guardian exited before readiness (${signal||code}); ${errors.trim()}`.trim()));});
   guard.stdout.setEncoding('utf8');
   guard.stdout.on('data',chunk=>{
    output+=chunk;
    while(output.includes('\n')){
     const index=output.indexOf('\n'),line=output.slice(0,index);output=output.slice(index+1);
     if(line!==frame){finish(new Error('Malformed lock guardian readiness'));return;}
     owned=true;finish();return;
    }
    if(output.length>256)finish(new Error('Malformed lock guardian readiness'));
   });
  });
  const assertOwned=()=>{if(!owned||closed)throw new Error('Durable ownership lost');};
  return await operation(assertOwned);
 }finally{
  guard.stdin.end();
  const cleanup=setTimeout(()=>{if(!closed)guard.kill('SIGKILL');},2000);cleanup.unref?.();
  await done;clearTimeout(cleanup);activeLocks.delete(lockKey);
 }
}

const GATE1B_DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const GATE1B_DEFAULT_MAX_ENTRIES = 10000;
const GATE1B_RESERVED_KEYS = new Set(['__proto__','prototype','constructor']);
const gate1bNow=()=>new Date().toISOString();
const gate1bEmpty=()=>({version:1,updatedAt:gate1bNow(),records:{},idempotency:{},replayKeys:{}});
function gate1bKey(value){if(typeof value!=='string'||!value||value.length>512||GATE1B_RESERVED_KEYS.has(value))throw new Error('INVALID_INPUT');return value;}
function gate1bMap(value){if(!value||typeof value!=='object'||Array.isArray(value))return {};const out=Object.create(null);for(const [k,v] of Object.entries(value)){if(!GATE1B_RESERVED_KEYS.has(k))out[k]=structuredClone(v);}return out;}

export function createGate1bStore({dataFile=path.resolve('data/gate1b-store.json'),maxBytes=GATE1B_DEFAULT_MAX_BYTES,maxEntries=GATE1B_DEFAULT_MAX_ENTRIES}={}){
 if(typeof dataFile!=='string'||!dataFile.trim())throw new Error('INVALID_STORE_PATH');
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1024||!Number.isSafeInteger(maxEntries)||maxEntries<1)throw new Error('INVALID_STORE_LIMIT');
 const file=path.resolve(dataFile);
 function assertCapacity(state){
  for(const name of ['records','idempotency','replayKeys']){const map=state[name];if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>maxEntries)throw new Error('STORE_CAPACITY');}
  if(Buffer.byteLength(JSON.stringify(state),'utf8')>maxBytes)throw new Error('STORE_CAPACITY');
 }
 function readUnlocked(){
  let raw;try{raw=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return gate1bEmpty();const wrapped=new Error(error instanceof SyntaxError?'STORE_CORRUPT_JSON':'STORE_READ_FAILED',{cause:error});wrapped.code=wrapped.message;wrapped.file=file;throw wrapped;}
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.version!==1)throw new Error('STORE_SCHEMA_INVALID');
  const state={version:1,updatedAt:typeof raw.updatedAt==='string'?raw.updatedAt:gate1bNow(),records:gate1bMap(raw.records),idempotency:gate1bMap(raw.idempotency),replayKeys:gate1bMap(raw.replayKeys)};
  assertCapacity(state);return state;
 }
 function writeUnlocked(state){const payload={version:1,updatedAt:gate1bNow(),records:gate1bMap(state.records),idempotency:gate1bMap(state.idempotency),replayKeys:gate1bMap(state.replayKeys)};assertCapacity(payload);durableWrite(file,payload);}
 async function transact(fn){
  if(typeof fn!=='function')throw new Error('INVALID_INPUT');
  return withProcessLock(file,async assertOwned=>{const state=readUnlocked();const result=await fn(state);assertOwned();writeUnlocked(state);return result===undefined?undefined:structuredClone(result);});
 }
 function read(){return structuredClone(readUnlocked());}
 function getRecord(id){if(typeof id!=='string'||!id)return null;const state=readUnlocked();return Object.hasOwn(state.records,id)?structuredClone(state.records[id]):null;}
 async function putRecord(id,record){gate1bKey(id);if(!record||typeof record!=='object'||Array.isArray(record))throw new Error('INVALID_INPUT');const copy=structuredClone(record);return transact(state=>{if(!Object.hasOwn(state.records,id)&&Object.keys(state.records).length>=maxEntries)throw new Error('STORE_CAPACITY');state.records[id]=copy;return state.records[id];});}
 async function claimIdempotency(key,requestHash){
  gate1bKey(key);if(typeof requestHash!=='string'||!/^[a-f0-9]{64}$/i.test(requestHash))throw new Error('INVALID_INPUT');requestHash=requestHash.toLowerCase();
  return transact(state=>{if(Object.hasOwn(state.idempotency,key)){const existing=state.idempotency[key];if(existing.requestHash!==requestHash)throw new Error('IDEMPOTENCY_CONFLICT');return {claimed:false,entry:existing};}
   if(Object.keys(state.idempotency).length>=maxEntries)throw new Error('STORE_CAPACITY');const now=gate1bNow();const entry={key,requestHash,status:'reserved',createdAt:now,updatedAt:now,response:null};state.idempotency[key]=entry;return {claimed:true,entry};});
 }
 async function finalizeIdempotency(key,status,response=null){
  gate1bKey(key);if(typeof status!=='string'||!/^[a-z][a-z0-9_-]{0,39}$/.test(status))throw new Error('INVALID_INPUT');const copy=response===null?null:structuredClone(response);
  return transact(state=>{if(!Object.hasOwn(state.idempotency,key))throw new Error('NOT_FOUND');state.idempotency[key]={...state.idempotency[key],status,updatedAt:gate1bNow(),response:copy};return state.idempotency[key];});
 }
 async function reserveReplayKey(key,metadata={}){
  gate1bKey(key);if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw new Error('INVALID_INPUT');const copy=structuredClone(metadata);
  return transact(state=>{if(Object.hasOwn(state.replayKeys,key))throw new Error('REPLAY_DETECTED');if(Object.keys(state.replayKeys).length>=maxEntries)throw new Error('STORE_CAPACITY');const entry={key,digest:crypto.createHash('sha256').update(key).digest('hex'),reservedAt:gate1bNow(),status:'reserved',metadata:copy};state.replayKeys[key]=entry;return entry;});
 }
 return Object.freeze({dataFile:file,read,transact,getRecord,putRecord,claimIdempotency,finalizeIdempotency,reserveReplayKey});
}
