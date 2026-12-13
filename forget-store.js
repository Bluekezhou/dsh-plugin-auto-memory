import {protectedKey,protectedMeta,visibleRows} from './library/meta.js';
import {createHash} from 'node:crypto';
import {scopeKeys} from './scopes.js';
import {isSafe} from './engine.js';

const tiers = ['session','project','system'];
const has = (db,name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// Called inside the host write transaction after `notes` exists. A legacy
// note_key identifies *content*, not an incarnation. Even replacement with
// identical bytes, message_id and SQLite rowid must invalidate a confirmation.
export function installForgetTracking(db) {
  if (has(db,'forget_generations')) return;
  db.exec(`CREATE TABLE forget_generations(note_key TEXT PRIMARY KEY, generation TEXT UNIQUE NOT NULL);
    INSERT INTO forget_generations SELECT note_key,lower(hex(randomblob(16))) FROM notes WHERE note_key NOT LIKE 'curated:%';
    CREATE TRIGGER forget_insert AFTER INSERT ON notes WHEN NEW.note_key NOT LIKE 'curated:%' BEGIN
      DELETE FROM forget_generations WHERE note_key=NEW.note_key;
      INSERT INTO forget_generations VALUES(NEW.note_key,lower(hex(randomblob(16)))); END;
    CREATE TRIGGER forget_remove AFTER DELETE ON notes BEGIN DELETE FROM forget_generations WHERE note_key=OLD.note_key; END;
    CREATE TRIGGER forget_change AFTER UPDATE ON notes BEGIN
      DELETE FROM forget_generations WHERE note_key IN (OLD.note_key,NEW.note_key);
      INSERT INTO forget_generations SELECT NEW.note_key,lower(hex(randomblob(16))) WHERE NEW.note_key NOT LIKE 'curated:%'; END;
    CREATE TABLE forget_history(id TEXT NOT NULL, version INTEGER NOT NULL, note_key TEXT NOT NULL,
      message_id TEXT NOT NULL, text TEXT NOT NULL, tags TEXT NOT NULL, retired_by TEXT NOT NULL, PRIMARY KEY(id,version));
    CREATE INDEX forget_replayed_original ON forget_history(note_key,message_id);
    CREATE TRIGGER forget_replay BEFORE INSERT ON notes WHEN NEW.note_key NOT LIKE 'curated:%' AND EXISTS
      (SELECT 1 FROM forget_history WHERE note_key=NEW.note_key AND message_id=NEW.message_id) BEGIN SELECT RAISE(IGNORE); END;`);
}

const norm = s => s.normalize('NFKC').toLowerCase().trim();
const words = new Intl.Segmenter('zh',{granularity:'word'});
const stop = new Set('的 那个 那些 这个 这些 那条 这条 一条 关于 有关 相关 之前 以前 先前 刚才 上次 原来 刚刚 我 我的 我们 提到 说过 提过 记下 保存 记忆 内容 事情 事 那 这 条 a an the my our earlier previous old about on of that regarding memory note rule please'.split(' '));
function matcher(topic) {
  if (typeof topic !== 'string' || topic.length > 2048) return;
  const text = norm(topic).replace(/(?:那|这|某|一)(?:个|些|条|份|项|段|件)(?:关于)?|(?:提到过?|说过|提过|记下|保存)(?:的)|(?:方面|有关|相关)的?/gu,' ');
  const tokens = [...words.segment(text)].filter(x=>x.isWordLike && !stop.has(x.segment)).map(x=>x.segment);
  if (!tokens.length) return;
  const tests = [...new Set(tokens)].map(t=> {
    if (/\p{Script=Han}/u.test(t)) return s=>s.includes(t);
    const literal=t.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
    const word=new RegExp(`(?<![\\p{Script=Latin}\\p{N}_])${literal}(?![\\p{Script=Latin}\\p{N}_])`,'u');
    return s=>word.test(s);
  });
  return (text,tags) => { const hay=norm([text,...tags].join('\n')); return tests.every(test=>test(hay)); };
}

function rows(db,key,owner,scope,match) {
  const generations=has(db,'forget_generations'), curated=has(db,'curated_heads');
  const sources=db.prepare(`SELECT n.*,${generations?'g.generation':'NULL'} AS generation,${curated?'h.version':'NULL'} AS head_version
    FROM notes n ${generations?'LEFT JOIN forget_generations g ON g.note_key=n.note_key':''}
    ${curated?"LEFT JOIN curated_heads h ON n.note_key='curated:'||h.id":''} ORDER BY n.id DESC`).all();
  const hits=[], metadata=visibleRows(db);
  for (const r of sources) {
    if(protectedMeta(metadata.get(r.note_key),Date.now()))continue;
    let tags;try {tags=JSON.parse(r.tags);} catch {continue;}
    if (!isSafe(r.text)||!Array.isArray(tags)||tags.length>16||!tags.every(isSafe)||!match(r.text,tags)) continue;
    const summary=r.note_key.startsWith('curated:');
    if (summary && !r.head_version) continue;
    // An old, untracked original should never be returned as confirmable.
    if (!summary && !r.generation) {if(!generations)return null; throw Error('Missing original generation');}
    const id=summary?r.note_key.slice(8):'o_'+r.generation, version=summary?r.head_version:1;
    hits.push({id,version,scope,kind:summary?'模型总结':'用户原话',text:r.text,tags,
      binding:digest([owner,key]), stamp:digest([owner,key,id,version,r.note_key,r.message_id,r.text,r.tags])});
  }
  return hits;
}

export function createForgetStore(store) {
  function search(session,{scope,topic}={}) {
    const keys=scopeKeys(session), match=matcher(topic);
    if (!keys || !match || (scope!==undefined && !tiers.includes(scope))) return [];
    const out=[];
    for (const tier of scope?[scope]:tiers) {
      const key=keys[tier];if(!key)continue;
      const inspect=db=>rows(db,key,session.id??'',tier,match);
      let hits=store(key,false,inspect);
      // One-time lazy migration of an existing partition with matching old
      // originals only. Rediscover under the write lock, before showing rows.
      if (hits===null) hits=store(key,true,db=>{installForgetTracking(db);return inspect(db);});
      if (hits) out.push(...hits);
    }
    return out;
  }
  function retire(session,row,mid) {
    const key=tiers.includes(row?.scope) && scopeKeys(session)?.[row.scope];
    if (!key||typeof mid!=='string'||!mid.trim()||typeof row.id!=='string'||!Number.isSafeInteger(row.version)) return {status:'failed'};
    if (row.binding!==digest([session.id??'',key])) return {status:'stale'};
    try {
      return store(key,true,db=>{
        installForgetTracking(db);
        const archived=db.prepare('SELECT * FROM forget_history WHERE id=? AND version=?').get(row.id,row.version);
        const stamp=r=>digest([session.id??'',key,row.id,row.version,r.note_key,r.message_id,r.text,r.tags]);
        if (archived) return {status:stamp(archived)===row.stamp?'already_retired':'stale'};
        const summary=row.id.startsWith('m_');
        const current=summary ? has(db,'curated_heads') && db.prepare(`SELECT n.* FROM notes n JOIN curated_heads h ON n.note_key='curated:'||h.id WHERE h.id=? AND h.version=?`).get(row.id,row.version) :
          row.version===1 && row.id.startsWith('o_') && db.prepare('SELECT n.* FROM notes n JOIN forget_generations g USING(note_key) WHERE g.generation=?').get(row.id.slice(2));
        if (!current || protectedKey(db,current.note_key) || stamp(current)!==row.stamp || current.text!==row.text) return {status:'stale'};
        db.prepare('INSERT INTO forget_history VALUES(?,?,?,?,?,?,?)').run(row.id,row.version,current.note_key,current.message_id,current.text,current.tags,mid);
        db.prepare('DELETE FROM notes WHERE note_key=?').run(current.note_key);
        if (summary) db.prepare('DELETE FROM curated_heads WHERE id=? AND version=?').run(row.id,row.version);
        return {status:'retired'};
      }) ?? {status:'failed'};
    } catch(error) {return {status:'failed',code:error.code};}
  }
  return {search,retire};
}
