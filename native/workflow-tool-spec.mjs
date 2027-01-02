import {createHash} from 'node:crypto'
import {publicWebURL} from './workflow-public-web.mjs'
import {redactText} from './memory-rules.mjs'

export const workflowCatalogModules=Object.freeze(['qq','tieba','bilibili','general'])

const TOOL_NAME=/^[a-z][a-z0-9_]{0,47}$/
const BLOCKED_KEYS=new Set(['__proto__','prototype','constructor'])
const MAX_DEPTH=6
const MAX_SCHEMAS=96
const MAX_PROPERTIES=24
const MAX_ITEMS=96
const MAX_STRING=4096
const MAX_DATA_NODES=2048
const MAX_DATA_BYTES=24*1024
const MAX_SPEC_BYTES=48*1024
const FIELDS={
  object:['properties','required','additionalProperties'],
  array:['items','minItems','maxItems'],
  string:['minLength','maxLength'],
  number:['minimum','maximum'],
  integer:['minimum','maximum'],
  boolean:[],
  null:[],
}

const error=(code,message)=>Object.assign(new Error(message),{code})
const badSpec=()=>error('mcp_spec_invalid','MCP 工具定义不符合受限 JSON 契约。')
const badInput=()=>error('mcp_input_invalid','提供的 JSON 数据不符合该 MCP 工具的输入契约。')
const badOutput=()=>error('mcp_result_invalid','MCP 返回的 JSON 数据不符合输出契约。')

function require(condition,fail){
  if(!condition)throw fail()
}

function text(value,max){
  return typeof value==='string'&&value.isWellFormed()&&Buffer.byteLength(value)<=max
}

function property(name){
  return text(name,96)&&name.trim().length>0&&!BLOCKED_KEYS.has(name)&&!/[\x00-\x1f\x7f]/u.test(name)
}

function entries(value,limit,fail){
  require(value!==null&&typeof value==='object'&&!Array.isArray(value),fail)
  const prototype=Object.getPrototypeOf(value)
  require(prototype===Object.prototype||prototype===null,fail)
  const names=Reflect.ownKeys(value)
  require(names.length<=limit&&names.every(property),fail)
  return names.sort().map(name=>{
    const field=Object.getOwnPropertyDescriptor(value,name)
    require(field?.enumerable===true&&Object.hasOwn(field,'value'),fail)
    return [name,field.value]
  })
}

function array(value,limit,fail){
  require(Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype&&value.length<=limit&&
    Reflect.ownKeys(value).length===value.length+1,fail)
  return Array.from({length:value.length},(_,index)=>{
    const field=Object.getOwnPropertyDescriptor(value,index)
    require(field?.enumerable===true&&Object.hasOwn(field,'value'),fail)
    return field.value
  })
}

function exactObject(value,fields,fail){
  const result=Object.fromEntries(entries(value,fields.length,fail))
  require(fields.every(field=>Object.hasOwn(result,field)),fail)
  return result
}

function bounds(value,min,max,check){
  const lower=value[min],upper=value[max]
  require((!Object.hasOwn(value,min)||check(lower))&&(!Object.hasOwn(value,max)||check(upper))&&
    (lower===undefined||upper===undefined||lower<=upper),badSpec)
}

const count=(value,max)=>Number.isSafeInteger(value)&&value>=0&&value<=max

