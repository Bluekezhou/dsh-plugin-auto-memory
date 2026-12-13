import {protectedKey} from './library/meta.js';
import {createHash} from 'node:crypto';
// Invoked inside withStore's IMMEDIATE transaction. History is an audit log;
// remove only the uniquely matched active projection and its writable head.
export function retireCurated(db,{text,requestId,messageId}) {
  if(typeof text!=='string'||!text.trim()||text.length>480||!requestId||!messageId)throw Error('Invalid retirement');
  const fingerprint=createHash('sha256').update(JSON.stringify([text,messageId])).digest('hex');
  db.exec('CREATE TABLE IF NOT EXISTS memory_retirements(request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, note_id TEXT NOT NULL, version INTEGER NOT NULL)');
  const prior=db.prepare('SELECT fingerprint FROM memory_retirements WHERE request_id=?').get(requestId);
  if(prior){if(prior.fingerprint!==fingerprint)throw Error('Conflicting retirement');return {status:'duplicate'};}
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='curated_heads'").get())return {status:'missing'};
  const rows=db.prepare("SELECT h.id,h.version FROM curated_heads h JOIN notes n ON n.note_key='curated:'||h.id WHERE n.text=?").all(text.trim());
  if(rows.length!==1||protectedKey(db,'curated:'+rows[0].id))return {status:'missing'};
  const {id,version}=rows[0];db.prepare('DELETE FROM notes WHERE note_key=?').run('curated:'+id);db.prepare('DELETE FROM curated_heads WHERE id=?').run(id);
  db.prepare('INSERT INTO memory_retirements VALUES (?,?,?,?)').run(requestId,fingerprint,id,version);return {status:'retired'};
}
