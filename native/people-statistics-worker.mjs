import {parentPort,workerData} from 'node:worker_threads'
import {NativeStore} from './store.mjs'
import {NativePeople} from './people.mjs'

// Only neutral ranking inputs cross the worker boundary. Resolve identities and proof
// permissions on the calling connection when each context is rendered.
const store=new NativeStore({file:workerData.file,readOnly:true,busyTimeoutMs:1000})
try{
  const people=new NativePeople({store})
  const rows=store.readSnapshot(()=>people._load().rows.map(row=>({
    id:row.id,first_seen_at:row.first_seen_at,last_seen_at:row.last_seen_at,
    observed_interactions:row.observed_interactions,active_days:row.active_days,
    inbound_count:row.inbound_count,outbound_count:row.outbound_count
  })))
  parentPort.postMessage(rows)
}finally{store.close()}
