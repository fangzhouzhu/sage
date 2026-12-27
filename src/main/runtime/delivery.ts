import {Readable} from 'node:stream'
import {TextDecoder} from 'node:util'
import {promises as fs} from 'node:fs'
import {join,extname,basename,dirname} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {dialog} from 'electron'
import JSZip from 'jszip'
import {XMLSerializer} from '@xmldom/xmldom'
import {z} from 'zod'
import pdfParse from 'pdf-parse'
import {readZipXml} from './artifactValidation'
import {assertWorkspaceAccess} from './workspaces'
import {dataRoot} from './dataLocation'
import {isRestorePending} from '../storage'
import type {OutputPreview,OutputRevision} from '../../shared/automation'

const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')
const id=/^\d{13}-[a-f0-9-]{36}$/
const schema=z.object({action:z.enum(['read','save','export']),version:z.string().regex(id).optional(),
  base:z.string().length(64).optional(),field:z.number().int().min(0).max(499).optional(),text:z.string().max(100000).optional()}).strict()
const MAX=10*1024*1024
async function bytes(path:string){
  const stat=await fs.lstat(path)
  if(!stat.isFile()||stat.nlink!==1||stat.size>MAX||!stat.size)throw Error('仅支持 10 MiB 以内的非空普通文件。')
  const data=await fs.readFile(path)
  if(data.length!==stat.size)throw Error('文件已变化，请重新打开。')
  return data
}
type View={content:string;fields:string[];label:string;thumbnail?:string;edit?:(i:number,s:string)=>Promise<Buffer>}
const types={
  '.docx':['word/document.xml','wordprocessingml.document','document'],
  '.pptx':['ppt/presentation.xml','presentationml.presentation','presentation'],
  '.xlsx':['xl/workbook.xml','spreadsheetml.sheet','workbook']
}
async function office(data:Buffer,extension:keyof typeof types):Promise<View>{
  const zip=await JSZip.loadAsync(data)
  const names=Object.keys(zip.files).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))
  if(names.length>1500||new Set(names.map(n=>n.toLowerCase())).size!==names.length)throw Error('文档包过大或条目重复。')
  const [part,mime,root]=types[extension]
  const budget={bytes:0}
  const docs=new Map<string,Document>()
  for(const name of names){
    const entry=zip.files[name]
    if(entry.dir)continue
    if(entry.unsafeOriginalName!==name||/\\|^\x2f|(^|\/)\.\.\/|embeddings|activeX|externalLinks|_xmlsignatures|vbaProject/i.test(name))
      throw Error('拒绝可疑路径、签名、宏或嵌入对象。')
    if(!/\.(xml|rels)$/i.test(name)){
      if(!/\.(png|jpeg|jpg|gif|webp)$/i.test(name))throw Error('仅支持含常规图片的静态 Office 文件。')
      const stream=new Readable().wrap(entry.nodeStream())
      try{
        for await(const chunk of stream){
          budget.bytes+=chunk.length
          if(budget.bytes>32*1024*1024)throw Error('解压内容超出上限。')
        }
      }finally{stream.destroy()}
      continue
    }
    const doc=await readZipXml(zip,name,budget)
    docs.set(name,doc)
    for(const el of Array.from(doc.getElementsByTagName('*'))){
      if(/^(instrText|fldSimple|oleObject|altChunk|externalReference|control|script)$/i.test(el.localName)||
        /macroEnabled|vbaProject/i.test(el.getAttribute('ContentType')??'')||
        (el.localName==='Relationship'&&(/external/i.test(el.getAttribute('TargetMode')??'')||
          /^(?:\s*[a-z]+:|\/\/)|\\|%/i.test(el.getAttribute('Target')??''))))
        throw Error('拒绝宏、外链或活动文档内容。')
    }
  }
  const manifest=docs.get('[Content_Types].xml')
  if(!manifest||docs.get(part)?.documentElement.localName!==root||
    !Array.from(manifest.getElementsByTagNameNS('*','Override')).some(el=>el.getAttribute('PartName')==='/'+part&&
      el.getAttribute('ContentType')==='application/vnd.openxmlformats-officedocument.'+mime+'.main+xml'))
    throw Error('Office 文档类型与扩展名不匹配。')
  const nodes:{node:Element;name:string}[]=[],lines:string[]=[]
  const strings=Array.from(docs.get('xl/sharedStrings.xml')?.getElementsByTagNameNS('*','si')??[]).map(n=>n.textContent??'')
  for(const [name,doc] of docs){
    if(extension==='.xlsx'&&/^xl\/worksheets\/sheet\d+\.xml$/.test(name)){
      lines.push(name)
      for(const c of Array.from(doc.getElementsByTagNameNS('*','c'))){
        const t=c.getAttribute('t'),v=c.getElementsByTagNameNS('*','v')[0]?.textContent??''
        const value=t==='s'?strings[Number(v)]:t==='inlineStr'?c.textContent:v
        lines.push((c.getAttribute('r')??'')+'  '+(value??''))
      }
    }else if(extension==='.docx'&&name===part||extension==='.pptx'&&/^ppt\/slides\/slide\d+\.xml$/.test(name)){
      lines.push(name)
      for(const node of Array.from(doc.getElementsByTagNameNS('*','t'))){
        if(!node.textContent?.trim())continue
        lines.push(node.textContent)
        if(node.childNodes.length===1&&node.firstChild?.nodeType===3)nodes.push({node,name})
      }
    }
  }
  if(!lines.length)throw Error('未找到可预览正文。')
  const fields=nodes.slice(0,500).map(x=>x.node.textContent!)
  return {label:extension==='.xlsx'?'工作表单元格 · 只读，公式仅显示缓存值':'正文片段 · 最多编辑前 500 段',content:lines.join('\n'),fields,
    async edit(i,text){
      const {node,name}=nodes[i]
      if(text.length>4000||!text.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))throw Error('正文片段须为 1 至 4000 字。')
      node.textContent=text
      zip.file(name,new XMLSerializer().serializeToString(docs.get(name)!))
      return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'})
    }}
}
async function inspect(data:Buffer,ext:string):Promise<View>{
  if(Object.hasOwn(types,ext))return office(data,ext as keyof typeof types)
  if(ext==='.pdf'){
    if(data.subarray(0,5).toString()!=='%PDF-')throw Error('PDF 文件头无效。')
    const result=await pdfParse(new Uint8Array(data))
    return {content:result.text.trim(),label:'PDF 正文 · 只读',fields:[]}
  }
  if(!/^\.(md|txt|htm|html)$/.test(ext)||data.includes(0))throw Error('仅支持 UTF-8 文本。')
  const content=new TextDecoder('utf8',{fatal:true}).decode(data)
  if(/^\.htm/.test(ext)){
    let thumbnail:string|undefined
    if(content.length<300000){
      const {previewLocalHtml}=await import('./browserCheck')
      await previewLocalHtml(content,undefined,image=>{thumbnail=image}).catch(()=>{})
    }
    return {content,label:'网页源码 · 只读，脚本和外部请求已禁用',fields:[],thumbnail}
  }
  return {content,label:'纯文本',fields:content.length<=100000?[content]:[],edit:async(_,value)=>Buffer.from(value)}
}
function difference(base:string,next:string){
  const before=base.split('\n'),after=next.split('\n'),changes:string[]=[]
  for(let i=0;i<Math.max(before.length,after.length)&&changes.length<80;i++){
    if(before[i]!==after[i])changes.push('- '+(before[i]??'').slice(0,240),'+ '+(after[i]??'').slice(0,240))
  }
  return changes.join('\n')
}

