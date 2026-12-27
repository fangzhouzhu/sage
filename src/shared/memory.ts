export type MemoryNote = { text: string; enabled: boolean; updatedAt?: number; source?: 'manual'; noSuggestions?:boolean; fact?:MemoryFact }
export type MemorySettings = {
  personal: MemoryNote
  project: MemoryNote
  kbIds: string[]
}

export type MemoryFact={text:string;at:number;expires:number;scope:'personal'|'project';source:'user';confidence:'explicit'}
// Closed vocabulary. Never capture arbitrary prose, URLs, credentials or tool responses.
export function candidate(text:string,project:boolean,now=Date.now()):MemoryFact|undefined{
  const clean=text.trim().replace(/[。！]$/,'')
  const allowed=project?/^(?:本项目|项目)(?:决定|统一|长期)(?:使用|采用)(?:TypeScript|JavaScript|Python|React|Vue|npm|pnpm|中文文档|英文文档)$/i:
    /^(?:我偏好|我喜欢|请以后|我希望以后)(?:用)?(?:中文回答|英文回答|简洁回答|先给结论|分步骤说明|使用表格)$/
  if(!allowed.test(clean))return
  return {text:clean,scope:project?'project':'personal',source:'user',confidence:'explicit',at:now,expires:now+90*86400000}
}

// Session-only provenance. The proposal is recomputed when the user opens the editor.
const authored=new Map<string,number>()
export function markAuthored(id:string){
  authored.set(id,Date.now())
  if(authored.size>128)authored.delete(authored.keys().next().value!)
}
export function propose(messages:{id:string;role:string;content:string}[],project:boolean){
  for(const m of messages.slice(-32).reverse()){
    if(m.role!=='user'||!authored.has(m.id))continue
    const fact=candidate(m.content,project,authored.get(m.id))
    if(fact)return fact
  }
}