function normalizeSchema(schema,depth,total,path){
  require(depth<=MAX_DEPTH&&++total.nodes<=MAX_SCHEMAS,badSpec)
  const fields=Object.fromEntries(entries(schema,5,badSpec))
  const {type}=fields
  require(typeof type==='string'&&Object.hasOwn(FIELDS,type)&&Object.keys(fields).every(key=>
    key==='type'||key==='description'||FIELDS[type].includes(key)),badSpec)
  if(Object.hasOwn(fields,'description'))require(text(fields.description,480),badSpec)
  if(type==='object'){
    if(fields.additionalProperties!==false)
      throw error('mcp_spec_invalid','MCP 工具契约中的 '+path+' 需要 additionalProperties:false，数组中的对象也要设置。')
    fields.properties=Object.fromEntries(entries(fields.properties,MAX_PROPERTIES,badSpec).map(([key,child])=>
      [key,normalizeSchema(child,depth+1,total,path+'.properties.'+(/^[a-zA-Z0-9_]+$/.test(key)?key:'*'))]))
    if(Object.hasOwn(fields,'required')){
      const required=array(fields.required,MAX_PROPERTIES,badSpec)
      require(required.every(key=>property(key)&&Object.hasOwn(fields.properties,key))&&
        new Set(required).size===required.length,badSpec)
      fields.required=required.sort()
    }
  }
  if(type==='array'){
    fields.items=normalizeSchema(fields.items,depth+1,total,path+'.items')
    bounds(fields,'minItems','maxItems',value=>count(value,MAX_ITEMS))
  }
  if(type==='string')bounds(fields,'minLength','maxLength',value=>count(value,MAX_STRING))
  if(type==='number'||type==='integer')bounds(fields,'minimum','maximum',Number.isFinite)
  return fields
}

function rootSchema(value,path='schema'){
  const normalized=normalizeSchema(value,0,{nodes:0},path)
  require(normalized.type==='object',badSpec)
  return normalized
}

/** Canonical JSON-compatible schema for comparing the exact advertised MCP contract. */
export function canonicalWorkflowToolSchema(schema){return rootSchema(schema)}

function normalizeData(value,schema,total,fail){
  require(++total.nodes<=MAX_DATA_NODES,fail)
  switch(schema.type){
    case 'object':{
      const fields=entries(value,MAX_PROPERTIES,fail)
      require((schema.required??[]).every(key=>fields.some(([field])=>field===key)),fail)
      return Object.fromEntries(fields.map(([key,entry])=>{
        require(Object.hasOwn(schema.properties,key),fail)
        return [key,normalizeData(entry,schema.properties[key],total,fail)]
      }))
    }
    case 'array':{
      const values=array(value,schema.maxItems??MAX_ITEMS,fail)
      require(values.length>=(schema.minItems??0),fail)
      return values.map(entry=>normalizeData(entry,schema.items,total,fail))
    }
    case 'string':{
      require(text(value,MAX_STRING*4),fail)
      const length=[...value].length
      require(length>=(schema.minLength??0)&&length<=(schema.maxLength??MAX_STRING),fail)
      return value
    }
    case 'number':
    case 'integer':
      require((schema.type==='number'?Number.isFinite(value):Number.isSafeInteger(value))&&
        value>=(schema.minimum??-Infinity)&&value<=(schema.maximum??Infinity),fail)
      return Object.is(value,-0)?0:value
    case 'boolean':
      require(typeof value==='boolean',fail)
      return value
    case 'null':
      require(value===null,fail)
      return value
  }
  throw fail()
}

function checkedData(value,schema,fail){
  const result=normalizeData(value,schema,{nodes:0},fail)
  require(Buffer.byteLength(JSON.stringify(result))<=MAX_DATA_BYTES,fail)
  return result
}

