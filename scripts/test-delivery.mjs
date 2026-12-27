import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import JSZip from 'jszip'
import PptxGenJS from 'pptxgenjs'
import PDFDocument from 'pdfkit'
import {once} from 'node:events'
import {createTsLoader} from './lib/load-typescript.mjs'
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sage-output-'))
test.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4}))
let dest
const files=[]
const load=createTsLoader({
  electron:{dialog:{showSaveDialog:async()=>({filePath:dest})}},
  '../storage':{isRestorePending:()=>false},'./dataLocation':{dataRoot:()=>dir},
  '../taskRunner':{getTask:id=>id==='t'?{id,outputFiles:files}:null},
  './workspaces':{assertWorkspaceAccess:file=>{assert.equal(path.dirname(file),dir);return file}}
})
const {previewOutput}=load('src/main/runtime/outputs.ts')
const open=(path,op)=>previewOutput({taskId:'t',kind:'file',path},op)
function create(name,bytes){
  const file=path.join(dir,name)
  if(bytes)fs.writeFileSync(file,bytes)
  files.push(file)
  return file
}
async function office(word=true,extra){
  const zip=new JSZip()
  const part=word?'word/document.xml':'xl/workbook.xml'
  const type=word?'wordprocessingml.document':'spreadsheetml.sheet'
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/'+part+'" ContentType="application/vnd.openxmlformats-officedocument.'+type+'.main+xml"/></Types>')
  zip.file(part,word?'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>':'<workbook/>')
  if(!word)zip.file('xl/worksheets/sheet1.xml','<worksheet><sheetData><row><c r="A1"><v>35</v></c></row></sheetData></worksheet>')
  extra?.(zip)
  return zip.generateAsync({type:'nodebuffer'})
}
test('task source, Office text edit, persisted versions, diff, rollback via fresh copy and conflicts',async()=>{
  const source=await office()
  const file=create('example.docx',source)
  await assert.rejects(previewOutput({taskId:'other',kind:'file',path:file}),/来源/)
  const before=await open(file)
  assert.equal(before.document.fields[0],'Hello')
  const patch={action:'save',base:before.document.hash,field:0,text:'New & reviewed'}
  const edited=await open(file,patch)
  assert.match(edited.document.difference,/New & reviewed/)
  assert.deepEqual(fs.readFileSync(file),source)
  const [latest,first]=edited.document.versions
  assert.equal((await open(file,{action:'read',version:latest})).content,edited.content)
  dest=path.join(dir,'restored.docx')
  const restore={action:'export',version:first,base:before.document.hash}
  await open(file,restore)
  assert.deepEqual(fs.readFileSync(dest),source)
  await assert.rejects(open(file,restore),/EEXIST/)
  dest=path.join(dir,'bad.exe')
  await assert.rejects(open(file,restore),/扩展名/)
  fs.writeFileSync(file,await office(true,z=>z.file('extra.xml','<test/>')))
  await assert.rejects(open(file,patch),/变化/)
})
test('Excel values, PDF extraction, PowerPoint round trip and plain text revisions',async()=>{
  const sheet=await open(create('test.xlsx',await office(false)))
  assert.match(sheet.content,/A1  35/)
  assert.equal(sheet.document.fields.length,0)
  const file=create('slides.pptx')
  const deck=new PptxGenJS()
  deck.addSlide().addText('Example',{x:1,y:1,w:5,h:1})
  await deck.writeFile({fileName:file})
  const ppt=await open(file)
  assert.match((await open(file,{action:'save',field:0,base:ppt.document.hash,text:'Revised'})).content,/Revised/)
  const pdf=create('test.pdf')
  const doc=new PDFDocument()
  const stream=fs.createWriteStream(pdf)
  doc.pipe(stream);doc.text('Delivery');doc.end()
  await once(stream,'finish')
  assert.match((await open(pdf)).content,/Delivery/)
  const text=create('readme.md','old')
  const data=await open(text)
  assert.equal((await open(text,{action:'save',field:0,text:'new',base:data.document.hash})).content,'new')
})
test('reject macros, external links, spoofed extensions, DTD and foreign snapshots',async()=>{
  for(const attack of [
    z=>z.file('word/vbaProject.bin','fake'),
    z=>z.file('_rels/.rels','<Relationships><Relationship TargetMode="External" Target="https://example.invalid"/></Relationships>'),
    z=>z.file('extra.xml','<!DOCTYPE a><a/>')
  ])await assert.rejects(open(create('unsafe.docx',await office(true,attack))))
  await assert.rejects(open(create('wrong.xlsx',await office())))
  await assert.rejects(open(create('wrong.pdf','not pdf')))
  await assert.rejects(open(create('other.md','fresh'),{action:'read',version:'../escape'}))
})
