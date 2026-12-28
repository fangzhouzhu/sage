import React from 'react'
import type { Project } from '../../../preload'
import styles from './ProjectWorkbench.module.css'
import AppIcon from './AppIcon'
import { conversationTooltip, type Conversation } from '../types/conversation'

type Props = React.PropsWithChildren<{
  action?: React.ReactNode
  project: Project
  /** 当前打开的会话标题；项目刚打开、尚未进入会话时为空 */
  conversation?: Conversation | null
}>

const ProjectWorkbench: React.FC<Props> = ({ project, conversation, children, action }) => {
  return (
    <div className={styles.workbench}>
      <header className={`${styles.header} conversation-header`}>
        <span className={styles.projectIcon}><AppIcon name="folder" size={18} /></span>
        <strong className={styles.name}>
          <span className={styles.projectName} title={project.name}>{project.name}</span>
          {conversation && <span className={styles.convTitle} {...conversationTooltip(conversation)}>{conversation.title}</span>}
        </strong>
        {action}
      </header>
      <section className={styles.chat} aria-label="项目对话">{children}</section>
    </div>
  )
}

export default ProjectWorkbench
