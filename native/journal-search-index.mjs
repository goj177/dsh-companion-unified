import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {Worker} from 'node:worker_threads'

const handles=new WeakMap()
export const sourceTables=['evidence','journal_events']
export const gramBucket=(left,right)=>(left*131+right)&65535
export const journalIndexApplication=0x434a4931

function privateFile(file){
  const stat=fs.lstatSync(file)
  return stat.isFile()&&stat.nlink===1&&(process.platform==='win32'||(stat.mode&0o077)===0)
}

/** A derived index only supplies possible row IDs. Authorization, score and
 * contents still come from the current native read transaction. */
export function openJournalSearchIndex(store,runtime,warn){
  const existing=handles.get(store)
  if(existing){existing.users++;return existing}
  const stat=fs.statSync(store.file,{bigint:true})
  const identity=createHash('sha256').update([store.file,stat.dev,stat.ino,stat.birthtimeNs].join('\0')).digest('hex')
  const directory=path.join(runtime,'journal-search-v1'),file=path.join(directory,identity+'.sqlite')
  let connection,worker,closed=false,nextCheck=0,lastBuilt=null
  const handle={users:1,
    refresh(){
      if(closed||worker||Date.now()<nextCheck)return
      nextCheck=Date.now()+60000
      const tails=sourceTables.map(table=>store.db.prepare('SELECT max(rowid) AS n FROM '+table).get().n??0)
      if(Math.max(...tails)<4096||lastBuilt?.every((n,i)=>n===tails[i]))return
      try{
        fs.mkdirSync(directory,{mode:0o700,recursive:true})
        const dir=fs.lstatSync(directory)
        if(!dir.isDirectory()||dir.isSymbolicLink()||process.platform!=='win32'&&(dir.mode&0o077)!==0)throw Error('关键词索引目录不是私有目录')
        try{fs.closeSync(fs.openSync(file,'wx',0o600))}catch(error){if(error.code!=='EEXIST')throw error}
        if(!privateFile(file))throw Error('关键词索引文件格式异常')
        worker=new Worker(new URL('./journal-search-worker.mjs',import.meta.url),{execArgv:[],workerData:{source:store.file,file,tails},resourceLimits:{maxOldGenerationSizeMb:128}})
        worker.on('message',done=>{if(Array.isArray(done))lastBuilt=done})
        worker.on('error',()=>warn?.('关键词索引暂时未完成，保留原检索并稍后重试'))
        worker.once('exit',()=>{worker=null})
        worker.unref()
      }catch{warn?.('关键词索引暂时不可用，保留原检索')}
    },
    get worker(){return worker},
    candidates(table,parts,after,through){
      const source=table==='dialogue'?'evidence':table
      if(closed||!sourceTables.includes(source)||!parts.length||parts.some(term=>term.length<2))return null
      try{
        if(!connection){
          if(!fs.existsSync(file)||!privateFile(file))return null
          connection=new DatabaseSync(file,{readOnly:true})
          connection.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=20')
        }
        if(connection.prepare('PRAGMA application_id').get().application_id!==journalIndexApplication)return null
        const cursor=connection.prepare('SELECT high,anchor FROM progress WHERE source=?').get(table)
        if(!cursor||cursor.high<=after||cursor.high>through)return null
        if(store.db.prepare('SELECT id FROM '+source+' WHERE rowid=?').get(cursor.high)?.id!==cursor.anchor)return null
        const terms=[...new Set(parts.map(term=>{
          const grams=new Set()
          for(let i=1;i<term.length;i++)grams.add('g'+gramBucket(term.charCodeAt(i-1),term.charCodeAt(i)).toString(36))
          return '('+[...grams].join(' AND ')+')'
        }))]
        const limit=table==='dialogue'?65536:16384
        const hits=connection.prepare('SELECT rowid AS n FROM grams_'+table+' WHERE grams_'+table+' MATCH ? AND rowid>? AND rowid<=? LIMIT ?').all(terms.join(' OR '),after,cursor.high,limit+1)
        if(hits.length>limit)return null
        const large=connection.prepare('SELECT n FROM oversized WHERE source=? AND n>? AND n<=? LIMIT ?').all(table,after,cursor.high,limit-hits.length+1)
        if(hits.length+large.length>limit)return null
        return {high:cursor.high,ids:[...hits,...large].map(row=>row.n)}
      }catch{return null}
    },
    async close(){
      if(--handle.users>0)return
      closed=true;handles.delete(store);connection?.close()
      if(worker)await worker.terminate()
    }
  }
  handles.set(store,handle)
  return handle
}
export const journalCandidateIndex=store=>handles.get(store)
