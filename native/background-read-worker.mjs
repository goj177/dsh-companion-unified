import {parentPort,workerData} from 'node:worker_threads'
import {NativeStore} from './store.mjs'
import {NativeActivity} from './activity.mjs'
import {NativePeople} from './people.mjs'
import {NativePeopleSummary} from './people-summary.mjs'
import {readNativePeopleSource} from './people-source.mjs'
import {findNativeTiebaAvatarFollowups} from './tieba-avatar-backlog.mjs'
import {historicalQuoteIndex} from './public-receipts.mjs'
import {mediaShortlist} from './tieba-media-selection.mjs'

// No model, channel, SDK session, publication or writable DB on this thread.
const store=new NativeStore({file:workerData.file,readOnly:true,busyTimeoutMs:500})
const activity=new NativeActivity({store}),people=new NativePeople({store})
const summaries=new NativePeopleSummary({store,people,activity,
  read_source:(input,context)=>readNativePeopleSource({store,people},input,context)})
function read(kind,input){
  switch(kind){
    case 'bilibili_quoted_authors':return historicalQuoteIndex(store)
    case 'media':return mediaShortlist(store)
    case 'overview':return activity.overview()
    case 'recovery':return activity.publicationRecoveryPending(store.now())
    case 'avatars':return findNativeTiebaAvatarFollowups(store,input,1).length>0
    case 'people':return summaries.planBackground(new Set(input.skipped))
    default:throw Error('未知的后台读取')
  }
}
parentPort.on('message',({id,kind,input})=>{
  try{
    const result=store.readSnapshot(()=>read(kind,input))
    parentPort.postMessage({id,kind,result})
  }catch{parentPort.postMessage({id,kind,failed:true})}
})
