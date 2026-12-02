import { cloneElement, useId } from 'react'
import type { ReactElement, ReactNode } from 'react'

export function Notice({ error, children }: { error?: boolean; children: ReactNode }) {
  if (!children) return null
  return <div className={error ? 'notice error' : 'notice'} role={error ? 'alert' : 'status'}>{children}</div>
}

export function Field({ label, children, hint }: {
  label: string
  children: ReactElement<{ id?: string; 'aria-describedby'?: string }>
  hint?: string
}) {
  const generated = useId()
  const id = children.props.id ?? generated
  const hintId = id + '-hint'
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        'aria-describedby': [children.props['aria-describedby'], hint && hintId].filter(Boolean).join(' ') || undefined,
      })}
      {hint && <small id={hintId}>{hint}</small>}
    </div>
  )
}

export function Check({ label, name, defaultChecked }: { label: string; name: string; defaultChecked?: boolean }) {
  return <label className="check"><input type="checkbox" name={name} defaultChecked={defaultChecked} />{label}</label>
}
