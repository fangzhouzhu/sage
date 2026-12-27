import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
const scripts=createRequire(import.meta.url)('../package.json').scripts
const list=['typecheck','build',...Object.keys(scripts).filter(k=>k.startsWith('test:')),'evals','evals:kernel','evals:outcomes','evals:coding','evals:engineering']
const failed=[]
for(const name of list){
  const start=Date.now()
  const run=spawnSync(process.execPath,[process.env.npm_execpath,'run',name],{stdio:'inherit'})
  console.log('CHECK',name,run.status,Date.now()-start,'ms')
  if(run.status!==0)failed.push(name)
}
console.log('Passed',list.length-failed.length,'of',list.length,'Failures',failed)
if(failed.length)process.exitCode=1