function normalizeAccess(access,inputSchema){
  const result=Object.fromEntries(entries(access,2,badSpec))
  require(Object.keys(result).every(key=>key==='reads'||key==='save_result')&&
    (result.save_result===undefined||result.save_result===true),badSpec)
  if(result.reads!==undefined){
    result.reads=array(result.reads,3,badSpec).map(read=>{
      const {kind,id,input_field}=exactObject(read,['kind','id','input_field'],badSpec)
      if(kind==='public_https')try{publicWebURL(id)}catch{throw badSpec()}
      const validId=typeof id==='string'&&(kind==='public_https'||(kind==='bilibili_video'&&/^BV[0-9A-Za-z]{10}$/.test(id))||
        (kind==='text_asset'&&/^asset:[a-f0-9]{64}$/.test(id))||
        (kind==='tieba_user_threads'&&/^[1-9][0-9]{0,18}$/.test(id))||
        (kind==='bilibili_search'&&text(id,120)&&id.length>0&&id===id.trim()&&!/[\0\r\n]/u.test(id)&&
          !/https?:\/\//iu.test(id)&&redactText(id)===id))
      require(validId&&
        typeof input_field==='string'&&Object.hasOwn(inputSchema.properties,input_field)&&
        inputSchema.properties[input_field].type==='string'&&inputSchema.required?.includes(input_field),badSpec)
      return {kind,id,input_field}
    }).sort((a,b)=>a.input_field<b.input_field?-1:a.input_field>b.input_field?1:0)
    require(result.reads.length>0&&new Set(result.reads.map(read=>read.input_field)).size===result.reads.length,badSpec)
  }
  require(result.reads?.length||result.save_result===true,badSpec)
  return result
}

export function workflowToolAccessLabels(access){
  if(!access)return []
  const labels={public_https:'匿名读取公开网址',bilibili_video:'访客读取 B 站公开视频',bilibili_search:'访客搜索 B 站公开视频，关键词',tieba_user_threads:'访客读取贴吧用户公开主题帖，用户 UID',text_asset:'读取已登记文本素材'}
  return [...(access.reads??[]).map(read=>`${labels[read.kind]} ${read.id}`),
    ...(access.save_result===true?['将这次结果保存为仅主人可见的 JSON 素材']:[])]
}

/** Validate an offline tool and the separate, owner-approved host access it can request. */
export function validateWorkflowToolSpec(spec){
  const required=['name','description','inputSchema','outputSchema','fixtures']
  const result=exactObject(spec,Object.hasOwn(spec??{},'access')?[...required,'access']:required,badSpec)
  require(text(result.name,48)&&TOOL_NAME.test(result.name)&&property(result.name)&&result.name!=='compare_thread_text',badSpec)
  require(text(result.description,480)&&result.description.trim().length>0,
    ()=>error('mcp_spec_invalid','MCP 工具说明必填，UTF-8 长度最多 480 字节。'))
  result.inputSchema=rootSchema(result.inputSchema,'inputSchema')
  result.outputSchema=rootSchema(result.outputSchema,'outputSchema')
  if(Object.hasOwn(result,'access'))result.access=normalizeAccess(result.access,result.inputSchema)
  const badFixture=()=>error('mcp_spec_invalid','MCP 验证样例须包含不同的合成输入及其不同的预期结果，并符合输入输出契约。')
  result.fixtures=array(result.fixtures,6,badFixture).map(item=>{
    const {input,expected}=exactObject(item,['input','expected'],badFixture)
    return {expected:checkedData(expected,result.outputSchema,badFixture),input:checkedData(input,result.inputSchema,badFixture)}
  })
  for(const read of result.access?.reads??[]){
    if(read.kind==='tieba_user_threads'&&result.fixtures.some(item=>/^[0-9]+$/.test(item.input[read.input_field])))
      throw error('mcp_spec_invalid','贴吧 UID 填在 access.reads 的 id。input_field 接收主题列表 JSON 字符串，样例请使用合成的列表。仅查主页请直接用 companion_read 的 tieba.user_threads，args 填 uid。')
  }
  const inputs=new Set(result.fixtures.map(item=>JSON.stringify(item.input)))
  const outputs=new Set(result.fixtures.map(item=>JSON.stringify(item.expected)))
  require(inputs.size===result.fixtures.length&&inputs.size>=2&&outputs.size>=2,badFixture)
  require(Buffer.byteLength(JSON.stringify(result))<=MAX_SPEC_BYTES,badSpec)
  return result
}

export function validateWorkflowToolInput(spec,input){
  return checkedData(input,rootSchema(spec?.inputSchema),badInput)
}

export function validateWorkflowToolCallerInput(spec,input){
  const reads=spec.access?.reads
  if(!reads?.length)return validateWorkflowToolInput(spec,input)
  const reserved=new Set(reads.map(read=>read.input_field))
  const {properties,required,...schema}=spec.inputSchema
  return checkedData(input===undefined?{}:input,{...schema,properties:Object.fromEntries(Object.entries(properties).filter(([key])=>!reserved.has(key))),
    required:required.filter(key=>!reserved.has(key))},badInput)
}

export function validateWorkflowToolOutput(spec,output){
  return checkedData(output,rootSchema(spec?.outputSchema),badOutput)
}

export function workflowToolSpecDigest(spec){
  return createHash('sha256').update(JSON.stringify(validateWorkflowToolSpec(spec))).digest('hex')
}
