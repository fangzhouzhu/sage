import { dataRoot } from './dataLocation'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {candidate,type MemoryNote,type MemorySettings } from '../../shared/memory'
import { atomicWriteJsonSync, readJsonWithBackup } from './persistence'
import { getProject } from './projects'
import { isRestorePending } from '../storage'

type Store = {
  personal?: MemoryNote
  projects: Record<string, Pick<MemorySettings, 'project' | 'kbIds'>>
}
const file = () => join(dataRoot(), 'memory.json')
const read = () => readJsonWithBackup<Store>(file(), { projects: {} })
const key = (id: string) => createHash('sha256').update(JSON.stringify([id, getProject(id).root])).digest('hex')
const blank = () => ({ enabled: false, text: '' })
function validate(note: MemoryNote, old?: MemoryNote,project=false) {
  if (typeof note?.text !== 'string' || note.text.length > 4000 || typeof note.enabled !== 'boolean') throw new Error('记忆内容无效或超过 4000 字。')
  const fact=note.fact && candidate(note.fact.text,project,note.fact.at)
  if(note.fact&&(!fact||!Number.isSafeInteger(fact.at)||fact.at>Date.now()||fact.at<1))throw Error('候选格式无效，请重新确认。')
  if (old?.text===note.text.trim() && old.enabled===note.enabled && !!old.noSuggestions===!!note.noSuggestions && JSON.stringify(fact)===JSON.stringify(old.fact))return old
  return { fact,noSuggestions:!!note.noSuggestions,source:'manual' as const, updatedAt:Date.now(), text: note.text.trim(), enabled: note.enabled && (!!note.text.trim()||!!fact) }
}

export function loadMemory(id?: string): MemorySettings {
  const store = read()
  const local = id ? store.projects[key(id)] : undefined
  return { personal: store.personal ?? blank(), project: local?.project ?? blank(), kbIds: local?.kbIds ?? [] }
}

export function saveMemory(id: string | undefined, value: MemorySettings) {
  if (isRestorePending()) throw new Error('请先重启应用。')
  const store = read()
  store.personal = validate(value.personal,store.personal)
  if (id) {
    if (!Array.isArray(value.kbIds) || value.kbIds.length > 30 || value.kbIds.some(k => typeof k !== 'string' || !k || k.length > 160)) throw new Error('知识库选择无效。')
    store.projects[key(id)] = { project: validate(value.project,store.projects[key(id)]?.project,true), kbIds: [...new Set(value.kbIds)] }
  }
  atomicWriteJsonSync(file(), JSON.stringify(store))
  return loadMemory(id)
}

export function privateMemory(value: MemorySettings, providers: string[], url=process.env.SAGE_OLLAMA_URL || 'http://localhost:11434') {
  try {
    const target = new URL(url)
    if (['localhost','127.0.0.1','[::1]'].includes(target.hostname) && providers.every(p=>p==='ollama')) return value
  } catch { /* fail closed */ }
  return {personal:blank(),project:blank(),kbIds:[] as string[]}
}

export function memoryPrompt(value: MemorySettings, query='') {
  const terms=query.toLowerCase().match(/[a-z0-9]{3,}|[\u3400-\u9fff]{2}/g)?.slice(0,32) ?? []
  const recall=(text:string)=>text.split(/\r?\n/).map((line,i)=>({line,
    score:(i===0 ? 1 : 0)+terms.filter(t=>line.toLowerCase().includes(t)).length}))
    .sort((a,b)=>b.score-a.score).map(r=>r.line).join('\n').slice(0,1200)
  const notes=(n:MemoryNote)=>[n.fact&&n.fact.expires>Date.now()?n.fact.text:'',n.text].filter(Boolean).join('\n')
  return [value.personal.enabled && '个人偏好：' + recall(notes(value.personal)), value.project.enabled && '当前项目约定：' + recall(notes(value.project))]
    .filter(Boolean).join('\n')
}
