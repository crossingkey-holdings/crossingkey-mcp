import {withProcessLock} from './gate1b-store.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return structuredClone(fallback); throw error; }
}

// Durable replacement on a local filesystem. No lost-update writes across processes.
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); }
  catch (error) { try { fs.unlinkSync(temporary); } catch {} throw error; }
  finally { fs.closeSync(fd); }
  try { fs.renameSync(temporary, file); }
  catch (error) { try { fs.unlinkSync(temporary); } catch {} throw error; }
  const directory = fs.openSync(path.dirname(file), 'r');
  try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}

export async function withFileLock(file,operation){return withProcessLock(file,operation);}

// Acquire all durable stores in canonical path order to prevent lock inversion.
export async function withFileLocks(files,operation){
  const ordered=[...new Set(files.map(file=>path.resolve(file)))].sort();
  const acquire=index=>index===ordered.length?operation():withProcessLock(ordered[index],()=>acquire(index+1));
  return acquire(0);
}
