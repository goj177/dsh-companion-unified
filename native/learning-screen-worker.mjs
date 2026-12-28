import {parentPort,workerData} from 'node:worker_threads'
import {NativeStore} from './store.mjs'
import {NativeLearningLoop} from './learning-loop.mjs'
import {reviewCursor,screenPending} from './learning-screen.mjs'

const store=new NativeStore({file:workerData.file,readOnly:true,now:()=>workerData.now})
try{
  const loop=new NativeLearningLoop({store})
  const plan=store.transaction(()=>{
    const cursor=reviewCursor(store)
    const rows=screenPending(loop).map(({excerpt,...row})=>row)
    return {cursor,rows}
  })
  parentPort.postMessage(plan)
}finally{store.close()}
