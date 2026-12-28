import {Worker} from 'node:worker_threads'

// One serial reader per instance. Calls for the same periodic job coalesce;
// never send a timed-out result back to the host or fall back to a blocking scan.
export class BackgroundReads{
  constructor(file){
    this.file=file
    this.jobs=new Map()
    this.serial=0
  }
  run(kind,input={}){
    if(this.closed)return Promise.reject(Error('后台读取已关闭'))
    if(this.jobs.has(kind))return this.jobs.get(kind).promise
    if(!this.worker){
      const worker=new Worker(new URL('./background-read-worker.mjs',import.meta.url),{
        workerData:{file:this.file},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:128}
      })
      this.worker=worker
      worker.on('message',({id,kind,result,failed})=>{
        const job=this.jobs.get(kind)
        if(this.worker!==worker||job?.id!==id)return
        clearTimeout(job.timer)
        this.jobs.delete(kind)
        if(!this.jobs.size)worker.unref()
        if(failed)job.reject(Error('后台读取失败：'+kind))
        else job.resolve(result)
      })
      worker.on('error',()=>this._stop(worker,'后台读取异常'))
      worker.once('exit',()=>this._stop(worker,'后台读取已退出'))
    }
    const worker=this.worker,id=++this.serial
    const {promise,resolve,reject}=Promise.withResolvers()
    const timer=setTimeout(()=>this._stop(worker,'后台读取超时'),60000)
    this.jobs.set(kind,{id,promise,resolve,reject,timer})
    worker.ref()
    try{worker.postMessage({id,kind,input})}catch{this._stop(worker,'无法提交后台读取')}
    return promise
  }
  _stop(worker,message){
    if(!worker||worker!==this.worker)return
    this.worker=null
    for(const job of this.jobs.values()){
      clearTimeout(job.timer)
      job.reject(Error(message))
    }
    this.jobs.clear()
    return worker.terminate()
  }
  close(){
    this.closed=true
    return this._stop(this.worker,'后台读取已关闭')
  }
}
