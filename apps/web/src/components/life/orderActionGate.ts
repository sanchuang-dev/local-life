export type OrderAction = 'payment' | 'cancel'

export interface OrderActionGate {
  active: OrderAction | null
  acquire: (action: OrderAction) => boolean
  release: (action: OrderAction) => void
}

// The synchronous guard also covers clicks before React commits the disabled state.
export function createOrderActionLock() {
  let active: OrderAction | null = null
  return {
    acquire(action: OrderAction) {
      if (active !== null) return false
      active = action
      return true
    },
    release(action: OrderAction) {
      if (active !== action) return false
      active = null
      return true
    },
  }
}