export async function delivery(path:string,source:string,request:OutputRevision={action:'read'}):Promise<OutputPreview>{
  const op=schema.parse(request)
  const target=assertWorkspaceAccess(path)
  if((await fs.lstat(path)).isSymbolicLink())throw Error('不接受链接文件。')
  const ext=extname(target).toLowerCase()
  const original=await bytes(target)
  const root=join(dataRoot(),'delivery')
  const dir=join(root,hash(JSON.stringify([source,target])))
  for(const folder of [root,dir]){
    const stat=await fs.lstat(folder).catch(e=>{if(e.code!=='ENOENT')throw e})
    if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()))throw Error('版本路径无效。')
  }
  const versions=(await fs.readdir(dir).catch(e=>{if(e.code!=='ENOENT')throw e;return [] as string[]}))
    .filter(name=>id.test(name)).sort().reverse()
  if(op.version&&!versions.includes(op.version))throw Error('未找到指定版本。')
  const data=op.version?await bytes(join(dir,op.version)):original
  let view=await inspect(data,ext)
  let version=op.version??'',notice='',stamp=hash(data)
  if(op.action!=='read'){
    if(isRestorePending()||op.base!==stamp||!view.fields.length||!view.edit)throw Error('文件只读或已变化，请重新打开。')
    if(op.action==='save'){
      if(op.field===undefined||op.field>=view.fields.length||!op.text?.trim()||versions.length>=30)throw Error('片段无效或已达到 30 个版本上限。')
      const updated=await view.edit(op.field,op.text)
      if(updated.length>MAX)throw Error('版本过大。')
      view=await inspect(updated,ext)
      if(view.fields[op.field]!==op.text)throw Error('回读核验失败。')
      version=Date.now()+'-'+randomUUID()
      await fs.mkdir(dir,{recursive:true})
      if(!versions.length){
        const initial=(Date.now()-1)+'-'+randomUUID()
        await fs.writeFile(join(dir,initial),original,{flag:'wx'})
        versions.push(initial)
      }
      await fs.writeFile(join(dir,version),updated,{flag:'wx'})
      versions.unshift(version)
      stamp=hash(updated)
      notice='已在本机保存版本，原文件未改动。'
    }else{
      const choice=await dialog.showSaveDialog({title:'另存副本，仅允许新文件',defaultPath:join(dirname(target),basename(target,ext)+'-copy'+ext)})
      if(!choice.canceled&&choice.filePath){
        const dest=assertWorkspaceAccess(choice.filePath,'write')
        if(isRestorePending()||extname(dest).toLowerCase()!==ext||basename(dest).includes(':')||dest===target)throw Error('请使用相同扩展名的新文件。')
        await fs.writeFile(dest,data,{flag:'wx'})
        if(hash(await bytes(dest))!==stamp)throw Error('副本核验失败。')
        notice='已另存并回读核验。'
      }
    }
  }
  return {format:'text',content:view.content.slice(0,100000),document:{label:view.label,fields:view.fields,versions,version,hash:stamp,notice,
    thumbnail:view.thumbnail,difference:version?difference((await inspect(original,ext)).content,view.content):''}}
}
