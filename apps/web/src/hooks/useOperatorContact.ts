import { useCallback, useEffect, useState } from 'react'
import type { ResidentOperatorContactResponse } from '@sanchuang-dev/local-life-contracts'
import { getResidentOperatorContact } from '../services/operatorContact'
import { isLocalApiError } from '../services/localApi'
import { reportResidentSessionExpired } from '../services/residentSessionEvents'

export type OperatorContactState =
  | { status: 'idle' }
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: Extract<ResidentOperatorContactResponse, { available: true }> }

/**
 * Resident operator-contact state, scoped to one resident session.
 *
 * `enabled` is true only when the resident has a confirmed binding. No binding
 * therefore means no request and no placeholder entry. A disabled contact, a
 * disabled operator, a revoked scope or an unconfigured community all collapse
 * to `hidden`, matching the product rule that an unusable entry never appears.
 */
export function useOperatorContact({
  sessionKey,
  authLoading,
  enabled,
}: {
  sessionKey: string | null
  authLoading: boolean
  enabled: boolean
}) {
  const [state, setState] = useState<OperatorContactState>({ status: 'idle' })
  const [reloadToken, setReloadToken] = useState(0)
  const [scopeKey, setScopeKey] = useState<string | null>(null)

  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  useEffect(() => {
    setScopeKey(sessionKey)
    if (!enabled) {
      setState({ status: 'hidden' })
      return
    }
    if (authLoading) {
      setState({ status: 'loading' })
      return
    }
    if (!sessionKey) {
      setState({ status: 'hidden' })
      return
    }

    let active = true
    const controller = new AbortController()
    setState({ status: 'loading' })

    getResidentOperatorContact(controller.signal)
      .then((data) => {
        if (!active) return
        setState(data.available ? { status: 'ready', data } : { status: 'hidden' })
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return
        if (isLocalApiError(cause) && cause.status === 401) {
          reportResidentSessionExpired()
          setState({ status: 'hidden' })
          return
        }
        setState({
          status: 'error',
          message: cause instanceof Error ? cause.message : '暂时无法读取社区运营人员联系方式',
        })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, sessionKey, authLoading, reloadToken])

  const visibleState: OperatorContactState = !enabled || !sessionKey
    ? { status: 'hidden' }
    : authLoading || scopeKey !== sessionKey
      ? { status: 'loading' }
      : state
  return { state: visibleState, reload }
}
