import {parentPort,workerData} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'
import {NativeStore} from './store.mjs'
import {compareText} from './memory-rules.mjs'
import {sourceTables,gramBucket,journalIndexApplication} from './journal-search-index.mjs'

const src=new NativeStore({file:workerData.source,readOnly:true,busyTimeoutMs:1000})
const index=new DatabaseSync(workerData.file)
const names=new Map()
function grams(text,dialogue){
  const keys=new Set()
  if(dialogue)text=compareText(text)
  let prior=-1
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i)
    if(!dialogue&&(code<0x3400||code>0x9fff)){prior=-1;continue}
    if(prior>=0){
      const bucket=gramBucket(prior,code)
      let name=names.get(bucket)
      if(!name){name='g'+bucket.toString(36);names.set(bucket,name)}
      keys.add(name)
    }
    prior=code
  }
  return [...keys].join(' ')
}
try{
  index.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL')
  const app=index.prepare('PRAGMA application_id').get().application_id
  if(app!==0&&app!==journalIndexApplication)throw Error('不是本插件的派生索引')
  index.exec(`BEGIN IMMEDIATE; PRAGMA application_id=${journalIndexApplication};
    CREATE TABLE IF NOT EXISTS progress(source TEXT PRIMARY KEY,high INTEGER NOT NULL,anchor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS oversized(source TEXT NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(source,n)) WITHOUT ROWID;
    CREATE VIRTUAL TABLE IF NOT EXISTS grams_dialogue USING fts5(grams,content='',columnsize=0,detail=none,tokenize='ascii');
    CREATE VIRTUAL TABLE IF NOT EXISTS grams_evidence USING fts5(grams,content='',columnsize=0,detail=none,tokenize='ascii');
    CREATE VIRTUAL TABLE IF NOT EXISTS grams_journal_events USING fts5(grams,content='',columnsize=0,detail=none,tokenize='ascii'); COMMIT`)
  const cursor=index.prepare('SELECT high,anchor FROM progress WHERE source=?')
  const save=index.prepare('INSERT OR REPLACE INTO progress(source,high,anchor) VALUES (?,?,?)')
  const large=index.prepare('INSERT INTO oversized(source,n) VALUES (?,?)')
  // A separate cursor lets old installations add dialogue search without
  // rebuilding the full journal. Advance over non-message rows too.
  for(const table of ['dialogue',...sourceTables]){
    const dialogue=table==='dialogue',source=dialogue?'evidence':table
    const tail=workerData.tails[sourceTables.indexOf(source)]
    const size=dialogue?"CASE WHEN direction IN ('in','out') AND kind<>'receipt' THEN octet_length(text) ELSE 0 END":'octet_length(text)'
    const page=src.db.prepare('SELECT rowid AS n,id,'+size+' AS size,CASE WHEN ('+size+') BETWEEN 1 AND 131072 THEN CAST(text AS BLOB) END AS bytes FROM '+source+' WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 512')
    const add=index.prepare('INSERT INTO grams_'+table+'(rowid,grams) VALUES (?,?)')
    let high=cursor.get(table)?.high??0
    const saved=cursor.get(table)
    if(saved&&src.db.prepare('SELECT id FROM '+source+' WHERE rowid=?').get(saved.high)?.id!==saved.anchor)throw Error('源记录与索引代次不一致')
    while(high<tail){
      const rows=page.all(high,tail)
      if(!rows.length)break
      index.exec('BEGIN IMMEDIATE')
      try{
        const current=cursor.get(table)?.high??0
        if(current!==high){index.exec('ROLLBACK');high=current;continue}
        for(const row of rows){
          if(!row.size)continue
          if(!row.bytes){large.run(table,row.n);continue}
          const terms=grams(Buffer.from(row.bytes.buffer,row.bytes.byteOffset,row.bytes.byteLength).toString('utf8'),dialogue)
          if(terms)add.run(row.n,terms)
        }
        const last=rows.at(-1)
        save.run(table,last.n,last.id);index.exec('COMMIT');high=last.n
      }catch(error){index.exec('ROLLBACK');throw error}
    }
  }
  parentPort.postMessage(sourceTables.map(table=>cursor.get(table)?.high??0))
}finally{index.close();src.close()}
