import { FormButton, PrimaryButton, FormTextarea } from './FormField'
import React, { useEffect, useState } from 'react'
import { propose,type MemorySettings } from '../../../shared/memory'
import type { KnowledgeBase, Project } from '../../../preload'
import styles from './Workbench.module.css'

export default function MemoryEditor({ project,messages }: { project: Project | null;messages:{role:string;id:string;content:string}[] }) {
  const [draft, setDraft] = useState<MemorySettings>()
  const [bases, setBases] = useState<KnowledgeBase[]>([])
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    const api = window.electronAPI
    void api.memory.get(project?.id).then(value => { if (live) setDraft(value) }).catch(e => { if (live) setStatus(e.message) })
    if (project) void api.kb.list().then(value => { if (live) setBases(value) }).catch(e => { if (live) setStatus(e.message) })
    return () => { live = false }
  }, [project?.id])
  if (!draft) return <p role="status">{status || '正在读取记忆…'}</p>
  const update = (change: Partial<MemorySettings>) => { setDraft({ ...draft, ...change }); setStatus('尚未保存') }
  return <>
    <p className={styles.muted}>手动填写，保存在本机。仅当对话、任务和检索模型均使用本机 Ollama 时自动附加启用的记忆和项目知识库，请勿填写密钥。清空后保存可移除记忆。</p>
    {(['personal', 'project'] as const).map(key => {
      if (key === 'project' && !project) return null
      const value = draft[key]
      const proposed=!!project===(key==='project')&&!value.noSuggestions?propose(messages,!!project):undefined
      const fact=value.fact
      const change=(patch:Partial<typeof value>)=>update({[key]:{...value,...patch}})
      const name = key === 'personal' ? '个人偏好 · 所有对话' : '项目约定 · ' + project?.name
      return <section className={styles.card} key={key}>
        <label className={styles.row}><input type="checkbox" checked={value.enabled} onChange={e => update({ [key]: { ...value, enabled: e.target.checked } })} />{name}</label>
        <label className={styles.row}><input type="checkbox" checked={!value.noSuggestions} onChange={e=>change({noSuggestions:!e.target.checked})}/>从本次会话的明确偏好或项目决定建议记忆</label>
        {fact&&<div>
          <p>{fact.text}</p>
          <p className={styles.muted}>用户明确表达 · {new Date(fact.at).toLocaleDateString()} · {fact.expires<=Date.now()?'已过期':new Date(fact.expires).toLocaleDateString()+' 到期'}</p>
          <FormButton onClick={()=>change({fact:undefined,text:[value.text,fact.text].filter(Boolean).join('\n')})} disabled={value.text.length+fact.text.length>=4000}>转为手工修正</FormButton>
          <FormButton onClick={()=>change({fact:undefined,noSuggestions:true})}>删除并暂停建议</FormButton>
        </div>}
        {proposed&&proposed.text!==fact?.text&&<div>
          <p>待确认 · {proposed.text}</p>
          <p className={styles.muted}>当前对话 · {new Date(proposed.at).toLocaleString()} · 明确表达 · 有效期 90 天。{fact?'与原记录不同，确认将替换旧候选。':''}保存设置后生效。</p>
          <FormButton onClick={()=>change({fact:proposed,enabled:true})}>{fact?'确认替换':'确认并启用'}</FormButton>
          <FormButton onClick={()=>change({noSuggestions:true})}>忽略并暂停建议</FormButton>
        </div>}
        <FormTextarea aria-label={name} maxLength={4000} value={value.text}
          placeholder={key === 'personal' ? '例如，使用中文，先给结论。' : '记录构建命令、项目规范和已验证的解决方法。'}
          onChange={e => update({ [key]: { ...value, text: e.target.value } })} />
        <span className={styles.muted}>{value.text.length} / 4000{value.updatedAt ? ' · 手动更新于 ' + new Date(value.updatedAt).toLocaleString() : ''}</span>
      </section>
    })}
    {project && <section className={styles.card}>
      <h3>项目知识库</h3>
      <p className={styles.muted}>每次提问检索所选知识库，最多附带 4 条相关片段。{!bases.length && '可在「更多 → 知识库」中创建。'}</p>
      {[...new Set([...bases.map(k => k.id), ...draft.kbIds])].map(id => <label key={id} className={styles.row}>
        <input type="checkbox" checked={draft.kbIds.includes(id)} onChange={e => update({ kbIds: e.target.checked ? [...draft.kbIds, id] : draft.kbIds.filter(k => k !== id) })} />
        {bases.find(k => k.id === id)?.name ?? '已失效的知识库'}
      </label>)}
    </section>}
    <div className={styles.row + ' ' + styles.saveBar}>
      <PrimaryButton icon="check" disabled={busy} onClick={async () => {
        setBusy(true)
        try {
          const saved = await window.electronAPI.memory.save(project?.id, draft)
          setDraft(current => current === draft ? saved : current)
          setStatus('已保存，下次提问生效')
        } catch (e) { setStatus((e as Error).message) } finally { setBusy(false) }
      }}>保存设置</PrimaryButton>
      <span role="status">{status}</span>
    </div>
  </>
}
