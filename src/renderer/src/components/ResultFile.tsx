import React, { useState } from 'react'
import type { PreviewTarget } from '../../../shared/preview'
import PresentationCard from './PresentationCard'
import { FileMenu } from './ArtifactCard'
import AppIcon from './AppIcon'
import styles from './ResultFile.module.css'

// Use only the paths from successful tool receipts or persisted task outputs.
export default function ResultFile({path,onPreview,taskView}:{path:string;onPreview?:(target:PreviewTarget)=>void;taskView?:boolean}) {
  const [error,setError] = useState('')
  if (/\.pptx$/i.test(path)) return <PresentationCard path={path} taskView={taskView}/>
  const pdf = /\.pdf$/i.test(path)
  const name = path.split(/[\\/]/).at(-1) || path
  const open = async () => {
    setError('')
    try {
      if (onPreview) onPreview({filePath:path})
      else setError(await window.electronAPI.openPath(path) || '')
    } catch (e) { setError(String(e)) }
  }
  return <div className={styles.file} data-pdf={pdf || undefined}>
    <button className={styles.open} type="button" title={path} onClick={open}>
      {pdf ? <span className={styles.pdfIcon} aria-hidden="true"><AppIcon name="document" size={22}/><b>PDF</b></span>
        : <AppIcon name="document" size={19}/>}
      <strong>{name}</strong>
      <span className={styles.action}>{pdf || !onPreview ? '打开' : '预览'}</span>
    </button>
    <FileMenu path={path} onError={setError} dropdown={pdf}/>
    {error && <span role="alert">{error}</span>}
  </div>
}
